'use strict';

const { randomUUID } = require('node:crypto');
const { transaction, lockNamespace } = require('./db/postgres');
const { clock } = require('./crm-workflow');
const f = require('./crm-sales-fields');
const { applyProgress } = require('./crm-pipeline-progress');

const records = 'arty_crm.sales_record';
const history = 'arty_crm.sales_history';
const attachments = 'arty_crm.sales_attachment';
const pageSize = 40;
const staleLink = () => f.conflict('Review the company and contact links.', 'Vérifiez les liens de l’entreprise et du contact.');

function allowed(ctx, row) {
  return row && ctx.scope.owns({ ownerUserId: row.owner_user_id });
}

async function record(client, ctx, id, active = false) {
  const { rows: [row] } = await client.query(`SELECT *, EXISTS(SELECT 1 FROM ${records} AS converted
    WHERE converted.converted_from_id=original.id) AS converted FROM ${records} AS original WHERE id=$1`, [f.uuid(id)]);
  if (!allowed(ctx, row) || (active && row.archived_at)) f.missing();
  return row;
}

function activeRecord(row) {
  if (row.archived_at) f.missing();
}

function owner(ctx, input, existing) {
  if (!Object.hasOwn(input, 'owner')) return existing ? existing.owner_user_id : ctx.actorId;
  const selected = f.text(input.owner, 240);
  if (!ctx.scope.canAssign) {
    if (selected === ctx.email && (!existing || existing.owner_user_id === ctx.actorId)) return ctx.actorId;
    throw new f.SalesError(403, 'You cannot reassign this record.', 'Vous ne pouvez pas réattribuer ce dossier.');
  }
  const person = ctx.scope.assignee(selected);
  if (person === undefined) f.invalid();
  return person?.id ?? null;
}

function recordParams(row) {
  return [row.name, row.owner_user_id, row.company_id, row.contact_id, row.details, row.website_user_id];
}

async function writeHistory(client, ctx, id, action, value = '') {
  await client.query(`INSERT INTO ${history} (record_id,actor_user_id,action,value) VALUES ($1,$2,$3,$4)`, [id, ctx.actorId, action, value]);
}

function scopedLink(row, ctx) {
  return allowed(ctx, row) ? { id: row.id, kind: row.kind, name: row.name, archived: Boolean(row.archived_at) } : null;
}

function present(row, ctx) {
  const { nameKey, domainKey, phoneKey, ...details } = row.details;
  const assignee = ctx.people.get(row.owner_user_id);
  return {
    id: row.id, kind: row.kind, name: row.name, details, revision: row.revision,
    pipeline: row.pipeline_id || '', pipelineStage: row.stage_id || '',
    pipelineAutomatic: row.pipeline_auto !== false, pipelineProgress: row.progress || null,
    manualPipelineStage: row.manual_stage_id || row.stage_id || '',
    archived: Boolean(row.archived_at), merged: Boolean(row.merged_into_id), converted: Boolean(row.converted),
    owner: assignee ? { name: assignee.name, email: assignee.email } : null,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function criteria(query) {
  const kind = f.text(query.kind || 'company');
  if (!f.kinds.includes(kind)) f.invalid();
  const sort = f.text(query.sort || 'updated');
  const orders = {
    updated: 'updated_at DESC, id', name: "(details->>'nameKey') ASC, id",
    closing: "NULLIF(details->>'closeOn','') ASC NULLS LAST, id", value: "(details->>'amountCents')::bigint DESC NULLS LAST, id",
    followup: "NULLIF(details->>'followUpOn','') ASC NULLS LAST, id",
  };
  if (!Object.hasOwn(orders, sort)) f.invalid();
  const page = f.number(Number(query.page || 1), 100000);
  if (page === 0) f.invalid();
  return {
    kind, order: orders[sort], page, term: f.text(query.q || '', 100).toLowerCase(),
    archived: query.archived === '1', stage: f.text(query.stage || ''), priority: f.text(query.priority || ''),
    due: query.due === '1' ? clock().slice(0, 10) : '', owner: f.text(query.owner || '', 240),
  };
}

function createService(pool, authorize, readDb) {
  async function change(actor, work) {
    return transaction(pool, async client => {
      // Serialize graph changes, including merge, conversion and attachment quotas.
      await client.query('SELECT pg_advisory_xact_lock($1, 2)', [lockNamespace]);
      const ctx = authorize(actor);
      const result = await work(client, ctx);
      ensureScope(ctx, authorize(actor));
      return result;
    });
  }

  function ensureScope(before, after) {
    if (before.accessKey !== after.accessKey) {
      throw new f.SalesError(403, 'Sales access changed. Reopen this view.', 'L’accès commercial a changé. Rouvrez cette vue.');
    }
  }

  async function list(actor, query) {
    const ctx = authorize(actor), c = criteria(query);
    const ownerId = c.owner ? [...ctx.people.values()].find(person => person.email === c.owner)?.id || '!' : '';
    const closed=query.closed==='1'&&c.kind==='opportunity';
    const { rows } = await pool.query(`SELECT * FROM ${records} WHERE
       ($1 OR owner_user_id=ANY($2::text[])) AND kind=$3 AND (archived_at IS NOT NULL)=$4
       AND ($5='' OR strpos(lower(concat_ws(' ',name,details->>'nameKey',details->>'email',details->>'phone',
           details->>'industry',details->>'category',details->>'interest',details->>'source',details->>'tags')), $5)>0)
       AND ($6='' OR details->>'stage'=$6) AND ($7='' OR details->>'priority'=$7)
       AND ($8='' OR (NULLIF(details->>'followUpOn','')<=$8 AND details->>'stage' NOT IN ('won','lost')))
       AND ($9='' OR owner_user_id=$9)
       ORDER BY ${c.order} LIMIT $10 OFFSET $11`,
    [ctx.scope.all, ctx.ids, c.kind, c.archived, c.term, closed?'':c.stage, c.priority, c.due, ownerId,
      closed?2001:pageSize+1,closed?0:pageSize*(c.page-1)]);
    if(closed&&rows.length>2000)throw new f.SalesError(422,'Narrow results by name or owner.','Filtrez les résultats par nom ou responsable.');
    const display = await applyProgress(pool,ctx,closed?rows:rows.slice(0,pageSize),readDb());
    ensureScope(ctx, authorize(actor));
    if(closed){
      const terminal=display.filter(row=>{
        const status=row.outcome||row.details.stage;
        return ['won','lost'].includes(status)&&(!c.stage||status===c.stage);
      });
      return {records:terminal.slice(pageSize*(c.page-1),pageSize*c.page).map(row=>present(row,ctx)),more:terminal.length>pageSize*c.page};
    }
    return { records: display.map(row => present(row, ctx)), more: rows.length > pageSize };
  }

  async function related(client, ctx, row, page) {
    const { rows } = await client.query(`SELECT id,kind,name,owner_user_id,archived_at FROM ${records}
      WHERE ($1 OR owner_user_id=ANY($2::text[])) AND (id=ANY($3::uuid[]) OR
        ($4='company' AND company_id=$5) OR ($4='contact' AND contact_id=$5) OR converted_from_id=$5)
      AND merged_into_id IS NULL ORDER BY updated_at DESC,id LIMIT 41 OFFSET $6`,
    [ctx.scope.all, ctx.ids, [row.company_id, row.contact_id, row.converted_from_id].filter(Boolean), row.kind, row.id, (page - 1) * pageSize]);
    return { rows: rows.slice(0, pageSize).map(link => scopedLink(link, ctx)), more: rows.length > pageSize };
  }

  async function detail(actor, id, query) {
    const ctx = authorize(actor), row = await record(pool, ctx, id);
    const eventPage = f.number(Number(query.historyPage || 1), 100000);
    const linkPage = f.number(Number(query.linkPage || 1), 100000);
    if (!eventPage || !linkPage) f.invalid();
    const [links, events, files] = await Promise.all([
      related(pool, ctx, row, linkPage),
      pool.query(`SELECT action,value,actor_user_id,happened_at FROM ${history} WHERE record_id=$1 ORDER BY id DESC LIMIT 41 OFFSET $2`, [id, (eventPage - 1) * pageSize]),
      pool.query(`SELECT id,name,content_type,octet_length(contents) AS size FROM ${attachments} WHERE record_id=$1 ORDER BY created_at,id`, [id]),
    ]);
    const latest = authorize(actor);
    const checked = await record(pool, latest, id);
    if (checked.revision !== row.revision || latest.accessKey !== ctx.accessKey) {
      f.conflict('This record changed. Reopen it and try again.', 'Ce dossier a changé. Rouvrez-le et réessayez.');
    }
    const { rows: parents } = await pool.query(`SELECT id,kind,name,owner_user_id,archived_at FROM ${records}
      WHERE id=ANY($1::uuid[]) AND ($2 OR owner_user_id=ANY($3::text[]))`,
    [[row.company_id, row.contact_id].filter(Boolean), latest.scope.all, latest.ids]);
    const [display] = await applyProgress(pool,latest,[row],readDb());
    const stage=display.pipeline_id&&display.stage_id?await pool.query(
      'SELECT name_en AS en,name_fr AS fr FROM arty_crm.sales_stage WHERE pipeline_id=$1 AND id=$2',[display.pipeline_id,display.stage_id]):null;
    ensureScope(latest, authorize(actor));
    return {
      ...present(display, latest),
      category:row.legacy_id?'event':row.details.crmLeadCategory||
        (row.converted_from_id&&row.pipeline_id==='product'&&!events.rows.some(entry=>entry.action==='pipelineStage')?'event':row.pipeline_id||'event'),
      sourceLeadId:row.converted_from_id||'',
      stageLabel:stage?.rows[0]||null,
      companyId: parents.find(link => link.id === row.company_id)?.id || '',
      contactId: parents.find(link => link.id === row.contact_id)?.id || '',
      parents: parents.map(link => scopedLink(link, latest)),
      related: links.rows, moreLinks: links.more, moreHistory: events.rows.length > pageSize,
      history: events.rows.slice(0, pageSize).map(({ actor_user_id, ...event }) => ({ ...event, actor: latest.people.get(actor_user_id)?.name || '' })),
      attachments: files.rows,
      legacy: row.legacy_id ? latest.legacy(row.legacy_kind, row.legacy_id)?.display || null : null,
      website: row.website_user_id ? latest.website(row.website_user_id) : null,
    };
  }

  async function normalized(client, ctx, kind, input, existing = null) {
    f.object(input);
    const result = f.cleanRecord(kind, input, existing || {});
    const company = Object.hasOwn(input, 'companyId') ? input.companyId && f.uuid(input.companyId) : existing?.company_id;
    const contact = Object.hasOwn(input, 'contactId') ? input.contactId && f.uuid(input.contactId) : existing?.contact_id;
    if (kind === 'company' && (company || contact) || kind === 'contact' && contact) f.invalid();
    if (company && company !== existing?.company_id) {
      if ((await record(client, ctx, company, true)).kind !== 'company') f.invalid();
    }
    if (contact && (contact !== existing?.contact_id || company !== existing?.company_id)) {
      const relatedContact = await record(client, ctx, contact, true);
      if (relatedContact.kind !== 'contact' || (company && relatedContact.company_id && relatedContact.company_id !== company)) staleLink();
    }
    if (kind === 'contact' && existing?.company_id !== company && existing && company) {
      const { rowCount } = await client.query(`SELECT 1 FROM ${records} WHERE contact_id=$1 AND company_id<>$2 LIMIT 1`, [existing.id, company]);
      if (rowCount) staleLink();
    }
    const website = Object.hasOwn(input, 'websiteUserId') ? f.text(input.websiteUserId, 160) : existing?.website_user_id;
    if (website && website !== existing?.website_user_id && (kind !== 'contact' || !ctx.website(website))) f.missing();
    return {
      ...result, kind, company_id: company || null, contact_id: contact || null,
      owner_user_id: owner(ctx, input, existing), website_user_id: website || null,
    };
  }

  async function insert(client, ctx, row, action, value = '') {
    const id = randomUUID();
    const { rows: [saved] } = await client.query(`INSERT INTO ${records}
      (name,owner_user_id,company_id,contact_id,details,website_user_id,id,kind,converted_from_id,legacy_kind,legacy_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [...recordParams(row), id, row.kind, row.converted_from_id || null, row.legacy_kind || null, row.legacy_id || null]);
    await writeHistory(client, ctx, id, action, value);
    return saved;
  }

  async function create(actor, input) {
    return change(actor, async (client, ctx) => {
      f.object(input);
      // Business lead creation is atomic: existing contact deduplication,
      // category assignment and the lead are saved in the same transaction.
      if(Object.hasOwn(input,'businessLead')){
        const data=f.object(input.businessLead),category=f.text(data.category,32);
        if(input.kind!=='opportunity'||!['product','partnership'].includes(category))f.invalid();
        const name=f.text(data.name,140),email=f.text(data.email,240).toLowerCase(),phone=f.text(data.phone||'',80);
        const title=f.text(data.title||'',180),company=f.text(data.company||'',180),notes=f.text(data.message||'',3000);
        if(!name||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))f.invalid();
        const requestedDate=f.date(data.preferredDate||''),quantity=f.number(data.guests??1,1000);
        if(!quantity)f.invalid();
        const source=f.object(data.address||{});
        const address=Object.fromEntries([['line1',180],['city',80],['province',80],['postal',30],['country',80]].map(([key,max])=>[key,f.text(source[key]||'',max)]));
        address.country||='Canada';
        const contactId=await requestContact(client,ctx,{name,email,phone},ctx.actorId,null);
        const {rows:[initial]}=await client.query("SELECT id FROM arty_crm.sales_stage WHERE pipeline_id=$1 AND outcome='open' ORDER BY position LIMIT 1",[category]);
        if(!initial)f.conflict('The selected pipeline is unavailable.','La filière sélectionnée est indisponible.');
        const row=await normalized(client,ctx,'opportunity',{name:title||name,contactId,details:{interest:title,notes,source:'manual lead',stage:'new'}});
        row.details.crmLeadCategory=category;
        row.details.crmLeadProfile={name,company,address,requestedDate,quantity};
        const saved=await insert(client,ctx,row,'created');
        const {rows:[assigned]}=await client.query("UPDATE "+records+" SET pipeline_id=$2,stage_id=$3,revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *",[saved.id,category,initial.id]);
        await writeHistory(client,ctx,saved.id,'pipelineStage',category+'/'+initial.id);
        return present(assigned,ctx);
      }
      const row = await normalized(client, ctx, input.kind, input);
      return present(await insert(client, ctx, row, 'created'), ctx);
    });
  }

  async function update(actor, id, input) {
    return change(actor, async (client, ctx) => {
      const previous = await record(client, ctx, id, true);
      f.revision(input, previous);
      if (previous.pipeline_id && Object.hasOwn(input.details || {}, 'stage') && input.details.stage !== previous.details.stage) {
        f.conflict('Change this opportunity’s stage in its pipeline.', 'Modifiez l’étape de cette opportunité dans son pipeline.');
      }
      const row = await normalized(client, ctx, previous.kind, input, previous);
      const { rows: [saved] } = await client.query(`UPDATE ${records}
        SET name=$1,owner_user_id=$2,company_id=$3,contact_id=$4,details=$5,website_user_id=$6,
        revision=revision+1,updated_at=now() WHERE id=$7 RETURNING *`, [...recordParams(row), id]);
      await writeHistory(client, ctx, id, 'updated');
      if (previous.owner_user_id !== saved.owner_user_id) {
        await writeHistory(client, ctx, id, 'reassigned', ctx.people.get(saved.owner_user_id)?.name || '');
      }
      if (previous.details.stage !== saved.details.stage) {
        await writeHistory(client, ctx, id, 'stage', saved.details.stage);
      }
      return present(saved, ctx);
    });
  }

  async function archive(actor, id, input) {
    return change(actor, async (client, ctx) => {
      const row = await record(client, ctx, id);
      f.revision(input, row);
      if (typeof input.archived !== 'boolean') f.invalid();
      if (Boolean(row.archived_at) === input.archived) return present(row, ctx);
      if (row.merged_into_id || row.converted) {
        f.conflict('Merged or converted records stay archived.', 'Les dossiers fusionnés ou convertis restent archivés.');
      }
      const { rows: [saved] } = await client.query(`UPDATE ${records} SET archived_at=CASE WHEN $2 THEN now() ELSE NULL END,
        revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *`, [id, input.archived]);
      await writeHistory(client, ctx, id, input.archived ? 'archived' : 'restored');
      return present(saved, ctx);
    });
  }

  async function convert(actor, id, input) {
    return change(actor, async (client, ctx) => {
      const source = await record(client, ctx, id);
      if (source.kind !== 'lead') f.invalid();
      const { rows: [existing] } = await client.query(`SELECT * FROM ${records} WHERE converted_from_id=$1`, [id]);
      if (existing) {
        if (!allowed(ctx, existing)) f.missing();
        if(input.prepareLead===true){
          activeRecord(existing);
          let contactId=existing.contact_id,pipeline=existing.pipeline_id,stage=existing.stage_id;
          if(input.attachContact===true)contactId=await requestContact(client,ctx,{name:source.name,email:source.details.email,phone:source.details.phone},existing.owner_user_id||ctx.actorId,contactId);
          if(!pipeline){
            const {rows:[initial]}=await client.query("SELECT id FROM arty_crm.sales_stage WHERE pipeline_id='product' AND outcome='open' ORDER BY position LIMIT 1");
            if(initial){pipeline='product';stage=initial.id;}
          }
          if(contactId!==existing.contact_id||pipeline!==existing.pipeline_id){
            const {rows:[updated]}=await client.query("UPDATE "+records+" SET contact_id=$2,pipeline_id=$3,stage_id=$4,revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *",[existing.id,contactId||null,pipeline||null,stage||null]);
            await writeHistory(client,ctx,existing.id,'requestPrepared');
            return present(updated,ctx);
          }
        }
        return present(existing, ctx);
      }
      activeRecord(source);
      f.revision(input, source);
      if(input.prepareLead===true&&['won','lost'].includes(source.details.stage))f.conflict('Reopen this lead before preparing a quote.','Rouvrez ce prospect avant de préparer un devis.');
      if (input.prepareLead!==true&&source.details.stage !== 'qualified') f.conflict('Qualify the lead before converting it.', 'Qualifiez le prospect avant de le convertir.');
      let contactId=source.contact_id;
      if(input.prepareLead===true&&input.attachContact===true)
        contactId=await requestContact(client,ctx,{name:source.name,email:source.details.email,phone:source.details.phone},source.owner_user_id||ctx.actorId,contactId);
      const converted = await normalized(client, ctx, 'opportunity', {
        name: source.name, details: source.details, companyId: source.company_id, contactId,
      }, { owner_user_id: source.owner_user_id });
      if(input.prepareLead===true)converted.details.crmLeadCategory='event';
      let saved = await insert(client, ctx, { ...converted, converted_from_id: id }, 'convertedFromLead');
      if(input.prepareLead===true){
        const {rows:[initial]}=await client.query("SELECT id FROM arty_crm.sales_stage WHERE pipeline_id='product' AND outcome='open' ORDER BY position LIMIT 1");
        if(!initial)f.conflict('The product quote pipeline is unavailable.','La filière de devis produits est indisponible.');
        const {rows:[updated]}=await client.query("UPDATE "+records+" SET pipeline_id='product',stage_id=$2,revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *",[saved.id,initial.id]);
        saved=updated;
      }
      await client.query(`UPDATE ${records} SET archived_at=now(),revision=revision+1,updated_at=now() WHERE id=$1`, [id]);
      await writeHistory(client, ctx, id, 'convertedToOpportunity');
      return present(saved, ctx);
    });
  }

  async function requestContact(client,ctx,customer,ownerId,existingId){
    const email=String(customer.email||'').trim().toLowerCase();
    const name=String(customer.name||'').trim();
    const phone=String(customer.phone||'').trim();
    const review=()=>f.conflict('Review the customer profile before communicating.','Vérifiez le profil client avant de communiquer.');
    if(!name||(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))||(!email&&!phone.replace(/\D/g,'')))review();
    const normalizePhone=value=>String(value||'').replace(/\D/g,'').replace(/^1(?=\d{10}$)/,'');
    let contact;
    if(existingId){
      contact=await record(client,ctx,existingId,true);
      if(contact.kind!=='contact'||(contact.details.email&&contact.details.email!==email))review();
      if(email&&!contact.details.email){
        const {rows:duplicates}=await client.query("SELECT id FROM "+records+" WHERE kind='contact' AND archived_at IS NULL AND details->>'email'=$1 AND id<>$2 LIMIT 1",[email,contact.id]);
        if(duplicates.length)review();
        const updated=f.cleanRecord('contact',{details:{email}},contact);
        const {rows:[saved]}=await client.query("UPDATE "+records+" SET details=$2,revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *",[contact.id,updated.details]);
        contact=saved;await writeHistory(client,ctx,contact.id,'updated','email');
      }
    }else{
      // Serialize under change()'s advisory lock. Never create a second
      // customer with the same email just because the other record is hidden.
      const {rows}=email?await client.query("SELECT * FROM "+records+" WHERE kind='contact' AND archived_at IS NULL AND details->>'email'=$1 LIMIT 3",[email]):await client.query("SELECT * FROM "+records+" WHERE kind='contact' AND archived_at IS NULL AND details->>'phoneKey'=$1 AND coalesce(details->>'email','')='' LIMIT 3",[phone.replace(/\D/g,'')]);
      const sameOwner=rows.filter(row=>allowed(ctx,row)&&String(row.owner_user_id||'')===String(ownerId||''));
      if(rows.length&&(sameOwner.length!==1||rows.length>1))review();
      contact=sameOwner[0];
      if(!contact){
        const fields={firstName:name,email,phone,source:'customer request'};
        const clean=await normalized(client,ctx,'contact',{details:fields},{owner_user_id:ownerId||ctx.actorId});
        contact=await insert(client,ctx,clean,'createdFromRequest');
      }
    }
    if(phone&&contact.details.phone&&normalizePhone(phone)!==normalizePhone(contact.details.phone))review();
    if(phone&&!contact.details.phone){
      const updated=f.cleanRecord('contact',{details:{phone}},contact);
      const {rows:[saved]}=await client.query("UPDATE "+records+" SET details=$2,revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *",[contact.id,updated.details]);
      await writeHistory(client,ctx,contact.id,'updated','phone');
      contact=saved;
    }
    return contact.id;
  }

  async function legacyConvert(actor, input) {
    return change(actor, async (client, ctx) => {
      const source = ctx.legacy(f.text(input.kind, 20), f.text(input.id, 160));
      if (!source) f.missing();
      let { rows: [existing] } = await client.query(`SELECT * FROM ${records} WHERE legacy_kind=$1 AND legacy_id=$2`, [source.kind, source.id]);
      if(existing&&!allowed(ctx,existing))f.missing();
      const prepare=input.prepareRequest===true&&['event','manual'].includes(source.display.kind);
      if(prepare&&(source.display.archived||existing?.archived_at))f.missing();
      if(!existing){
        const row=await normalized(client,ctx,'opportunity',{
          name:source.display.title,details:{source:source.display.source||'',stage:'new'}
        },{owner_user_id:source.ownerId||ctx.actorId});
        existing=await insert(client,ctx,{...row,legacy_kind:source.kind,legacy_id:source.id},'linkedLegacy');
      }
      if(!prepare)return present(existing,ctx);
      let contactId=existing.contact_id;
      if(input.attachContact===true)contactId=await requestContact(client,ctx,source.customer,existing.owner_user_id||ctx.actorId,contactId);
      let pipeline=existing.pipeline_id,stage=existing.stage_id;
      if(!pipeline){
        const type=source.display.kind==='event'?'event':'product';
        const {rows:[initial]}=await client.query("SELECT id FROM arty_crm.sales_stage WHERE pipeline_id=$1 AND outcome='open' ORDER BY position LIMIT 1",[type]);
        if(initial){pipeline=type;stage=initial.id;}
      }
      if(contactId!==existing.contact_id||pipeline!==existing.pipeline_id){
        const {rows:[updated]}=await client.query("UPDATE "+records+" SET contact_id=$2,pipeline_id=$3,stage_id=$4,revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *",
          [existing.id,contactId||null,pipeline||null,stage||null]);
        await writeHistory(client,ctx,existing.id,'requestPrepared');
        existing=updated;
      }
      return present(existing,ctx);
    });
  }

  async function duplicates(actor, id) {
    const ctx = authorize(actor), row = await record(pool, ctx, id, true);
    const data = row.details;
    const { rows } = await pool.query(`SELECT * FROM ${records} WHERE kind=$1 AND id<>$2 AND archived_at IS NULL
      AND ($3 OR owner_user_id=ANY($4::text[])) AND (details->>'nameKey'=$5
        OR ($6<>'' AND details->>'email'=$6) OR ($7<>'' AND details->>'domainKey'=$7))
      ORDER BY updated_at DESC,id LIMIT 200`,
    [row.kind, id, ctx.scope.all, ctx.ids, data.nameKey, data.email || '', data.domainKey || '']);
    ensureScope(ctx, authorize(actor));
    return rows.filter(candidate => f.duplicate(row, candidate)).slice(0, 30).map(candidate => present(candidate, ctx));
  }

  async function merge(actor, id, input) {
    return change(actor, async (client, ctx) => {
      const target = await record(client, ctx, id, true);
      const source = await record(client, ctx, input.sourceId, true);
      f.revision(input, target);
      f.revision(input, source, 'sourceRevision');
      if (target.id === source.id || target.kind !== source.kind || !f.duplicate(target, source)) f.invalid();
      if (source.legacy_id || target.legacy_id || source.converted_from_id || target.converted_from_id ||
        source.pipeline_id || target.pipeline_id ||
        [source.website_user_id, target.website_user_id].some(id => id && !ctx.website(id)) ||
        (source.website_user_id && target.website_user_id && source.website_user_id !== target.website_user_id) ||
        ['company_id','contact_id'].some(key => source[key] && target[key] && source[key] !== target[key])) {
        f.conflict('These records have protected or conflicting links.', 'Ces dossiers ont des liens protégés ou incompatibles.');
      }
      // Keep every moved record within the actor's scope.
      const key = { company: 'company_id', contact: 'contact_id' }[target.kind];
      if (key) {
        const { rows: links } = await client.query(`SELECT * FROM ${records} WHERE ${key}=$1`, [source.id]);
        if (links.some(link => !allowed(ctx, link))) f.missing();
        const companyId = target.company_id || source.company_id;
        if (key === 'contact_id' && companyId) {
          const { rowCount } = await client.query(`SELECT 1 FROM ${records} WHERE contact_id=ANY($1::uuid[]) AND company_id<>$2 LIMIT 1`,
            [[source.id, target.id], companyId]);
          if (rowCount) staleLink();
        }
        await client.query(`UPDATE ${records} SET ${key}=$2,revision=revision+1,updated_at=now() WHERE ${key}=$1`, [source.id, target.id]);
      }
      const { rows: [{ count }] } = await client.query(`SELECT count(*)::int FROM ${attachments} WHERE record_id=ANY($1::uuid[])`, [[source.id, target.id]]);
      if (count > 10) f.conflict('Together these records exceed the attachment limit.', 'Ces dossiers dépassent ensemble la limite de pièces jointes.');
      const chosen = Object.entries(target.details).filter(([, value]) =>
        value !== '' && value !== null && (!Array.isArray(value) || value.length > 0));
      const details = { ...source.details, ...Object.fromEntries(chosen) };
      if (target.details.tags || source.details.tags) {
        details.tags = [...new Set([...(target.details.tags || []), ...(source.details.tags || [])])].slice(0, 20);
      }
      if (target.kind === 'contact') {
        details.doNotContact = Boolean(source.details.doNotContact || target.details.doNotContact);
        if (source.details.consent === 'opted_out' || target.details.consent === 'opted_out') {
          details.consent = 'opted_out';
          details.doNotContact = true;
          const evidence = target.details.consent === 'opted_out' ? target.details : source.details;
          details.consentOn = evidence.consentOn || '';
          details.consentSource = evidence.consentSource || '';
        } else if (source.details.consent !== target.details.consent ||
                   (details.consent === 'opted_in' && source.details.email !== target.details.email)) {
          details.consent = 'unknown';
          details.consentOn = '';
          details.consentSource = '';
        }
      }
      if (source.details.notes && source.details.notes !== target.details.notes) {
        await writeHistory(client, ctx, source.id, 'mergedNote', source.details.notes);
      }
      const combined = f.cleanRecord(target.kind, { name: target.name, details });
      await client.query(`UPDATE ${history} SET record_id=$2 WHERE record_id=$1`, [source.id, target.id]);
      await client.query(`UPDATE ${attachments} SET record_id=$2 WHERE record_id=$1`, [source.id, target.id]);
      await client.query(`UPDATE ${records} SET archived_at=now(),merged_into_id=$2,revision=revision+1,updated_at=now() WHERE id=$1`, [source.id, target.id]);
      const { rows: [saved] } = await client.query(`UPDATE ${records} SET details=$2,website_user_id=coalesce(website_user_id,$3),
        company_id=coalesce(company_id,$4),contact_id=coalesce(contact_id,$5),name=$6,revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *`,
      [target.id, combined.details, source.website_user_id, source.company_id, source.contact_id, combined.name]);
      await writeHistory(client, ctx, source.id, 'merged');
      await writeHistory(client, ctx, target.id, 'mergeReceived');
      return present(saved, ctx);
    });
  }

  async function communication(actor, id, input) {
    return change(actor, async (client, ctx) => {
      const source=await record(client, ctx, id, true);
      if (!['note','call','meeting','email'].includes(input.method)) f.invalid();
      const body = f.text(input.body, 4000);
      if (!body) f.invalid();
      if(input.opportunityId){
        const opportunity=await record(client,ctx,f.uuid(input.opportunityId),true);
        if(input.method!=='call'||opportunity.kind!=='opportunity')f.invalid();
        let related=source.kind==='contact'&&opportunity.contact_id===id||
          source.kind==='company'&&opportunity.company_id===id||opportunity.converted_from_id===id;
        if(!related&&source.kind==='company'&&opportunity.contact_id){
          const contact=await record(client,ctx,opportunity.contact_id,true);
          related=contact.company_id===id;
        }
        if(!related)f.missing();
        await writeHistory(client,ctx,opportunity.id,input.method,body);
      }
      await writeHistory(client, ctx, id, input.method, body);
    });
  }

  async function attach(actor, id, input) {
    return change(actor, async (client, ctx) => {
      await record(client, ctx, id, true);
      const name = f.text(input.name, 140);
      if (!name || /[/\\\u0000-\u001f\u007f]/.test(name)) f.invalid();
      if (typeof input.base64 !== 'string' || input.base64.length > 2796204 || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.base64)) f.invalid();
      const contents = Buffer.from(input.base64, 'base64');
      if (contents.length > 2097152 || contents.toString('base64') !== input.base64) f.invalid();
      const contentType = contents.subarray(0, 5).toString() === '%PDF-' ? 'application/pdf'
        : contents.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'image/png'
          : contents.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg' : null;
      if (!contentType) throw new f.SalesError(400, 'Select a PDF, PNG or JPEG under 2 MB.', 'Choisissez un PDF, PNG ou JPEG de moins de 2 Mo.');
      const { rows: [{ count }] } = await client.query(`SELECT count(*)::int FROM ${attachments} WHERE record_id=$1`, [id]);
      if (count >= 10) f.conflict('This record has ten attachments.', 'Ce dossier contient dix pièces jointes.');
      await client.query(`INSERT INTO ${attachments} (id,record_id,name,content_type,contents) VALUES ($1,$2,$3,$4,$5)`,
        [randomUUID(), id, name, contentType, contents]);
      await writeHistory(client, ctx, id, 'attachmentAdded', name);
    });
  }

  async function download(actor, id, fileId) {
    const ctx = authorize(actor);
    const { rows: [file] } = await pool.query(`SELECT file.name,file.content_type,file.contents FROM ${attachments} AS file
      JOIN ${records} AS parent ON parent.id=file.record_id
      WHERE file.record_id=$1 AND file.id=$2 AND ($3 OR parent.owner_user_id=ANY($4::text[]))`,
    [f.uuid(id), f.uuid(fileId), ctx.scope.all, ctx.ids]);
    if (!file) f.missing();
    await record(pool, authorize(actor), id);
    return file;
  }

  return { list, detail, create, update, archive, convert, legacyConvert, duplicates, merge, communication, attach, download, change };
}

module.exports = { createService, record, present, writeHistory };
