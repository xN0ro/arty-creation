'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');
const { EventEmitter, once } = require('node:events');
const { mock, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {resolve,promise};
}

function harness() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'arty-phase-one-'));
  Object.assign(process.env,{
    ARTY_DATA_DIR:temp,GOOGLE_CLIENT_ID:'mock-google-audience',PAYMENT_PROVIDER:'stripe',
    STRIPE_SECRET_KEY:'sk_live_mock',STRIPE_PUBLISHABLE_KEY:'pk_live_mock',STRIPE_WEBHOOK_SECRET:'local-test-hook',
    RESEND_API_KEY:'re_mock',EMAIL_FROM:'test@example.test',ARTY_PUBLIC_URL:'https://test.example.test',ARTY_EMAIL_MODE:'',
    GOOGLE_CALENDAR_CLIENT_ID:'',GOOGLE_CALENDAR_CLIENT_SECRET:'',GOOGLE_CALENDAR_ACCESS_TOKEN:''
  });
  const provider = {intents:new Map(),refunds:new Map(),created:new Map(),refundKeys:new Map(),emails:new Map(),calls:[],extras:{}};
  mock.method(https,'get',(url, callback) => {
    assert.equal(new URL(url).hostname,'oauth2.googleapis.com');
    const request = new EventEmitter();
    queueMicrotask(() => response(callback,200,provider.google));
    return request;
  });
  mock.method(https,'request',(options, callback) => {
    assert.ok(['api.stripe.com','api.resend.com'].includes(options.hostname), 'network provider must be mocked');
    const request = new EventEmitter();
    let body = '';
    request.setTimeout = () => request;
    request.destroy = error => request.emit('error',error);
    request.write = data => { body += data; };
    request.end = () => queueMicrotask(async () => {
      try {
        const path = new URL(options.path,'https://' + options.hostname);
        const fields = Object.fromEntries(new URLSearchParams(body));
        const key = options.headers['Idempotency-Key'];
        const call = {method:options.method,path:path.pathname,query:path.searchParams,fields,key,body,host:options.hostname};
        provider.calls.push(call);
        const override = await provider.extras.request?.(call);
        if (override) return response(callback,override.status || 200,override.data);
        if (options.hostname === 'api.resend.com') {
          if (!provider.emails.has(key)) provider.emails.set(key,JSON.parse(body));
          return response(callback,200,{id:key});
        }
        if (path.pathname === '/v1/payment_intents' && options.method === 'POST') {
          if (!provider.created.has(key)) {
            const id = 'pi_mock_' + (provider.created.size + 1), metadata = {};
            for (const [name,value] of Object.entries(fields)) {
              if (name.startsWith('metadata[')) metadata[name.slice(9,-1)] = value;
            }
            provider.created.set(key,id);
            provider.intents.set(id,{id,currency:fields.currency,amount:Number(fields.amount),amount_received:0,
              status:'requires_payment_method',livemode:true,client_secret:id + '_secret',metadata});
            if (provider.extras.loseSetupResponse) {
              provider.extras.loseSetupResponse = false;
              throw new Error('mock response lost after Stripe set up payment');
            }
          }
          return response(callback,200,provider.intents.get(provider.created.get(key)));
        }
        const match = /^\/v1\/payment_intents\/([^/]+)(\/cancel)?$/.exec(path.pathname);
        if (match) {
          const intent = provider.intents.get(match[1]);
          if (!intent) return response(callback,404,{error:{message:'Unknown synthetic intent'}});
          if (match[2]) intent.status = 'canceled';
          return response(callback,200,intent);
        }
        if (path.pathname === '/v1/refunds' && options.method === 'GET') {
          return response(callback,200,{data:[...provider.refunds.values()].filter(row=>row.payment_intent===path.searchParams.get('payment_intent')),has_more:false});
        }
        if (path.pathname === '/v1/refunds' && options.method === 'POST') {
          if (!provider.refundKeys.has(key)) {
            const id = 're_mock_' + (provider.refunds.size + 1);
            const refund = {id,payment_intent:fields.payment_intent,amount:Number(fields.amount),currency:'cad',
              status:provider.extras.refundStatus || 'succeeded',metadata:{
                artyRefundId:fields['metadata[artyRefundId]'],artyEventRefundId:fields['metadata[artyEventRefundId]']
              }};
            provider.refundKeys.set(key,id);
            provider.refunds.set(id,refund);
            if (provider.extras.loseRefundResponse) {
              provider.extras.loseRefundResponse = false;
              throw new Error('mock response lost after Stripe accepted refund');
            }
          }
          return response(callback,200,provider.refunds.get(provider.refundKeys.get(key)));
        }
        if (path.pathname.startsWith('/v1/refunds/')) return response(callback,200,provider.refunds.get(path.pathname.split('/').at(-1)));
        throw new Error('Unexpected mock request ' + path.pathname);
      } catch (error) { request.emit('error',error); }
    });
    return request;
  });
  const server = require('../../server');
  const listener = server.app.listen(0,'127.0.0.1');
  const ready = once(listener,'listening');
  const password = 'test-password-only';
  const passwordHash = bcrypt.hashSync(password,4);
  const owner = 'owner@example.test';
  const ownerToken = 'test-owner-bearer';
  const hash = value => crypto.createHash('sha256').update(value).digest('hex');
  const seed = overrides => server.writeDB({
    users:[{id:100,email:owner,name:'Owner',password:passwordHash,role:'admin',provider:'local'}],
    sessions:[{userId:100,email:owner,tokenHash:hash(ownerToken)}],adminEmails:[owner],
    orders:[],eventRequests:[],refunds:[],discounts:[],kits:[],events:[],bookings:[],
    ...overrides
  });
  beforeEach(() => {
    provider.intents.clear();provider.refunds.clear();provider.created.clear();provider.refundKeys.clear();
    provider.emails.clear();provider.calls.length=0;provider.extras={};provider.google={};
    seed();
  });
  after(async () => {
    await new Promise((resolve,reject)=>listener.close(error=>error?reject(error):resolve()));
    fs.rmSync(temp,{recursive:true,force:true});
  });
  async function api(route,{body,method=body===undefined?'GET':'POST',token,headers={},redirect='manual',prefix='/api'}={}) {
    await ready;
    const response = await fetch('http://127.0.0.1:' + listener.address().port + prefix + route,
      {method,body:body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body),
        headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer ' + token}:{}),...headers},redirect});
    const text = await response.text();
    let data;
    try { data=JSON.parse(text); } catch { data=text; }
    return {status:response.status,data,headers:response.headers};
  }
  function webhook(intent,type='payment_intent.' + intent.status,id='evt_mock_' + crypto.randomUUID(),created=Math.floor(Date.now()/1000)) {
    const body = JSON.stringify({id,type,created,data:{object:intent}});
    const timestamp = Math.floor(Date.now()/1000);
    const signature = crypto.createHmac('sha256',process.env.STRIPE_WEBHOOK_SECRET).update(timestamp + '.' + body).digest('hex');
    return api('/stripe/webhook',{body,headers:{'Stripe-Signature':'t=' + timestamp + ',v1=' + signature}});
  }
  function paid(intent) { return {...intent,status:'succeeded',amount_received:intent.amount}; }
  const customer={name:'Example Buyer',email:'buyer@example.test'};
  const address={line1:'1 Example Street',city:'Montréal',province:'QC',postal:'H2X 1Y4',country:'Canada'};
  const kit=(id=1,stockQty=10,price=50)=>({id,name:'Kit ' + id,stockQty,inStock:stockQty>0,price});
  const event=(bookedSpots=0)=>({id:7,title:'Synthetic event',date:'2099-01-01',time:'15:00',maxSpots:5,bookedSpots,price:20});
  async function checkout(items,options={},request={}){
    const body={items,customer,address,...options};
    const review=await api('/checkout/agreement',{...request,body});
    if(review.status!==200)return review;
    const language=request.headers?.['X-Arty-Language']==='en'?'en':'fr';
    return api('/orders',{...request,body:{...body,agreement:{token:review.data.token,accepted:true,frenchVersionPresented:true,language,englishChoice:language==='en'}}});
  }
  const changeStatus=(order,status)=>api('/admin/orders/' + order + '/status',{method:'PUT',token:ownerToken,body:{status}});
  return {api,webhook,paid,server,seed,provider,ownerToken,password,passwordHash,hash,kit,event,checkout,changeStatus,customer,address};
}
function response(callback,status,data) {
  const result = new EventEmitter();
  result.statusCode=status;
  callback(result);
  result.emit('data',JSON.stringify(data));
  result.emit('end');
}

module.exports = {harness,deferred};
