'use strict';
const {paymentRecorded}=require('./crm-pipeline-progress');
const {clock}=require('./crm-workflow');

function nextAction({record,quote,event,order,reply,interaction,meeting},today=clock().slice(0,10)){
  const id=record.id, kind=record.kind, pipeline=record.pipeline_id||'';
  const link=extra=>({id,kind,...extra});
  const quoteLink=event?{id:String(event.id),kind:'events'}:quote?{id:quote.id,kind:'quote'}:link({action:'quote'});
  const paid=paymentRecorded(event?{...event,paymentCapturedAt:event.quotePaidAt,paymentStatus:event.quotePaymentStatus}:order,
    process.env.ARTY_CRM_SYNTHETIC_REVIEW==='1');
  const outcome=record.outcome||record.details?.stage;
  const outreach=interaction?.at;
  const visibleReply=reply&&(!outreach||+new Date(reply.at)>+new Date(outreach));
  if(event?.crmCompletedAt&&event.quoteConfirmedAt&&outcome!=='lost')return {
    code:'eventComplete',at:event.crmCompletedAt,target:link({action:'task'}),priority:3};
  if(event&&paid&&event.preferredDate>=today&&outcome!=='lost')return {
    code:event.quoteConfirmedAt?'prepareEvent':'confirmEvent',at:event.quotePaidAt,target:quoteLink,priority:1};
  if(['won','lost'].includes(outcome)||record.archived_at)return null;
  if(visibleReply)return {code:'reply',at:reply.at,target:reply.phone?{id:reply.phone,kind:'phone'}:{id,kind:kind==='contact'?'contactMail':'mail',thread:reply.thread},priority:1};
  if(event?.quoteStage==='modification_requested'||quote?.changes)
    return {code:'revise',at:event?.updatedAt||quote?.date,target:quoteLink,priority:1};
  if(event?.quoteAgreement?.acceptedAt||quote?.status==='accepted'&&pipeline==='product')
    return paid?null:{code:'payment',at:event?.quoteAgreement?.acceptedAt||quote?.date,target:quoteLink,priority:2};
  if(paid)return null;
  if(quote?.status==='issued'||['sent','viewed','issued'].includes(event?.quoteStage)){
    const expired=quote?.expiresOn&&quote.expiresOn<today||event?.paymentLinkExpiresAt&&Date.parse(event.paymentLinkExpiresAt)<Date.now();
    return {code:expired?'renewQuote':quote?.viewedAt||event?.quoteViewedAt?'quoteViewed':'quoteSent',
      at:quote?.viewedAt||event?.quoteViewedAt||quote?.date||event?.paymentLinkCreatedAt,target:quoteLink,priority:expired?2:3};
  }
  if(quote?.status==='draft')return {code:'completeDraft',at:quote.date,target:quoteLink,priority:3};
  if(meeting)return {code:'meeting',at:meeting.startsAt,target:{id,kind:'mail',action:'calendar'},priority:3};
  if(record.details?.followUpOn&&record.details.followUpOn<today)
    return {code:'overdue',at:record.details.followUpOn,target:link({action:'task'}),priority:1};
  if(['qualified','proposed','meeting'].includes(record.stage_id||record.details?.stage))
    return {code:'proposal',target:link({action:'quote'}),priority:3};
  if(outreach||record.stage_id==='contacted'||record.details?.stage==='contacted')
    return {code:'waiting',at:outreach,target:link({action:'task'}),priority:4};
  if(['lead','opportunity','contact'].includes(kind))return {code:'contact',at:record.created_at,target:link({action:'contact'}),priority:4};
  return null;
}

async function evidence(pool,ctx,ids){
  if(!ids.length)return {calls:[],replies:[]};
  const [calls,replies,phone]=await Promise.all([
    pool.query(`SELECT id,max(at) AS at FROM (
      SELECT record_id AS id,happened_at AS at FROM arty_crm.sales_history
      WHERE record_id=ANY($1::uuid[]) AND action IN ('call','email','meeting','workspaceMailSent','phoneSmsSent','phoneCallCompleted')
    ) AS activity GROUP BY id`,[ids]),
    pool.query(`SELECT DISTINCT ON (o.id) o.id,m.provider_date AS at,t.provider_id AS thread
      FROM arty_crm.workspace_thread t
      JOIN arty_crm.workspace_message m ON m.user_id=t.user_id AND m.thread_id=t.provider_id
      JOIN arty_crm.workspace_watch w ON w.user_id=t.user_id AND w.opportunity_id=t.opportunity_id AND w.active
      JOIN arty_crm.workspace_connection a ON a.user_id=t.user_id AND a.status='connected' AND 'sync'=ANY(a.features)
      JOIN arty_crm.sales_record o ON o.id=w.opportunity_id AND (o.contact_id=w.contact_id OR (o.kind='contact' AND o.id=w.contact_id)) AND o.archived_at IS NULL
      JOIN arty_crm.sales_record c ON c.id=w.contact_id AND c.archived_at IS NULL AND c.details->>'email'=w.contact_email
      WHERE o.id=ANY($1::uuid[]) AND t.user_id=$2 AND ($3 OR c.owner_user_id=ANY($4::text[]))
      AND m.direction='incoming' AND (m.headers->'from') ? w.contact_email
      ORDER BY o.id,m.provider_date DESC,m.provider_id`,[ids,ctx.actorId,ctx.scope.all,ctx.ids]),
    pool.query(`SELECT DISTINCT ON (r.id) r.id,h.happened_at AS at,p.id AS phone
      FROM arty_crm.sales_history h JOIN arty_crm.sales_record r ON r.id=h.record_id
      JOIN arty_crm.phone_conversation p ON p.record_id=CASE WHEN r.kind='opportunity' THEN coalesce(r.contact_id,r.converted_from_id) ELSE r.id END
      JOIN arty_crm.phone_activity a ON a.conversation_id=p.id AND a.kind='sms' AND a.direction='incoming' AND a.created_at=h.happened_at
      WHERE r.id=ANY($1::uuid[]) AND h.action='phoneSmsReply' AND ($2 OR p.owner_user_id=ANY($3::text[]))
      ORDER BY r.id,h.happened_at DESC`,[ids,ctx.scope.all,ctx.ids]),
  ]);
  const combined=[...replies.rows,...phone.rows].sort((a,b)=>new Date(b.at)-new Date(a.at));
  return {calls:calls.rows,replies:combined};
}
module.exports={nextAction,evidence};
