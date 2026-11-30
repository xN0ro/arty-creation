'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./helpers/phase-one');
const h = harness();

test('admin cancellation saves its actor, note and first audit timestamp',async () => {
  h.seed({orders:[{id:'order-cancel',status:'payée',paymentStatus:'paid',total:125}]});
  const cancel = note => h.api('/admin/orders/order-cancel/status',{method:'PUT',token:h.ownerToken,body:{status:'annulée',cancelNote:note}});
  assert.equal((await cancel('Customer requested cancellation')).status,200);
  const first=h.server.readDB().orders[0];
  assert.equal(first.paymentStatus,'refund_needed');
  assert.equal(first.cancellation.reason,'admin_cancelled');
  assert.equal(first.cancellation.by,'owner@example.test');
  assert.equal(first.statusHistory[0].from,'payée');
  assert.equal(first.statusHistory[0].cancellationReason,'admin_cancelled');
  assert.equal((await cancel('Additional note')).status,200);
  const updated=h.server.readDB().orders[0];
  assert.equal(updated.cancellation.at,first.cancellation.at);
  assert.equal(updated.cancellation.note,'Additional note');
  assert.equal(updated.statusHistory.length,1);
});

test('an administrative status update cannot fabricate a provider refund',async () => {
  h.seed({orders:[{id:'existing-order',status:'payée',paymentStatus:'paid',total:125}]});
  assert.equal((await h.changeStatus('existing-order','remboursée')).status,409);
  const db=h.server.readDB();
  assert.equal(db.orders[0].status,'payée');
  assert.equal(db.refunds.length,0);
});

test('Stripe cancellation releases stock exactly once and leaves its original audit evidence',async () => {
  h.seed({kits:[h.kit()]});
  const placed=await h.checkout([{id:1}]);
  assert.equal(placed.status,200);
  const intent=h.provider.intents.get(placed.data.payment.paymentIntentId);
  const cancelled={...intent,status:'canceled'};
  await h.webhook(cancelled,'payment_intent.canceled','evt_cancellation1');
  await h.webhook(cancelled,'payment_intent.canceled','evt_cancellation2');
  const db=h.server.readDB();
  assert.equal(db.kits[0].stockQty,10);
  assert.equal(db.inventoryMovements.length,2);
  assert.equal(db.orders[0].status,'annulée');
  assert.equal(db.orders[0].cancellation.reason,'stripe_cancelled');
  assert.equal(db.orders[0].statusHistory.length,2);
});
