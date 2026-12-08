'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const bcrypt = require('bcryptjs');

const temp = mkdtempSync(join(tmpdir(),'arty-standalone-'));
Object.assign(process.env, { ARTY_DATA_DIR:temp, ARTY_CRM_ENABLED:'1', ARTY_CRM_ORIGIN:'',
  ARTY_CRM_MAIL_DISABLED:'1', PAYMENT_PROVIDER:'', ARTY_CRM_SALES_DATABASE_URL:'', ARTY_CRM_SALES_DATABASE_NAME:'' });
const { app, writeDB, readDB } = require('../server');
const password = 'synthetic-staff-preview';
const hash = bcrypt.hashSync(password,4);
const verified = '2026-12-01T08:00:00Z';
let listener, origin;

before(async () => {
  const users = [['owner','admin'],['manager','staff'],['rep','staff'],['outside','staff'],['shopper','user']]
    .map(([name,role], index)=>({ id:index+1,name,email:name+'@example.test',role,password:hash,
      provider:'local',emailVerifiedAt:verified }));
  writeDB({
    adminEmails:['owner@example.test'], users, sessions:[],
    adminAccessGrants:[
      {id:'manager',email:users[1].email,verifiedUserId:2,acceptedAt:verified,active:true,crmTeamId:'studio',permissions:['leads','crm_manager','crm_exports']},
      {id:'rep',email:users[2].email,verifiedUserId:3,acceptedAt:verified,active:true,crmTeamId:'studio',permissions:['leads','customers','crm_purchase_history']},
      {id:'outside',email:users[3].email,verifiedUserId:4,acceptedAt:verified,active:true,crmTeamId:'other',permissions:['leads']},
    ],
    cms:{}, crmLeads:[], supportRequests:[], bookings:[],
    orders:[{id:'fixture-order',userId:5,customer:{email:users[4].email},total:12,refundedTotal:2}],
    eventRequests:[
      {id:1,name:'Studio request',eventType:'Painting workshop',status:'nouvelle',email:users[4].email,crm:{ownerUserId:'3',status:'new'}},
      {id:2,name:'Other request',eventType:'Workshop',status:'nouvelle',crm:{ownerUserId:'4',status:'new'}},
      {id:3,name:'Expired event proposal',eventType:'Workshop',reference:'EVT-FIXTURE',userId:5,status:'paiement prêt',
        paymentLinkExpiresAt:'2020-01-01T00:00:00Z',paymentLinkUrl:'https://fixture.example.test/private',
        quoteSnapshot:{ kind:'event', revision:1, merchant:{brand:'Arty Création'}, customer:{name:'Synthetic'},
          items:[], subtotal:0,shipping:0,discount:0,total:0,taxes:[],policies:[] },crm:{ownerUserId:'4',status:'new'}},
    ],
  });
  await new Promise(resolve=>{listener=app.listen(0,'127.0.0.1',resolve)});
  origin='http://127.0.0.1:'+listener.address().port;
});

after(async()=>{
  await new Promise(resolve=>listener.close(resolve));
  rmSync(temp,{recursive:true,force:true});
});

function request(path,options={}) {
  const {body,cookie,method=body?'POST':'GET',from=origin,token}=options;
  return fetch(origin+path,{method,headers:{...(['GET','HEAD'].includes(method)?{}:{Origin:from}),
    ...(body&&{'Content-Type':'application/json'}),...(cookie&&{Cookie:cookie}),...(token&&{Authorization:'Bearer '+token})},
  ...(body&&{body:JSON.stringify(body)})});
}
async function login(name) {
  const response=await request('/api/crm/login',{body:{email:name+'@example.test',password}});
  assert.equal(response.status,200);
  const header=response.headers.get('set-cookie');
  assert.match(header,/HttpOnly/i);
  assert.match(header,/SameSite=Strict/i);
  assert.doesNotMatch(await response.text(),/tokenHash|\"token\"/);
  return header.split(';')[0];
}

test('staff-only sign-in issues an origin-bound cookie and logout revokes its session',async()=>{
  const page=await request('/crm');
  assert.equal(page.status,200);
  assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.match(await page.text(),/crm-assets\/shell.js/);
  const disabled=await request('/api/crm/login',{body:{email:'shopper@example.test',password}});
  assert.equal(disabled.status,403);
  assert(!disabled.headers.has('set-cookie'));
  assert.equal((await request('/api/crm/login',{body:{email:'owner@example.test',password},from:'https://unrelated.example.test'})).status,403);
  const cookie=await login('owner');
  assert.equal((await request('/api/crm/session',{cookie})).status,200);
  const raw=cookie.split('=')[1];
  assert.equal((await request('/api/users/me',{token:raw})).status,401);
  assert.equal((await request('/api/admin/crm/summary',{token:raw})).status,401);
  assert.equal((await request('/api/crm/logout',{cookie,body:{},from:'https://unrelated.example.test'})).status,403);
  assert.equal((await request('/api/crm/logout',{cookie,body:{}})).status,204);
  assert.equal((await request('/api/crm/session',{cookie})).status,401);
});

test('team scope and explicit prospect-to-customer assignment protect website data',async()=>{
  const manager=await login('manager');
  const rep=await login('rep');
  const rows=await (await request('/api/crm/website/events',{cookie:manager})).json();
  assert.deepEqual(rows.map(row=>row.id),[1]);
  assert.equal((await request('/api/crm/website/events/2',{cookie:manager})).status,404);
  assert.equal((await request('/api/admin/event-requests/2/quote-preview',{cookie:manager,body:{}})).status,403);
  const assignment='/api/crm/customers/shopper%40example.test/assignment';
  assert.equal((await request('/api/crm/website/customers/shopper%40example.test',{cookie:rep})).status,404);
  assert.equal((await request(assignment,{cookie:rep,method:'PUT',body:{owner:'rep@example.test'}})).status,403);
  const owner=await login('owner');
  assert.equal((await request(assignment,{cookie:owner,method:'PUT',body:{owner:'rep@example.test'}})).status,200);
  const data=await (await request('/api/crm/website/customers/shopper%40example.test',{cookie:rep})).json();
  assert.equal(data.orders[0].id,'fixture-order');
  assert.equal(data.orders[0].refundedTotal,2);
  assert.deepEqual(data.events.map(row=>row.id),[1]);
  const csv=await request('/api/crm/exports/leads.csv',{cookie:manager});
  assert.equal(csv.status,200);
  assert.doesNotMatch(await csv.text(),/Other request/);
  assert(readDB().crmAuditEvents.some(row=>row.action==='leads.exported'&&row.actorUserId==='2'));
  assert.equal((await request('/api/admin/access-grants/rep',{cookie:owner,method:'PUT',body:{permissions:['leads'],active:false}})).status,200);
  assert.equal((await request('/api/crm/session',{cookie:rep})).status,401);
});

test('customer account access survives event quote token expiry',async()=>{
  const user=await request('/api/users/login',{body:{email:'shopper@example.test',password}});
  const {token}=await user.json();
  const quote=await request('/api/event-requests/3/account-quote',{token});
  assert.equal(quote.status,200);
  const data=await quote.json();
  assert(!data.activeLink);
  const pdf=await request('/api/event-requests/3/account-quote.pdf',{token});
  assert.equal(pdf.status,200);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
  assert.equal((await request('/api/event-requests/2/account-quote.pdf',{token})).status,404);
});
