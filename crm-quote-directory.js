'use strict';
const access=require('./crm-access');
const {clock}=require('./crm-workflow');
const {paymentRecorded}=require('./crm-pipeline-progress');

const includeTest=()=>process.env.ARTY_CRM_SYNTHETIC_REVIEW==='1';
function eventQuotes(db,actor,term=''){
  if(!access.has(actor,'leads')&&!access.has(actor,'events'))return [];
  const {owns}=access.forActor(db,actor);
  const today=clock().slice(0,10);
  return (db.eventRequests||[]).filter(event=>(access.has(actor,'events')||owns(event.crm||{}))&&
    (event.quoteRevision||event.quoteAmount||event.quoteSubtotal||event.quoteDescription)&&
    (!term||[event.id,event.name,event.eventType,event.reference,event.email].some(value=>String(value||'').toLowerCase().includes(term))))
    .map(event=>{
      const raw=event.quoteStage||'draft';
      const payment=paymentRecorded({...event,paymentCapturedAt:event.quotePaidAt,paymentStatus:event.quotePaymentStatus},includeTest());
      const state=event.quotePaymentStatus==='refunded'?'refunded':payment?'paid':
        ['cancelled','declined','expired'].includes(raw)?raw:
        raw==='modification_requested'?'changes':
        raw==='draft'?'draft':
        event.paymentLinkExpiresAt&&new Date(event.paymentLinkExpiresAt)<new Date()?'expired':
        event.quoteAgreement?.acceptedAt||['accepted','payment_pending','fully_paid','confirmed'].includes(raw)?'pending':raw;
      const when=event.paymentLinkCreatedAt||event.updatedAt||event.createdAt||today;
      return {id:String(event.id),pipeline:'event',title:event.eventType||event.name,customer:event.name,status:raw,state,
        payment:payment?'paid':event.quotePaymentStatus==='refunded'?'refunded':'',confirmed:Boolean(event.quoteConfirmedAt),
        totalCents:Math.round(Number(event.quoteAmount||0)*100),expiresOn:event.paymentLinkExpiresAt||'',
        date:Number.isFinite(Date.parse(when))?new Date(when).toISOString():new Date(today).toISOString(),reference:event.reference};
    });
}
function matchingState(state,filter){
  if(!filter)return true;
  if(filter==='sent')return ['sent','viewed','issued','changes','accepted','pending','paid'].includes(state);
  if(filter==='issued')return ['sent','viewed','issued'].includes(state);
  return filter===state;
}
function verifiedQuotePayments(db){
  return (db.orders||[]).filter(order=>order.crmQuoteId&&order.id==='ARTY-Q-'+order.crmQuoteId)
    .flatMap(order=>order.paymentStatus==='refunded'?[{id:order.crmQuoteId,payment:'refunded'}]:
      paymentRecorded(order,includeTest())?[{id:order.crmQuoteId,payment:'paid'}]:[]);
}
module.exports={eventQuotes,verifiedQuotePayments,matchingState};
