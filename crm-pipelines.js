'use strict';

const f = require('./crm-sales-fields');
const { record, present, writeHistory } = require('./crm-sales');
const { clock } = require('./crm-workflow');
const { applyProgress,paymentRecorded } = require('./crm-pipeline-progress');
const requestBoard=require('./crm-request-board');

const kinds = ['partnership','product','event'];
const outcomes = ['open','won','lost'];
const size = 36;

function pipelineId(value) {
  if (!kinds.includes(value)) f.invalid();
  return value;
}

function revision(value, current) {
  if (f.number(value, 2147483647) !== current) {
    f.conflict('This item changed. Reload it and try again.', 'Cet élément a changé. Rechargez-le et réessayez.');
  }
}

function stageSettings(input) {
  if (!Array.isArray(input) || input.length < 3 || input.length > 24) f.invalid();
  const stages = input.map((item, index) => {
    f.object(item);
    const id = f.text(item.id, 32);
    const en = f.text(item.en, 100);
    const fr = f.text(item.fr, 100);
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(id) || !en || !fr || !outcomes.includes(item.outcome)) f.invalid();
    return { id, en, fr, outcome:item.outcome, index };
  });
  if (new Set(stages.map(item=>item.id)).size !== stages.length ||
      outcomes.some(outcome=>!stages.some(item=>item.outcome===outcome))) f.invalid();
  return stages;
}

function settings(client, id) {
  return client.query(`SELECT p.id,p.name_en AS en,p.name_fr AS fr,p.revision,
    json_agg(json_build_object('id',s.id,'en',s.name_en,'fr',s.name_fr,'outcome',s.outcome) ORDER BY s.position) AS stages
    FROM arty_crm.sales_pipeline p JOIN arty_crm.sales_stage s ON s.pipeline_id=p.id
    WHERE ($1::text IS NULL OR p.id=$1) GROUP BY p.id ORDER BY p.id`,[id||null]);
}

function createPipelines(pool, authorize, change, readDb) {
  async function list(req) {
    const before = authorize(req);
    const { rows } = await settings(pool);
    const after = authorize(req);
    if (before.accessKey !== after.accessKey) f.missing();
    return { pipelines: rows.sort((a,b)=>kinds.indexOf(a.id)-kinds.indexOf(b.id)), canConfigure: after.scope.all };
  }

  async function update(req, id, body) {
    pipelineId(id);
    return change(req, async (client, ctx) => {
      if (!ctx.scope.all) throw new f.SalesError(403, 'Administrator required.', 'Un administrateur est requis.');
      const { rows:[old] } = await settings(client, id);
      revision(body.revision, old.revision);
      const en = f.text(body.en,100), fr = f.text(body.fr,100), stages = stageSettings(body.stages);
      if (!en || !fr) f.invalid();
      const unsafe = old.stages.filter(before => !stages.some(after=>after.id===before.id&&after.outcome===before.outcome));
      if (unsafe.length) {
        const { rowCount } = await client.query('SELECT 1 FROM arty_crm.sales_record WHERE pipeline_id=$1 AND stage_id=ANY($2::text[]) LIMIT 1',
          [id,unsafe.map(row=>row.id)]);
        if (rowCount) f.conflict('Move every record out of a stage before removing it or changing its outcome.', 'Déplacez tous les dossiers avant de retirer une étape ou de modifier son résultat.');
      }
      await client.query('DELETE FROM arty_crm.sales_stage WHERE pipeline_id=$1 AND NOT (id=ANY($2::text[]))', [id,stages.map(s=>s.id)]);
      for (const stage of stages) {
        await client.query(`INSERT INTO arty_crm.sales_stage (pipeline_id,id,name_en,name_fr,position,outcome) VALUES ($1,$2,$3,$4,$5,$6)
          ON CONFLICT (pipeline_id,id) DO UPDATE SET name_en=EXCLUDED.name_en,name_fr=EXCLUDED.name_fr,position=EXCLUDED.position,outcome=EXCLUDED.outcome`,
        [id,stage.id,stage.en,stage.fr,stage.index,stage.outcome]);
      }
      await client.query('UPDATE arty_crm.sales_pipeline SET name_en=$2,name_fr=$3,revision=revision+1 WHERE id=$1',[id,en,fr]);
      return (await settings(client,id)).rows[0];
    });
  }

  async function board(req,id,query) {
    pipelineId(id);
    const ctx = authorize(req);
    const term = f.text(query.q || '',100).toLowerCase();
    const page = f.number(Number(query.page || 1),100000);
    if (!page) f.invalid();
    const owner=f.text(query.owner||'',240);
    const ownerId=owner?[...ctx.people.values()].find(person=>person.email===owner)?.id||'!':'';
    const sorts={recent:'r.updated_at DESC',value:"NULLIF(r.details->>'amountCents','')::bigint DESC NULLS LAST",
      action:"NULLIF(r.details->>'followUpOn','') ASC NULLS LAST",name:'lower(r.name) ASC'};
    const sort=query.sort||'recent';
    if(!Object.hasOwn(sorts,sort))f.invalid();
    const today = clock().slice(0,10);
    const managed=query.requests==='1';
    const mainRequests=id==='event'&&managed;
    // Website and manual legacy records use the customer category. Older
    // automatically converted leads can use the product quote engine without
    // becoming wholesale leads. Explicit business pipeline assignments stay.
    const categorySql="CASE WHEN r.legacy_kind IN ('event','manual') THEN 'event' "+
      "WHEN r.details->>'crmLeadCategory' IN ('event','product','partnership') THEN r.details->>'crmLeadCategory' "+
      "WHEN r.converted_from_id IS NOT NULL AND r.pipeline_id='product' AND NOT EXISTS "+
      "(SELECT 1 FROM arty_crm.sales_history h WHERE h.record_id=r.id AND h.action='pipelineStage') THEN 'event' "+
      "ELSE coalesce(r.pipeline_id,'event') END";
    const result = await pool.query(`SELECT r.*,(${categorySql}) AS lead_category,a.status AS agreement_status,a.renew_on::text AS renew_on,
      q.id AS quote_id,q.status AS quote_status,q.expires_on
      FROM arty_crm.sales_record r
      LEFT JOIN LATERAL (SELECT status,renew_on FROM arty_crm.sales_agreement WHERE opportunity_id=r.id ORDER BY revision DESC LIMIT 1) a ON true
      LEFT JOIN LATERAL (SELECT q.id,q.status,v.snapshot->>'expiresOn' AS expires_on FROM arty_crm.sales_quote q
        JOIN arty_crm.sales_quote_version v ON v.quote_id=q.id AND v.revision=q.revision WHERE q.opportunity_id=r.id
        ORDER BY q.created_at DESC,q.id LIMIT 1) q ON true
      WHERE ((NOT $8::boolean AND r.pipeline_id=$1) OR ($8::boolean AND r.kind IN ('lead','opportunity') AND (${categorySql})=$1))
        AND r.archived_at IS NULL AND ($2 OR r.owner_user_id=ANY($3::text[]))
        AND ($4='' OR strpos(lower(concat_ws(' ',r.name,r.details->>'nameKey',r.details->'crmLeadProfile'->>'name',r.details->'crmLeadProfile'->>'company')),$4)>0
          OR EXISTS(SELECT 1 FROM arty_crm.sales_record c WHERE c.id=r.contact_id AND c.archived_at IS NULL
            AND ($2 OR c.owner_user_id=ANY($3::text[])) AND strpos(lower(concat_ws(' ',c.name,c.details->>'email')),$4)>0))
        AND (NOT $5 OR (a.status='signed' AND a.renew_on <= $6::date+30))
        AND ($7='' OR r.owner_user_id=$7)
      ORDER BY ${sorts[sort]},r.id LIMIT 2001`,
    [id,ctx.scope.all,ctx.ids,mainRequests?'':term,query.renewals==='1',today,mainRequests?'':ownerId,managed]);
    if(result.rows.length>2000)throw new f.SalesError(422,'Narrow the board by searching or choosing an owner.','Filtrez le tableau par nom ou par responsable.');
    const db=readDb();
    const display=await applyProgress(pool,ctx,result.rows,db);
    const prospectFacts=new Map();
    if(mainRequests&&display.length){
      const ids=display.map(row=>row.id);
      const {rows:facts}=await pool.query(`SELECT r.id,
        (SELECT max(h.happened_at) FROM arty_crm.sales_history h WHERE h.record_id=r.id AND h.action IN ('call','email','meeting','phoneSmsSent','phoneCallCompleted','workspaceMailSent')) AS contact_at,
        (SELECT max(h.happened_at) FROM arty_crm.sales_history h WHERE h.record_id=r.id AND h.action IN ('workspaceReply','phoneSmsReply')) AS reply_at,
        (SELECT min(t.due_on)::text FROM arty_crm.sales_task t WHERE t.record_id=r.id AND t.completed_at IS NULL AND ($2 OR t.assignee_user_id=ANY($3::text[]))) AS followup_on
        FROM arty_crm.sales_record r WHERE r.id=ANY($1::uuid[])`,[ids,ctx.scope.all,ctx.ids]);
      for(const x of facts)prospectFacts.set(x.id,{lastContact:x.contact_at,lastReply:x.reply_at,followUp:x.followup_on});
    }
    if (authorize(req).accessKey !== ctx.accessKey) f.missing();
    const totals={};
    for(const row of display){
      const group=totals[row.stage_id]||={count:0,valueCents:0};
      group.count++;
      group.valueCents+=Number(row.details.amountCents)||0;
    }
    const eventById=new Map((db.eventRequests||[]).map(item=>[String(item.id),item]));
    const orderByQuote=new Map((db.orders||[]).filter(item=>item.crmQuoteId&&item.id==='ARTY-Q-'+item.crmQuoteId).map(item=>[item.crmQuoteId,item]));
    const output=(mainRequests?display:display.slice(size*(page-1),size*page)).map(row=>{
      const source=row.legacy_id&&ctx.legacy(row.legacy_kind,row.legacy_id);
      const event=source?.display.kind==='event'&&eventById.get(String(source.display.id));
      const order=orderByQuote.get(row.quote_id);
      if(managed&&row.legacy_id&&!source)return null;
      return { ...present(row,ctx),...(managed&&{prospecting:prospectFacts.get(row.id),category:row.lead_category,eventId:event?String(event.id):'',manualId:source?.display.kind==='manual'?String(source.display.id):'',sourceLeadId:row.converted_from_id||'',ownerId:row.owner_user_id||'',customerName:row.details.crmLeadProfile?.name||''}),renewOn:row.renew_on||'',agreementStatus:row.agreement_status||'',
        quoteStatus:event?.quoteStage||(row.quote_status==='issued'&&row.expires_on<today?'expired':row.quote_status)||'',
        paymentStatus:event?.quotePaymentStatus||order?.paymentStatus||'' };
    }).filter(Boolean);
    if(mainRequests){
      if(authorize(req).accessKey!==ctx.accessKey)f.missing();
      const merged=requestBoard.unified(db,output,{term,ownerId,sort,today,activityFilter:f.text(query.activity||'',32),stageFilter:f.text(query.stage||'',32),visibility:query.visibility==='archived'?'archived':'active',period:f.date(query.period||''),
        canRead:event=>ctx.scope.owns(event.crm||{}),
        ownerOf:meta=>ctx.people.get(String(meta.ownerUserId||''))||[...ctx.people.values()].find(p=>p.email===meta.owner)||null});
      return {records:merged.records.slice(size*(page-1),size*page),stageTotals:merged.stageTotals,stats:merged.stats,stages:merged.stages,more:merged.records.length>size*page,today};
    }
    return {records:output,stageTotals:totals,more:display.length>size*page,today};
  }

  async function move(req,id,body) {
    return change(req, async (client,ctx) => {
      const row = await record(client,ctx,id,true);
      if (row.kind!=='opportunity') f.invalid();
      f.revision(body,row);
      const pipeline = pipelineId(body.pipeline);
      const stage = f.text(body.stage,32);
      const { rows:[target] } = await client.query('SELECT * FROM arty_crm.sales_stage WHERE pipeline_id=$1 AND id=$2',[pipeline,stage]);
      if (!target) f.invalid();
      if (row.pipeline_id && row.pipeline_id!==pipeline) {
        const { rows:[used] } = await client.query(`SELECT EXISTS(SELECT 1 FROM arty_crm.sales_quote WHERE opportunity_id=$1)
          OR EXISTS(SELECT 1 FROM arty_crm.sales_agreement WHERE opportunity_id=$1) AS value`,[id]);
        if (used.value) f.conflict('An opportunity with quotes or agreements keeps its pipeline.', 'Une opportunité avec des devis ou des ententes conserve son pipeline.');
      }
      if (pipeline==='partnership' && stage==='signed') {
        const { rows:[agreement] } = await client.query('SELECT status FROM arty_crm.sales_agreement WHERE opportunity_id=$1 ORDER BY revision DESC LIMIT 1',[id]);
        if (agreement?.status!=='signed') f.conflict('Record a signed agreement first.', 'Enregistrez d’abord une entente signée.');
      }
      if (target.outcome==='won'&&['product','event'].includes(pipeline)) {
        const website=readDb(),includeTest=process.env.ARTY_CRM_SYNTHETIC_REVIEW==='1';
        const source=row.legacy_id&&ctx.legacy(row.legacy_kind,row.legacy_id);
        const event=source?.display.kind==='event'&&(website.eventRequests||[]).find(item=>String(item.id)===String(source.display.id));
        const {rows:issued}=pipeline==='product'?await client.query(`SELECT id FROM arty_crm.sales_quote
          WHERE opportunity_id=$1 AND status IN ('issued','accepted')`,[id]):{rows:[]};
        if ((event?.quoteRevision&&!paymentRecorded({...event,paymentCapturedAt:event.quotePaidAt,paymentStatus:event.quotePaymentStatus},includeTest))||
          (issued.length&&!(website.orders||[]).some(order=>order.id==='ARTY-Q-'+order.crmQuoteId&&issued.some(quote=>quote.id===order.crmQuoteId)&&paymentRecorded(order,includeTest)))) {
          f.conflict('Wait for the verified quote payment before marking this deal won.','Attendez la confirmation du paiement du devis avant de clôturer cette affaire comme gagnée.');
        }
      }
      const reason = f.text(body.reason || '',180);
      if (target.outcome !== 'open' && !reason) f.invalid();
      if (Object.hasOwn(body,'automatic') && typeof body.automatic !== 'boolean') f.invalid();
      const automatic = body.automatic ?? row.pipeline_auto;
      const previous = row.details.stage || 'new';
      const status = target.outcome === 'open' ? ['won','lost'].includes(previous) ? 'new' : previous : target.outcome;
      const detail = { ...row.details, stage:status, reason };
      if(!row.legacy_id&&row.pipeline_id&&row.pipeline_id!==pipeline)detail.crmLeadCategory=pipeline;
      const { rows:[saved] } = await client.query(`UPDATE arty_crm.sales_record SET pipeline_id=$2,stage_id=$3,details=$4,revision=revision+1,
        pipeline_auto=$5,updated_at=now() WHERE id=$1 RETURNING *`,[id,pipeline,stage,detail,automatic]);
      await writeHistory(client,ctx,id,'pipelineStage',pipeline+'/'+stage);
      return present(saved,ctx);
    });
  }

  async function agreement(req,id) {
    const ctx = authorize(req);
    const row = await record(pool,ctx,id);
    if (row.pipeline_id!=='partnership') f.missing();
    const { rows } = await pool.query(`SELECT revision,title,status,signed_on::text,effective_on::text,ends_on::text,
      renew_on::text,attachment_id,notes,created_at FROM arty_crm.sales_agreement WHERE opportunity_id=$1 ORDER BY revision DESC LIMIT 30`,[id]);
    await record(pool,authorize(req),id);
    return { revisions:rows };
  }

  async function saveAgreement(req,id,body) {
    return change(req,async(client,ctx)=>{
      const row = await record(client,ctx,id,true);
      if (row.pipeline_id!=='partnership') f.missing();
      const { rows:[last] } = await client.query('SELECT revision FROM arty_crm.sales_agreement WHERE opportunity_id=$1 ORDER BY revision DESC LIMIT 1',[id]);
      revision(body.revision,last?.revision||0);
      const title=f.text(body.title,180), notes=f.text(body.notes||'',4000);
      const status=f.text(body.status,20), attachment=body.attachmentId ? f.uuid(body.attachmentId) : null;
      const dates=['signedOn','effectiveOn','endsOn','renewOn'].map(key=>f.date(f.text(body[key]||'',10))||null);
      const [signed,effective,ends] = dates;
      if (!title || !['draft','signed','ended'].includes(status) || (effective && ends && ends < effective) ||
          (status==='signed'&&(!signed||!attachment||signed>clock().slice(0,10)))) f.invalid();
      if (attachment) {
        const { rowCount } = await client.query('SELECT 1 FROM arty_crm.sales_attachment WHERE record_id=$1 AND id=$2',[id,attachment]);
        if (!rowCount) f.missing();
      }
      const next=(last?.revision||0)+1;
      await client.query(`INSERT INTO arty_crm.sales_agreement (opportunity_id,revision,title,status,signed_on,effective_on,ends_on,renew_on,attachment_id,notes,actor_user_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[id,next,title,status,...dates,attachment,notes,ctx.actorId]);
      await writeHistory(client,ctx,id,'agreement',status);
      return { revision:next };
    });
  }

  return { list,update,board,move,agreement,saveAgreement };
}

module.exports = { createPipelines, pipelineId, revision };
