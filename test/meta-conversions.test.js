'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {savePreferences}=require('../privacy-consent');
const capi=require('../meta-conversions');
const {buildPurchasePayload}=require('../public/marketing-purchase-core');
const config={siteUrl:'https://creationarty.com/?secret',analytics:{meta:{enabled:true,pixelId:'123456789'}}};
function request(marketing=true){
  const headers={'user-agent':'browser'};
  savePreferences({body:{version:2,marketing,analytics:false}},{
    set(){return this},cookie(k,v){headers.cookie=k+'='+v+'; _fbp=fb.1.1700000000000.123; other=secret';return this},json(){}
  });
  return {headers,ip:'192.0.2.1',body:{name:'PageView',id:randomUUID()}};
}
function order(){
  return {id:'ARTY-'+randomUUID(),paymentStatus:'paid',paymentProvider:'stripe',paymentEnvironment:'live',
    paidAt:new Date().toISOString(),total:45,customer:{email:'secret@example.org'},
    items:[{type:'kit',id:12,qty:1,price:45}]};
}
let calls;
test.beforeEach(t=>{
  calls=[];
  Object.assign(process.env,{META_CAPI_ENABLED:'true',META_ACCESS_TOKEN:'fake-token',META_PIXEL_ID:'123456789',META_TEST_EVENT_CODE:'TEST123'});
  t.mock.method(global,'fetch',async(url,options)=>{
    calls.push({url,options,body:JSON.parse(options.body)});
    return {ok:true,json:async()=>({events_received:1})};
  });
});
test('disabled, missing credentials, mismatched pixel and disabled admin toggle fail closed',()=>{
  assert.equal(capi.enabled({}),false);
  assert.equal(capi.enabled({analytics:{meta:{...config.analytics.meta,enabled:false}}}),false);
  for(const key of ['META_CAPI_ENABLED','META_ACCESS_TOKEN','META_PIXEL_ID']){
    const value=process.env[key];
    process.env[key]=key==='META_PIXEL_ID'?'999999':'';
    assert.equal(capi.enabled(config),false);
    process.env[key]=value;
  }
});
test('no valid marketing permission means no request on either path',async()=>{
  for(const cookie of ['',request(false).headers.cookie,'arty_privacy_v2=invalid']){
    const req=request();req.headers.cookie=cookie;
    await capi.storefront(req,()=>config);
    await capi.confirmed(req,config,order());
  }
  assert.equal(calls.length,0);
});
test('four permitted public events reuse browser IDs and strip sensitive values',async()=>{
  for(const name of ['PageView','ViewContent','AddToCart','InitiateCheckout']){
    const req=request();
    req.body.name=name;
    req.body.data={content_ids:['ARTY-PRODUCT-12'],value:45,email:'secret',order_id:'ARTY-secret'};
    assert.equal(await capi.storefront(req,()=>config),true);
    const {url,options,body}=calls.at(-1);
    assert.equal(options.headers.Authorization,'Bearer fake-token');
    assert.ok(!url.includes('fake-token'));
    assert.doesNotMatch(options.body,/secret|fake-token/);
    assert.equal(body.test_event_code,undefined);
    const event=body.data[0];
    assert.equal(event.event_name,name);
    assert.equal(event.event_id,req.body.id);
    assert.equal(event.user_data.fbp,'fb.1.1700000000000.123');
    assert.equal(event.event_source_url,'https://creationarty.com/');
  }
});
test('browser cannot submit purchases or arbitrary catalog strings',async()=>{
  for(const name of ['Purchase','Lead','AddToCart']){
    const req=request();req.body.name=name;req.body.data={content_ids:['ARTY-PRODUCT-secret']};
    await capi.storefront(req,()=>config);
  }
  assert.equal(calls.length,0);
});
test('paid Stripe event is deduplicated, uses stored amount and no customer fields',async()=>{
  const req=request(),paid=order();
  req.body.value=999;
  await Promise.all([capi.confirmed(req,config,paid),capi.confirmed(req,config,paid)]);
  assert.equal(calls.length,1);
  const event=calls[0].body.data[0];
  assert.equal(event.event_id,buildPurchasePayload(paid).arty_event_id);
  assert.equal(event.custom_data.value,45);
  assert.doesNotMatch(calls[0].options.body,/secret/);
});
test('unpaid, refunded, historical and test purchases stay out',async()=>{
  for(const change of [{paymentStatus:'pending'},{paymentEnvironment:'test'},{isTest:true},{refundStatus:'refunded'},{paidAt:'2020-01-01'}]){
    await capi.confirmed(request(),config,{...order(),...change});
  }
  assert.equal(calls.length,0);
});
test('failed delivery is retryable and never logs remote errors or credentials',async t=>{
  const paid=order(),req=request();
  const warn=t.mock.method(console,'warn',()=>{});
  fetch.mock.mockImplementationOnce(async()=>{throw Error('fake-token')});
  assert.equal(await capi.confirmed(req,config,paid),false);
  assert.doesNotMatch(JSON.stringify(warn.mock.calls[0].arguments),/fake-token/);
  assert.equal(await capi.confirmed(req,config,paid),true);
});
test('test mode only forwards consenting owner activity for 15 minutes',async t=>{
  process.env.META_CAPI_ENABLED='false';
  const session={role:'admin',tokenHash:'session1'};
  assert.equal(capi.startTest({...session,role:'staff'},config),false);
  const until=capi.startTest(session,config);
  assert.ok(until>Date.now());
  for(const name of ['PageView','ViewContent','AddToCart','InitiateCheckout']){
    const req=request();
    req.body.name=name;req.body.data={content_ids:['ARTY-PRODUCT-12']};
    await capi.storefront(req,()=>config);
    req.session=session;
    await capi.storefront(req,()=>config);
  }
  await capi.confirmed({...request(),session:{...session,tokenHash:'other'}},config,order());
  await capi.confirmed({...request(false),session},config,order());
  await capi.confirmed({...request(),session},config,order());
  assert.equal(calls.length,5);
  assert.ok(calls.every(call=>call.body.test_event_code==='TEST123'));
  t.mock.method(Date,'now',()=>until+1);
  await capi.storefront({...request(),session},()=>config);
  assert.equal(calls.length,5);
});

test('only consenting requests forward a well-formed recent Meta click cookie',async()=>{
  const value='fb.1.'+Date.now()+'.TestClick_012345';
  for(const [marketing,cookie] of [[false,value],[true,value],[true,'fb.1.1000000000000.TestClick_012345'],[true,value+'@example.org']]){
    const req=request(marketing);
    req.headers.cookie+='; _fbc='+cookie;
    await capi.storefront(req,()=>config);
  }
  assert.equal(calls.length,3);
  assert.deepEqual(calls.map(c=>c.body.data[0].user_data.fbc),[value,undefined,undefined]);
});

test('a saved inquiry issues one anonymous Lead receipt and ignores client event IDs',()=>{
  const req=request();
  req.body={metaLeadReceipt:true,metaEventId:randomUUID(),email:'secret@example.org',reference:'EVT-ABC123',notes:'private'};
  const id=capi.acceptedLead(req,config);
  assert.match(id,/^[0-9a-f-]{36}$/);
  assert.notEqual(id,req.body.metaEventId);
  assert.equal(calls.length,1);
  const [lead]=calls[0].body.data;
  assert.equal(lead.event_name,'Lead');
  assert.equal(lead.event_id,id);
  assert.equal(lead.event_source_url,'https://creationarty.com/events');
  assert.deepEqual(lead.custom_data,{});
  assert.doesNotMatch(calls[0].options.body,/secret|EVT-ABC123|private|email|phone/);
});
test('Lead requires both signed advertising consent and a receipt-aware client',()=>{
  const denied=request(false);
  denied.body.metaLeadReceipt=true;
  assert.equal(capi.acceptedLead(denied,config),undefined);
  assert.equal(capi.acceptedLead(request(),config),undefined);
  const req=request();
  req.body.metaLeadReceipt=true;
  assert.equal(capi.acceptedLead(req,{}),undefined);
  process.env.META_CAPI_ENABLED='false';
  assert.equal(capi.acceptedLead(req,config),undefined);
  assert.equal(calls.length,0);
});
