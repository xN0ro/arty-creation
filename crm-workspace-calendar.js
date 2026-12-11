'use strict';

const { record,writeHistory }=require('./crm-sales');
const { transaction }=require('./db/postgres');
const f=require('./crm-sales-fields');
const g=require('./google-workspace');
const {eventPath}=require('./crm-google-calendar-hub');

const table='arty_crm.workspace_meeting';
const notifications='?sendUpdates=none';

function date(value) {
  const raw=f.text(value,32);
  const parsed=new Date(raw);
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(raw)||!Number.isFinite(+parsed))f.invalid();
  return parsed;
}

function safeLink(value) {
  try {
    const url=new URL(value);
    return ['https://calendar.google.com','https://www.google.com'].includes(url.origin)&&
      url.pathname.startsWith('/calendar/')&&!url.username&&!url.password?url.href:'';
  }catch {return '';}
}

function meetings(pool,connections,googleCalendar) {
  function output(row,person) {
    return {id:row.id,opportunityId:row.opportunity_id,title:row.title,details:row.details,kind:row.kind,startsAt:row.starts_at,
      endsAt:row.ends_at,reminderMinutes:row.reminder_minutes,status:row.status,syncState:row.sync_state,revision:row.revision,canEdit:row.user_id===person.id,
      localOnly:row.sync_enabled===false, calendarId:row.calendar_id,owner:row.user_id===person.id?person.name:person.scope.people.find(p=>p.id===row.user_id)?.name||'',
      calendarUrl:row.user_id===person.id?safeLink(row.provider_link):''};
  }
  async function scope(client,person,id) {
    if(!id)return;
    const item=await record(client,person,id,true);
    if(item.kind!=='opportunity')f.invalid();
    return item;
  }
  async function list(person,id) {
    await scope(pool,person,id);
    const {rows}=await pool.query(`SELECT * FROM ${table} WHERE opportunity_id=$1 AND NOT EXISTS(SELECT 1 FROM arty_crm.sales_task t WHERE t.id=${table}.id) ORDER BY starts_at DESC,id LIMIT 80`,[id]);
    return rows.filter(row=>person.scope.canAssign||row.user_id===person.id).map(row=>output(row,person));
  }
  async function save(person,id,body) {
    if(body.sync!==undefined&&typeof body.sync!=='boolean')f.invalid();
    const opportunityId=body.opportunityId?f.uuid(body.opportunityId):null, title=f.text(body.title,180),details=f.text(body.details||'',3000);
    const kind=f.text(body.kind,20), starts=date(body.startsAt),ends=date(body.endsAt);
    const reminder=f.number(body.reminderMinutes,10080);
    if(!title||!['meeting','followup','reminder'].includes(kind)||+ends<=+starts||+ends-+starts>86400000)f.invalid();
    const selected=body.sync&&body.revision===0&&body.calendarId?await googleCalendar.pick(person,body.calendarId,true):null;
    return transaction(pool,async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1), 4423)',[id]);
      if((await client.query('SELECT 1 FROM arty_crm.sales_task WHERE id=$1',[id])).rowCount)f.conflict('Edit this follow-up from Tasks.','Modifiez ce suivi depuis les tâches.');
      await scope(client,connections.checkMember(person.id),opportunityId);
      const {rows:[existing]}=await client.query(`SELECT * FROM ${table} WHERE id=$1 FOR UPDATE`,[id]);
      if(existing&&(existing.user_id!==person.id||existing.opportunity_id!==opportunityId))f.missing();
      if(existing ? existing.status!=='active'||body.revision!==existing.revision : body.revision!==0)f.conflict('This activity changed. Reload it and try again.', 'Cette activité a changé. Rechargez-la et réessayez.');
      const sync=existing?.sync_enabled ?? body.sync ?? true;
      if(sync)await connections.linked(person.id,'calendar',client);
      const {rows:[saved]}=await client.query(`INSERT INTO ${table} (id,user_id,opportunity_id,title,details,kind,starts_at,ends_at,reminder_minutes,provider_id,sync_enabled,sync_state,calendar_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(id) DO UPDATE SET title=excluded.title,details=excluded.details,
        kind=excluded.kind,starts_at=excluded.starts_at,ends_at=excluded.ends_at,reminder_minutes=excluded.reminder_minutes,
        revision=${table}.revision+1,updated_at=now(),next_sync_at=now(),sync_state=excluded.sync_state WHERE ${table}.user_id=excluded.user_id RETURNING *`,
      [id,person.id,opportunityId,title,details,kind,starts,ends,reminder,g.hash('arty-workspace:'+person.id+':'+id).slice(0,40),sync,sync?'pending':'paused',selected?.id||'primary']);
      if(!saved) f.missing();
      if(opportunityId)await writeHistory(client,{actorId:person.id},opportunityId,existing?'workspaceRescheduled':'workspaceMeeting');
      return output(saved,person);
    });
  }
  async function get(person,id){
    const {rows:[row]}=await pool.query(`SELECT * FROM ${table} WHERE id=$1 AND user_id=$2`,[id,person.id]);
    if(!row||(await pool.query('SELECT 1 FROM arty_crm.sales_task WHERE id=$1',[id])).rowCount)f.missing();
    await scope(pool,connections.checkMember(person.id),row.opportunity_id);
    return output(row,person);
  }
  async function change(person,id,input,retry=false) {
    return transaction(pool,async client=>{
      const {rows:[row]}=await client.query(`SELECT * FROM ${table} WHERE id=$1 AND user_id=$2 FOR UPDATE`,[id,person.id]);
      if(!row||(await client.query('SELECT 1 FROM arty_crm.sales_task WHERE id=$1',[id])).rowCount)f.missing();
      await scope(client,connections.checkMember(person.id),row.opportunity_id);
      f.revision(input,row);
      if(retry&&!row.sync_enabled)f.invalid();
      if(row.sync_enabled)await connections.linked(person.id,'calendar',client);
      if(retry&&!['attention','paused'].includes(row.sync_state)) return output(row,person);
      if(!retry&&row.status==='cancelled')return output(row,person);
      const {rows:[saved]}=await client.query(`UPDATE ${table} SET status=$2,sync_state=$3,next_sync_at=now(),
        revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *`,[id,retry?row.status:'cancelled',row.sync_enabled?'pending':'paused']);
      if(!retry&&row.opportunity_id)await writeHistory(client,{actorId:person.id},row.opportunity_id,'workspaceCancelled');
      return output(saved,person);
    });
  }

  async function process() {
    if(!g.config())return;
    const {rows:[row]}=await pool.query(`WITH candidate AS (SELECT m.id FROM ${table} m
      JOIN arty_crm.workspace_connection c ON m.user_id=c.user_id WHERE m.sync_enabled AND m.sync_state='pending' AND m.next_sync_at<=now()
        AND (m.lease_until IS NULL OR m.lease_until<now()) AND c.status='connected' AND 'calendar'=ANY(c.features)
      ORDER BY m.next_sync_at FOR UPDATE OF m SKIP LOCKED LIMIT 1)
      UPDATE ${table} m SET lease_until=now()+interval '2 minutes',lease_token=gen_random_uuid() FROM candidate WHERE m.id=candidate.id RETURNING m.*`);
    if(!row)return;
    const calendar=eventPath(row.calendar_id),path=eventPath(row.calendar_id,row.provider_id);
    let link='',state='synced',stamp=row.provider_etag;
    const guard=async person=>{
      await scope(pool,person,row.opportunity_id);
      const {rows:[task]}=await pool.query('SELECT record_id,assignee_user_id,completed_at FROM arty_crm.sales_task WHERE id=$1',[row.id]);
      if(task){
        if(task.assignee_user_id!==person.id||row.status==='active'&&task.completed_at)f.missing();
        if(task.record_id)await record(pool,person,task.record_id,true);
      }
      const {rowCount}=await pool.query(`SELECT 1 FROM ${table} WHERE id=$1 AND revision=$2 AND lease_token=$3`,[row.id,row.revision,row.lease_token]);
      if(!rowCount)f.missing();
    };
    const request=(endpoint,method='GET',payload,etag)=>connections.request(row.user_id,'calendar',endpoint,{method,payload,guard,etag});
    async function existing() {
      try {
        const found=await request(path);
        if(found.status==='cancelled'&&row.status==='cancelled')return null;
        if(found.id!==row.provider_id||found.extendedProperties?.private?.artyWorkspaceId!==row.id)
          throw new g.ProviderError(409,'calendar_collision');
        return found;
      } catch(error) {if([404,410].includes(error.statusCode))return null;throw error;}
    }
    try {
      const current=await existing();
      if(current&&row.provider_etag&&current.etag!==row.provider_etag)throw new g.ProviderError(412,'calendar_conflict');
      if(!current&&row.provider_etag&&row.status!=='cancelled')throw new g.ProviderError(412,'calendar_removed');
      if(row.status==='cancelled') {
        if(current)await request(path+notifications,'DELETE',undefined,current.etag);
      } else {
        const body={
          summary:row.title,description:row.details,start:{dateTime:row.starts_at.toISOString()},end:{dateTime:row.ends_at.toISOString()},
          reminders:{useDefault:false,overrides:row.reminder_minutes?[{method:'popup',minutes:row.reminder_minutes}]:[]},
          extendedProperties:{private:{artyWorkspaceId:row.id}},
        };
        let saved;
        if(current)saved=await request(path+notifications,'PATCH',body,current.etag);
        else {
          try { saved=await request(calendar+notifications,'POST',{id:row.provider_id,...body}); }
          catch(error) {
            const duplicate=error.statusCode===409&&await existing();
            if(!duplicate)throw error;
            saved=await request(path+notifications,'PATCH',body,duplicate.etag);
          }
        }
        if(saved.id!==row.provider_id) throw new g.ProviderError(502,'calendar_receipt');
        link=safeLink(saved.htmlLink);
        stamp=saved.etag||null;
      }
    } catch(error){
      state=error instanceof f.SalesError&&[403,404].includes(error.status)?'paused':
        [0,429,500,502,503,504].includes(error.statusCode)?'pending':'attention';
    }
    await pool.query(`UPDATE ${table} SET sync_state=$4,provider_link=coalesce(NULLIF($5,''),provider_link),provider_etag=$6,
      lease_until=NULL,lease_token=NULL,next_sync_at=now()+interval '5 minutes'
      WHERE id=$1 AND revision=$2 AND lease_token=$3`,[row.id,row.revision,row.lease_token,state,link,stamp]);
    await pool.query(`UPDATE ${table} SET lease_until=NULL,lease_token=NULL WHERE id=$1 AND lease_token=$2 AND revision<>$3`,[row.id,row.lease_token,row.revision]);
  }
  return { list,get,save,change,process };
}

module.exports={meetings};
