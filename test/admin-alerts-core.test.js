'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {getAlertSnapshot,markCategorySeen}=require('../admin-alerts-core');
const baseline='2026-11-12T12:00:00Z',later='2026-11-12T13:00:00Z';
const db=()=>({adminNotificationsBaselineAt:baseline,supportRequests:[{id:'S1',subject:'Help with website',createdAt:later,customer:{name:'Alice'},messages:[{role:'customer',at:later}]}],orders:[{id:'O1',paymentStatus:'paid',status:'payée',paidAt:later},{id:'O2',paymentStatus:'pending',createdAt:later},{id:'O3',paymentStatus:'paid',status:'payée',isTest:true,paidAt:later}],bookings:[{id:'B1',paymentStatus:'paid',paymentMethod:'e_transfer',manualPayment:{confirmedAt:later},bookedAt:later}],eventRequests:[{id:5,name:'Corporate',createdAt:later,crm:{owner:'sales@example.test'}}],crmLeads:[]});
const owner={role:'admin',userId:1,email:'owner@example.test'};
test('only confirmed sales and sales leads notify, with support handled separately',()=>{const x=getAlertSnapshot(db(),owner);assert.deepEqual(x.counts,{support:1,orders:2,crm:1});assert.equal(x.total,4)});
test('viewing a section clears that category only, separately for each user',()=>{const data=db(),x=getAlertSnapshot(data,owner);assert.equal(markCategorySeen(data,owner,'support',x.through.support),new Date(later).toISOString());assert.equal(getAlertSnapshot(data,owner).counts.support,0);assert.equal(getAlertSnapshot(data,owner).counts.orders,2);assert.equal(getAlertSnapshot(data,{role:'admin',userId:2}).counts.support,1)});
test('new customer reply reactivates an already viewed support ticket',()=>{const data=db(),x=getAlertSnapshot(data,owner);markCategorySeen(data,owner,'support',x.through.support);data.supportRequests[0].messages.push({role:'customer',at:'2026-11-12T14:00:00Z'});assert.equal(getAlertSnapshot(data,owner).counts.support,1)});
test('permissions keep support, orders, and CRM notifications isolated',()=>{const data=db();const support={role:'staff',userId:9,email:'support@example.test',permissions:['support']};const sales={role:'staff',userId:10,email:'sales@example.test',permissions:['leads']};assert.deepEqual(getAlertSnapshot(data,support).counts,{support:1,orders:0,crm:0});assert.deepEqual(getAlertSnapshot(data,sales).counts,{support:0,orders:0,crm:1});assert.equal(markCategorySeen(data,sales,'support',later),null)});
test('historical requests never appear and cancelled/hidden leads do not contribute',()=>{const data=db();data.supportRequests.push({id:'OLD',createdAt:'2026-01-01T12:00:00Z'});data.crmHiddenLeads=[{key:'event:5'}];assert.deepEqual(getAlertSnapshot(data,owner).counts,{support:1,orders:2,crm:0})});

test('standalone CRM read receipt clears the matching website CRM badge',()=>{
 const previous=process.env.ARTY_CRM_ENABLED;
 process.env.ARTY_CRM_ENABLED='1';
 try{
   const at=new Date().toISOString(),data=db();
   data.eventRequests=[{id:99,name:'New enquiry',createdAt:at,crm:{ownerUserId:'1',owner:owner.email}}];
   const alert=require('../crm-desk-alerts').websiteAlerts(data,owner).find(item=>item.type==='lead'&&item.id==='99');
   assert.ok(alert);
   assert.equal(getAlertSnapshot(data,owner).counts.crm,1);
   data.crmAlertReads={'1':[alert.key]};
   assert.equal(getAlertSnapshot(data,owner).counts.crm,0);
 }finally{
   if(previous===undefined)delete process.env.ARTY_CRM_ENABLED;else process.env.ARTY_CRM_ENABLED=previous;
 }
});
