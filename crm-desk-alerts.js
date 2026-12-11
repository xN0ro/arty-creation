'use strict';

const {createHash}=require('node:crypto');
const access=require('./crm-access');
const {paymentRecorded}=require('./crm-pipeline-progress');
const {clock}=require('./crm-workflow');

const keyRule=/^[a-f0-9]{32}$/;
const since=days=>Date.now()-days*86400000;
const dateValue=value=>Date.parse(value);
const recent=(at,days=45)=>Number.isFinite(dateValue(at))&&dateValue(at)>=since(days);
const canonical=at=>new Date(at).toISOString();
function alert(type,kind,id,title,at,extra={}){
  if(!id||!title||!Number.isFinite(dateValue(at)))return null;
  const time=canonical(at);
  const key=createHash('sha256').update(JSON.stringify([type,kind,String(id),extra.thread||'',time])).digest('hex').slice(0,32);
  return {key,type,kind,id:String(id),title:String(title),at:time,...extra};
}
const collect=rows=>[...new Map(rows.filter(Boolean).map(row=>[row.key,row])).values()]
  .sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)).slice(0,50);

function websiteAlerts(db,actor){
  const rows=[],scope=access.forActor(db,actor);
  const isOwn=record=>String(record.ownerUserId??'')===String(actor.userId)||(!record.ownerUserId&&access.emailKey(record.owner)===access.emailKey(actor.email));
  const test=process.env.ARTY_CRM_SYNTHETIC_REVIEW==='1';
  if(access.has(actor,'events')||access.has(actor,'leads')){
    for(const event of db.eventRequests||[]){
      if(!scope.owns(event.crm||{})||!isOwn(event.crm||{})&&!scope.all)continue;
      const title=event.eventType||event.name;
      if(access.has(actor,'leads')&&recent(event.createdAt)&&isOwn(event.crm||{})&&!event.convertedFromLead)
        rows.push(alert('lead','events',event.id,title,event.createdAt));
      const accepted=event.quoteAgreement?.acceptedAt;
      if(recent(accepted))rows.push(alert('accepted','events',event.id,title,accepted));
      if(recent(event.quotePaidAt)&&paymentRecorded({...event,paymentCapturedAt:event.quotePaidAt,paymentStatus:event.quotePaymentStatus},test))
        rows.push(alert('paid','events',event.id,title,event.quotePaidAt));
      if(recent(event.quoteConfirmedAt))rows.push(alert('event','events',event.id,title,event.quoteConfirmedAt));
      if(recent(event.crmCompletedAt))rows.push(alert('eventComplete','events',event.id,title,event.crmCompletedAt));
    }
  }
  if(access.has(actor,'orders'))for(const order of db.orders||[]){
    const at=order.paymentCapturedAt||order.paidAt;
    if(!order.crmQuoteId&&recent(at)&&paymentRecorded(order,test))
      rows.push(alert('paid','orders',order.id,order.customer?.name||order.id,at));
  }
  const service=require('./crm-department-mail');
  for(const ticket of db.supportRequests||[]){
    if(!service.canSee(actor,ticket)||ticket.status==='fermée')continue;
    const incoming=(ticket.messages||[]).filter(row=>row.role==='customer').at(-1);
    const at=incoming?.at||ticket.createdAt;
    if(recent(at))rows.push(alert('service','support',ticket.id,ticket.subject||ticket.topic,at));
  }
  return collect(rows);
}

async function salesAlerts(pool,ctx,db){
  const today=clock().slice(0,10), args=[ctx.actorId,ctx.scope.all,ctx.ids,today];
  const [leads,tasks,meetings,quotes,replies,phone]=await Promise.all([
    pool.query(`SELECT id,name,created_at FROM arty_crm.sales_record WHERE owner_user_id=$1 AND archived_at IS NULL
      AND kind='lead' AND legacy_id IS NULL AND created_at>=now()-interval '45 days' ORDER BY created_at DESC LIMIT 50`,[ctx.actorId]),
    pool.query(`SELECT t.id,t.title,t.due_on::text AS due,t.created_at FROM arty_crm.sales_task t
      LEFT JOIN arty_crm.sales_record r ON r.id=t.record_id WHERE t.assignee_user_id=$1 AND t.completed_at IS NULL
      AND (r.id IS NULL OR (r.archived_at IS NULL AND ($2 OR r.owner_user_id=ANY($3::text[])))) AND t.due_on<=$4::date
      ORDER BY t.due_on,t.created_at LIMIT 50`,args),
    pool.query(`SELECT m.id,m.title,m.opportunity_id,m.updated_at,m.starts_at FROM arty_crm.workspace_meeting m
      JOIN arty_crm.sales_record r ON r.id=m.opportunity_id WHERE m.user_id=$1 AND m.status='active'
      AND r.archived_at IS NULL AND ($2 OR r.owner_user_id=ANY($3::text[])) AND m.ends_at>=now()
      AND m.starts_at<now()+interval '3 days' ORDER BY m.starts_at LIMIT 40`,args.slice(0,3)),
    pool.query(`SELECT q.id,q.decision_time,o.name FROM arty_crm.sales_quote q
      JOIN arty_crm.sales_record o ON o.id=q.opportunity_id WHERE o.owner_user_id=$1 AND o.archived_at IS NULL
      AND q.status='accepted' AND q.pipeline_id<>'event' AND q.decision_time>=now()-interval '45 days'
      ORDER BY q.decision_time DESC LIMIT 60`,[ctx.actorId]),
    pool.query(`SELECT t.provider_id,t.subject,o.id,o.kind,m.provider_date
      FROM arty_crm.workspace_thread t JOIN arty_crm.workspace_watch w ON w.user_id=t.user_id AND w.opportunity_id=t.opportunity_id
      JOIN arty_crm.sales_record o ON o.id=w.opportunity_id JOIN arty_crm.sales_record c ON c.id=w.contact_id
      JOIN LATERAL (SELECT provider_date FROM arty_crm.workspace_message WHERE user_id=t.user_id AND thread_id=t.provider_id
        AND direction='incoming' ORDER BY provider_date DESC LIMIT 1) m ON true
      JOIN arty_crm.workspace_connection a ON a.user_id=t.user_id AND a.status='connected' AND 'sync'=ANY(a.features)
      WHERE t.user_id=$1 AND w.active AND o.archived_at IS NULL AND c.archived_at IS NULL
        AND (o.contact_id=c.id OR (o.kind='contact' AND o.id=c.id)) AND c.details->>'email'=w.contact_email
        AND ($2 OR (o.owner_user_id=ANY($3::text[]) AND c.owner_user_id=ANY($3::text[])))
        AND m.provider_date>=now()-interval '45 days' ORDER BY m.provider_date DESC LIMIT 50`,args.slice(0,3)),
    pool.query(`SELECT p.id,coalesce(r.name,p.remote_number) AS name,a.id AS activity,a.kind,a.updated_at AS at
      FROM arty_crm.phone_activity a JOIN arty_crm.phone_conversation p ON p.id=a.conversation_id
      LEFT JOIN arty_crm.sales_record r ON r.id=p.record_id
      WHERE a.direction='incoming' AND ((a.kind='call' AND a.status='missed') OR a.kind IN ('sms','voicemail'))
      AND a.updated_at>=now()-interval '14 days' AND p.archived_at IS NULL
      AND (p.owner_user_id=$1 OR ($2 AND p.owner_user_id IS NULL AND p.record_id IS NULL))
      AND (p.record_id IS NULL OR (r.archived_at IS NULL AND ($3 OR r.owner_user_id=ANY($4::text[]))))
      ORDER BY a.updated_at DESC LIMIT 40`,[ctx.actorId,ctx.scope.canAssign,ctx.scope.all,ctx.ids]),
  ]);
  const includeTest=process.env.ARTY_CRM_SYNTHETIC_REVIEW==='1';
  const orders=new Map((db.orders||[]).filter(row=>row.crmQuoteId&&row.id==='ARTY-Q-'+row.crmQuoteId).map(row=>[row.crmQuoteId,row]));
  return collect([
    ...leads.rows.map(row=>alert('lead','lead',row.id,row.name,row.created_at)),
    ...tasks.rows.map(row=>alert(row.due<today?'overdue':'task','tasks',row.id,row.title,row.due+'T12:00:00Z')),
    ...meetings.rows.map(row=>alert('meeting','meeting',row.opportunity_id,row.title,row.updated_at,{thread:row.id})),
    ...quotes.rows.flatMap(row=>{
      const order=orders.get(row.id), paidAt=order?.paymentCapturedAt||order?.paidAt;
      return [alert('accepted','quotes',row.id,row.name,row.decision_time),
        recent(paidAt)&&paymentRecorded(order,includeTest)?alert('paid','quotes',row.id,row.name,paidAt):null];
    }),
    ...replies.rows.map(row=>alert('reply',row.kind==='contact'?'contactMail':'mail',row.id,row.subject||'Gmail',row.provider_date,{thread:row.provider_id})),
    ...phone.rows.map(row=>alert(row.kind==='call'?'missedCall':row.kind==='voicemail'?'voicemail':'reply','phone',row.id,row.name,row.at,{thread:row.activity})),
  ]);
}
function rememberReads(db,actor,keys){
  const id=String(actor.userId);
  db.crmAlertReads||={};
  db.crmAlertReads[id]=[...new Set([...(db.crmAlertReads[id]||[]),...keys])].slice(-300);
}
module.exports={websiteAlerts,salesAlerts,keyRule,collect,rememberReads};
