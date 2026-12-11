'use strict';
const {confirmedPayment}=require('./stripe-reconciliation');
const {confirmedManualSales}=require('./sales-reporting');
const cents=value=>Math.max(0,Math.round((Number(value)||0)*100));
const clean=(v,max=240)=>String(v??'').slice(0,max);
const isTest=row=>Boolean(row?.isTest||row?.crmTestQuote||row?.paymentEnvironment==='test'||row?.crmQuotePaymentEnvironment==='test');
const status=row=>String(row.providerStatus||row.status||'');
function pageRows(rows,query={}){
  const page=Number(query.page||1);if(!Number.isSafeInteger(page)||page<1||page>10000)throw Error('Invalid page');
  return {records:rows.slice((page-1)*40,page*40),more:rows.length>page*40};
}
function modeMatches(row,mode){return mode==='all'||isTest(row)===(mode==='test');}
function modeValue(query,fallback='all'){const mode=String(query.mode||fallback);if(!['all','test','live'].includes(mode))throw Error('Invalid payment mode');return mode;}
function eventFor(db,b){
  const event=(db.events||[]).find(e=>String(e.id)===String(b.eventId));
  if(!event)return null;
  if(b.eventUid&&event.uid)return String(b.eventUid)===String(event.uid)?event:null;
  const created=Date.parse(event.createdAt),booked=Date.parse(b.bookedAt);
  return Number.isFinite(created)&&Number.isFinite(booked)&&booked<created-1000?null:event;
}
function bookingDirectory(db,query={},owner=false){
  const q=clean(query.q,120).toLowerCase().trim(),mode=modeValue(query);
  const method=String(query.method||'all');if(!['all','interac','online'].includes(method))throw Error('Invalid payment method');
  const orders=new Map((db.orders||[]).map(o=>[String(o.id),o]));
  const rows=(db.bookings||[]).map(b=>{
    const event=eventFor(db,b),order=orders.get(String(b.sourceOrderId||''));
    const manual=b.paymentMethod==='e_transfer'&&!b.sourceOrderId;
    return {id:clean(b.id),eventId:b.eventId,eventTitle:clean(event?.title||b.eventName||'Public event'),eventDate:event?.date||b.date||'',name:clean(b.name||b.customer?.name),email:clean(b.email||b.customer?.email),guests:Number(b.guests)||0,status:clean(b.status),paymentStatus:clean(b.paymentStatus||order?.paymentStatus),method:manual?'interac':'online',totalCents:cents(b.manualPayment?.amount??b.total),isTest:isTest(b)||isTest(order),orderId:order?String(order.id):'',date:b.manualPayment?.confirmedAt||b.bookedAt||'',...(owner&&manual?{reference:clean(b.manualPayment?.reference||b.paymentReference,100)}:{})};
  }).filter(row=>modeMatches(row,mode)&&(method==='all'||row.method===method)&&(!q||[row.id,row.eventTitle,row.name,row.email,row.orderId].some(v=>String(v||'').toLowerCase().includes(q)))).sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  return pageRows(rows,query);
}
function refunds(db){
  const orders=new Map((db.orders||[]).map(o=>[String(o.id),o])),seen=new Set(),rows=[];
  function add(raw,target,kind){
    if(!raw||!target)return;
    const key=String(raw.stripeRefundId||raw.providerId||raw.id||'');if(key&&seen.has(key))return;if(key)seen.add(key);
    rows.push({id:clean(raw.id||key),kind,recordId:String(target.id),reference:clean(target.reference||target.id),name:clean(kind==='order'?target.customer?.name:target.name),status:status(raw),amountCents:cents(raw.amount),date:raw.completedAt||raw.createdAt||'',createdAt:raw.createdAt||'',isTest:isTest(target),reason:clean(raw.reason,450)});
  }
  for(const raw of db.refunds||[])add(raw,orders.get(String(raw.orderId)),'order');
  for(const order of db.orders||[])for(const raw of order.refunds||[])add(raw,order,'order');
  for(const event of db.eventRequests||[])for(const raw of event.quoteRefunds||[])add(raw,event,'event');
  return rows.sort((a,b)=>String(b.date).localeCompare(String(a.date)));
}
function refundDirectory(db,query={}){
  const q=clean(query.q,120).toLowerCase().trim(),mode=modeValue(query),state=String(query.status||'all');
  if(!['all','succeeded','pending','creating','requires_action','failed','canceled'].includes(state))throw Error('Invalid refund status');
  return pageRows(refunds(db).filter(r=>modeMatches(r,mode)&&(state==='all'||r.status===state)&&(!q||[r.recordId,r.reference,r.name,r.id].some(v=>v.toLowerCase().includes(q)))),query);
}
function monthKey(value){if(!value)return '';const dt=new Date(value);if(!Number.isFinite(dt.getTime()))return '';const p=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit'}).formatToParts(dt);return p.find(x=>x.type==='year').value+'-'+p.find(x=>x.type==='month').value;}
function financeReport(db,query={}){
  const month=String(query.month||monthKey(new Date()));if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw Error('Invalid month');
  const mode=modeValue(query,'live'),inMonth=value=>monthKey(value)===month;
  const groups={orders:{capturedCents:0,count:0},privateEvents:{capturedCents:0,count:0},interac:{capturedCents:0,count:0,admissions:0}};
  const paymentRefs=new Set();
  for(const order of db.orders||[]){if(!modeMatches(order,mode)||!confirmedPayment(order)||!inMonth(order.paymentCapturedAt||order.paidAt))continue;if(order.paymentReference){if(paymentRefs.has(order.paymentReference))continue;paymentRefs.add(order.paymentReference);}groups.orders.capturedCents+=cents(order.stripe?.amountReceived??order.total);groups.orders.count++;}
  for(const row of db.eventRequests||[]){if(!modeMatches(row,mode)||!row.quotePaidAt||!inMonth(row.quotePaidAt))continue;if(row.paymentReference){if(paymentRefs.has(row.paymentReference))continue;paymentRefs.add(row.paymentReference);}groups.privateEvents.capturedCents+=cents(row.paymentAmountReceived??row.quoteAmount);groups.privateEvents.count++;}
  if(mode!=='test')for(const row of confirmedManualSales(db)){if(!inMonth(row.paidAt))continue;groups.interac.capturedCents+=cents(row.amount);groups.interac.count++;groups.interac.admissions+=row.admissions;}
  const records=refunds(db).filter(row=>modeMatches(row,mode)&&inMonth(row.date));
  const capturedCents=Object.values(groups).reduce((n,r)=>n+r.capturedCents,0),refundedCents=records.filter(r=>r.status==='succeeded').reduce((n,r)=>n+r.amountCents,0),pendingCents=records.filter(r=>['pending','creating','requires_action'].includes(r.status)).reduce((n,r)=>n+r.amountCents,0);
  return {month,mode,groups,capturedCents,refundedCents,pendingCents,netCents:capturedCents-refundedCents};
}
module.exports={isTest,bookingDirectory,refundDirectory,financeReport,monthKey};
