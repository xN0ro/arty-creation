'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./helpers/phase-one');
const h = harness();

const kit = {id:1,qty:1};
const ticket = {id:'event-ticket-7',type:'event-ticket',qty:1};
const fulfillment = ['payée','préparation','expédiée','livrée'];

async function place(items) {
  const result = await h.checkout(items);
  assert.equal(result.status,200,JSON.stringify(result.data));
  return {
    id:result.data.order.id,
    intent:h.provider.intents.get(result.data.payment.paymentIntentId)
  };
}

async function paidThenCancelled(items) {
  const order = await place(items);
  Object.assign(order.intent,h.paid(order.intent));
  assert.equal((await h.webhook(order.intent)).status,200);
  assert.equal((await h.changeStatus(order.id,'annulée')).status,200);
  return order;
}

test('a second checkout that takes the last kit blocks every fulfillment transition on the cancelled order',async()=>{
  h.seed({kits:[h.kit(1,1)]});
  const first = await paidThenCancelled([kit]);
  const second = await place([kit]);
  for(const status of fulfillment)assert.equal((await h.changeStatus(first.id,status)).status,409);
  const db = h.server.readDB();
  const cancelled = db.orders.find(row=>row.id===first.id);
  assert.equal(db.kits[0].stockQty,0);
  assert.equal(cancelled.status,'annulée');
  assert.equal(cancelled.paymentResolution.reason,'reservation_unavailable');
  assert.equal(cancelled.inventoryRestocked,true);
  assert.equal(db.orders.find(row=>row.id===second.id).inventoryReserved,true);
  assert.deepEqual(db.inventoryMovements.map(row=>row.type),['sale','restock','sale']);
});

test('reopening directly into Preparing recovers the available kit exactly once',async()=>{
  h.seed({kits:[h.kit(1,1)]});
  const first = await paidThenCancelled([kit]);
  for(const status of ['préparation','payée','préparation','expédiée','livrée']){
    const changed=await h.changeStatus(first.id,status);
    assert.equal(changed.status,200,JSON.stringify(changed.data));
  }
  const db=h.server.readDB();
  assert.equal(db.kits[0].stockQty,0);
  assert.equal(db.orders[0].paymentStatus,'paid');
  assert.equal(db.orders[0].inventoryRestocked,false);
  assert.equal(db.orders[0].inventoryReservation.tracked[0].qty,1);
  assert.deepEqual(db.inventoryMovements.map(row=>row.type),['sale','restock','sale']);
});

test('reopening and checkout cannot both reserve the last kit concurrently',async()=>{
  h.seed({kits:[h.kit(1,1)]});
  const first=await paidThenCancelled([kit]);
  const [reopened,checkout]=await Promise.all([h.changeStatus(first.id,'payée'),h.checkout([kit])]);
  assert.equal(Number(reopened.status===200)+Number(checkout.status===200),1);
  assert.equal(h.server.readDB().kits[0].stockQty,0);
  assert.equal(h.server.readDB().inventoryMovements.length,3);
});

test('a mixed cart leaves stock untouched when its seat is unavailable, and restores its original ticket once the seat returns',async()=>{
  h.seed({kits:[h.kit(1,1)],events:[{...h.event(),maxSpots:1}]});
  const mixed=await paidThenCancelled([kit,ticket]);
  const original=h.server.readDB().bookings[0];
  assert.equal(original.tickets[0].status,'cancelled');
  const competitor=await place([ticket]);

  assert.equal((await h.changeStatus(mixed.id,'expédiée')).status,409);
  assert.equal(h.server.readDB().kits[0].stockQty,1);
  assert.equal(h.server.readDB().events[0].bookedSpots,1);

  assert.equal((await h.webhook({...competitor.intent,status:'canceled'})).status,200);
  assert.equal((await h.changeStatus(mixed.id,'préparation')).status,200);
  assert.equal((await h.changeStatus(mixed.id,'expédiée')).status,200);
  const db=h.server.readDB();
  assert.equal(db.kits[0].stockQty,0);
  assert.equal(db.events[0].bookedSpots,1);
  assert.equal(db.bookings.length,1);
  assert.equal(db.bookings[0].id,original.id);
  assert.equal(db.bookings[0].tickets[0].code,original.tickets[0].code);
  assert.equal(db.bookings[0].tickets[0].status,'valid');
});

test('a mixed cart leaves a seat free when physical inventory is unavailable',async()=>{
  h.seed({kits:[h.kit(1,1)],events:[{...h.event(),maxSpots:1}]});
  const mixed=await paidThenCancelled([kit,ticket]);
  await place([kit]);
  assert.equal((await h.changeStatus(mixed.id,'payée')).status,409);
  const db=h.server.readDB();
  assert.equal(db.events[0].bookedSpots,0);
  assert.equal(db.bookings[0].tickets[0].status,'cancelled');
});

test('fulfillment does not reopen an order while a refund is unresolved or after a partial refund',async()=>{
  h.seed({kits:[h.kit(1,1)]});
  const order=await paidThenCancelled([kit]);
  const refund=()=>h.api('/admin/orders/'+order.id+'/refund',{
    token:h.ownerToken,headers:{'Idempotency-Key':'refund-before-reopening'},body:{amount:10,reason:'Partial refund'}
  });
  h.provider.extras.loseRefundResponse=true;
  assert.equal((await refund()).status,502);
  assert.equal((await h.changeStatus(order.id,'payée')).status,409);
  assert.equal((await refund()).status,200);
  assert.equal((await h.changeStatus(order.id,'préparation')).status,409);
  assert.equal(h.server.readDB().kits[0].stockQty,1);
});
