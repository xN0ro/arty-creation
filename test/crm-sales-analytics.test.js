'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {analytics,filters,dayKey}=require('../crm-sales-analytics');
const now=new Date('2026-12-11T16:00:00Z');
const refund={id:'r1',stripeRefundId:'re_fixture',status:'succeeded',amount:10};
function fixture(){return {users:[{id:1,name:'Owner',email:'owner@example.test',role:'admin'},{id:2,name:'Rep',email:'rep@example.test'}],adminEmails:['owner@example.test'],orders:[
 {id:'WEB',paymentStatus:'paid',total:100,paidAt:'2026-11-30T19:00:00Z',paymentProvider:'stripe',paymentReference:'pi_web',customer:{name:'Fixture'},items:[{type:'kit',name:'Kit'}],refunds:[refund],refundedTotal:10},
 {id:'ARTY-Q-quote',crmQuoteId:'quote',paymentStatus:'paid',total:50,paidAt:'2026-12-11T01:00:00Z',paymentReference:'pi_quote',items:[{type:'kit'}]},
 {id:'MIX',paymentStatus:'paid',total:80,paidAt:'2026-12-10T19:00:00Z',paymentReference:'pi_mix',items:[{type:'kit'},{type:'event-ticket'}]},
 {id:'TEST',isTest:true,paymentStatus:'paid',total:999,paidAt:'2026-12-10T19:00:00Z'},
 {id:'UNPAID',paymentStatus:'pending',total:999,createdAt:'2026-12-11'},
 {id:'LEGACY',paymentStatus:'paid',total:20,createdAt:'2026-10-01'},
 ],refunds:[{...refund,orderId:'WEB'}],events:[{id:7,title:'Workshop'}],bookings:[{id:'B1',eventId:7,sourceOrderId:'MIX',paymentStatus:'paid',total:40},{id:'B2',eventId:7,paymentMethod:'e_transfer',paymentStatus:'paid',total:30,bookedAt:'2026-12-11T14:00:00Z',manualPayment:{amount:30,confirmedBy:'owner@example.test'}},{id:'B3',eventId:7,paymentMethod:'e_transfer',paymentStatus:'paid',total:90,status:'cancelled'}],eventRequests:[{id:7,quotePaidAt:'2026-12-11T14:00:00Z',paymentAmountReceived:200,crm:{ownerUserId:2}},{id:8,quotePaidAt:'2026-12-11T14:00:00Z',quoteAmount:80,paymentReference:'pi_mix'}]};}
const report=(query={},db=fixture(),attribution={available:true,quoteOwners:new Map([['quote','2']])})=>analytics(db,query,attribution,now);
test('all-time totals include direct sales, quotes, mixed orders, private events and verified Interac once',()=>{
 const r=report();assert.equal(r.totals.count,6);assert.equal(r.totals.grossCents,48000);assert.equal(r.totals.refundedCents,1000);assert.equal(r.totals.netCents,47000);assert.equal(r.records.find(x=>x.id==='LEGACY').dateEstimated,true);
 assert.equal(r.people.find(x=>x.id==='person:2').netCents,25000);assert.equal(r.people.find(x=>x.id==='unassigned').netCents,22000);
 assert.doesNotMatch(JSON.stringify(r),/pi_web|re_fixture|paymentReference|confirmedBy/);
});
test('date ranges are Toronto-local; filters affect totals, breakdown and transaction table together',()=>{
 assert.equal(dayKey('2026-12-11T01:00:00Z'),'2026-12-10');
 assert.equal(report({range:'today'}).totals.netCents,23000);
 assert.equal(report({range:'custom',from:'2026-11-01',to:'2026-11-30'}).totals.netCents,9000);
 assert.equal(report({range:'month',source:'mixed'}).totals.netCents,8000);
 assert.equal(report({person:'person:2'}).totals.netCents,25000);
 assert.equal(report({method:'interac'}).totals.netCents,3000);
 assert.equal(report({status:'partial'}).totals.netCents,9000);
 assert.equal(report({q:'Fixture'}).totalRecords,1);
 assert.equal(report({mode:'test'}).totals.grossCents,99900);
 assert.throws(()=>filters({range:'custom',from:'2026-02-30',to:'2026-03-01'},now));
 assert.throws(()=>filters({source:'bad'},now));
});
test('unavailable quote ownership is explicit and does not reduce sales totals',()=>{
 const r=report({},fixture(),{available:false});assert.equal(r.totals.netCents,47000);assert.equal(r.warnings.assignmentUnavailable,true);assert.equal(r.people.find(p=>p.id==='unavailable').netCents,5000);
});
test('paid undated rows appear in all-time totals only; pagination does not change totals',()=>{
 const db={orders:Array.from({length:45},(_,i)=>({id:'sale-'+i,paymentStatus:'paid',total:1,...(i?{paidAt:'2026-12-10'}:{})}))};
 const r=report({page:2},db);assert.equal(r.totals.count,45);assert.equal(r.records.length,5);assert.equal(r.warnings.unknownDates,1);assert.equal(report({range:'month'},db).totals.count,44);
});
