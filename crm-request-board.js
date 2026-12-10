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
  const name=f.text(input.name,140),email=f.text(input.email,240).toLowerCase(),title=f.text(input.title,180);
  if(!name||!title||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))f.invalid();
  const phone=f.text(input.phone||'',80),company=f.text(input.company||'',180),message=f.text(input.message||'',3000);
  const preferredDate=f.date(input.preferredDate||''),guests=f.number(input.guests??1,1000);
  if(!guests)f.invalid();
  const a=f.object(input.address||{}),address=Object.fromEntries([['line1',240],['city',120],['province',80],['postal',30],['country',80]].map(([key,max])=>[key,f.text(a[key]||'',max)]));
  address.country||='Canada';
  const now=clock(),at=now.toISOString();
  let id=now.getTime();while((db.eventRequests||[]).some(row=>String(row.id)===String(id)))id++;
  const row={id,reference:'EVT-'+id.toString(36).toUpperCase(),userId:null,locale:locale==='fr'?'fr':'en',name,email,phone,eventType:title,
    preferredDate,eventTime:'',guests,address,location:[address.line1,address.city,address.province,address.postal].filter(Boolean).join(', '),
    servicePath:'expert',inventoryItems:[],customKit:null,expertBrief:message,message,contactPreference:'email',status:'nouvelle',
    adminNote:'',quoteAmount:0,quoteDescription:'',quotePaymentStatus:'not_created',quoteDetails:{company},createdAt:at,updatedAt:at,
    crmManualRequest:true,source:'manual',crm:{status:'new',owner:actor.email,ownerUserId:String(actor.userId),createdBy:actor.email,updatedBy:actor.email,updatedAt:at,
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
module.exports={stage,board,create,stages,eventStage,combine};
