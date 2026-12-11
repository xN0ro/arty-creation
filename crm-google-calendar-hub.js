'use strict';

const f=require('./crm-sales-fields');
const {ProviderError}=require('./google-workspace');
const {zone}=require('./crm-workflow');
const {record,writeHistory}=require('./crm-sales');
const {transaction}=require('./db/postgres');

const table='arty_crm.workspace_meeting';
const writable=new Set(['owner','writer']);
const providerKey=value=>f.text(value,320);
const etag=value=>{
  const raw=f.text(value||'',300);
  if(!/^"[^"\r\n]+"$/.test(raw))f.invalid();
  return raw;
};
const timed=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T/.test(value)&&Number.isFinite(Date.parse(value));
const eventPath=(calendar,id='')=>'/calendars/'+encodeURIComponent(calendar)+'/events'+(id?'/'+encodeURIComponent(id):'');
const quiet='?sendUpdates=none';
function rangeDates(query){
  const start=f.date(f.text(query.start,10)),end=f.date(f.text(query.end,10));
  if(!start||!end||end<start||Date.parse(end)-Date.parse(start)>45*86400000)f.invalid();
  const tz=f.text(query.tz||zone(),80);
  try{new Intl.DateTimeFormat('en',{timeZone:tz});}catch{f.invalid();}
  return {start,end,tz};
}
function safeUrl(raw){
  try{
    const url=new URL(raw);
    if(['https://calendar.google.com','https://www.google.com'].includes(url.origin)&&url.pathname.startsWith('/calendar/')&&
       !url.username&&!url.password)return url.href;
  }catch{}
  return '';
}
function output(item,calendar){
  if(!item.id||item.status==='cancelled'||(!timed(item.start?.dateTime)&&!f.date(item.start?.date||'')))return null;
  const allDay=Boolean(item.start.date);
  return {
    id:item.id,calendarId:calendar.id,calendarName:calendar.name,source:'google',kind:'google',
    title:typeof item.summary==='string'?item.summary.slice(0,180):'',
    date:item.start.dateTime||item.start.date,endsAt:item.end?.dateTime||item.end?.date,
    allDay,recurring:Boolean(item.recurringEventId||item.recurrence?.length),etag:item.etag||'',
    uid:item.iCalUID||'',occurrence:item.originalStartTime?.dateTime||item.originalStartTime?.date||'',
    canEdit:!allDay&&Boolean(item.etag)&&writable.has(calendar.role)&&!item.locked&&
      (!item.eventType||item.eventType==='default')&&(item.organizer?.self===true||item.guestsCanModify===true||!item.organizer),
    url:safeUrl(item.htmlLink),linkedId:item.extendedProperties?.private?.artyWorkspaceId||'',
  };
}

function hub(pool,accounts){
  const request=(person,path,options)=>accounts.request(person.id,'calendar',path,options);
  async function list(person){
    const status=await accounts.status(person.id);
    if(status.status!=='connected'||!status.features.includes('calendar'))return {status:status.status,calendars:[]};
    try{
      let token='',calendars=[];
      do{
        const page=await request(person,'/users/me/calendarList?'+new URLSearchParams({minAccessRole:'reader',maxResults:250,...(token&&{pageToken:token})}));
        calendars=calendars.concat((page.items||[]).filter(row=>row.id&&!row.deleted).map(row=>({
          id:row.id,name:row.summaryOverride||row.summary||row.id,role:row.accessRole,primary:Boolean(row.primary),timeZone:row.timeZone||'',
        })));
        if(calendars.length>1000)throw new ProviderError(422,'too_many_calendars');
        token=page.nextPageToken;
      }while(token);
      return {status:'connected',calendars};
    }catch(error){
      if(error.statusCode!==403)throw error;
      return {status:'limited',calendars:[{id:'primary',name:'Google Calendar',role:'owner',primary:true}]};
    }
  }
  async function pick(person,value,write=false){
    const id=providerKey(value||'primary');
    const account=await list(person);
    const calendar=account.calendars.find(row=>id==='primary'?row.primary:row.id===id);
    if(!calendar||write&&!writable.has(calendar.role))f.missing();
    return calendar;
  }

  async function reconcile(person,item,calendar,local){
    if(item.id!==local.provider_id||item.extendedProperties?.private?.artyWorkspaceId!==local.id)return;
    const cancelled=item.status==='cancelled';
    if(!cancelled&&(!timed(item.start?.dateTime)||!timed(item.end?.dateTime)))return;
    const applied=await transaction(pool,async client=>{
      if(local.opportunity_id)await record(client,{scope:accounts.checkMember(person.id).scope},local.opportunity_id,true);
      const result=await client.query(`UPDATE ${table}
        SET status=$4,sync_state='synced',provider_etag=$5,provider_link=NULLIF($6,''),
        starts_at=COALESCE($7,starts_at),ends_at=COALESCE($8,ends_at),title=COALESCE($9,title),
        revision=revision+1,updated_at=now()
        WHERE id=$1 AND user_id=$2 AND revision=$3 AND sync_state IN ('synced','attention') AND status='active'
        AND (provider_etag IS DISTINCT FROM $5 OR $4='cancelled')`,
      [local.id,person.id,local.revision,cancelled?'cancelled':'active',item.etag||null,safeUrl(item.htmlLink),
        cancelled?null:item.start.dateTime,cancelled?null:item.end.dateTime,cancelled?null:String(item.summary||local.title).slice(0,180)]);
      if(result.rowCount&&local.opportunity_id)await writeHistory(client,{actorId:person.id},local.opportunity_id,
        cancelled?'workspaceCancelled':'workspaceRescheduled');
      return Boolean(result.rowCount);
    });
    return applied;
  }

  async function range(person,query){
    const {start,end,tz}=rangeDates(query);
    const {rows:[interval]}=await pool.query(`SELECT ($1::date::timestamp AT TIME ZONE $3) AS start,
      (($2::date+1)::timestamp AT TIME ZONE $3) AS end`,[start,end,tz]);
    const account=await list(person);
    if(!account.calendars.length)return {...account,events:[],timeZone:tz,linked:[]};
    const selection=providerKey(query.calendarId||'primary');
    const calendar=account.calendars.find(row=>selection==='primary'?row.primary:row.id===selection);
    if(!calendar)f.missing();
    let raw=[],nextPageToken;
    do{
      const options=new URLSearchParams({singleEvents:'true',showDeleted:'false',orderBy:'startTime',maxResults:'250',
        timeMin:interval.start.toISOString(),timeMax:interval.end.toISOString(),timeZone:tz,...(nextPageToken&&{pageToken:nextPageToken})});
      const page=await request(person,eventPath(calendar.id)+'?'+options);
      raw.push(...(page.items||[]));
      if(raw.length>1000)throw new f.SalesError(422,'Choose a shorter Calendar period.','Choisissez une période plus courte.');
      nextPageToken=page.nextPageToken;
    }while(nextPageToken);
    const seen=new Map(raw.map(item=>[item.id,item])),scope=accounts.checkMember(person.id).scope;
    const owners=[person.id,...scope.people.map(user=>user.id)];
    const {rows:local}=await pool.query(`SELECT m.*,t.id AS task_id FROM ${table} m
      LEFT JOIN arty_crm.sales_task t ON t.id=m.id AND t.assignee_user_id=m.user_id
      LEFT JOIN arty_crm.sales_record r ON r.id=coalesce(m.opportunity_id,t.record_id)
      WHERE m.user_id=$1 AND m.sync_enabled AND (m.calendar_id=$2 OR ($3 AND m.calendar_id='primary'))
      AND (r.id IS NULL OR (r.archived_at IS NULL AND ($4 OR r.owner_user_id=ANY($5::text[]))))
      AND m.status='active' AND (m.provider_id=ANY($6::text[]) OR (m.starts_at<$7 AND m.ends_at>=$8))`,
    [person.id,calendar.id,calendar.primary,scope.all,owners,[...seen.keys()],interval.end,interval.start]);
    const linked=[];
    for(const row of local){
      let remote=seen.get(row.provider_id);
      if(remote&&remote.extendedProperties?.private?.artyWorkspaceId!==row.id)continue;
      if(!remote&&row.sync_state==='synced'){
        try{remote=await request(person,eventPath(calendar.id,row.provider_id));}
        catch(error){
          if(![404,410].includes(error.statusCode))throw error;
          remote={id:row.provider_id,status:'cancelled',extendedProperties:{private:{artyWorkspaceId:row.id}}};
        }
      }
      if(row.task_id){
        // The task is the source of truth; never let a Google-side edit
        // independently change its due date or make the CRM task disappear.
        if(remote&&row.sync_state!=='pending'&&(remote.status==='cancelled'||remote.etag!==row.provider_etag)){
          await pool.query(`UPDATE ${table} SET sync_state='attention' WHERE id=$1 AND revision=$2 AND sync_state='synced'`,[row.id,row.revision]);
        }
        linked.push({id:row.id,pending:true});continue;
      }
      if(!remote)continue;
      if(row.sync_state==='pending'){linked.push({id:row.id,pending:true});continue;}
      await reconcile(person,remote,calendar,row);
      linked.push({id:row.id,cancelled:remote.status==='cancelled',moved:!seen.has(row.provider_id)});
    }
    await accounts.linked(person.id,'calendar');
    const linkedIds=new Set(linked.map(row=>row.id));
    const entries=raw.map(item=>output(item,calendar)).filter(Boolean).map(item=>
      linkedIds.has(item.linkedId)?item:{...item,linkedId:''});
    const unique=new Map();
    for(const item of entries){
      const key=item.uid?item.uid+'|'+(item.occurrence||item.date):item.id;
      if(!unique.has(key)||item.linkedId)unique.set(key,item);
    }
    return {...account,events:[...unique.values()],timeZone:tz,linked};
  }

  async function mutate(person,body,cancel=false){
    const calendar=await pick(person,body.calendarId,true);
    const id=providerKey(body.id),version=etag(body.etag),path=eventPath(calendar.id,id);
    if(!id)f.invalid();
    const remote=await request(person,path);
    const displayed=output(remote,calendar);
    if(!displayed?.canEdit||remote.etag!==version||displayed.linkedId)
      f.conflict('This appointment changed or is managed from its CRM record. Reload Calendar.','Ce rendez-vous a changé ou se gère dans son dossier CRM. Actualisez le calendrier.');
    try{
      if(cancel){await request(person,path+quiet,{method:'DELETE',etag:version});return {cancelled:true};}
      const title=f.text(body.title||'',180);
      if(!title||!timed(body.startsAt)||!timed(body.endsAt)||Date.parse(body.endsAt)<=Date.parse(body.startsAt))f.invalid();
      const saved=await request(person,path+quiet,{method:'PATCH',etag:version,payload:{
        summary:title,start:{dateTime:new Date(body.startsAt).toISOString()},end:{dateTime:new Date(body.endsAt).toISOString()},
      }});
      return output(saved,calendar);
    }catch(error){
      if(error.statusCode===412)f.conflict('The Google appointment changed. Reload Calendar.','Le rendez-vous Google a changé. Actualisez le calendrier.');
      throw error;
    }
  }
  return {list,pick,range,mutate};
}
module.exports={hub,rangeDates,eventPath,safeUrl};
