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

  const people=person=>[person.id,...person.scope.people.map(p=>p.id)];
  // Create one automatic watch per accessible customer. Keep the original
  // association of existing opportunity threads, rather than moving history.
  async function ensureContact(person,id,soon=false){
    return transaction(pool,async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1),4421)',[person.id]);
      const current=(await connections.linked(person.id,'sync',client)).person;
      const context=await c.directContact(client,current,id);
      if(context.email===current.email)f.conflict('A contact cannot use your own mailbox.','Un contact ne peut pas utiliser votre propre boîte.');
      const {rows:[duplicate]}=await client.query("SELECT id FROM arty_crm.sales_record WHERE kind='contact' AND archived_at IS NULL AND details->>'email'=$1 AND id<>$2 LIMIT 1",[context.email,id]);
      if(duplicate)f.conflict('Duplicate customer email. Review the contact records.','Courriel client en double. Vérifiez les dossiers.');
      const {rows:[old]}=await client.query('SELECT * FROM '+watches+' WHERE user_id=$1 AND opportunity_id=$2 FOR UPDATE',[current.id,id]);
      if(old&&!matches(old,context)){
        await client.query('DELETE FROM '+messages+' m USING '+threads+' t WHERE m.user_id=t.user_id AND m.thread_id=t.provider_id AND t.user_id=$1 AND t.opportunity_id=$2',[current.id,id]);
        await client.query('DELETE FROM '+threads+' WHERE user_id=$1 AND opportunity_id=$2',[current.id,id]);
      }
      const {rows:[row]}=await client.query("INSERT INTO "+watches+" (user_id,opportunity_id,contact_id,contact_email,active,sync_state) VALUES ($1,$2,$2,$3,true,'pending') ON CONFLICT(user_id,opportunity_id) DO UPDATE SET contact_id=excluded.contact_id,contact_email=excluded.contact_email,active=true,sync_state='pending',next_sync_at=now(),lease_until=NULL,lease_token=NULL WHERE NOT "+watches+".active OR "+watches+".contact_email<>excluded.contact_email RETURNING *",[current.id,id,context.email]);
      await client.query("UPDATE "+watches+" w SET active=true,sync_state='healthy',lease_until=NULL,lease_token=NULL FROM arty_crm.sales_record r WHERE w.user_id=$1 AND w.contact_id=$2 AND w.contact_email=$3 AND w.opportunity_id=r.id AND r.kind='opportunity' AND r.contact_id=$2 AND r.archived_at IS NULL AND NOT w.active AND ($4 OR r.owner_user_id=ANY($5::text[])) AND EXISTS(SELECT 1 FROM "+threads+" t WHERE t.user_id=w.user_id AND t.opportunity_id=w.opportunity_id)",[current.id,id,context.email,current.scope.all,people(current)]);
      if(soon){
        const {rows:[next]}=await client.query('UPDATE '+watches+' SET next_sync_at=now() WHERE user_id=$1 AND opportunity_id=$2 RETURNING *',[current.id,id]);
        return status(next);
      }
      return status(row||old);
    });
  }

  async function provision(){
    const {rows:accounts}=await pool.query("SELECT user_id FROM arty_crm.workspace_connection WHERE status='connected' AND 'sync'=ANY(features) ORDER BY user_id");
    for(const account of accounts){
      let person;
      try{person=(await connections.linked(account.user_id,'sync')).person;}catch{continue;}
      // Bounded discovery; no access to unrelated mail or unassigned records.
      const {rows}=await pool.query("SELECT c.id,c.details->>'email' AS email FROM arty_crm.sales_record c LEFT JOIN "+watches+" w ON w.user_id=$1 AND w.opportunity_id=c.id WHERE c.kind='contact' AND c.archived_at IS NULL AND ($2 OR c.owner_user_id=ANY($3::text[])) AND c.details->>'email'<>$4 AND coalesce(c.details->>'email','')<>'' AND NOT EXISTS(SELECT 1 FROM arty_crm.sales_record dup WHERE dup.kind='contact' AND dup.archived_at IS NULL AND dup.details->>'email'=c.details->>'email' AND dup.id<>c.id) AND (w.user_id IS NULL OR NOT w.active OR w.contact_email<>c.details->>'email') ORDER BY c.updated_at DESC,c.id LIMIT 16",[person.id,person.scope.all,people(person),person.email]);
      for(const row of rows){
        try{c.mailbox(row.email);await ensureContact(person,row.id);}catch(error){if(!(error instanceof f.SalesError))throw error;}
      }
    }
  }

  async function detail(person,context){
    const link=await connections.status(person.id);
    if(link.status!=='connected'||!link.syncAllowed||!link.features.includes('sync'))return {watch:status(null),threads:[]};
    const {rows:[row]}=await pool.query('SELECT * FROM '+watches+' WHERE user_id=$1 AND opportunity_id=$2',[person.id,context.contact.id]);
    const {rows}=await pool.query('SELECT t.provider_id AS id,t.subject,t.unread,t.updated_at AS "updatedAt" FROM '+threads+' t JOIN '+watches+' w ON w.user_id=t.user_id AND w.opportunity_id=t.opportunity_id JOIN arty_crm.sales_record r ON r.id=w.opportunity_id WHERE t.user_id=$1 AND w.contact_id=$2 AND w.contact_email=$3 AND w.active AND r.archived_at IS NULL AND (r.id=$2 OR r.contact_id=$2) AND ($4 OR r.owner_user_id=ANY($5::text[])) ORDER BY t.updated_at DESC,t.provider_id LIMIT 60',[person.id,context.contact.id,context.email,person.scope.all,people(person)]);
    return {watch:matches(row,context)&&row.active?status(row):{active:true,state:'pending',lastSyncedAt:null},threads:rows};
  }

  async function setWatch(person,id,input){
    if(typeof input.active!=='boolean')f.invalid();
    if(!input.active)f.conflict('Manage Gmail synchronization in Google Workspace settings.','Gérez la synchronisation dans les paramètres Google Workspace.');
    return runSoon(person,id);
  }

  async function runSoon(person,id){
    await connections.linked(person.id,'sync');
    const context=await c.salesContact(pool,person,id,true);
    return ensureContact(person,context.contact.id,true);
  }

  async function conversation(person,id,providerId,mark=false) {
    if(!c.providerId.test(providerId))f.invalid();
    await connections.linked(person.id,'sync');
    const context=await c.salesContact(pool,person,id,true);
    const filter=`FROM ${threads} t JOIN ${watches} w ON t.user_id=w.user_id AND t.opportunity_id=w.opportunity_id
      JOIN arty_crm.sales_record r ON r.id=w.opportunity_id
      WHERE t.user_id=$1 AND t.provider_id=$2 AND w.active AND w.contact_email=$3 AND w.contact_id=$4
      AND r.archived_at IS NULL AND (r.id=$4 OR r.contact_id=$4) AND ($5 OR r.owner_user_id=ANY($6::text[]))`;
    const {rows:[head]}=await pool.query('SELECT t.subject,t.unread '+filter,[person.id,providerId,context.email,context.contact.id,person.scope.all,people(person)]);
    if(!head)f.missing();
    const {rows}=await pool.query(`SELECT provider_id AS id,direction,provider_date AS date,headers,snippet,attachments FROM ${messages}
      WHERE user_id=$1 AND thread_id=$2 ORDER BY provider_date DESC,provider_id LIMIT 80`,[person.id,providerId]);
    if(mark&&rows.length) await pool.query(`UPDATE ${threads} t SET unread=false WHERE t.user_id=$1 AND t.provider_id=$2
      AND NOT EXISTS (SELECT 1 FROM ${messages} m WHERE m.user_id=t.user_id AND m.thread_id=t.provider_id AND m.provider_date>$3)`,
    [person.id,providerId,rows[0].date]);
    return { ...head,unread:mark?false:head.unread,messages:rows.reverse().map(row=>({...row,...c.splitQuoted(row.snippet)})) };
  }

  async function archive(person,id,providerId,archived){
    if(typeof archived!=='boolean')f.invalid();
    await conversation(person,id,providerId);
    await pool.query(`INSERT INTO arty_crm.workspace_thread_state (user_id,provider_id,archived) VALUES ($1,$2,$3)
      ON CONFLICT (user_id,provider_id) DO UPDATE SET archived=excluded.archived`,[person.id,providerId,archived]);
    return {archived};
  }

  function chooseMessages(item,owner,contact) {
    return (item.messages||[]).map(c.metadata).filter(Boolean).filter(meta=>{
      const h=meta.headers;
      const recipients=[...h.to,...h.cc];
      const department=require('./crm-department-mail');
      if(department.ingestEnabled()&&owner===department.mailbox()&&
        [...recipients,...h.from].some(email=>department.aliases().has(email)))return false;
      return !meta.labels.some(label=>['SPAM','TRASH','DRAFT'].includes(label))&&
        ((h.from.includes(owner)&&recipients.includes(contact))||(h.from.includes(contact)&&recipients.includes(owner)));
    }).sort((a,b)=>+b.date-+a.date).slice(0,30);
  }

  async function refreshThread(watch,person,id) {
    const {rows:[existing]}=await pool.query('SELECT t.opportunity_id,w.contact_id,w.contact_email,w.active,r.archived_at,r.owner_user_id,r.contact_id AS linked_contact FROM '+threads+' t JOIN '+watches+' w ON w.user_id=t.user_id AND w.opportunity_id=t.opportunity_id JOIN arty_crm.sales_record r ON r.id=w.opportunity_id WHERE t.user_id=$1 AND t.provider_id=$2',[person.id,id]);
    if(existing&&(!matches(existing,{contact:{id:watch.contact_id},email:watch.contact_email})||!existing.active||existing.archived_at||
      (existing.opportunity_id!==watch.contact_id&&existing.linked_contact!==watch.contact_id)||!person.scope.owns({ownerUserId:existing.owner_user_id})))return;
    const recordId=existing?.opportunity_id||watch.opportunity_id;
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
      const context=await c.salesContact(client,connections.checkMember(person.id),recordId,true);
      if(context.contact.id!==watch.contact_id||context.email!==watch.contact_email)return;
      const {rowCount}=await client.query(`INSERT INTO ${threads} (user_id,provider_id,opportunity_id,subject,updated_at,last_synced_at)
        VALUES ($1,$2,$3,$4,$5,now()) ON CONFLICT(user_id,provider_id) DO UPDATE
        SET subject=excluded.subject,updated_at=greatest(${threads}.updated_at,excluded.updated_at),last_synced_at=now()
        WHERE ${threads}.opportunity_id=excluded.opportunity_id`,[person.id,id,recordId,selected[0].headers.subject,selected[0].date]);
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
        await writeHistory(client,{actorId:person.id},recordId,'workspaceReply');
      }
    });
  }

  async function process() {
    if(!google.config()?.syncAllowed)return;
    await provision();
    const {rows:[watch]}=await pool.query(`WITH candidate AS (SELECT w.user_id,w.opportunity_id FROM ${watches} w
      JOIN arty_crm.workspace_connection c ON c.user_id=w.user_id
      WHERE w.active AND w.opportunity_id=w.contact_id AND w.next_sync_at<=now() AND (w.lease_until IS NULL OR w.lease_until<now()) AND c.status='connected' AND 'sync'=ANY(c.features)
      ORDER BY w.next_sync_at FOR UPDATE OF w SKIP LOCKED LIMIT 1)
      UPDATE ${watches} w SET lease_until=now()+interval '8 minutes',lease_token=gen_random_uuid() FROM candidate
      WHERE w.user_id=candidate.user_id AND w.opportunity_id=candidate.opportunity_id RETURNING w.*`);
    if(!watch)return;
    let state='healthy';
    try {
      const person=connections.checkMember(watch.user_id);
      await active(watch,person);
      const {rows:[duplicate]}=await pool.query("SELECT id FROM arty_crm.sales_record WHERE kind='contact' AND archived_at IS NULL AND details->>'email'=$1 AND id<>$2 LIMIT 1",[watch.contact_email,watch.contact_id]);
      if(duplicate){state='ambiguous';}
      else{
        const {rows}=await pool.query('SELECT t.provider_id FROM '+threads+' t JOIN '+watches+' w ON w.user_id=t.user_id AND w.opportunity_id=t.opportunity_id JOIN arty_crm.sales_record r ON r.id=w.opportunity_id WHERE t.user_id=$1 AND w.contact_id=$2 AND w.contact_email=$3 AND w.active AND r.archived_at IS NULL AND (r.id=$2 OR r.contact_id=$2) AND ($4 OR r.owner_user_id=ANY($5::text[])) ORDER BY t.last_synced_at ASC NULLS FIRST LIMIT 4',[person.id,watch.contact_id,watch.contact_email,person.scope.all,people(person)]);
        const ids=new Set(rows.map(row=>row.provider_id));
        const query='newer_than:14d {from:'+watch.contact_email+' to:'+watch.contact_email+'}';
        const found=await connections.request(person.id,'sync','/threads?'+new URLSearchParams({q:query,maxResults:'6',includeSpamTrash:'false'}),{guard:user=>active(watch,user)});
        for(const item of (found.threads||[]).slice(0,6))if(c.providerId.test(item.id||''))ids.add(item.id);
        for(const id of ids)await refreshThread(watch,person,id);
      }
    } catch(error) { state=error instanceof f.SalesError&&error.status===404?'paused':'attention'; }
    await pool.query(`UPDATE ${watches} SET sync_state=$4,last_synced_at=CASE WHEN $4 IN ('healthy','ambiguous') THEN now() ELSE last_synced_at END,
      active=CASE WHEN $4='paused' THEN false ELSE active END,lease_until=NULL,lease_token=NULL,next_sync_at=now()+interval '10 minutes'
      WHERE user_id=$1 AND opportunity_id=$2 AND lease_token=$3`,[watch.user_id,watch.opportunity_id,watch.lease_token,state]);
  }
  return {detail,setWatch,runSoon,conversation,archive,process};
}

module.exports={sync};
