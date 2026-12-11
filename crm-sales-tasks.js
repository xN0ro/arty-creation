'use strict';

const { record, writeHistory } = require('./crm-sales');
const f = require('./crm-sales-fields');
const {hash}=require('./google-workspace');

// A timed task uses a reserved meeting with the same UUID. Both write paths
// take the same advisory lock and reject unrelated UUID collisions.
const scheduleColumns='m.id AS schedule_id,m.starts_at AS schedule_start,m.ends_at AS schedule_end,m.reminder_minutes AS schedule_reminder,m.sync_enabled AS schedule_sync,m.sync_state AS schedule_state';
function scheduleView(row){
  if(!row.schedule_id)return null;
  return {startsAt:row.schedule_start,durationMinutes:Math.round((+new Date(row.schedule_end)-+new Date(row.schedule_start))/60000),
    reminderMinutes:row.schedule_reminder,sync:row.schedule_sync,syncState:row.schedule_state};
}
function readSchedule(input){
  const value=f.object(input),raw=f.text(value.startsAt,32),starts=new Date(raw);
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(raw)||!Number.isFinite(+starts))f.invalid();
  const duration=f.number(value.durationMinutes,1440),reminder=f.number(value.reminderMinutes,10080);
  if(!duration||typeof value.sync!=='boolean')f.invalid();
  return {starts,ends:new Date(+starts+duration*60000),reminder,sync:value.sync};
}
function taskMeeting(row){
  return row&&{schedule_id:row.id,schedule_start:row.starts_at,schedule_end:row.ends_at,
    schedule_reminder:row.reminder_minutes,schedule_sync:row.sync_enabled,schedule_state:row.sync_state};
}

function taskView(row, ctx) {
  return {
    id: row.id, title: row.title, note: row.note, dueOn: row.due_on,
    completedAt: row.completed_at, revision: row.revision,
    assignee: ctx.people.get(row.assignee_user_id)?.email || '',
    automated: Boolean(row.source_key), schedule:scheduleView(row),
    ...(row.record_id && { record: { id: row.record_id, name: row.record_name, kind: row.record_kind } }),
  };
}

function ensureScope(ctx, latest) {
  if (ctx.accessKey !== latest.accessKey) {
    throw new f.SalesError(403, 'Sales access changed. Reopen this view.', 'L’accès commercial a changé. Rouvrez cette vue.');
  }
}

function taskAssignee(ctx, salesRecord, input, previous) {
  if (input.assignee === undefined) return previous || salesRecord?.owner_user_id || ctx.actorId;
  const email = f.text(input.assignee, 240).toLowerCase();
  if (email === ctx.email) return ctx.actorId;
  const person = ctx.scope.assignee(email);
  if (!person || !ctx.scope.canAssign) {
    throw new f.SalesError(403, 'You cannot assign this task to that person.', 'Vous ne pouvez pas attribuer cette tâche à cette personne.');
  }
  return person.id;
}

function createTasks(pool, authorize, change) {
  async function list(req, options={}) {
    const ctx = authorize(req);
    const recordId = options.recordId ? f.uuid(options.recordId) : null;
    const search=f.text(options.search||'',100).toLowerCase();
    if (recordId) await record(pool, ctx, recordId, true);
    const { rows } = await pool.query(
      "SELECT t.*, t.due_on::text AS due_on, r.name AS record_name, r.kind AS record_kind, "+scheduleColumns+" " +
      "FROM arty_crm.sales_task t LEFT JOIN arty_crm.sales_record r ON r.id=t.record_id " +
      "LEFT JOIN arty_crm.workspace_meeting m ON m.id=t.id AND m.kind='followup' AND m.user_id=t.assignee_user_id " +
      "WHERE ($1 OR t.assignee_user_id=ANY($2::text[])) AND ($3 OR t.assignee_user_id=$4) " +
      "AND ($5::uuid IS NULL OR t.record_id=$5) AND ($8 OR (t.completed_at IS NOT NULL)=$6) " +
      "AND ($7='' OR strpos(lower(concat_ws(' ',t.title,t.note,r.name)),$7)>0) " +
      "AND (r.id IS NULL OR (r.archived_at IS NULL AND ($1 OR r.owner_user_id=ANY($2::text[])))) " +
      "ORDER BY t.due_on,t.created_at,t.id LIMIT 100",
      [ctx.scope.all, ctx.ids, options.mine === false, ctx.actorId, recordId, options.completed === true,search,options.allStates===true]
    );
    ensureScope(ctx, authorize(req));
    return rows.map(row => taskView(row, ctx));
  }

  async function save(req, id, input) {
    return change(req, async (client, ctx) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1),4423)',[id]);
      const { rows: [prior] } = await client.query('SELECT * FROM arty_crm.sales_task WHERE id=$1 FOR UPDATE', [id]);
      const {rows:[meeting]}=await client.query('SELECT * FROM arty_crm.workspace_meeting WHERE id=$1 FOR UPDATE',[id]);
      if(meeting&&(!prior||meeting.kind!=='followup'||meeting.user_id!==prior.assignee_user_id))f.conflict('This task identifier is already in use.','Cet identifiant de tâche est déjà utilisé.');
      if (prior && !ctx.scope.owns({ ownerUserId:prior.assignee_user_id })) f.missing();
      const revision = f.number(input.revision, 2147483647);
      const recordId = prior ? prior.record_id : input.recordId ? f.uuid(input.recordId) : null;
      const linked = recordId && await record(client, ctx, recordId, true);
      if (prior && Object.hasOwn(input, 'recordId') && (input.recordId || null) !== recordId) f.invalid();
      const title = f.text(input.title, 180);
      const note = f.text(input.note || '', 2000);
      const dueOn = f.date(f.text(input.dueOn, 10));
      const completed = input.completed;
      if (!title || !dueOn || typeof completed !== 'boolean') f.invalid();
      const assignee = taskAssignee(ctx, linked, input, prior?.assignee_user_id);
      if (linked && linked.owner_user_id !== assignee && ctx.people.get(assignee)?.role !== 'admin') {
        f.conflict('Assign a linked task to the record’s owner.', 'Attribuez une tâche liée au responsable du dossier.');
      }
      if ((!prior && revision !== 0) || (prior && revision !== prior.revision)) {
        f.conflict('This task has changed. Reopen it and try again.', 'Cette tâche a changé. Rouvrez-la et réessayez.');
      }
      const scheduled=Object.hasOwn(input,'schedule');
      const schedule=scheduled?readSchedule(input.schedule):meeting?{starts:meeting.starts_at,ends:meeting.ends_at,reminder:meeting.reminder_minutes,sync:meeting.sync_enabled}:null;
      if(meeting&&assignee!==meeting.user_id)f.conflict('A scheduled task must stay with its assigned employee.','Une tâche planifiée doit conserver son responsable.');
      if(meeting&&!scheduled&&prior.due_on&&dueOn!==new Date(prior.due_on).toISOString().slice(0,10))
        f.conflict('Update the scheduled time together with the due date.','Modifiez aussi l’heure planifiée avec la date.');
      if(meeting&&meeting.sync_enabled&&!schedule.sync)f.conflict('A synchronized follow-up must be cancelled before removing Google synchronization.','Annulez le suivi synchronisé avant de retirer la synchronisation Google.');
      if(schedule&&scheduled){
        const tz=f.text(input.timeZone||'America/Toronto',80);
        let day;
        try{day=new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(schedule.starts);
          day=['year','month','day'].map(type=>day.find(part=>part.type===type).value).join('-');}catch{f.invalid();}
        if(day!==dueOn)f.invalid();
      }
      const { rows: [saved] } = await client.query(
        "INSERT INTO arty_crm.sales_task (id,record_id,assignee_user_id,created_by,title,note,due_on,completed_at) " +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,CASE WHEN $8 THEN now() END) " +
        "ON CONFLICT (id) DO UPDATE SET assignee_user_id=excluded.assignee_user_id,title=excluded.title,note=excluded.note," +
        "due_on=excluded.due_on,completed_at=CASE WHEN $8 THEN coalesce(sales_task.completed_at,now()) END," +
        "revision=sales_task.revision+1,updated_at=now() RETURNING *,due_on::text AS due_on",
        [id, recordId, assignee, ctx.actorId, title, note, dueOn, completed]
      );
      let nextMeeting=meeting;
      if(schedule){
        const opportunityId=linked?.kind==='opportunity'?linked.id:null;
        if(meeting&&meeting.opportunity_id!==opportunityId)f.conflict('This task is linked to another activity.','Cette tâche est liée à une autre activité.');
        // No second calendar item is created when saving or editing the task.
        // Keep cancelled rows so the provider can remove the remote event.
        const rotate=meeting?.status==='cancelled'&&!completed&&meeting.sync_enabled&&meeting.sync_state==='synced';
        const providerId=meeting&&!rotate?meeting.provider_id:hash('arty-task:'+assignee+':'+id+':'+saved.revision).slice(0,40);
        if(!meeting||!completed||meeting.status!=='cancelled'){
          const {rows:[row]}=await client.query(`INSERT INTO arty_crm.workspace_meeting
            (id,user_id,opportunity_id,title,details,kind,starts_at,ends_at,reminder_minutes,provider_id,sync_enabled,sync_state,status)
            VALUES ($1,$2,$3,$4,$5,'followup',$6,$7,$8,$9,$10,$11,$12)
            ON CONFLICT(id) DO UPDATE SET title=excluded.title,details=excluded.details,starts_at=excluded.starts_at,
              ends_at=excluded.ends_at,reminder_minutes=excluded.reminder_minutes,provider_id=excluded.provider_id,
              provider_etag=CASE WHEN workspace_meeting.provider_id<>excluded.provider_id THEN NULL ELSE workspace_meeting.provider_etag END,
              provider_link=CASE WHEN workspace_meeting.provider_id<>excluded.provider_id THEN NULL ELSE workspace_meeting.provider_link END,
              sync_enabled=excluded.sync_enabled,sync_state=excluded.sync_state,status=excluded.status,
              revision=workspace_meeting.revision+1,updated_at=now(),next_sync_at=now()
            WHERE workspace_meeting.user_id=excluded.user_id AND workspace_meeting.kind='followup' RETURNING *`,[id,assignee,opportunityId,title,note,schedule.starts,schedule.ends,schedule.reminder,providerId,schedule.sync,
              schedule.sync?'pending':'paused',completed?'cancelled':'active']);
          if(!row)f.conflict('This scheduled activity changed.','Cette activité planifiée a changé.');
          nextMeeting=row;
        }
      }
      if (linked) {
        const action = !prior ? 'taskCreated' : completed && !prior.completed_at ? 'taskCompleted' : 'taskUpdated';
        await writeHistory(client, ctx, linked.id, action, id);
      }
      return taskView({...saved,...taskMeeting(nextMeeting), record_name:linked?.name, record_kind:linked?.kind}, ctx);
    });
  }
  return { list, save };
}

async function recordWorkspace(pool, authorize, req, id, readDb) {
  const ctx = authorize(req);
  const row = await record(pool, ctx, id, true);
  const { rows: related } = await pool.query(
    "SELECT r.id,r.name,r.kind,r.pipeline_id,r.stage_id,r.details,r.created_at,r.legacy_id,r.legacy_kind, " +
    "r.details->'amountCents' AS \"amountCents\" FROM arty_crm.sales_record r " +
    "LEFT JOIN arty_crm.sales_record contact ON contact.id=r.contact_id " +
    "WHERE r.archived_at IS NULL AND r.id<>$3 AND ($1 OR r.owner_user_id=ANY($2::text[])) " +
    "AND (r.id=ANY($4::uuid[]) OR r.contact_id=$3 OR r.company_id=$3 OR r.converted_from_id=$3 " +
    "OR (contact.company_id=$3 AND ($1 OR contact.owner_user_id=ANY($2::text[])) AND contact.archived_at IS NULL)) " +
    "ORDER BY r.updated_at DESC,r.id LIMIT 50",
    [ctx.scope.all, ctx.ids, id, [row.company_id,row.contact_id,row.converted_from_id].filter(Boolean)]
  );
  const opportunities = [row,...related].filter(item=>item.kind==='opportunity');
  const ids = opportunities.map(item=>item.id);
  const {nextAction,evidence}=require('./crm-intelligence');
  const db=readDb();
  const [quotes, agreements, meetings,activity] = await Promise.all([
    pool.query("SELECT q.id,q.opportunity_id AS \"opportunityId\",q.status,v.snapshot->>'title' AS title,q.created_at AS date,v.issued_at AS \"issuedAt\",v.decided_at AS \"decidedAt\", " +
      "v.viewed_at AS \"viewedAt\",v.snapshot->>'expiresOn' AS \"expiresOn\",v.change_request IS NOT NULL AS changes " +
      "FROM arty_crm.sales_quote q JOIN arty_crm.sales_quote_version v ON v.quote_id=q.id AND v.revision=q.revision " +
      "WHERE q.opportunity_id=ANY($1::uuid[]) AND q.pipeline_id<>'event' ORDER BY q.created_at DESC,q.id LIMIT 20",[ids]),
    pool.query("SELECT DISTINCT ON (opportunity_id) opportunity_id AS \"opportunityId\",title,status,renew_on::text AS \"renewOn\" " +
      "FROM arty_crm.sales_agreement WHERE opportunity_id=ANY($1::uuid[]) ORDER BY opportunity_id,revision DESC LIMIT 20",[ids]),
    pool.query("SELECT id,opportunity_id AS \"opportunityId\",title,starts_at AS \"startsAt\" FROM arty_crm.workspace_meeting " +
      "WHERE opportunity_id=ANY($1::uuid[]) AND user_id=$2 AND status='active' AND ends_at>=now() ORDER BY starts_at,id LIMIT 20",[ids,ctx.actorId]),
    evidence(pool,ctx,[...new Set([id,...ids])]),
  ]);
  const recommendations=[row,...opportunities.filter(item=>item.id!==id)].map(item=>{
    const quote=quotes.rows.find(entry=>entry.opportunityId===item.id);
    const reference=item.legacy_id&&ctx.legacy(item.legacy_kind,item.legacy_id)?.display;
    const event=reference?.kind==='event'&&(db.eventRequests||[]).find(row=>String(row.id)===String(reference.id));
    const order=quote&&(db.orders||[]).find(row=>row.crmQuoteId===quote.id&&row.id==='ARTY-Q-'+quote.id);
    const recommendation=nextAction({record:item,quote,event,order,reply:activity.replies.find(entry=>entry.id===item.id),
      interaction:activity.calls.find(entry=>entry.id===item.id),meeting:meetings.rows.find(entry=>entry.opportunityId===item.id)});
    return recommendation&&{...recommendation,recordName:item.name,recordId:item.id,recordKind:item.kind};
  }).filter(Boolean).sort((a,b)=>a.priority-b.priority);
  ensureScope(ctx, authorize(req));
  const legacy = row.legacy_id ? ctx.legacy(row.legacy_kind, row.legacy_id)?.display : null;
  return { related, opportunities: opportunities.map(item=>({id:item.id,name:item.name,amountCents:item.amountCents??item.details?.amountCents})),
    quotes:quotes.rows, agreements:agreements.rows, meetings:meetings.rows, legacy,next:recommendations[0]||null };
}

module.exports = { createTasks, recordWorkspace, ensureScope };
