'use strict';
const {isIP}=require('node:net');
const {randomUUID}=require('node:crypto');
const {preferences}=require('./privacy-consent');
const {buildPurchasePayload,metaPayload}=require('./public/marketing-purchase-core');

const allowed=new Set(['PageView','ViewContent','AddToCart','InitiateCheckout']);
const recent=new Map();
const rates=new Map();

const tests=new Map();
function configured(config){
  const meta=config?.analytics?.meta;
  return !!process.env.META_ACCESS_TOKEN?.trim() &&
    meta?.enabled===true && /^\d{5,25}$/.test(meta.pixelId) && meta.pixelId===process.env.META_PIXEL_ID;
}

function enabled(config){
  return process.env.META_CAPI_ENABLED==='true' && configured(config);
}

// A test is explicitly started by the storefront owner and bound to their
// existing session. Never attach a test code globally to visitor traffic.
function startTest(session,config){
  if(session?.role!=='admin'||!session.tokenHash||session.audience==='crm'||!configured(config)||
    process.env.META_CAPI_ENABLED!=='false'||!/^TEST[0-9]{3,15}$/.test(process.env.META_TEST_EVENT_CODE||''))return false;
  const until=Date.now()+900000;
  remember(tests,session.tokenHash,{until,code:process.env.META_TEST_EVENT_CODE});
  return until;
}
function testCode(session){
  const test=session?.role==='admin'&&tests.get(session.tokenHash);
  return test&&test.until>Date.now()&&process.env.META_CAPI_ENABLED==='false'?test.code:'';
}

function remember(map,key,value){
  if(map.size>=5000)map.delete(map.keys().next().value);
  map.set(key,value);
}

function userData(req){
  const ua=req.headers['user-agent'];
  if(!ua||!isIP(req.ip))return null;
  const data={client_user_agent:ua.slice(0,512),client_ip_address:req.ip};
  const fbp=/(?:^|;\s*)_fbp=(fb\.\d\.\d{10,13}\.\d{1,30})(?:;|$)/.exec(req.headers.cookie||'');
  if(fbp)data.fbp=fbp[1];
  const fbc=/(?:^|;\s*)_fbc=(fb\.\d\.(\d{13})\.[A-Za-z0-9_-]{8,300})(?:;|$)/.exec(req.headers.cookie||'');
  if(fbc&&Number(fbc[2])<=Date.now()+300000&&Number(fbc[2])>=Date.now()-90*86400000)data.fbc=fbc[1];
  return data;
}

async function send(config,user,name,id,custom,code){
  const now=Date.now();
  const key=name+':'+id;
  if(recent.get(key)>now)return;
  remember(recent,key,now+(['Purchase','Lead'].includes(name)?86400000:300000));
  try{
    // Never include checkout URLs, query strings, hashes or arbitrary client fields.
    const origin=new URL(config.siteUrl).origin;
    if(!origin.startsWith('https://'))throw Error();
    const event={event_name:name,event_time:Math.floor(now/1000),event_id:id,
      action_source:'website',event_source_url:origin+(name==='Lead'?'/events':'/'),user_data:user,custom_data:custom};
    const body={data:[event]};
    if(code)body.test_event_code=code;
    const response=await fetch('https://graph.facebook.com/v25.0/'+process.env.META_PIXEL_ID+'/events',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(3000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.META_ACCESS_TOKEN.trim()},
      body:JSON.stringify(body)
    });
    if(!response.ok||(await response.json()).events_received!==1)throw Error();
    return true;
  }catch{
    recent.delete(key);
    console.warn('Meta conversion delivery failed:',name);
    return false;
  }
}

// Only called after Stripe verification and database commit. A webhook alone
// has no current browser consent, so never infer permission from order details.
function confirmed(req,config,order){
  try{
    const code=testCode(req.session);
    if(!(code?configured(config):enabled(config))||!preferences(req).marketing)return;
    const age=Date.now()-Date.parse(order.paidAt);
    if(!Number.isFinite(age)||age<0||age>86400000)return;
    const payload=buildPurchasePayload(order);
    const user=userData(req);
    if(payload&&user)return send(config,user,'Purchase',payload.arty_event_id,metaPayload(payload),code);
  }catch{console.warn('Meta purchase skipped');}
}

// Only the committed event-request handler can issue a Lead. The flag indicates
// a client that can reuse the receipt ID, never permission on its own.
function acceptedLead(req,config){
  try{
    if(req.body?.metaLeadReceipt!==true||!preferences(req).marketing)return;
    const code=testCode(req.session);
    if(!(code?configured(config):enabled(config)))return;
    const user=userData(req);
    if(!user)return;
    const id=randomUUID();
    void send(config,user,'Lead',id,{},code);
    return id;
  }catch{console.warn('Meta lead skipped');}
}

function storefront(req,getConfig){
  const code=testCode(req.session);
  if((!code&&process.env.META_CAPI_ENABLED!=='true')||!preferences(req).marketing)return;
  const {name,id,data}=req.body||{};
  if(!allowed.has(name)||typeof id!=='string'||!/^(?:[a-f0-9-]{36}|arty-\d{13}-[a-z0-9]{1,18})$/.test(id))return;
  const user=userData(req);
  if(!user)return;
  const minute=Math.floor(Date.now()/60000);
  const key=minute+':'+req.ip;
  const count=rates.get(key)||0;
  if(count>=60)return;
  remember(rates,key,count+1);
  const config=getConfig();
  if(!(code?configured(config):enabled(config)))return;
  const custom=name==='PageView'?{}:metaPayload(data||{});
  delete custom.order_id;
  if(name!=='PageView'){
    const valid=value=>typeof value==='string'&&/^ARTY-(PRODUCT|EVENT)-\d{1,18}$/.test(value);
    if(!custom.content_ids?.every(valid)||custom.contents?.some(row=>!valid(row.id)))return;
  }
  return send(config,user,name,id,custom,code);
}

module.exports={enabled,confirmed,acceptedLead,storefront,startTest};
