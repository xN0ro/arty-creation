'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { harness, deferred } = require('./helpers/phase-one');
const h = harness();
const currentOrder = () => h.server.readDB().orders[0];

async function makeOrder(items=[{id:1}]) {
  const result = await h.checkout(items);
  assert.equal(result.status,200,JSON.stringify(result.data));
  const intent = h.provider.intents.get(result.data.payment.paymentIntentId);
  assert.ok(intent);
  return {id:result.data.order.id,intent};
}
async function pay(intent) {
  Object.assign(intent,h.paid(intent));
  const response=await h.webhook(intent);
  assert.equal(response.status,200,JSON.stringify(response.data));
}
function refund(id, amount, restock=false) {
  return h.api('/admin/orders/' + id + '/refund',{token:h.ownerToken,body:{amount,restock,reason:'Customer request'}});
}

test('valid association, amount, currency and signature are required on both payment paths',async () => {
  h.seed({kits:[h.kit()]});
  const {id,intent}=await makeOrder();
  const good=h.paid(intent);
  for (const invalid of [
    {...good,currency:'usd'},{...good,amount_received:good.amount-1},
    {...good,metadata:{orderId:'different-order'}},{...good,id:'pi_wrong'}
  ]) {
    assert.equal((await h.webhook(invalid)).status,200);
    assert.equal(currentOrder().paymentStatus,'pending');
  }
  const body=JSON.stringify({id:'evt_invalid_sig',type:'payment_intent.succeeded',data:{object:good}});
  assert.equal((await h.api('/stripe/webhook',{body,headers:{'Stripe-Signature':'t=1,v1=wrong'}})).status,400);
  h.provider.intents.set(intent.id,{...good,amount:good.amount-1});
  const invalidConfirm=await h.api('/stripe/confirm-order',{body:{orderId:id,paymentIntentId:intent.id}});
  assert.equal(invalidConfirm.status,409);
  h.provider.intents.set(intent.id,good);
  const confirm=await h.api('/stripe/confirm-order',{body:{orderId:id,paymentIntentId:intent.id}});
  assert.equal(confirm.status,200);
  assert.equal(confirm.data.order.paymentStatus,'paid');
  assert.equal(currentOrder().statusHistory.at(-1).from,'en attente de paiement');
});

test('a repeated or reordered Stripe event keeps shipping, payments and issued tickets stable',async () => {
  h.seed({kits:[h.kit()],events:[h.event()]});
  const {id,intent}=await makeOrder([{id:1},{id:'event-ticket-7',type:'event-ticket'}]);
  const success=h.paid(intent);
  await h.webhook(success,'payment_intent.succeeded','evt_first',100);
  const first=h.server.readDB();
  assert.equal(first.bookings.length,1);
  assert.equal(first.kits[0].stockQty,9);
  assert.equal(first.events[0].bookedSpots,1);
  assert.equal((await h.changeStatus(id,'expédiée')).status,200);
  assert.equal((await h.changeStatus(id,'livrée')).status,200);
  const emailCount=h.provider.emails.size;
  await Promise.all([
    h.webhook(success,'payment_intent.succeeded','evt_first',100),
    h.webhook(success,'payment_intent.succeeded','evt_another',100),
    h.webhook({...intent,status:'requires_payment_method'},'payment_intent.payment_failed','evt_old',90),
    h.webhook({...intent,status:'canceled'},'payment_intent.canceled','evt_cancel_old',95)
  ]);
  const db=h.server.readDB();
  assert.equal(db.orders[0].status,'livrée');
  assert.equal(db.orders[0].paymentStatus,'paid');
  assert.equal(db.orders[0].statusHistory.length,4);
  assert.equal(db.bookings.length,1);
  assert.equal(db.bookings[0].tickets[0].code,first.bookings[0].tickets[0].code);
  assert.equal(db.events[0].bookedSpots,1);
  assert.equal(db.kits[0].stockQty,9);
  assert.equal(h.provider.emails.size,emailCount);
});

test('payment and a webhook outcome survive lost email acknowledgement and safely retry',async () => {
  h.seed({kits:[h.kit()]});
  const {intent}=await makeOrder();
  let loseResponse=true;
  h.provider.extras.request=call=>{
    if (call.host==='api.resend.com' && call.key.startsWith('order-confirmation-') && loseResponse) {
      loseResponse=false;
      h.provider.emails.set(call.key,JSON.parse(call.body));
      throw new Error('durable provider acceptance with interrupted response');
    }
  };
  const eventId='evt_mail_retry';
  assert.equal((await h.webhook(h.paid(intent),'payment_intent.succeeded',eventId)).status,503);
  let db=h.server.readDB();
  assert.equal(db.orders[0].paymentStatus,'paid');
  assert.equal(db.stripeEvents[eventId].state,'pending');
  assert.equal((await h.webhook(h.paid(intent),'payment_intent.succeeded',eventId)).status,200);
  db=h.server.readDB();
  assert.equal(db.stripeEvents[eventId].state,'complete');
  assert.equal(db.orders[0].emailDelivery.confirmation.status,'sent');
  assert.equal(db.orders[0].statusHistory.length,2);
  assert.equal(h.provider.emails.size,2);
  assert.equal(db.inventoryMovements.length,1);
});

test('administrative cancellation remains closed after repeated payment and can be partially and fully refunded',async () => {
  h.seed({kits:[h.kit()]});
  const {id,intent}=await makeOrder();
  await pay(intent);
  assert.equal((await h.changeStatus(id,'remboursée')).status,409);
  assert.equal((await h.changeStatus(id,'annulée')).status,200);
  await pay(intent);
  assert.equal(currentOrder().status,'annulée');
  assert.equal(currentOrder().paymentStatus,'refund_needed');
  assert.equal(currentOrder().cancellation.reason,'admin_cancelled');
  h.provider.extras.loseRefundResponse=true;
  assert.equal((await refund(id,12)).status,502);
  assert.equal(h.server.readDB().refunds[0].status,'creating');
  const retried=await refund(id,12);
  assert.equal(retried.status,200,JSON.stringify(retried.data));
  assert.equal(currentOrder().refundedTotal,12);
  assert.equal(currentOrder().refundStatus,'partial_refund');
  assert.equal(currentOrder().paymentStatus,'refund_needed');
  assert.equal(h.provider.refunds.size,1);
  assert.equal((await refund(id,12)).status,200);
  assert.equal(h.provider.refunds.size,1);
  const remaining=Number((currentOrder().total-12).toFixed(2));
  assert.equal((await refund(id,remaining+0.01,true)).status,400);
  assert.equal((await refund(id,remaining,true)).status,200);
  await pay(intent);
  let db=h.server.readDB();
  assert.equal(db.orders[0].status,'remboursée');
  assert.equal(db.orders[0].paymentStatus,'refunded');
  assert.equal(db.orders[0].cancellation.reason,'admin_cancelled');
  assert.equal(db.orders[0].refundedTotal,db.orders[0].total);
  assert.equal(db.kits[0].stockQty,10);
  assert.equal(db.inventoryMovements.length,2);
  assert.equal(h.provider.refunds.size,2);
  assert.equal((await h.webhook([...h.provider.refunds.values()][1],'refund.updated')).status,200);
  db=h.server.readDB();
  assert.equal(db.inventoryMovements.length,2);
});

test('pending and failed refunds preserve the balance and concurrent requests share one operation',async () => {
  h.seed({kits:[h.kit()]});
  const {id,intent}=await makeOrder();
  await pay(intent);
  const entered=deferred(),release=deferred();
  h.provider.extras.refundStatus='pending';
  h.provider.extras.request=async call=>{
    if (call.method==='POST' && call.path==='/v1/refunds') {entered.resolve();await release.promise;}
  };
  const first=refund(id,10);
  await entered.promise;
  const competing=refund(id,20);
  try {
    assert.equal(h.server.readDB().refunds[0].status,'creating');
    const adjustment=await h.api('/admin/kits/1/inventory',{token:h.ownerToken,body:{mode:'set',quantity:17}});
    assert.equal(adjustment.status,200,JSON.stringify(adjustment.data));
  } finally { release.resolve(); }
  const results=await Promise.all([first,competing]);
  assert.ok(results.every(item=>[200,409].includes(item.status)));
  assert.equal(h.provider.refunds.size,1);
  assert.equal(currentOrder().refundPendingTotal,10);
  assert.equal(currentOrder().refundedTotal,0);
  const remote=[...h.provider.refunds.values()][0];
  remote.status='failed';
  assert.equal((await h.webhook(remote,'refund.failed')).status,200);
  assert.equal(currentOrder().refundPendingTotal,0);
  assert.equal(currentOrder().paymentStatus,'paid');
  assert.equal(h.server.readDB().kits[0].stockQty,17);
  await h.webhook({...remote,status:'pending'},'refund.created');
  assert.equal(currentOrder().refundPendingTotal,0);
});

test('revoked permission during provider checks blocks new money movement',async () => {
  h.seed({kits:[h.kit()]});
  const {id,intent}=await makeOrder();
  await pay(intent);
  const entered=deferred(),release=deferred();
  h.provider.extras.request=async call=>{
    if (call.method==='GET' && call.path==='/v1/refunds') {entered.resolve();await release.promise;}
  };
  const waiting=refund(id,10);
  await entered.promise;
  try {h.server.mutateDB(db=>{ db.sessions=[]; });}
  finally {release.resolve();}
  assert.equal((await waiting).status,401);
  assert.equal(h.provider.refunds.size,0);
});

test('event refund reconciliation preserves concurrent updates and retries the same monetary operation',async () => {
  const intent={id:'pi_mock_quote',amount:10000,currency:'cad',amount_received:10000,status:'succeeded',metadata:{eventRequestId:'42'}};
  h.provider.intents.set(intent.id,intent);
  h.seed({eventRequests:[{id:42,email:'buyer@example.test',reference:'EV42',status:'payée',quoteAmount:100,quotePaidAt:new Date().toISOString(),
    quotePaymentStatus:'paid',paymentAmountReceived:100,paymentReference:intent.id,quoteRefunds:[]}]});
  h.provider.extras.loseRefundResponse=true;
  const action=()=>h.api('/admin/event-requests/42/refund',{token:h.ownerToken,body:{amount:15,reason:'Event adjustment'}});
  assert.equal((await action()).status,502);
  h.server.mutateDB(db=>{db.eventRequests[0].adminNote='Saved during refund';});
  assert.equal((await action()).status,200);
  assert.equal(h.provider.refunds.size,1);
  const request=h.server.readDB().eventRequests[0];
  assert.equal(request.adminNote,'Saved during refund');
  assert.equal(request.quoteRefundedTotal,15);
  assert.equal(request.quoteNetPaid,85);
});
