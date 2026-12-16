'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { harness, deferred } = require('./helpers/phase-one');

const h = harness();
const ticket = {id:'event-ticket-7',type:'event-ticket',qty:2};
const product = {id:1,qty:1};
const sweep = () => h.server.reconcileExpiredEventSeatHolds({force:true});
const stored = () => h.server.readDB();
const expired = new Date(Date.now() - 1000).toISOString();

async function order(items) {
  const placed=await h.checkout(items);
  assert.equal(placed.status,200,JSON.stringify(placed.data));
  return h.provider.intents.get(placed.data.payment.paymentIntentId);
}
function expire({tickets=false,physical=false}={}) {
  h.server.mutateDB(db => {
    const first = db.orders[0];
    if (tickets) first.eventHoldExpiresAt = expired;
    if (physical) first.inventoryReservation.expiresAt = expired;
  });
}
function providerCancels() {
  return h.provider.calls.filter(call=>call.path.endsWith('/cancel')).length;
}

test('expired ticket holds cancel Stripe before releasing seats and repeated sweeps are harmless',async () => {
  h.seed({events:[h.event()]});
  await order([ticket]);
  expire({tickets:true});
  await sweep();
  await sweep();
  const db=stored();
  assert.equal(providerCancels(),1);
  assert.equal(db.events[0].bookedSpots,0);
  assert.equal(db.orders[0].eventSeatsReleased,true);
  assert.equal(db.orders[0].cancellation.reason,'reservation_expired');
});

test('expired mixed checkout with successful payment retains inventory and issues tickets',async () => {
  h.seed({kits:[h.kit()],events:[h.event()]});
  const intent=await order([product,ticket]);
  expire({tickets:true,physical:true});
  Object.assign(intent,h.paid(intent));
  await sweep();
  await sweep();
  const db=stored();
  assert.equal(providerCancels(),0);
  assert.equal(db.orders[0].paymentStatus,'paid');
  assert.equal(db.events[0].bookedSpots,2);
  assert.equal(db.kits[0].stockQty,9);
  assert.equal(db.bookings.length,1);
  assert.equal(db.bookings[0].tickets.length,1);
});

test('missing Stripe reference reports hold flags without releasing or exposing payment data',async t => {
  h.seed({kits:[h.kit()],events:[h.event()]});
  const intent=await order([product,ticket]);
  expire({tickets:true,physical:true});
  const before=stored();
  const warn=t.mock.method(console,'warn',()=>{});
  h.provider.extras.request=call=>{
    if (call.method==='GET' && call.path.includes('/payment_intents/'))
      return {status:404,data:{error:{code:'resource_missing',message:'missing '+intent.id}}};
  };
  await sweep();
  const log=warn.mock.calls.find(c=>c.arguments[0].includes('Missing Stripe reference')).arguments;
  assert.equal(log[1],before.orders[0].id);
  assert.deepEqual(JSON.parse(log[2]),{cancelled:false,stockHeld:true,seatsHeld:true,reviewRequired:false});
  assert.ok(!log.join(' ').includes(intent.id));
  assert.equal(providerCancels(),0);
  assert.deepEqual(stored().orders,before.orders);
  assert.equal(stored().kits[0].stockQty,9);
  assert.equal(stored().events[0].bookedSpots,2);
});

test('processing and payment-provider timeouts keep both reservations intact',async () => {
  h.seed({events:[h.event()],kits:[h.kit()]});
  const intent=await order([product,ticket]);
  expire({tickets:true});
  intent.status='processing';
  await sweep();
  assert.equal(stored().orders[0].paymentStatus,'processing');
  h.provider.extras.request=call=>{
    if (call.method==='GET' && call.path.includes('/payment_intents/')) throw new Error('mock timeout');
  };
  await sweep();
  const db=stored();
  assert.equal(providerCancels(),0);
  assert.equal(db.events[0].bookedSpots,2);
  assert.equal(db.kits[0].stockQty,9);
});

test('physical expiry releases stock at the configured deadline and ticket expiry can release a mixed cart',async t => {
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  h.seed({events:[h.event()],kits:[h.kit()]});
  await order([product]);
  await sweep();
  assert.equal(providerCancels(),0);
  const physicalDeadline=Date.parse(stored().orders[0].inventoryReservation.expiresAt);
  t.mock.timers.setTime(physicalDeadline+1);
  await sweep();
  assert.equal(stored().kits[0].stockQty,10);
  assert.equal(stored().orders[0].inventoryRestocked,true);
  await order([product,ticket]);
  h.server.mutateDB(db=>{db.orders[1].eventHoldExpiresAt=new Date(Date.now()-1).toISOString();});
  await sweep();
  const db=stored();
  assert.equal(providerCancels(),2);
  assert.equal(db.events[0].bookedSpots,0);
  assert.equal(db.kits[0].stockQty,10);
  assert.equal(db.orders[1].inventoryRestocked,true);
  assert.equal(db.inventoryMovements.length,4);
});

test('interrupted legacy order without a provider reference is safely released after process restart',async () => {
  h.seed({kits:[h.kit(1,4)],events:[h.event(2)],inventoryMovements:[{orderId:'legacy-interrupted',kitId:1,type:'sale',quantity:-1,before:5,after:4}],orders:[{
    id:'legacy-interrupted',items:[{type:'kit',kitId:1,qty:1},{type:'event-ticket',eventId:7,qty:2}],
    status:'en attente de paiement',paymentProvider:'stripe',paymentStatus:'pending',paymentReference:'',
    createdAt:new Date(Date.now()-3600000).toISOString(),eventHoldExpiresAt:expired,eventSeatsReserved:true,inventoryReserved:true
  }]});
  const run=()=>promisify(execFile)(process.execPath,['-e',
    "require('./server').reconcileExpiredEventSeatHolds({force:true}).catch(e=>{console.error(e);process.exitCode=1})"],
    {cwd:require('node:path').resolve(__dirname,'..'),env:{...process.env,STRIPE_SECRET_KEY:'',RESEND_API_KEY:''}});
  await run();
  await run();
  const db=stored();
  assert.equal(db.kits[0].stockQty,5);
  assert.equal(db.events[0].bookedSpots,0);
  assert.equal(db.orders[0].paymentStatus,'cancelled');
  assert.deepEqual(db.inventoryMovements.map(move=>move.type),['sale','restock']);
});

test('a payment racing expiry remains recorded when Stripe refuses cancellation',async () => {
  h.seed({kits:[h.kit()]});
  const intent=await order([product]);
  expire({physical:true});
  const entered=deferred(),release=deferred();
  h.provider.extras.request=async call=>{
    if (call.path.endsWith('/cancel')) {
      entered.resolve();await release.promise;
      return {status:400,data:{error:{message:'Payment already succeeded'}}};
    }
  };
  const reconciliation=sweep();
  await entered.promise;
  try {
    Object.assign(intent,h.paid(intent));
    assert.equal((await h.webhook(intent)).status,200);
  } finally {release.resolve();}
  await reconciliation;
  const db=stored();
  assert.equal(db.orders[0].paymentStatus,'paid');
  assert.equal(db.kits[0].stockQty,9);
  assert.equal(db.inventoryMovements.length,1);
});

test('late success after the last unit was sold records payment and requires resolution without negative stock',async () => {
  h.seed({kits:[h.kit(1,1)]});
  const intent=await order([product]);
  expire({physical:true});
  await sweep();
  const newer=await order([product]);
  assert.ok(newer);
  assert.equal((await h.webhook(h.paid(intent))).status,200);
  const db=stored(), first=db.orders[0];
  assert.equal(db.kits[0].stockQty,0);
  assert.equal(first.status,'annulée');
  assert.equal(first.paymentStatus,'refund_needed');
  assert.equal(first.paymentResolution.reason,'reservation_unavailable');
  assert.ok(first.paymentCapturedAt);
  assert.equal(db.inventoryMovements.length,3);
  assert.equal(h.provider.refunds.size,0);
  assert.equal((await h.changeStatus(first.id,'payée')).status,409);
});

test('late success can reacquire available stock once and waits for a deliberate administrator decision',async () => {
  h.seed({kits:[h.kit(1,1)]});
  const intent=await order([product]);
  expire({physical:true});
  await sweep();
  await h.webhook(h.paid(intent));
  await h.webhook(h.paid(intent));
  let db=stored(), first=db.orders[0];
  assert.equal(first.status,'annulée');
  assert.equal(first.paymentResolution.reason,'reservation_recovered');
  assert.equal(db.kits[0].stockQty,0);
  assert.equal(db.inventoryMovements.length,3);
  assert.equal(h.provider.emails.size,0);
  assert.equal((await h.changeStatus(first.id,'payée')).status,200);
  db=stored();
  assert.equal(db.orders[0].status,'payée');
  assert.equal(db.orders[0].paymentResolution.required,false);
  assert.equal(db.kits[0].stockQty,0);
});

test('a lost checkout-setup response keeps stock held until the same provider attempt is cancelled',async () => {
  h.seed({kits:[h.kit(1,1)]});
  h.provider.extras.loseSetupResponse=true;
  const unavailable=await h.checkout([product],{},{headers:{'X-Arty-Language':'en'}});
  assert.equal(unavailable.status,500);
  assert.equal(stored().kits[0].stockQty,0);
  assert.equal(stored().orders[0].paymentReference,'');
  assert.equal(h.provider.intents.size,1);
  expire({physical:true});
  await sweep();
  await sweep();
  const db=stored();
  assert.equal(h.provider.intents.size,1);
  assert.equal(providerCancels(),1);
  const setupRequests=h.provider.calls.filter(call=>call.method==='POST'&&call.path==='/v1/payment_intents');
  assert.equal(setupRequests.length,2);
  assert.equal(setupRequests[0].key,setupRequests[1].key);
  assert.deepEqual(setupRequests[0].fields,setupRequests[1].fields);
  assert.equal(db.orders[0].paymentStatus,'cancelled');
  assert.equal(db.kits[0].stockQty,1);
});

test('legacy orders return only stock proven by their historical debits',async () => {
  const old = {
    status:'en attente de paiement',paymentStatus:'pending',paymentProvider:'not_connected',
    inventoryReserved:true,createdAt:new Date(Date.now()-3600000).toISOString()
  };
  h.seed({
    kits:[h.kit(1,7),h.kit(2,7)],
    orders:[
      {...old,id:'never-debited',items:[{type:'kit',kitId:1,qty:2}]},
      {...old,id:'partly-restocked',items:[{type:'kit',kitId:1,qty:2},{type:'kit',kitId:2,qty:2}]}
    ],
    inventoryMovements:[
      {kitId:2,orderId:'partly-restocked',type:'sale',quantity:-2,before:8,after:6},
      {kitId:2,orderId:'partly-restocked',type:'restock',quantity:1,before:6,after:7}
    ]
  });
  await sweep();
  await sweep();
  const db=stored();
  assert.deepEqual(db.kits.map(kit=>kit.stockQty),[7,8]);
  assert.equal(db.orders[0].status,'en attente de paiement');
  assert.equal(db.orders[1].status,'annulée');
  assert.equal(db.inventoryMovements.length,3);
});
