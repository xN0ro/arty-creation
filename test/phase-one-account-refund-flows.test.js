'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { test, mock } = require('node:test');
const { harness, deferred } = require('./helpers/phase-one');
const h = harness();
const browserScript = fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');

function browser({storage=new Map(),receive}={}) {
  const messages=[],requests=[],googleButtons=[];
  const googleSlot={textContent:'',innerHTML:''};
  let googleCallback;
  const environment = {
    I18n:require('../public/i18n-core'),crypto,console,URL,URLSearchParams,setTimeout,clearTimeout,
    location:{hash:'#/profile'},addEventListener(){},
    localStorage:{
      getItem:key=>storage.get(key) ?? null,
      setItem:(key,value)=>storage.set(key,value),
      removeItem:key=>storage.delete(key)
    },
    document:{addEventListener(){},querySelectorAll:()=>[],querySelector:()=>null,
      getElementById:id=>id==='profileGoogleLinkButton'?googleSlot:null},
    google:{accounts:{id:{
      initialize(options){googleCallback=options.callback},
      renderButton(target,options){googleButtons.push({target,options})}
    }}},
    prompt:(_question,defaultValue)=>typeof defaultValue==='string' && /^\d+\.\d+$/.test(defaultValue)?'10':'Adjustment',
    confirm:()=>true,
    recordToast:(message,type)=>messages.push({message,type}),
    async artyFetch(url,options) {
      const headers={...options.headers};
      const request={url,method:options.method,headers:{...headers},body:JSON.parse(options.body)};
      requests.push(request);
      const bearer=headers.Authorization?.replace(/^Bearer /,'');
      delete headers.Authorization;
      const result=await h.api(url.slice('/api'.length),{token:bearer,method:request.method,headers,body:request.body});
      const response={ok:result.status>=200&&result.status<300,json:async()=>result.data,status:result.status};
      await receive?.(request,response);
      return response;
    }
  };
  environment.window=environment;
  const context=vm.createContext(environment);
  vm.runInContext(browserScript,context,{filename:'public/app.js'});
  const run=code=>vm.runInContext(code,context);
  run('showToast=recordToast;updateAuthUI=()=>{};loadAdminData=async()=>{};loadEventRequests=async()=>{};renderAdminEvents=()=>{};openAdminEventRequest=()=>{};renderProfilePage=async()=>{}');
  function as(user,token) {
    context.testUser=user;
    context.testToken=token;
    run('currentUser=testUser;authToken=testToken;googleClientId="mock-google-audience"');
  }
  function target(kind,value) {
    context.testTarget=value;
    run(kind==='order'?'adminOrders=[testTarget]':'eventRequests=[testTarget]');
  }
  const refund=(kind,id)=>run((kind==='order'?'createRefund':'refundPrivateEvent')+'('+JSON.stringify(id)+')');
  return {as,target,refund,run,messages,requests,storage,googleButtons,googleSlot,
    acceptGoogle:response=>googleCallback(response)};
}

async function paidOrder() {
  h.seed({kits:[h.kit()]});
  const placed=await h.checkout([{id:1}]);
  assert.equal(placed.status,200,JSON.stringify(placed.data));
  const intent=h.provider.intents.get(placed.data.payment.paymentIntentId);
  Object.assign(intent,h.paid(intent));
  assert.equal((await h.webhook(intent)).status,200);
  return h.server.readDB().orders[0];
}

function paidEvent() {
  const id=42, reference='pi_mock_followup_event';
  h.provider.intents.set(reference,{id:reference,amount:10000,currency:'cad',amount_received:10000,
    status:'succeeded',metadata:{eventRequestId:String(id)}});
  h.seed({eventRequests:[{id,email:'buyer@example.test',reference:'EV42',status:'payée',quoteAmount:100,
    quotePaidAt:new Date().toISOString(),quotePaymentStatus:'paid',paymentAmountReceived:100,paymentReference:reference,quoteRefunds:[]}]});
  return h.server.readDB().eventRequests[0];
}

function storedTarget(kind) {
  const db=h.server.readDB();
  return (kind==='order'?db.orders:db.eventRequests)[0];
}

for(const kind of ['order','event']){
  test(kind+' refund UI keeps the action key across a lost response and reload, then starts a new equal refund',async()=>{
    const item=kind==='order'?await paidOrder():paidEvent();
    const storage=new Map();
    const first=browser({storage,receive:()=>{throw Error('Response was interrupted after Stripe accepted it');}});
    first.as({id:100},h.ownerToken);
    first.target(kind,item);
    await first.refund(kind,item.id);
    assert.equal(first.requests.length,1);
    assert.match(first.requests[0].headers['Idempotency-Key'],/^[a-f0-9-]{36}$/);
    assert.equal(h.provider.refunds.size,1);
    assert.equal(storage.size,1);

    const reloaded=browser({storage});
    reloaded.as({id:100},h.ownerToken);
    reloaded.target(kind,storedTarget(kind));
    assert.equal(reloaded.run('hasSavedRefundAction('+JSON.stringify(kind)+','+JSON.stringify(item.id)+')'),true);
    await reloaded.refund(kind,item.id);
    assert.deepEqual(reloaded.requests[0],first.requests[0]);
    assert.equal(reloaded.messages.at(-1).message,reloaded.run("I18n.t('Ce remboursement avait déjà été effectué.')"));
    assert.equal(h.provider.refunds.size,1);
    assert.equal(storage.size,0);

    reloaded.target(kind,storedTarget(kind));
    await reloaded.refund(kind,item.id);
    assert.notEqual(reloaded.requests[1].headers['Idempotency-Key'],reloaded.requests[0].headers['Idempotency-Key']);
    assert.deepEqual(reloaded.requests[1].body,reloaded.requests[0].body);
    assert.equal(h.provider.refunds.size,2);
    assert.equal(storedTarget(kind).refundedTotal??storedTarget(kind).quoteRefundedTotal,20);
    for(const request of reloaded.requests) {
      const duplicate=await h.api(request.url.slice(4),{token:h.ownerToken,headers:{'Idempotency-Key':request.headers['Idempotency-Key']},body:request.body});
      assert.equal(duplicate.status,200);
      assert.equal(duplicate.data.replayed,true);
    }
    const changed=await h.api(reloaded.requests[0].url.slice(4),{
      token:h.ownerToken,headers:{'Idempotency-Key':reloaded.requests[0].headers['Idempotency-Key']},body:{...reloaded.requests[0].body,amount:12}
    });
    assert.equal(changed.status,409);
    assert.equal(h.provider.refunds.size,2);
  });
}

test('an unresolved refund rejects a new key and concurrent requests with the same key share the original operation',{timeout:10000},async()=>{
  const order=await paidOrder();
  const path='/admin/orders/'+order.id+'/refund';
  const entered=deferred(),release=deferred();
  h.provider.extras.request=async call=>{
    if(call.path==='/v1/refunds' && call.method==='POST'){entered.resolve();await release.promise}
  };
  const request=key=>h.api(path,{token:h.ownerToken,headers:{'Idempotency-Key':key},body:{amount:10,reason:'Adjustment'}});
  const first=request('same-operation');
  await entered.promise;
  const retry=request('same-operation');
  try{
    const other=await request('new-operation');
    assert.equal(other.status,409);
    assert.equal(h.server.readDB().refunds.length,1);
  }finally{release.resolve()}
  const results=await Promise.all([first,retry]);
  assert.ok(results.every(result=>result.status===200));
  assert.deepEqual(results.map(result=>result.data.replayed).sort(),[false,true]);
  assert.equal(h.provider.refunds.size,1);
});

test('a refund key also binds to the original order or private event',async()=>{
  const order=await paidOrder(), eventId=42,reference='pi_mock_other_target';
  h.provider.intents.set(reference,{id:reference,amount:10000,currency:'cad',amount_received:10000,
    status:'succeeded',metadata:{eventRequestId:String(eventId)}});
  h.server.mutateDB(db=>{db.eventRequests.push({id:eventId,email:'buyer@example.test',status:'payée',quoteAmount:100,
    quotePaidAt:new Date().toISOString(),quotePaymentStatus:'paid',paymentReference:reference,quoteRefunds:[]})});
  const options={token:h.ownerToken,headers:{'Idempotency-Key':'unique-target-key'},body:{amount:10,reason:'Adjustment'}};
  assert.equal((await h.api('/admin/orders/'+order.id+'/refund',options)).status,200);
  assert.equal((await h.api('/admin/event-requests/'+eventId+'/refund',options)).status,409);
  assert.equal(h.provider.refunds.size,1);
});

test('the refund interface keeps a pending key and displays a terminal failure accurately',async()=>{
  const event=paidEvent();
  h.provider.extras.refundStatus='pending';
  const ui=browser();
  ui.as({id:100},h.ownerToken);
  ui.target('event',event);
  await ui.refund('event',event.id);
  assert.match(ui.messages.at(-1).message,/traitement|processing/);
  assert.equal(ui.storage.size,1);
  const remote=[...h.provider.refunds.values()][0];
  remote.status='failed';
  ui.target('event',storedTarget('event'));
  await ui.refund('event',event.id);
  assert.equal(ui.messages.at(-1).type,'error');
  assert.equal(ui.storage.size,0);
  assert.equal(ui.requests[0].headers['Idempotency-Key'],ui.requests[1].headers['Idempotency-Key']);
  assert.equal(h.provider.refunds.size,1);
});

test('profile saves preserve names and accents and normalize whitespace in name and phone',async()=>{
  for(const [entered,name] of [['Jessica Smith','Jessica Smith'],['Thomas','Thomas'],['François','François'],['  Jessica \t  Smith  ','Jessica Smith']]){
    const result=await h.api('/users/me',{token:h.ownerToken,method:'PUT',body:{name:entered,phone:'  +1 \t 514  555 0123  '}});
    assert.equal(result.status,200);
    assert.equal(result.data.user.name,name);
    assert.equal(result.data.user.phone,'+1 514 555 0123');
    assert.equal(h.server.readDB().users[0].name,name);
  }
});

const googleIdentity=(email,sub='legacy-subject')=>({
  email,sub,aud:'mock-google-audience',iss:'https://accounts.google.com',email_verified:true,exp:Math.floor(Date.now()/1000)+600
});
const googleBody={credential:'synthetic-google-token'};

test('a legacy third-party account recovers by email and links through the authenticated Google button',async()=>{
  const email='legacy@example.test';
  h.server.mutateDB(db=>{db.users.push({id:20,email,name:'Legacy User',provider:'google',googleLinkedAt:'2026-01-01T00:00:00Z',linkedProviders:['google'],password:'',role:'user'})});
  h.provider.google=googleIdentity(email);
  assert.equal((await h.api('/users/google',{body:googleBody})).status,409);
  assert.equal((await h.api('/users/forgot-password',{body:{email}})).status,200);
  const mail=[...h.provider.emails.values()].at(-1);
  const resetToken=mail.html.match(/#\/reset-password\?token=([a-f0-9]{64})/)[1];
  const password='secure-recovered-password';
  assert.equal((await h.api('/users/reset-password',{body:{token:resetToken,password,confirmPassword:password}})).status,200);
  const login=await h.api('/users/login',{body:{email,password}});
  assert.equal(login.status,200);
  assert.equal(login.data.user.emailVerified,true);
  assert.equal(login.data.user.googleLinked,false);
  assert.equal((await h.api('/users/google',{body:googleBody,token:login.data.token})).status,409);

  const ui=browser();
  ui.as(login.data.user,login.data.token);
  assert.match(ui.run('renderProfileGoogleLink()'),/profileGoogleLinkButton/);
  ui.run('switchProfileTab("settings")');
  const button=ui.googleButtons[0];
  assert.equal(button.target,ui.googleSlot);
  await ui.acceptGoogle({...googleBody,state:button.options.state});
  assert.equal(ui.requests[0].url,'/api/users/google/link');
  assert.equal(ui.requests[0].headers.Authorization,'Bearer '+login.data.token);
  assert.equal(ui.run('authToken'),login.data.token);
  assert.equal(ui.run('currentUser.googleLinked'),true);
  assert.equal(h.server.readDB().users.find(user=>user.id===20).googleSubject,'legacy-subject');
  const signIn=await h.api('/users/google',{body:googleBody});
  assert.equal(signIn.status,200);
  assert.equal(signIn.data.user.id,20);
});

test('Google linking rejects unauthorized, unverified, wrong-email, conflicting and disabled accounts',async()=>{
  const link=token=>h.api('/users/google/link',{body:googleBody,token});
  const email='unverified@example.test';
  h.provider.google=googleIdentity(email);
  assert.equal((await link()).status,401);
  const signup=await h.api('/users/register',{body:{email,name:'Unverified Buyer',password:h.password}});
  assert.equal((await link(signup.data.token)).status,403);
  h.server.mutateDB(db=>{db.users.find(user=>user.email===email).emailVerifiedAt=new Date().toISOString()});
  h.provider.google={...googleIdentity('another@example.test'),hd:'example.test'};
  assert.equal((await link(signup.data.token)).status,409);
  h.provider.google=googleIdentity(email,'conflicting-subject');
  h.server.mutateDB(db=>{db.users[0].googleSubject='conflicting-subject'});
  assert.equal((await link(signup.data.token)).status,409);
  h.provider.google=googleIdentity(email,'own-subject');
  assert.equal((await link(signup.data.token)).status,200);
  h.provider.google=googleIdentity(email,'replacement-subject');
  assert.equal((await link(signup.data.token)).status,409);
  h.server.mutateDB(db=>{db.users.find(user=>user.email===email).accountDisabledAt=new Date().toISOString()});
  assert.equal((await link(signup.data.token)).status,401);
  assert.equal(h.server.readDB().users.find(user=>user.email===email).googleSubject,'own-subject');
});

test('Google linking rechecks the account after provider verification starts',{timeout:10000},async()=>{
  const email='verified@example.test',token='verified-session';
  h.server.mutateDB(db=>{
    db.users.push({id:25,email,emailVerifiedAt:new Date().toISOString(),role:'user'});
    db.sessions.push({userId:25,tokenHash:h.hash(token)});
  });
  h.provider.google=googleIdentity(email);
  const entered=deferred(),release=deferred();
  const original=https.get;
  const paused=mock.method(https,'get',(url,callback)=>{
    const request=new EventEmitter();
    entered.resolve();
    release.promise.then(()=>original(url,callback));
    return request;
  });
  const linking=h.api('/users/google/link',{body:googleBody,token});
  await entered.promise;
  try{
    h.server.mutateDB(db=>{db.users.find(user=>user.id===25).accountDisabledAt=new Date().toISOString()});
  }finally{release.resolve()}
  try{assert.equal((await linking).status,401)}
  finally{paused.mock.restore()}
  assert.equal(h.server.readDB().users.find(user=>user.id===25).googleSubject,undefined);
});

test('verified Google owner rename to shorter mailbox keeps same administrator, history and permissions',async()=>{
  const old='naira.berujanyan@creationarty.com',next='naira@creationarty.com';
  h.server.mutateDB(db=>{
    const owner=db.users[0];owner.email=old;owner.emailVerifiedAt='2026-01-01';owner.googleSubject='owner-stable-sub';
    db.adminEmails=[old];db.artyOwnerRename={from:'info@creationarty.com',to:old,userId:owner.id};
    db.eventRequests.push({id:10,name:'Fixture event',crm:{owner:old,ownerUserId:owner.id}});
    db.supportRequests=[{id:1,assignedTo:old}];
  });
  h.provider.google={...googleIdentity(next,'wrong-subject'),hd:'creationarty.com'};
  assert.equal((await h.api('/users/google',{body:googleBody})).status,409);
  h.provider.google={...googleIdentity(next,'owner-stable-sub'),hd:'creationarty.com'};
  const login=await h.api('/users/google',{body:googleBody});
  assert.equal(login.status,200,JSON.stringify(login.data));assert.equal(login.data.user.id,100);
  assert.equal(login.data.user.role,'admin');assert.equal(login.data.user.email,next);
  const db=h.server.readDB();
  assert.equal(db.users.length,1);assert.deepEqual(db.adminEmails,[next]);
  assert.equal(db.eventRequests[0].crm.owner,next);assert.equal(db.supportRequests[0].assignedTo,next);
  assert.equal(db.sessions.some(s=>s.tokenHash===h.hash(h.ownerToken)),false);
  assert.equal((await h.api('/users/me',{token:login.data.token})).status,200);
});
