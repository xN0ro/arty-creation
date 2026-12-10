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
module.exports={stage,board,create,stages};
