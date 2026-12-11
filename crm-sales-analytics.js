'use strict';
// Transaction-cohort analytics. Read-only; never calls payment providers.
// One capture per order, private quote or confirmed standalone Interac booking.
const {confirmedPayment}=require('./stripe-reconciliation');
const {confirmedManualSales}=require('./sales-reporting');
const {salesPeople,emailKey}=require('./crm-access');
const {isTest}=require('./crm-business-workspace');
const text=(v,max=160)=>String(v??'').slice(0,max);
const cents=v=>{const n=Math.round(Number(v??0)*100);return Number.isSafeInteger(n)&&n>=0?n:0;};
const validDate=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const dayFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'});
function dayKey(value){
 if(!value)return '';
 if(validDate(value))return value;
 const dt=new Date(value);if(!Number.isFinite(+dt))return '';
 const p=dayFormat.formatToParts(dt),get=t=>p.find(x=>x.type===t).value;
 return get('year')+'-'+get('month')+'-'+get('day');
}
function shift(day,n){const dt=new Date(day+'T00:00:00Z');dt.setUTCDate(dt.getUTCDate()+n);return dt.toISOString().slice(0,10);}
function monthEnd(month){const dt=new Date(month+'-01T00:00:00Z');dt.setUTCMonth(dt.getUTCMonth()+1);return shift(dt.toISOString().slice(0,10),-1);}
function filters(query={},now=new Date()){
 const today=dayKey(now),range=String(query.range||'all');
 let from='',to='';
 if(range==='today')from=to=today;
 else if(['7d','30d','90d'].includes(range)){from=shift(today,1-parseInt(range));to=today;}
 else if(range==='month'){from=today.slice(0,7)+'-01';to=monthEnd(today.slice(0,7));}
 else if(range==='year'){from=today.slice(0,4)+'-01-01';to=today.slice(0,4)+'-12-31';}
 else if(range==='custom'){from=String(query.from||'');to=String(query.to||'');if(!validDate(from)||!validDate(to)||from>to)throw Error('Invalid date range');}
 else if(range!=='all')throw Error('Invalid date range');
 const mode=String(query.mode||'live'),source=String(query.source||'all'),method=String(query.method||'all'),state=String(query.status||'all'),sort=String(query.sort||'newest'),person=text(query.person||'all',100),q=text(query.q,120).trim().toLowerCase(),page=Number(query.page||1);
 if(!['live','test','all'].includes(mode)||!['all','products','publicEvents','mixed','quotedOrders','privateEvents'].includes(source)||!['all','stripe','interac','complimentary','other'].includes(method)||!['all','paid','partial','refunded','pendingRefund','needsAttention'].includes(state)||!['newest','oldest','highest','lowest'].includes(sort)||!Number.isSafeInteger(page)||page<1||page>100000)throw Error('Invalid report filter');
 return {range,from,to,mode,source,method,status:state,sort,person,q,page};
}
function saleDate(row,kind){
 const candidates=kind==='event'?[row.quotePaidAt]:kind==='booking'?[row.manualPayment?.confirmedAt,row.bookedAt]:[row.paymentCapturedAt,row.paidAt,row.stripe?.confirmedAt];
 for(const value of candidates){const day=dayKey(value);if(day)return {day,estimated:false};}
 // Legacy confirmed sales sometimes lack a capture timestamp. Use creation date
 // as an explicitly marked estimate rather than silently losing the transaction.
 const day=dayKey(kind==='booking'?row.bookedAt:row.createdAt);
 return {day,estimated:Boolean(day)};
}
function orderSource(order){
 if(order.crmQuoteId)return 'quotedOrders';
 const items=Array.isArray(order.items)?order.items:[],tickets=items.some(x=>x.type==='event-ticket'||String(x.id||'').startsWith('event-ticket-')),other=items.some(x=>x.type!=='event-ticket'&&!String(x.id||'').startsWith('event-ticket-'));
 return tickets?(other?'mixed':'publicEvents'):'products';
}
function paymentMethod(row,kind){
 if(kind==='booking'||['e_transfer','interac'].includes(row.paymentMethod))return 'interac';
 if(row.paymentProvider==='complimentary'||row.paymentMethod==='complimentary'||(kind==='order'&&Number(row.total)===0&&!row.paymentReference))return 'complimentary';
 if(row.paymentProvider==='stripe'||row.paymentMethod==='stripe'||String(row.paymentReference||'').startsWith('pi_')||row.stripe)return 'stripe';
 return 'other';
}
function analytics(db,query={},attribution={},now=new Date()){
 const f=filters(query,now),people=new Map(salesPeople(db).map(p=>[String(p.id),text(p.name||p.email)]));
 const emailOwners=new Map(salesPeople(db).map(p=>[emailKey(p.email),String(p.id)]));
 // Owner IDs come only from explicit sale assignments, not from customer
 // ownership, the person who received an Interac transfer, or whoever views it.
 function assignee(value,email){
   const id=text(value||emailOwners.get(emailKey(email))||'',90);
   if(!id)return 'unassigned';
   if(!people.has(id)){const user=(db.users||[]).find(u=>String(u.id)===id);people.set(id,user?text(user.name||user.email):'Former / unknown assignee');}
   return 'person:'+id;
 }
 const quoteOwners=attribution.quoteOwners instanceof Map?attribution.quoteOwners:new Map();
 const refundByOrder=new Map();
 for(const r of db.refunds||[]){const id=String(r.orderId||'');if(!refundByOrder.has(id))refundByOrder.set(id,[]);refundByOrder.get(id).push(r);}
 const records=[],seenRefs=new Map(),seenIds=new Set();
 function add(row,kind,source,gross,owner,refunds=[],totalRefunded=0,totalPending=0){
   const id=text(row.id,200);if(!id||seenIds.has(kind+':'+id))return;
   seenIds.add(kind+':'+id);
   const test=isTest(row),ref=String(row.paymentReference||'');
   if(ref&&seenRefs.has(ref)){ // Cross-source duplicate: preserve stronger known assignment only.
     const prior=seenRefs.get(ref);
     if(prior.owner==='unassigned'&&owner!=='unassigned'&&owner!=='unavailable')prior.owner=owner;
     return;
   }
   let refunded=0,pending=0;const seen=new Set();
   for(const r of refunds){const key=String(r.stripeRefundId||r.providerId||r.id||'');if(key&&seen.has(key))continue;if(key)seen.add(key);const state=r.providerStatus||r.status;if(state==='succeeded')refunded+=cents(r.amount);else if(['pending','requires_action','creating'].includes(state))pending+=cents(r.amount);}
   // Persisted aggregate fields recover legacy refunds with no individual row.
   refunded=Math.min(gross,Math.max(refunded,cents(totalRefunded)));
   pending=Math.min(Math.max(0,gross-refunded),Math.max(pending,cents(totalPending)));
   const when=saleDate(row,kind);
   const state=gross>0&&refunded>=gross?'refunded':pending>0?'pendingRefund':row.paymentResolution?.required||row.paymentStatus==='refund_needed'?'needsAttention':refunded>0?'partial':'paid';
   const entry={id,kind,reference:text(row.reference||id,200),customer:text(row.customer?.name||row.name||row.customerName),label:text(kind==='event'?row.eventType:kind==='booking'?row.eventTitle:(row.items||[]).map(i=>i.name).filter(Boolean).slice(0,3).join(', '),220),source,method:paymentMethod(row,kind),owner,test,status:state,grossCents:gross,refundedCents:refunded,pendingCents:pending,netCents:gross-refunded,date:when.day,dateEstimated:when.estimated};
   records.push(entry);if(ref)seenRefs.set(ref,entry);
 }
 for(const row of db.orders||[]){
   if(!confirmedPayment(row))continue;
   const owner=row.crmQuoteId?(quoteOwners.has(String(row.crmQuoteId))?assignee(quoteOwners.get(String(row.crmQuoteId))):attribution.available===false?'unavailable':'unassigned'):assignee(row.crm?.ownerUserId,row.crm?.owner);
   add(row,'order',orderSource(row),cents(row.stripe?.amountReceived??row.total),owner,[...(row.refunds||[]),...(refundByOrder.get(String(row.id))||[])],row.refundedTotal,row.refundPendingTotal??row.pendingRefundTotal);
 }
 for(const row of db.eventRequests||[]){
   if(!row.quotePaidAt)continue;
   add(row,'event','privateEvents',cents(row.paymentAmountReceived??row.quoteAmount),assignee(row.crm?.ownerUserId,row.crm?.owner),row.quoteRefunds||[],row.quoteRefundedTotal,row.quoteRefundPendingTotal);
 }
 const bookingMap=new Map((db.bookings||[]).map(b=>[String(b.id),b]));
 for(const manual of confirmedManualSales(db)){const row=bookingMap.get(manual.id);if(!row)continue;add({...row,eventTitle:manual.eventTitle},'booking','publicEvents',cents(manual.amount),assignee(row.crm?.ownerUserId,row.crm?.owner),[],row.refundedTotal);}
 const labelOwner=id=>id==='unassigned'?'Unassigned':id==='unavailable'?'Assignment unavailable':people.get(id.slice(7))||'Former / unknown assignee';
 for(const r of records)r.ownerName=labelOwner(r.owner);
 const availablePeople=[...new Set([...people.keys()].map(id=>'person:'+id).concat(records.map(r=>r.owner)))].map(id=>({id,name:labelOwner(id)})).sort((a,b)=>a.name.localeCompare(b.name));
 const selected=records.filter(r=>(f.mode==='all'||r.test===(f.mode==='test'))&&(!f.from||r.date&&r.date>=f.from&&r.date<=f.to)&&(f.source==='all'||r.source===f.source)&&(f.method==='all'||r.method===f.method)&&(f.status==='all'||r.status===f.status)&&(f.person==='all'||r.owner===f.person)&&(!f.q||[r.reference,r.id,r.customer,r.label].some(v=>v.toLowerCase().includes(f.q))));
 const blank=()=>({count:0,grossCents:0,refundedCents:0,pendingCents:0,netCents:0});
 function sum(total,r){total.count++;for(const k of ['grossCents','refundedCents','pendingCents','netCents'])total[k]+=r[k];return total;}
 const totals=blank(),sources=new Map(),owners=new Map(),months=new Map();
 const span=f.from?Math.round((Date.parse(f.to)-Date.parse(f.from))/86400000)+1:Infinity;
 const granularity=span<=62?'day':'month';
 for(const r of selected){
   sum(totals,r);
   for(const [map,key] of [[sources,r.source],[owners,r.owner],[months,r.date?r.date.slice(0,granularity==='day'?10:7):'']]){if(!key)continue;const value=map.get(key)||blank();sum(value,r);map.set(key,value);}
 }
 // Fill gaps in the chart for bounded windows or reasonable historic spans.
 let start=f.from||[...months.keys()].sort()[0],end=f.to||[...months.keys()].sort().at(-1);
 if(start&&end){if(granularity==='month'){start=start.slice(0,7)+'-01';end=end.slice(0,7)+'-01';}
   let cursor=start;for(let i=0;cursor<=end&&i<240;i++){const key=cursor.slice(0,granularity==='day'?10:7);if(!months.has(key))months.set(key,blank());if(granularity==='day')cursor=shift(cursor,1);else{const d=new Date(cursor+'T00:00:00Z');d.setUTCMonth(d.getUTCMonth()+1);cursor=d.toISOString().slice(0,10);}}
 }
 const ordered=[...months.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([period,v])=>({period,...v}));
 selected.sort((a,b)=>f.sort==='highest'?b.netCents-a.netCents||b.date.localeCompare(a.date):f.sort==='lowest'?a.netCents-b.netCents||b.date.localeCompare(a.date):f.sort==='oldest'?(a.date||'9999').localeCompare(b.date||'9999'):b.date.localeCompare(a.date));
 const offset=(f.page-1)*40;
 return {filters:f,totals:{...totals,averageCents:totals.count?Math.round(totals.netCents/totals.count):0},sources:[...sources].map(([id,v])=>({id,...v})).sort((a,b)=>b.grossCents-a.grossCents),people:[...owners].map(([id,v])=>({id,name:labelOwner(id),...v})).sort((a,b)=>b.netCents-a.netCents),availablePeople,granularity,timeline:ordered,records:selected.slice(offset,offset+40),totalRecords:selected.length,more:offset+40<selected.length,warnings:{assignmentUnavailable:attribution.available===false&&records.some(r=>r.owner==='unavailable'),estimatedDates:selected.filter(r=>r.dateEstimated).length,unknownDates:records.filter(r=>!r.date&&(f.mode==='all'||r.test===(f.mode==='test'))).length}};
}
module.exports={analytics,filters,dayKey};
