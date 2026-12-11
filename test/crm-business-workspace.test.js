'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {bookingDirectory,financeReport,refundDirectory,monthKey}=require('../crm-business-workspace');
const stamp='2026-12-11T16:00:00Z';
test('public ticket sales preserve manual and online bookings without exposing payment secrets',()=>{
 const db={events:[{id:1,title:'Workshop'}],orders:[{id:'O1',isTest:true}],bookings:[{id:'B1',eventId:1,sourceOrderId:'O1',bookedAt:stamp,total:49,tickets:[{code:'secret-code'}]},{id:'B2',eventId:1,paymentMethod:'e_transfer',paymentReference:'secret-reference',paymentStatus:'paid',bookedAt:stamp,total:60}]};
 const view=bookingDirectory(db,{mode:'all'},false);assert.equal(view.records.length,2);assert.equal(view.records.find(r=>r.id==='B1').isTest,true);assert.doesNotMatch(JSON.stringify(view),/secret-code|secret-reference/);
 assert.equal(bookingDirectory(db,{method:'interac'},true).records[0].reference,'secret-reference');
});
test('finance separates paid orders, private quotes and manual transfers, deduplicates refund records and excludes tests',()=>{
 const refund={id:'R1',stripeRefundId:'re_1',orderId:'O1',amount:5,providerStatus:'succeeded',createdAt:stamp};
 const db={orders:[{id:'O1',paymentStatus:'paid',paidAt:stamp,total:50,refunds:[refund]},{id:'O2',paymentStatus:'paid',paidAt:stamp,total:100,isTest:true}],refunds:[refund],eventRequests:[{id:1,quotePaidAt:stamp,quoteAmount:100,quoteRefunds:[]}],bookings:[{id:'B1',eventId:1,paymentMethod:'e_transfer',paymentStatus:'paid',bookedAt:stamp,total:25,guests:2},{id:'B2',sourceOrderId:'O1',paymentMethod:'e_transfer',paymentStatus:'paid',bookedAt:stamp,total:25}]};
 const report=financeReport(db,{month:'2026-12',mode:'live'});assert.equal(report.capturedCents,17500);assert.equal(report.refundedCents,500);assert.equal(report.netCents,17000);assert.equal(report.groups.interac.count,1);
 assert.equal(refundDirectory(db,{}).records.length,1);
 assert.equal(financeReport(db,{month:'2026-12',mode:'test'}).capturedCents,10000);
 assert.equal(monthKey('2026-12-01T01:00:00Z'),'2026-11');
});
test('invalid listing filters and financial months are rejected',()=>{assert.throws(()=>bookingDirectory({},{page:-1}));assert.throws(()=>refundDirectory({},{mode:'bad'}));assert.throws(()=>financeReport({},{month:'2026-99'}));});
