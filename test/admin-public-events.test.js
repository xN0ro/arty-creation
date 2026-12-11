'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {attendanceBooking}=require('../admin-public-events');
const {matchesEvent,dateKey}=require('../public/admin-public-events');
test('event filters isolate past, upcoming, drafts and cancellations',()=>{
  const today='2026-12-11',event={title:'Art Brunch',date:today,status:'published'};
  assert.equal(matchesEvent(event,'upcoming','brunch',today),true);
  assert.equal(matchesEvent(event,'upcoming','other',today),false);
  assert.equal(matchesEvent({...event,date:'2026-12-10'},'past','',today),true);
  assert.equal(matchesEvent({...event,status:'draft'},'upcoming','',today),false);
  assert.equal(matchesEvent({...event,status:'cancelled'},'draft','',today),true);
  assert.equal(matchesEvent({...event,status:'draft'},'all','',today),true);
  assert.equal(dateKey(new Date('2026-12-11T02:00:00Z')),'2026-12-10');
});
test('public attendance projection excludes financial data and unrelated customer history',()=>{
  const data=attendanceBooking({id:'B1',eventId:3,name:'Test',email:'test@example.invalid',guests:2,status:'confirmée',total:100,paymentReference:'secret',manualPayment:{reference:'secret'},userId:42,emailDelivery:{status:'sent',providerId:'secret'},tickets:[{id:'T1',code:'test-code',holderName:'Guest',admissions:2,status:'valid',privateNote:'secret'}]});
  assert.equal(data.tickets[0].admissions,2);
  assert.equal(data.emailDelivery.status,'sent');
  for(const key of ['total','paymentReference','manualPayment','userId','event'])assert.equal(Object.hasOwn(data,key),false);
  assert.equal(Object.hasOwn(data.tickets[0],'privateNote'),false);
  assert.equal(Object.hasOwn(data.emailDelivery,'providerId'),false);
});
