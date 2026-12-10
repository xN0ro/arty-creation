'use strict';

const { transaction }=require('./db/postgres');
const { writeHistory }=require('./crm-sales');
const f=require('./crm-sales-fields');
const c=require('./crm-workspace-content');
const google=require('./google-workspace');
const watches='arty_crm.workspace_watch', threads='arty_crm.workspace_thread', messages='arty_crm.workspace_message';

const status=row=>row?{ active:row.active,state:row.sync_state,lastSyncedAt:row.last_synced_at,nextSyncAt:row.next_sync_at }:
  { active:false,state:'paused',lastSyncedAt:null };

function sync(pool,connections) {
  function matches(row,context) {
    return row&&row.contact_id===context.contact.id&&row.contact_email===context.email;
  }

  async function active(row,person) {
    const context=await c.salesContact(pool,person,row.opportunity_id,true);
    const {rows:[current]}=await pool.query(`SELECT * FROM ${watches} WHERE user_id=$1 AND opportunity_id=$2 AND active`,[row.user_id,row.opportunity_id]);
    if(!matches(current,context)||!matches(row,context)||current.lease_token!==row.lease_token)f.missing();
    return context;
  }

  async function detail(person,context) {
    const {rows:[row]}=await pool.query(`SELECT * FROM ${watches} WHERE user_id=$1 AND opportunity_id=$2`,[person.id,context.opportunity.id]);
    if(!matches(row,context))return { watch:status(null),threads:[] };
    const link=await connections.status(person.id);
    if(!row.active||!link.syncAllowed||!link.features.includes('sync')||link.status!=='connected'){
      return { watch:status(row),threads:[] };
    }
    const {rows}=await pool.query(`SELECT provider_id AS id,subject,unread,updated_at AS "updatedAt" FROM ${threads}
      WHERE user_id=$1 AND opportunity_id=$2 ORDER BY updated_at DESC,provider_id LIMIT 60`,[person.id,context.opportunity.id]);
    return {watch:status(row),threads:rows};
  }

  async function setWatch(person,id,input) {
    if(typeof input.active!=='boolean')f.invalid();
    if(input.active)await connections.linked(person.id,'sync');
    return transaction(pool,async client=>{
      const context=await c.salesContact(client,connections.checkMember(person.id),id,true);
      if(input.active){
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1),4513)',[person.id+':'+context.contact.id]);
        const {rows:[competing]}=await client.query(`SELECT w.opportunity_id,r.kind FROM ${watches} w JOIN arty_crm.sales_record r ON r.id=w.opportunity_id
          WHERE w.user_id=$1 AND w.contact_id=$2 AND w.active AND w.opportunity_id<>$3 AND r.archived_at IS NULL AND ($4 OR r.kind='contact') LIMIT 1`,
        [person.id,context.contact.id,id,Boolean(context.direct)]);
        if(competing)f.conflict('This contact is already tracked from another record. Pause that connection first.',
          'Ce contact est déjà suivi dans un autre dossier. Suspendez ce suivi d’abord.');
      }
      const {rows:[old]}=await client.query(`SELECT * FROM ${watches} WHERE user_id=$1 AND opportunity_id=$2 FOR UPDATE`,[person.id,id]);
      if(old&&!matches(old,context)) {
        await client.query(`DELETE FROM ${messages} m USING ${threads} t WHERE m.user_id=t.user_id AND m.thread_id=t.provider_id
          AND t.user_id=$1 AND t.opportunity_id=$2`,[person.id,id]);
        await client.query(`DELETE FROM ${threads} WHERE user_id=$1 AND opportunity_id=$2`,[person.id,id]);
      }
      const {rows:[saved]}=await client.query(`INSERT INTO ${watches} (user_id,opportunity_id,contact_id,contact_email,active,sync_state)
        VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT(user_id,opportunity_id) DO UPDATE SET contact_id=excluded.contact_id,contact_email=excluded.contact_email,
          active=excluded.active,sync_state=excluded.sync_state,next_sync_at=now(),lease_until=NULL,lease_token=NULL RETURNING *`,
      [person.id,id,context.contact.id,context.email,input.active,input.active?'pending':'paused']);
      if(input.active){
        const people=[person.id,...person.scope.people.map(p=>p.id)];
        await client.query(`UPDATE ${threads} t SET opportunity_id=$2 FROM ${watches} w
          JOIN arty_crm.sales_record r ON r.id=w.opportunity_id
          WHERE t.user_id=w.user_id AND t.opportunity_id=w.opportunity_id AND w.user_id=$1 AND w.opportunity_id<>$2
          AND w.contact_id=$3 AND w.contact_email=$4 AND NOT w.active
          AND (r.kind='contact' OR $5) AND ($6 OR r.owner_user_id=ANY($7::text[]))`,
        [person.id,id,context.contact.id,context.email,Boolean(context.direct),person.scope.all,people]);
      }
      return status(saved);
    });
  }

  async function runSoon(person,id) {
    await connections.linked(person.id,'sync');
    const context=await c.salesContact(pool,person,id,true);
    const {rows:[row]}=await pool.query(`UPDATE ${watches} SET next_sync_at=now() WHERE user_id=$1 AND opportunity_id=$2
      AND active AND contact_email=$3 AND contact_id=$4 RETURNING *`,[person.id,id,context.email,context.contact.id]);
    if(!row)f.missing();
    return status(row);
  }

  async function conversation(person,id,providerId,mark=false) {
    if(!c.providerId.test(providerId))f.invalid();
    await connections.linked(person.id,'sync');
    const context=await c.salesContact(pool,person,id,true);
    const filter=`FROM ${threads} t JOIN ${watches} w ON t.user_id=w.user_id AND t.opportunity_id=w.opportunity_id
      WHERE t.user_id=$1 AND t.opportunity_id=$2 AND t.provider_id=$3 AND w.active AND w.contact_email=$4 AND w.contact_id=$5`;
    const {rows:[head]}=await pool.query('SELECT t.subject,t.unread '+filter,[person.id,id,providerId,context.email,context.contact.id]);
    if(!head)f.missing();
    const {rows}=await pool.query(`SELECT provider_id AS id,direction,provider_date AS date,headers,snippet,attachments FROM ${messages}
      WHERE user_id=$1 AND thread_id=$2 ORDER BY provider_date DESC,provider_id LIMIT 80`,[person.id,providerId]);
    if(mark&&rows.length) await pool.query(`UPDATE ${threads} t SET unread=false WHERE t.user_id=$1 AND t.provider_id=$2
      AND NOT EXISTS (SELECT 1 FROM ${messages} m WHERE m.user_id=t.user_id AND m.thread_id=t.provider_id AND m.provider_date>$3)`,
    [person.id,providerId,rows[0].date]);
    return { ...head,unread:mark?false:head.unread,messages:rows.reverse() };
  }

  async function archive(person,id,providerId,archived){
    if(typeof archived!=='boolean')f.invalid();
    await conversation(person,id,providerId);
    await pool.query(`INSERT INTO arty_crm.workspace_thread_state (user_id,provider_id,archived) VALUES ($1,$2,$3)
      ON CONFLICT (user_id,provider_id) DO UPDATE SET archived=excluded.archived`,[person.id,providerId,archived]);
    return {archived};
  }

  async function ambiguous(person,email) {
    const users=[person.id,...person.scope.people.map(p=>p.id)];
    const {rows:[{count}]}=await pool.query(`SELECT count(*)::int AS count FROM arty_crm.sales_record o
      JOIN arty_crm.sales_record p ON p.id=o.contact_id
      WHERE o.kind='opportunity' AND o.archived_at IS NULL AND p.kind='contact' AND p.archived_at IS NULL
        AND p.details->>'email'=$1 AND ($2 OR (o.owner_user_id=ANY($3::text[]) AND p.owner_user_id=ANY($3::text[])))`,
    [email,person.scope.all,users]);
    return count!==1;
  }

  function chooseMessages(item,owner,contact) {
    return (item.messages||[]).map(c.metadata).filter(Boolean).filter(meta=>{
      const h=meta.headers;
      const recipients=[...h.to,...h.cc];
      return !meta.labels.some(label=>['SPAM','TRASH','DRAFT'].includes(label))&&
        ((h.from.includes(owner)&&recipients.includes(contact))||(h.from.includes(contact)&&recipients.includes(owner)));
    }).sort((a,b)=>+b.date-+a.date).slice(0,30);
  }

  async function refreshThread(watch,person,id) {
    const options={guard:user=>active(watch,user)};
    const params=new URLSearchParams([['format','metadata'],...['From','To','Cc','Subject','Message-ID','References'].map(value=>['metadataHeaders',value])]);
    let result;
    try { result=await connections.request(person.id,'sync','/threads/'+id+'?'+params,options); }
    catch(error){ if(error.statusCode===404)return;throw error; }
    if(result.id!==id)return;
    const selected=chooseMessages(result,person.email,watch.contact_email);
    if(!selected.length)return;
    const {rows:seen}=await pool.query(`SELECT provider_id FROM ${messages} WHERE user_id=$1 AND provider_id=ANY($2::text[])`,
      [person.id,selected.map(msg=>msg.id)]);
    const prior=new Set(seen.map(row=>row.provider_id));
    const fresh=[];
    for(const meta of selected.filter(item=>!prior.has(item.id)).slice(0,5)){
      const item=await connections.request(person.id,'sync','/messages/'+meta.id+'?format=full',options);
      if(item.id!==meta.id||item.threadId!==id)continue;
      fresh.push({...meta,...c.preview(item),direction:meta.headers.from.includes(watch.contact_email)?'incoming':'outgoing'});
    }
    await active(watch,connections.checkMember(person.id));
    await transaction(pool,async client=>{
      const {rows:[locked]}=await client.query(`SELECT * FROM ${watches} WHERE user_id=$1 AND opportunity_id=$2 AND active FOR UPDATE`,
        [person.id,watch.opportunity_id]);
      if(!locked||locked.contact_email!==watch.contact_email||locked.lease_token!==watch.lease_token)return;
      const {rowCount}=await client.query(`INSERT INTO ${threads} (user_id,provider_id,opportunity_id,subject,updated_at,last_synced_at)
        VALUES ($1,$2,$3,$4,$5,now()) ON CONFLICT(user_id,provider_id) DO UPDATE
        SET subject=excluded.subject,updated_at=greatest(${threads}.updated_at,excluded.updated_at),last_synced_at=now()
        WHERE ${threads}.opportunity_id=excluded.opportunity_id`,[person.id,id,watch.opportunity_id,selected[0].headers.subject,selected[0].date]);
      if(!rowCount)return;
      let reply=false;
      for(const msg of fresh){
        const {rowCount:added}=await client.query(`INSERT INTO ${messages} (user_id,provider_id,thread_id,direction,provider_date,headers,snippet,attachments)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(user_id,provider_id) DO NOTHING`,
        [person.id,msg.id,id,msg.direction,msg.date,msg.headers,msg.snippet,JSON.stringify(msg.attachments)]);
        if(added&&msg.direction==='incoming')reply=true;
      }
      if(reply){
        await client.query(`UPDATE ${threads} SET unread=true WHERE user_id=$1 AND provider_id=$2`,[person.id,id]);
        await writeHistory(client,{actorId:person.id},watch.opportunity_id,'workspaceReply');
      }
    });
  }

  async function process() {
    if(!google.config()?.syncAllowed)return;
    const {rows:[watch]}=await pool.query(`WITH candidate AS (SELECT w.user_id,w.opportunity_id FROM ${watches} w
      JOIN arty_crm.workspace_connection c ON c.user_id=w.user_id
      WHERE w.active AND w.next_sync_at<=now() AND (w.lease_until IS NULL OR w.lease_until<now()) AND c.status='connected' AND 'sync'=ANY(c.features)
      ORDER BY w.next_sync_at FOR UPDATE OF w SKIP LOCKED LIMIT 1)
      UPDATE ${watches} w SET lease_until=now()+interval '8 minutes',lease_token=gen_random_uuid() FROM candidate
      WHERE w.user_id=candidate.user_id AND w.opportunity_id=candidate.opportunity_id RETURNING w.*`);
    if(!watch)return;
    let state='healthy';
    try {
      const person=connections.checkMember(watch.user_id);
      const context=await active(watch,person);
      const {rows}=await pool.query(`SELECT provider_id FROM ${threads} WHERE user_id=$1 AND opportunity_id=$2
        ORDER BY last_synced_at ASC NULLS FIRST LIMIT 4`,[person.id,watch.opportunity_id]);
      const ids=new Set(rows.map(row=>row.provider_id));
      if(!context.direct&&await ambiguous(person,watch.contact_email)) state='ambiguous';
      else {
        const query='newer_than:14d {from:'+watch.contact_email+' to:'+watch.contact_email+'}';
        const found=await connections.request(person.id,'sync','/threads?'+new URLSearchParams({q:query,maxResults:'6',includeSpamTrash:'false'}),
          {guard:user=>active(watch,user)});
        for(const item of (found.threads||[]).slice(0,6))if(c.providerId.test(item.id||''))ids.add(item.id);
      }
      for(const id of ids)await refreshThread(watch,person,id);
    } catch(error) { state=error instanceof f.SalesError&&error.status===404?'paused':'attention'; }
    await pool.query(`UPDATE ${watches} SET sync_state=$4,last_synced_at=CASE WHEN $4 IN ('healthy','ambiguous') THEN now() ELSE last_synced_at END,
      active=CASE WHEN $4='paused' THEN false ELSE active END,lease_until=NULL,lease_token=NULL,next_sync_at=now()+interval '10 minutes'
      WHERE user_id=$1 AND opportunity_id=$2 AND lease_token=$3`,[watch.user_id,watch.opportunity_id,watch.lease_token,state]);
  }
  return {detail,setWatch,runSoon,conversation,archive,process};
}

module.exports={sync};
