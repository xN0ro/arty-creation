'use strict';

const f=require('./crm-sales-fields');
const crm=require('./crm-core');
const stages=['new','working','quote','payment','paid','closed'];
function stage(row){
  const status=row.status||'',quote=row.quoteStage||'',payment=row.quotePaymentStatus||'',sales=row.crm?.status||'';
  if(row.quoteRefundStatus==='refunded'||payment==='refunded'||quote==='refunded')return 'closed';
  if(payment==='paid'||row.quotePaidAt||row.quoteConfirmedAt||quote==='fully_paid'||quote==='confirmed')return 'paid';
  if(status==='fermée'||quote==='cancelled'||sales==='lost')return 'closed';
  if(['accepted','payment_pending'].includes(quote)||['pending','processing'].includes(payment))return 'payment';
  if(row.quoteRevision||['sent','viewed','modification_requested','declined','expired'].includes(quote)||sales==='quote_sent'||sales==='follow_up'||status==='paiement prêt')return 'quote';
  if(['contactée','en étude','devis préparé'].includes(status)||['contacted','qualified'].includes(sales)||row.crmProjectDraft?.version)return 'working';
  return 'new';
}
function board(db,canRead,query={},ownerName=()=> ''){
  const term=String(query.q||'').trim().toLowerCase().slice(0,120);
  const page=Number(query.page||1);
  if(!Number.isSafeInteger(page)||page<1||page>10000)f.invalid();
  const hidden=crm.hiddenCrmLeadKeys(db),totals=Object.fromEntries(stages.map(id=>[id,0]));
  const rows=(db.eventRequests||[]).filter(row=>canRead(row)&&!hidden.has('event:'+row.id)&&
    (query.closed==='1'||stage(row)!=='closed')&&
    (!term||[row.name,row.email,row.reference,row.eventType].some(v=>String(v||'').toLowerCase().includes(term))))
    .sort((a,b)=>String(b.createdAt||b.updatedAt||'').localeCompare(String(a.createdAt||a.updatedAt||''))||String(b.id).localeCompare(String(a.id)));
  for(const row of rows)totals[stage(row)]++;
  return {records:rows.slice((page-1)*80,page*80).map(row=>({
    id:String(row.id),reference:row.reference||'',name:row.name||'',title:row.eventType||'',
    stage:stage(row),status:row.status||'',quoteStage:row.quoteStage||'',payment:row.quotePaymentStatus||'',
    date:row.preferredDate||'',createdAt:row.createdAt||'',servicePath:row.servicePath||'',
    manual:Boolean(row.crmManualRequest),owner:ownerName(row.crm||{}),
    amountCents:row.quoteRevision||row.quoteAmount?Math.round(Number(row.quoteAmount||0)*100):null
  })),totals,more:rows.length>page*80};
}
function create(db,input,actor,locale,clock=()=>new Date()){
  f.object(input);
  const name=f.text(input.name,140),email=f.text(input.email||'',240).toLowerCase(),title=f.text(input.title||'',180);
  const prospect=input.prospect===true&&(!title||!input.guests||!email);
  if(input.language!==undefined&&!['en','fr'].includes(input.language))f.invalid();
  if(!name||(!title&&!prospect)||(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))f.invalid();
  const phone=f.text(input.phone||'',80),company=f.text(input.company||'',180),message=f.text(input.message||'',3000);
  if(!email&&(!prospect||!phone.replace(/\D/g,'')))f.invalid();
  const preferredDate=f.date(input.preferredDate||''),guests=prospect&&input.guests==null?null:f.number(input.guests??1,1000);
  if(!guests&&!prospect)f.invalid();
  const a=f.object(input.address||{}),address=Object.fromEntries([['line1',240],['city',120],['province',80],['postal',30],['country',80]].map(([key,max])=>[key,f.text(a[key]||'',max)]));
  address.country||='Canada';
  const now=clock(),at=now.toISOString();
  let id=now.getTime();while((db.eventRequests||[]).some(row=>String(row.id)===String(id)))id++;
  const row={id,reference:'EVT-'+id.toString(36).toUpperCase(),userId:null,locale:input.language||(locale==='fr'?'fr':'en'),name,email,phone,eventType:title,
    preferredDate:prospect?'':preferredDate,eventTime:'',guests,address,location:[address.line1,address.city,address.province,address.postal].filter(Boolean).join(', '),
    servicePath:'expert',inventoryItems:[],customKit:null,expertBrief:message,message,contactPreference:email?'email':'phone',status:'nouvelle',
    adminNote:'',quoteAmount:0,quoteDescription:'',quotePaymentStatus:'not_created',quoteDetails:{company},createdAt:at,updatedAt:at,
    crmManualRequest:true,crmProspectOnly:prospect,source:'manual',crm:{status:'new',owner:actor.email,ownerUserId:String(actor.userId),createdBy:actor.email,updatedBy:actor.email,updatedAt:at,
      statusHistory:[{status:'new',at,by:actor.email}],tasks:[],activities:[]}};
  return row;
}
// Map a canonical inquiry to the configured event pipeline. Never write a
// payment or pipeline outcome as a side effect of displaying the board.
function eventStage(row,configured,current){
  const state=stage(row);
  const target={new:'new',working:row.crmProjectDraft?.version||row.status==='devis préparé'||row.crm?.status==='qualified'?'qualified':'contacted',
    quote:'quoted',payment:'payment',paid:row.quoteConfirmedAt?'booked':'payment',closed:'lost'}[state];
  const outcome=target==='booked'?'won':target==='lost'?'lost':'open';
  const targetStage=configured.find(s=>s.id===target&&s.outcome===outcome)||
    configured.find(s=>s.outcome===outcome)||configured[0];
  const currentIndex=configured.findIndex(s=>s.id===current);
  const nextIndex=configured.findIndex(s=>s.id===targetStage?.id);
  if(currentIndex>=0&&state!=='closed'&&state!=='paid'&&
    (configured[currentIndex].outcome!=='open'||currentIndex>=nextIndex))return current;
  return targetStage?.id||current||'';
}
function combine(db,records,configured,options={}){
  const {canRead=()=>false,ownerOf=()=>null,term='',ownerId='',sort='recent'}=options;
  const events=new Map((db.eventRequests||[]).map(row=>[String(row.id),row]));
  const hidden=crm.hiddenCrmLeadKeys(db);
  const linked=new Map(),output=[];
  const matches=(...values)=>!term||values.some(v=>String(v||'').toLowerCase().includes(term));
  const ownerMatches=owner=>!ownerId||String(owner?.id||'')===ownerId;
  for(const record of records){
    const event=record.eventId&&events.get(String(record.eventId));
    if(event){
      if(!canRead(event)||hidden.has('event:'+event.id))continue;
      linked.set(String(event.id),record);
    }else if(matches(record.name,record.details?.interest)&&ownerMatches({id:record.ownerId})){
      output.push(record);
    }
  }
  for(const event of events.values()){
    if(!canRead(event)||hidden.has('event:'+event.id))continue;
    const record=linked.get(String(event.id)),owner=ownerOf(event.crm||{});
    if(!matches(event.name,event.email,event.reference,event.eventType,record?.name)||
      !ownerMatches(record?{id:record.ownerId}:owner))continue;
    const amount=event.quoteRevision||event.quoteAmount?Math.round(Number(event.quoteAmount||0)*100):record?.details?.amountCents;
    output.push({...record,id:record?.id||String(event.id),kind:'opportunity',pipeline:'event',
      pipelineStage:eventStage(event,configured,record?.pipelineStage),requestOnly:!record,eventId:String(event.id),
      name:event.eventType||record?.name||event.name||event.reference,customerName:event.name||'',reference:event.reference||'',
      owner:record?.owner||(owner?{name:owner.name,email:owner.email}:null),ownerId:record?.ownerId||owner?.id,
      details:{...(record?.details||{}),amountCents:amount??null},
      quoteStatus:event.quoteStage||record?.quoteStatus||'',paymentStatus:event.quotePaymentStatus||record?.paymentStatus||'',
      updatedAt:record?.updatedAt||event.updatedAt||event.createdAt||'',createdAt:event.createdAt||record?.createdAt||''});
  }
  const value=r=>Number(r.details?.amountCents||0);
  output.sort((a,b)=>{
    if(sort==='value')return value(b)-value(a)||String(a.id).localeCompare(String(b.id));
    if(sort==='name')return String(a.name).localeCompare(String(b.name))||String(a.id).localeCompare(String(b.id));
    if(sort==='action')return String(a.details?.followUpOn||'9999').localeCompare(String(b.details?.followUpOn||'9999'))||String(a.id).localeCompare(String(b.id));
    return String(b.updatedAt||'').localeCompare(String(a.updatedAt||''))||String(a.id).localeCompare(String(b.id));
  });
  const stageTotals={};
  for(const row of output){const total=stageTotals[row.pipelineStage]||={count:0,valueCents:0};total.count++;total.valueCents+=value(row);}
  return {records:output,stageTotals};
}
// Unified UI stages; underlying financial records and pipeline contracts stay intact.
const leadStages=[
 {id:'prospect',en:'New lead',fr:'Nouveau prospect',outcome:'open'},
 {id:'new',en:'Request received',fr:'Demande reçue',outcome:'open'},
 {id:'discussion',en:'In discussion',fr:'En discussion',outcome:'open'},
 {id:'quoted',en:'Quote sent',fr:'Devis envoyé',outcome:'open'},
 {id:'payment',en:'Awaiting payment',fr:'En attente de paiement',outcome:'open'},
 {id:'won',en:'Confirmed / won',fr:'Confirmé / gagné',outcome:'won'},
 {id:'lost',en:'Closed / lost',fr:'Fermé / perdu',outcome:'lost'},
];
function leadStage(row,event){
 const details=row?.details||{},real=row?.actualPipelineStage||row?.pipelineStage||'';
 const payment=row?.paymentStatus||'',quote=row?.quoteStatus||'';
 if(event){
   const actual=stage(event);
   if(actual==='closed')return 'lost';
   if(actual==='paid')return 'won';
   if(actual==='payment')return 'payment';
   if(actual==='quote')return 'quoted';
   if(details.stage==='lost'||real==='lost')return 'lost';
   if(event.crmProspectStage==='lost')return 'lost';
   if(event.crmProspectOnly)return 'prospect';
   if(['contacted','qualified','negotiation','interested','meeting'].includes(real)||actual==='working')return 'discussion';
   return 'new';
 }
 if(payment==='refunded'||real==='lost'||details.stage==='lost'||details.stage==='refunded')return 'lost';
 if(payment==='paid'||['won','booked','signed'].includes(real)||details.stage==='won')return 'won';
 if(payment==='pending'||payment==='processing'||quote==='accepted'||real==='payment'||real==='confirmed')return 'payment';
 if(['issued','sent','viewed','modification_requested'].includes(quote)||['quoted','proposed'].includes(real))return 'quoted';
 if(['contacted','qualified','negotiation','interested','meeting'].includes(real)||['contacted','qualified','negotiation'].includes(details.stage))return 'discussion';
 if(row?.kind==='lead'||(row?.sourceLeadId&&!details.interest&&!quote&&(!real||real==='new'))||(row?.manualId&&!details.interest&&!quote&&(!real||real==='new')))return details.interest?'new':'prospect';
 return details.interest||row?.kind==='opportunity'?'new':'prospect';
}
// Category is separate from the financial pipeline. Website and legacy
// customer inquiries always remain customer leads, including bridges that
// use the product quote engine.
function leadCategory(row){
 if(row.eventId||row.manualId)return 'event';
 const category=row.category||row.details?.crmLeadCategory||row.pipeline||'event';
 return ['event','product','partnership'].includes(category)?category:'event';
}
function unified(db,records,options={}){
 const {canRead=()=>false,ownerOf=()=>null,term='',ownerId='',sort='recent',activityFilter='',stageFilter='',visibility='active',period='',today=new Date().toISOString().slice(0,10)}=options;
 const hidden=crm.hiddenCrmLeadKeys(db),linked=new Map(),manuals=new Map(),rows=[];
 const matches=(...values)=>!term||values.some(v=>String(v||'').toLowerCase().includes(term));
 const ownerMatches=id=>!ownerId||String(id||'')===ownerId;
 function add(row,event){
   if(!matches(row.name,row.customerName,row.reference,row.details?.email,row.details?.phone,row.details?.interest,row.company)||!ownerMatches(row.ownerId))return;
   if(period&&String(row.createdAt||'').slice(0,10)<period)return;
   const facts=row.prospecting||{},activities=event?.crm?.activities||[];
   const latest=(...values)=>values.filter(Boolean).map(v=>new Date(v)).filter(v=>Number.isFinite(+v)).sort((a,b)=>b-a)[0]?.toISOString()||'';
   const lastContact=latest(facts.lastContact,event?.crmProspectContactedAt,...activities.filter(a=>['reached','email_sent','meeting_done','no_answer'].includes(a.outcome)).map(a=>a.at||a.createdAt));
   const lastReply=latest(facts.lastReply,...activities.filter(a=>['reply','replied','customer_replied'].includes(a.outcome)).map(a=>a.at||a.createdAt));
   const followUp=[facts.followUp,row.details?.followUpOn,...(event?.crm?.tasks||[]).filter(t=>t.status==='open').map(t=>t.dueAt)].filter(Boolean).map(v=>String(v).slice(0,10)).sort()[0]||'';
   const status=event?.crmProspectStage==='interested'?'interested':event?.crmProspectStage==='contacted'||lastContact||lastReply?'contacted':'';
   const prospecting={lastContact,lastReply,followUp,status,awaitingReply:Boolean(lastContact&&(!lastReply||lastContact>lastReply))};
   const enriched={...row,prospecting};
   rows.push({...enriched,actualPipelineStage:row.pipelineStage||'',pipelineStage:leadStage(enriched,event)});
 }
 for(const row of records){
   if(row.eventId){linked.set(String(row.eventId),row);continue;}
   if(row.manualId){manuals.set(String(row.manualId),row);continue;}
   if(visibility!=='archived'&&leadCategory(row)==='event')add(row);
 }
 for(const event of db.eventRequests||[]){
   const archived=hidden.has('event:'+event.id);
   if(!canRead(event)||(visibility==='archived'?!archived:archived))continue;
   const record=linked.get(String(event.id)),owner=ownerOf(event.crm||{});
   if(!matches(event.name,event.email,event.phone,event.reference,event.eventType,event.quoteDetails?.company,event.crmProjectDraft?.quoteDetails?.company,record?.name))continue;
   const amount=event.quoteRevision||event.quoteAmount?Math.round(Number(event.quoteAmount||0)*100):record?.details?.amountCents;
   add({...record,id:record?.id||String(event.id),kind:'opportunity',pipeline:record?.pipeline||'event',requestOnly:!record,eventId:String(event.id),
     name:event.eventType||event.name||event.reference,customerName:event.name||'',company:event.crmProjectDraft?.quoteDetails?.company||event.quoteDetails?.company||'',reference:event.reference||'',prospectOnly:Boolean(event.crmProspectOnly),archived,canArchive:Boolean(event.crmManualRequest&&!event.quoteRevision&&!event.quotePaidAt&&!event.paymentTokenHash&&!event.paymentReference&&!event.quotePaymentSetup),
     owner:record?.owner||(owner?{name:owner.name,email:owner.email}:null),ownerId:record?.ownerId||owner?.id,
     details:{...(record?.details||{}),email:event.email||'',phone:event.phone||'',amountCents:amount??null},
     quoteStatus:event.quoteStage||record?.quoteStatus||'',paymentStatus:event.quotePaymentStatus||record?.paymentStatus||'',paidRevenueCents:!event.isTest?Math.round(crm.netEvent(event)*100):0,
     updatedAt:event.updatedAt||record?.updatedAt||event.createdAt||'',createdAt:event.createdAt||record?.createdAt||''},event);
 }
 for(const manual of db.crmLeads||[]){
   if(visibility==='archived'||manual.convertedEventRequestId||!canRead(manual)||hidden.has('manual:'+manual.id))continue;
   const record=manuals.get(String(manual.id)),owner=ownerOf(manual.crm||{});
   const status=manual.crm?.status||'new';
   const legacyStage={contacted:'contacted',qualified:'qualified',quote_sent:'quoted',follow_up:'quoted',won:'won',lost:'lost',refunded:'lost'}[status]||'';
   add({...record,id:record?.id||String(manual.id),kind:record?'opportunity':'lead',manualId:String(manual.id),requestOnly:!record,
     name:manual.title||manual.name,customerName:manual.name||'',reference:manual.reference||'',
     owner:record?.owner||(owner?{name:owner.name,email:owner.email}:null),ownerId:record?.ownerId||owner?.id,
     pipelineStage:record?.pipelineStage||legacyStage,details:{...(record?.details||{}),email:manual.email,phone:manual.phone,interest:manual.eventType||record?.details?.interest,stage:status,amountCents:record?.details?.amountCents??null},
     createdAt:manual.createdAt,updatedAt:record?.updatedAt||manual.updatedAt||manual.createdAt});
 }
 const value=row=>Number(row.details?.amountCents||0);
 rows.sort((a,b)=>{
   if(sort==='value')return value(b)-value(a)||String(a.id).localeCompare(String(b.id));
   if(sort==='name')return String(a.name).localeCompare(String(b.name))||String(a.id).localeCompare(String(b.id));
   if(sort==='action')return String(a.prospecting.followUp||'9999').localeCompare(String(b.prospecting.followUp||'9999'))||String(a.id).localeCompare(String(b.id));
   return String(b.updatedAt||'').localeCompare(String(a.updatedAt||''))||String(a.id).localeCompare(String(b.id));
 });
 const stats={total:rows.length,contacted:0,replied:0,awaitingReply:0,followUps:0,overdue:0,quoted:0,won:0,revenueCents:0};
 for(const row of rows){
   const a=row.prospecting,active=!['won','lost'].includes(row.pipelineStage);
   if(a.lastContact||a.lastReply)stats.contacted++;
   if(a.lastReply)stats.replied++;
   if(active&&a.awaitingReply)stats.awaitingReply++;
   if(active&&a.followUp){stats.followUps++;if(a.followUp<today)stats.overdue++;}
   if(['quoted','payment','won'].includes(row.pipelineStage))stats.quoted++;
   if(row.pipelineStage==='won')stats.won++;
   stats.revenueCents+=row.paidRevenueCents||0;
 }
 const filtered=rows.filter(row=>{
   const a=row.prospecting,active=!['won','lost'].includes(row.pipelineStage);
   // Preserve existing saved views that used the two temporary stage IDs.
   if(stageFilter&&(['contacted','interested'].includes(stageFilter)?!active||a.status!==stageFilter:row.pipelineStage!==stageFilter))return false;
   return !activityFilter||({contacted:active&&Boolean(a.lastContact||a.lastReply||a.status==='contacted'),interested:active&&a.status==='interested',untouched:active&&!a.lastContact&&!a.lastReply,waiting:active&&a.awaitingReply,
      replied:active&&Boolean(a.lastReply),followup:active&&Boolean(a.followUp),overdue:active&&Boolean(a.followUp&&a.followUp<today),
      nofollowup:active&&!a.followUp,active,closed:!active})[activityFilter]===true;
 });
 const stageTotals={};
 for(const row of filtered){const total=stageTotals[row.pipelineStage]||={count:0,valueCents:0};total.count++;total.valueCents+=value(row);}
 return {records:filtered,stageTotals,stages:leadStages,stats};
}
module.exports={stage,board,create,stages,eventStage,combine,leadStage,leadCategory,unified,leadStages};
