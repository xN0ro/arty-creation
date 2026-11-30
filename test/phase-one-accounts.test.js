'use strict';

const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { harness, deferred } = require('./helpers/phase-one');

const h = harness();
const email = 'buyer@example.test';
const guest = {id:49,email,reference:'GUEST-49',eventType:'Private workshop'};
const signUp = (address=email) => h.api('/users/register',{body:{email:address,name:'Test Customer',password:h.password}});
const login = address => h.api('/users/login',{body:{email:address,password:h.password}});
const claims = (email,sub='subject1',extra={}) => ({
  email,sub,aud:'mock-google-audience',iss:'https://accounts.google.com',email_verified:true,exp:Math.floor(Date.now()/1000)+600,...extra
});
const google = token => h.api('/users/google',{token,body:{credential:'synthetic-credential'}});

test('a local registration cannot claim guest history until mailbox recovery binds the records',async () => {
  h.seed({eventRequests:[guest]});
  const account = await signUp();
  assert.equal(account.status,200);
  assert.deepEqual((await h.api('/event-requests/mine',{token:account.data.token})).data,[]);
  const reset = await h.api('/users/forgot-password',{body:{email}});
  assert.equal(reset.status,200);
  const mail = [...h.provider.emails.values()].at(-1);
  const raw = mail.html.match(/#\/reset-password\?token=([a-f0-9]{64})/)[1];
  const changed = await h.api('/users/reset-password',{body:{token:raw,password:'recovered-password',confirmPassword:'recovered-password'}});
  assert.equal(changed.status,200);
  assert.equal((await h.api('/event-requests/mine',{token:account.data.token})).status,401);
  const recovered = await h.api('/users/login',{body:{email,password:'recovered-password'}});
  assert.equal(recovered.status,200);
  assert.equal(h.server.readDB().eventRequests[0].userId,recovered.data.user.id);
  assert.deepEqual((await h.api('/event-requests/mine',{token:recovered.data.token})).data.map(item=>item.id),[49]);
  assert.equal((await h.api('/users/reset-password',{body:{token:raw,password:'another-password',confirmPassword:'another-password'}})).status,400);
});

test('authoritative Google claims revoke unverified credentials and sessions and bind guest history',async () => {
  const address='guest@gmail.com';
  h.seed({eventRequests:[{...guest,email:address}]});
  const untrusted=await signUp(address);
  h.provider.google=claims(address);
  const claimed=await google();
  assert.equal(claimed.status,200);
  assert.equal(claimed.data.user.id,untrusted.data.user.id);
  assert.equal((await login(address)).status,401);
  assert.equal((await h.api('/users/me',{token:untrusted.data.token})).status,401);
  assert.deepEqual((await h.api('/event-requests/mine',{token:claimed.data.token})).data.map(item=>item.id),[49]);
  h.provider.google=claims(address,'different-subject');
  assert.equal((await google()).status,409);
});

test('third-party Google email claims cannot link an existing registration or inherit staff access',async () => {
  h.seed({eventRequests:[guest]});
  const untrusted=await signUp();
  h.provider.google=claims(email);
  assert.equal((await google()).status,409);
  assert.deepEqual((await h.api('/event-requests/mine',{token:untrusted.data.token})).data,[]);
  const raw='synthetic-invitation-token';
  h.server.mutateDB(db => {
    db.adminAccessGrants=[{id:'staff-1',email,active:true,verifiedUserId:null,permissions:['orders'],
      inviteTokenHash:h.hash(raw),inviteExpiresAt:new Date(Date.now()+60000).toISOString()}];
  });
  assert.equal((await h.api('/admin/orders',{token:untrusted.data.token})).status,403);
  const accepted=await h.api('/staff-invite/accept?token='+raw);
  assert.equal(accepted.status,302);
  assert.match(accepted.headers.get('location'),/#\/forgot-password$/);
  assert.equal((await h.api('/staff-invite/accept?token='+raw)).status,400);
  assert.equal((await h.api('/admin/orders',{token:untrusted.data.token})).status,401);
  assert.equal((await login(email)).status,401);
  assert.equal(h.server.readDB().adminAccessGrants[0].verifiedUserId,untrusted.data.user.id);
  await h.api('/users/forgot-password',{body:{email}});
  const mail=[...h.provider.emails.values()].at(-1);
  const token=mail.html.match(/#\/reset-password\?token=([a-f0-9]{64})/)[1];
  assert.equal((await h.api('/users/reset-password',{body:{token,password:'staff-password',confirmPassword:'staff-password'}})).status,200);
  const signedIn=await h.api('/users/login',{body:{email,password:'staff-password'}});
  assert.equal(signedIn.data.user.role,'staff');
  assert.equal((await h.api('/admin/orders',{token:signedIn.data.token})).status,200);
  assert.equal((await h.api('/admin/studio-config',{token:signedIn.data.token})).status,403);
});

test('login waits for bcrypt without overwriting a concurrent order or restoring a revoked account',async () => {
  h.seed({kits:[h.kit()]});
  const account=await signUp();
  const entered=deferred(), release=deferred();
  const original=bcrypt.compare;
  const guard=mock.method(bcrypt,'compare',async (...args) => {
    entered.resolve();
    await release.promise;
    return original(...args);
  });
  try {
    const waiting=login(email);
    await entered.promise;
    const order=await h.checkout([{id:1,qty:1}]);
    assert.equal(order.status,200);
    const disable=await h.api('/admin/crm/customers/'+email+'/disable',{token:h.ownerToken,body:{disabled:true}});
    assert.equal(disable.status,200);
    release.resolve();
    assert.equal((await waiting).status,403);
    const db=h.server.readDB();
    assert.equal(db.orders[0].id,order.data.order.id);
    assert.equal(db.kits[0].stockQty,9);
    assert.ok(db.users.find(user=>user.id===account.data.user.id).accountDisabledAt);
    assert.equal((await h.api('/users/me',{token:account.data.token})).status,401);
  } finally { release.resolve();guard.mock.restore(); }
});

test('password reset wins a race with a login that checked the previous password',async () => {
  const account=await signUp();
  const raw='synthetic-reset-token';
  h.server.mutateDB(db => {
    db.passwordResetTokens=[{userId:account.data.user.id,tokenHash:h.hash(raw),expiresAt:new Date(Date.now()+60000).toISOString()}];
  });
  const entered=deferred(), release=deferred(), original=bcrypt.compare;
  const guard=mock.method(bcrypt,'compare',async (...args)=>{entered.resolve();await release.promise;return original(...args);});
  try {
    const waiting=login(email);
    await entered.promise;
    const reset=await h.api('/users/reset-password',{body:{token:raw,password:'new-password',confirmPassword:'new-password'}});
    assert.equal(reset.status,200);
    release.resolve();
    assert.equal((await waiting).status,401);
    assert.equal(h.server.readDB().sessions.some(session=>session.userId===account.data.user.id),false);
  } finally { release.resolve();guard.mock.restore(); }
});

test('a stale snapshot cannot overwrite intervening changes even through the shared legacy writer',() => {
  const stale=h.server.readDB();
  h.server.mutateDB(db => { db.orders.push({id:'stable-order'}); });
  stale.users[0].name='Stale write';
  assert.throws(()=>h.server.writeDB(stale),{code:'DB_CONFLICT'});
  assert.equal(h.server.readDB().orders[0].id,'stable-order');
});

test('a calendar authorization that was disconnected in flight cannot overwrite the disconnect',async () => {
  const calendar=require('../google-calendar');
  const entered=deferred(),release=deferred();
  const ready=mock.method(calendar,'oauthReady',()=>true);
  const url=mock.method(calendar,'authorizationUrl',state=>'https://calendar.example.test/?state='+state);
  const exchange=mock.method(calendar,'exchangeCode',async ()=>{
    entered.resolve();
    await release.promise;
    return {email:'owner@example.test',refreshTokenEncrypted:'synthetic-provider-token'};
  });
  try {
    const connection=await h.api('/admin/crm/google-calendar/connect',{token:h.ownerToken,body:{}});
    assert.equal(connection.status,200);
    const state=new URL(connection.data.url).searchParams.get('state');
    const waiting=h.api('/google-calendar/oauth/callback?code=synthetic-code&state='+state);
    await entered.promise;
    const removed=await h.api('/admin/crm/google-calendar/disconnect',{token:h.ownerToken,body:{}});
    assert.equal(removed.status,200);
    h.server.mutateDB(db=>{db.orders.push({id:'parallel-order'});});
    release.resolve();
    assert.equal((await waiting).status,400);
    const db=h.server.readDB();
    assert.equal(db.crmIntegrations.googleCalendar,undefined);
    assert.equal(db.orders[0].id,'parallel-order');
  } finally { release.resolve();ready.mock.restore();url.mock.restore();exchange.mock.restore(); }
});
