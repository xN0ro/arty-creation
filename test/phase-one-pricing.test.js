'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { harness, deferred } = require('./helpers/phase-one');
const h = harness();
const quote=items=>h.api('/checkout-quote',{body:{items,address:h.address}});

test('all cart types ignore client prices, option adjustments, totals and supplied bundle contents',async () => {
  h.seed({
    kits:[h.kit(1,20),{...h.kit(2,10,60),sizeOptions:[{id:'large',priceDelta:10}],addOns:[{id:'brush',priceDelta:5}]}],
    bundles:[{id:2,price:80,kitIds:[1],name:'Two-hour kit bundle'}],events:[h.event()],
    studioConfig:{products:[
      {id:'canvas',nameFr:'Canvas',extraImagePrice:0,sizes:[{id:'petit',price:49.99}],options:[{id:'gift',priceDelta:8}]},
      {id:'bag',nameFr:'Bag',extraImagePrice:6,sizes:[{id:'standard',price:34.99}],options:[]}
    ]}
  });
  const items=[
    {id:1}, {id:'kit-2-large-brush',type:'kit',customData:{kitId:2,sizeId:'large',addOnIds:['brush'],priceDelta:-70}},
    {id:'bundle-2',type:'bundle',kitIds:[2]},
    {id:'client-bundle-3',type:'custom-bundle',customData:{items:[{kitId:1,qty:1,unitPrice:0.01}]}},
    {id:'event-package-4',type:'custom-event-package',customData:{items:[{kitId:1,qty:1,lineTotal:0.01}]}},
    {id:'custom-photo-5',type:'custom-photo',customData:{size:'petit'}},
    {id:'custom-bag-6',type:'custom-bag',customData:{placements:[{},{}],imageCount:2}},
    {id:'custom-studio-7',type:'custom-studio',customData:{productType:'canvas',size:'petit',options:[{id:'gift',priceDelta:-8}]}},
    {id:'event-ticket-7',type:'event-ticket',customData:{eventId:7}}
  ].map(item=>({...item,qty:1,price:0.01,unitPrice:0.01,lineTotal:0.01}));
  const priced=await quote(items);
  assert.equal(priced.status,200,JSON.stringify(priced.data));
  assert.equal(priced.data.subtotal,473.97);
  const placed=await h.checkout(items,{total:0.01,shippingTotal:0,taxTotal:0});
  assert.equal(placed.status,200,JSON.stringify(placed.data));
  assert.deepEqual(placed.data.order.items.map(item=>item.price),[50,75,80,50,50,49.99,40.99,57.99,20]);
  assert.deepEqual(placed.data.order.items[2].kitIds,[1]);
  assert.equal(placed.data.order.total,priced.data.total);
  assert.equal(placed.data.order.taxTotal,priced.data.taxTotal);
  assert.equal(placed.data.order.shippingTotal,priced.data.shippingTotal);
  assert.equal([...h.provider.intents.values()][0].amount,Math.round(priced.data.total*100));
});

test('both checkout routes reject invalid quantities, unavailable stock and mismatched selections',async () => {
  h.seed({kits:[h.kit(1,2),{...h.kit(2),active:false},
    {...h.kit(3),addOns:[{id:'retired',active:false,priceDelta:5}]}],bundles:[{id:4,price:50,kitIds:[99]}]});
  const cases=[
    [{id:1,qty:-1}],[{id:1,qty:'1.3'}],[{id:1,qty:'Infinity'}],[{id:1,qty:3}],
    [{id:'kit-1-x',customData:{kitId:2}}],[{id:2,qty:1}],[{id:3,customData:{addOnIds:['retired']}}],
    [{id:'bundle-4'}],[{id:'custom-bag-1',type:'custom-bag',customData:{placements:[{},{}],imageCount:1}}],
    [{id:'custom-photo-4',customData:{size:'unknown'}}]
  ];
  for (const items of cases) {
    assert.equal((await quote(items)).status,400,JSON.stringify(items));
    assert.equal((await h.checkout(items)).status,400,JSON.stringify(items));
  }
  assert.equal(h.server.readDB().orders.length,0);
});

test('concurrent orders cannot oversell a kit while Stripe is setting up the first payment',async () => {
  h.seed({kits:[h.kit(1,1)]});
  const entered=deferred(), release=deferred();
  h.provider.extras.request=async call=>{
    if (call.method==='POST' && call.path==='/v1/payment_intents') {entered.resolve();await release.promise;}
  };
  const first=h.checkout([{id:1}]);
  await entered.promise;
  try {
    assert.equal(h.server.readDB().kits[0].stockQty,0);
    assert.equal((await h.checkout([{id:1}])).status,400);
  } finally { release.resolve(); }
  const result=await first;
  assert.equal(result.status,200);
  const db=h.server.readDB();
  assert.equal(db.orders.length,1);
  assert.equal(db.kits[0].stockQty,0);
  assert.equal(db.inventoryMovements.length,1);
});

test('a legitimate zero-total ticket checkout issues its ticket without an unsolicited Stripe charge',async () => {
  h.seed({events:[{...h.event(),price:0}]});
  const items=[{id:'event-ticket-7',type:'event-ticket',qty:1}];
  assert.equal((await quote(items)).data.total,0);
  const result=await h.checkout(items);
  assert.equal(result.status,200);
  assert.equal(result.data.order.total,0);
  assert.equal(result.data.payment.provider,'complimentary');
  assert.equal(result.data.payment.tickets.length,1);
  assert.equal(h.provider.intents.size,0);
  assert.equal(h.server.readDB().events[0].bookedSpots,1);
});
