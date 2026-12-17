'use strict';
// Execute the deployed client with local providers and no network or payments.
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const purchases=require('../public/marketing-purchase-core');
const script=new vm.Script(fs.readFileSync(require.resolve('../public/marketing-client.js'),'utf8'));
function storage(){
  const values=new Map();
  return {getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
}
function visit(marketing=true,analytics=true){
  const localStorage=storage(),sessionStorage=storage(),meta=[],ga=[],posts=[];
  localStorage.setItem('arty_marketing_consent_v2',JSON.stringify({version:2,marketing,analytics}));
  const config={analytics:{meta:{enabled:true,pixelId:'123456789',serverEvents:true},ga4:{enabled:true,measurementId:'G-TEST123'}}};
  const document={cookie:'',head:{append(){}},querySelector:()=>null,createElement:()=>({dataset:{}}),getElementById:()=>null};
  async function load(route){
    const location=new URL(route,'https://arty.test');
    location.replace=href=>{location.href=new URL(href,location).href};
    let init;
    const window={
      location,localStorage,sessionStorage,URL,URLSearchParams,document,crypto:{randomUUID},
      history:{replaceState:(_,__,href)=>{location.href=new URL(href,location).href}},
      setTimeout:fn=>{init=fn},addEventListener(){},dispatchEvent(){},CustomEvent:class {},
      I18n:{language:()=>'en'},ARTYPurchase:purchases,
      dataLayer:{push(args){ga.push([...args])}},
      fetch:async(path,opts)=>{posts.push([path,JSON.parse(opts.body)]);return {ok:true}},
      artyFetch:async(path,opts)=>{if(opts.body)posts.push([path,JSON.parse(opts.body)]);
        return {ok:true,json:async()=>config,clone:()=>({json:async()=>window.result})}}
    };
    document.getElementsByTagName=()=>[{parentNode:{insertBefore(){
      window.fbq.callMethod=(...args)=>meta.push(args);
    }}}];
    window.window=window;
    script.runInNewContext(window);
    await init();
    await window.ARTYMarketing.registerChoice();
    return window;
  }
  return {load,document,meta,ga,posts};
}
test('bilingual event ads keep their section and match browser/server PageViews without leaking query data',async()=>{
  for(const page of ['/events','/en/events','/en/products']){
    const v=visit(),section=page.endsWith('events')?'section=options&':'';
    const w=await v.load(page+'?'+section+'fbclid=MetaClick_123&gclid=GoogleClick_123&utm_content=PrivateCopy');
    assert.equal(w.location.search,section?'?section=options':'');
    const pixel=v.meta.filter(x=>x[1]==='PageView');
    assert.equal(pixel.length,1);
    assert.equal(v.posts.find(x=>x[0]==='/api/marketing/meta-events')[1].id,pixel[0][3].eventID);
    assert.match(v.document.cookie,/MetaClick_123/);
    assert.match(JSON.stringify(v.ga),/GoogleClick_123/);
    assert.doesNotMatch(JSON.stringify([v.meta,v.ga,v.posts]),/MetaClick_123|PrivateCopy/);
  }
});
test('unknown, private or repeated sections and arbitrary query fields cannot start tags',async()=>{
  for(const route of ['/events?section=private','/en/events?section=options&section=team','/events?section=options&email=hidden','/products?section=options','/events?section=options#/event-builder']){
    const v=visit();
    await v.load(route);
    assert.deepEqual([v.meta.length,v.ga.length],[0,0]);
  }
});
test('confirmed event receipt sends one shared Lead ID, respects consent and survives refresh without repeat',async()=>{
  for(const marketing of [true,false])for(const analytics of [true,false]){
    const v=visit(marketing,analytics);
    const w=await v.load('/en/events#/event-builder');
    await w.artyFetch('/api/event-requests',{method:'POST',body:'{}'});
    assert.equal(v.posts.at(-1)[1].metaLeadReceipt,marketing||undefined);
    const id=randomUUID(),data={success:true,reference:'EVT-ABC123',metaEventId:id};
    assert.equal(w.ARTYMarketing.openEventReceipt({...data,success:false}),false);
    assert.equal(w.ARTYMarketing.openEventReceipt(data),marketing||analytics);
    assert.equal(v.meta.length,0);
    await v.load('/en/events');
    await v.load('/en/events');
    const leads=v.meta.filter(x=>x[1]==='Lead');
    assert.equal(leads.length,Number(marketing));
    if(marketing)assert.equal(leads[0][3].eventID,id);
    assert.equal(v.ga.filter(x=>x[1]==='generate_lead').length,Number(analytics));
    assert.doesNotMatch(JSON.stringify([v.meta,v.ga]),/EVT-ABC123/);
    assert.ok(!v.posts.some(x=>x[1].name==='Lead'));
  }
});
test('old, processing, failed and repeat Stripe returns cannot inflate purchase counts',async()=>{
  const v=visit();
  const order={id:'ARTY-123',paymentStatus:'paid',paymentProvider:'stripe',paymentEnvironment:'live',
    paidAt:new Date().toISOString(),total:45,items:[{type:'kit',id:12,qty:1,price:45}]};
  const paid={order,success:true,stripeStatus:'succeeded'};
  for(const result of [{...paid,order:{...order,paidAt:'2020-01-01'}},{...paid,stripeStatus:'processing'},{...paid,success:false},paid,paid]){
    const checkout=await v.load('/#/checkout');
    checkout.result=result;
    await checkout.artyFetch('/api/stripe/confirm-order',{method:'POST'});
    assert.equal(checkout.ARTYMarketing.hasPendingPurchase(),result===paid);
    await v.load('/en/');
    await v.load('/en/');
  }
  const sales=v.meta.filter(x=>x[1]==='Purchase');
  assert.equal(sales.length,1);
  assert.equal(sales[0][3].eventID,purchases.buildPurchasePayload(order).arty_event_id);
  assert.equal(v.ga.filter(x=>x[1]==='purchase').length,1);
  assert.equal(v.meta.filter(x=>x[1]==='autoConfig')[0][2],false);
});
