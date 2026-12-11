'use strict';
// Real application HTTP routes with the existing isolated Stripe/email harness.
// No real Stripe calls, messages, customers, or production database.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {harness}=require('./helpers/phase-one');
const h=harness();
const manual=(overrides={})=>h.api('/admin/bookings/manual',{token:h.ownerToken,body:{eventId:7,guests:2,name:'Fixture guest',email:'guest@example.test',paymentReference:'fixture-interac-1',amount:40,paymentConfirmed:true,locale:'en',...overrides}});
test('public manual tickets require payment confirmation, published future event, capacity and unique payment reference',async()=>{
  h.seed({events:[h.event()]});
  assert.equal((await manual({paymentConfirmed:false})).status,400);
  const created=await manual();
  assert.equal(created.status,201,JSON.stringify(created.data));
  const code=created.data.tickets[0].code;
  assert.ok(code);assert.equal(created.data.tickets[0].admissions,2);
  assert.equal((await manual()).status,409);
  assert.equal((await manual({paymentReference:'fixture-interac-2',guests:4})).status,409);
  const db=h.server.readDB();assert.equal(db.events[0].bookedSpots,2);assert.equal(db.bookings.length,1);
  const list=await h.api('/admin/bookings',{token:h.ownerToken});assert.equal(list.status,200);
  assert.equal(list.data[0].tickets[0].code,code);
  const check=()=>h.api('/admin/tickets/check-in',{token:h.ownerToken,body:{code}});
  assert.equal((await check()).status,200);assert.equal((await check()).status,409);
  assert.equal(h.server.readDB().bookings[0].checkedInCount,2);
  h.seed({events:[{...h.event(),status:'draft'}]});
  assert.equal((await manual()).status,409);
  h.seed({events:[{...h.event(),date:'2000-01-01'}]});
  assert.equal((await manual()).status,409);
  assert.equal(h.server.readDB().bookings.length,0);
});
test('online ticket checkout, signed Stripe webhook and replay preserve one booking, QR code and stock',async()=>{
  h.seed({events:[h.event()],kits:[h.kit()]});
  const order=await h.checkout([{id:'event-ticket-7',type:'event-ticket',qty:2},{id:1,qty:1}]);
  assert.ok([200,201].includes(order.status),JSON.stringify(order.data));
  const intent=h.provider.intents.get(order.data.payment.paymentIntentId);assert.ok(intent);
  const paid=h.paid(intent);
  assert.equal((await h.webhook(paid,'payment_intent.succeeded','evt_redesign_ticket')).status,200);
  const first=h.server.readDB();
  assert.equal(first.orders[0].paymentStatus,'paid');assert.equal(first.bookings.length,1);
  assert.equal(first.events[0].bookedSpots,2);assert.equal(first.kits[0].stockQty,9);
  const code=first.bookings[0].tickets[0].code;assert.ok(code);
  assert.equal((await h.webhook(paid,'payment_intent.succeeded','evt_redesign_ticket')).status,200);
  const latest=h.server.readDB();
  assert.equal(latest.bookings.length,1);assert.equal(latest.bookings[0].tickets[0].code,code);
  assert.equal(latest.events[0].bookedSpots,2);assert.equal(latest.kits[0].stockQty,9);
});
