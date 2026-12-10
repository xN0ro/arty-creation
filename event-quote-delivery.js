'use strict';

// Durable, single-flight delivery stored with the issued quote. An interrupted
// send is ambiguous: don't automatically send a second email with a new PDF.
function createQuoteDelivery({read,mutate,claim,send,onSent,enabled=()=>true,log=()=>{}}){
 let running=false, timer=null, scheduled=false;
 const same=(row,job)=>row&&row.id===job.id&&row.quoteRevision===job.revision&&row.paymentTokenHash===job.token&&row.quoteEmailDelivery?.status==='sending';
 const select=()=>{
  const db=read();
  const row=(db.eventRequests||[]).find(x=>x.quoteEmailDelivery?.status==='queued'&&x.quoteEmailDelivery.revision===x.quoteRevision&&x.status!=='fermée');
  return row?{id:row.id,revision:row.quoteRevision,token:row.paymentTokenHash}:null;
 };
 function recover(){
  mutate(db=>{
   let changed=false;
   for(const row of db.eventRequests||[]){
    const state=row.quoteEmailDelivery;
    if(state?.status==='sending'&&state.revision===row.quoteRevision){
     row.quoteEmailDelivery={...state,status:'requires_review',finishedAt:new Date().toISOString()};
     changed=true;
    }
   }
   return changed?undefined:false;
  });
 }
 async function drain(){
  if(running||!enabled())return false;
  running=true;
  let release;
  try{
   const job=select();
   if(!job)return false;
   release=claim(job.id);
   if(!release)return false;
   const planned=mutate(db=>{
    const row=(db.eventRequests||[]).find(x=>x.id===job.id);
    if(!row||row.quoteRevision!==job.revision||row.paymentTokenHash!==job.token||row.quoteEmailDelivery?.status!=='queued'||row.status==='fermée')return false;
    // Mark as sending durably before contacting the provider. A process restart
    // can distinguish an untouched job from an ambiguous provider submission.
    row.quoteEmailDelivery={...row.quoteEmailDelivery,status:'sending',startedAt:new Date().toISOString()};
    // No artwork, order history or database snapshot is retained during delivery.
    const {customKit,inventoryItems,quoteHistory,crmProjectDraft,crmRequestDetailsDraft,...rest}=row;
    return {actor:row.quoteEmailDelivery.actor||'system:quote-email',
     request:{...rest,customKit:customKit?{productLabel:customKit.productLabel,sizeLabel:customKit.sizeLabel,quantity:customKit.quantity}:null,
      inventoryItems:(inventoryItems||[]).map(x=>({name:x.name,quantity:x.quantity}))}};
   });
   if(!planned)return false;
   let result;
   try{result=await send(planned.request);}
   catch{result={status:'requires_review'};}
   if(result.status==='failed'&&(result.deliveryUncertain||!result.providerStatus))result={...result,status:'requires_review'};
   mutate(db=>{
    const row=(db.eventRequests||[]).find(x=>x.id===job.id);
    if(!same(row,job))return false;
    row.quoteEmailDelivery={...row.quoteEmailDelivery,status:result.status,providerId:result.id||'',error:String(result.error||'').slice(0,300),
      finishedAt:new Date().toISOString(),sentAt:result.status==='sent'?new Date().toISOString():''};
    // Don't push an accepted/paid/declined quote backwards when a slow email completes.
    if(result.status==='sent'&&['sent','viewed','modification_requested'].includes(row.quoteStage))onSent(db,row,planned.actor);
   });
   log('quote_email_finished',result.status);
   return true;
  }finally{release?.();running=false;}
 }
 function kick(){
  if(scheduled||running||!enabled())return;
  scheduled=true;
  setImmediate(()=>{scheduled=false;drain().catch(()=>log('quote_email_error','requires_review'));}).unref();
 }
 function start(){
  if(timer)return;
  recover();
  timer=setInterval(kick,15000);timer.unref();
  kick();
 }
 function stop(){if(timer)clearInterval(timer);timer=null;}
 return {drain,recover,kick,start,stop};
}
module.exports={createQuoteDelivery};
