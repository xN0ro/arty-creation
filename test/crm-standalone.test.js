'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { EventEmitter } = require('node:events');
const https = require('node:https');
const bcrypt = require('bcryptjs');

const temp = mkdtempSync(join(tmpdir(),'arty-standalone-'));
Object.assign(process.env, { ARTY_DATA_DIR:temp, ARTY_CRM_ENABLED:'1', ARTY_CRM_ORIGIN:'',
  ARTY_CRM_MAIL_DISABLED:'1', PAYMENT_PROVIDER:'', ARTY_CRM_SALES_DATABASE_URL:'', ARTY_CRM_SALES_DATABASE_NAME:'' });
const { app, writeDB, readDB, eventQuoteDelivery } = require('../server');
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
  const {body,cookie,method=body?'POST':'GET',from=origin,token,redirect='manual'}=options;
  return fetch(origin+path,{method,headers:{...(['GET','HEAD'].includes(method)?{}:{Origin:from}),
    ...(body&&{'Content-Type':'application/json'}),...(cookie&&{Cookie:cookie}),...(token&&{Authorization:'Bearer '+token})},
  ...(body&&{body:JSON.stringify(body)}),redirect});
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
  assert.equal((await request('/api/admin/access-grants',{cookie})).status,401);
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
  const admin=await request('/api/users/login',{body:{email:'owner@example.test',password}});
  const {token}=await admin.json();
  assert.equal((await request('/api/admin/access-grants/rep',{token,method:'PUT',body:{permissions:['leads'],active:false}})).status,200);
  assert.equal((await request('/api/crm/session',{cookie:rep})).status,401);
});

test('customer account access survives event quote token expiry',async()=>{
  const user=await request('/api/users/login',{body:{email:'shopper@example.test',password}});
  const {token}=await user.json();
  const profile=await request('/api/event-requests/mine',{token});
  const quote=(await profile.json()).find(row=>row.id===3);
  assert.equal(quote.quoteLinkAvailable,false);
  assert.equal(quote.quoteDocumentAvailable,true);
  assert.equal((await request('/api/event-requests/3/quote-link',{token})).status,404);
  const pdf=await request('/api/event-requests/3/agreement.pdf',{token});
  assert.equal(pdf.status,200);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
  assert.equal((await request('/api/event-requests/2/agreement.pdf',{token})).status,404);
});

test('completed events are audited once and notification receipts stay with the signed-in employee',async()=>{
  const db=readDB();
  db.eventRequests.push({id:99,name:'Completed review event',eventType:'Workshop review',preferredDate:'2026-01-01',
    quoteConfirmedAt:'2026-01-01T10:00:00Z',crm:{ownerUserId:'3',status:'won'}});
  writeDB(db);
  const owner=await login('owner'), manager=await login('manager');
  const route='/api/crm/website/events/99/complete';
  assert.equal((await request(route,{cookie:manager,body:{}})).status,403);
  const first=await request(route,{cookie:owner,body:{}});
  assert.equal(first.status,200);
  const {completedAt}=await first.json();
  assert.equal((await (await request(route,{cookie:owner,body:{}})).json()).completedAt,completedAt);
  assert.equal(readDB().crmAuditEvents.filter(row=>row.action==='event.completed'&&row.target==='event:99').length,1);
  const inbox=await (await request('/api/crm/alerts',{cookie:owner})).json();
  const notification=inbox.items.find(row=>row.type==='eventComplete'&&row.id==='99');
  assert(notification);
  assert.equal((await request('/api/crm/alerts/read',{cookie:owner,method:'PUT',body:{keys:[notification.key]}})).status,204);
  assert((await (await request('/api/crm/alerts',{cookie:owner})).json()).read.includes(notification.key));
  assert(!(await (await request('/api/crm/alerts',{cookie:manager})).json()).read.includes(notification.key));
});

test('CRM operations use canonical website records with optimistic conflict checks and staff boundaries',async()=>{
  const db=readDB();
  db.supportRequests=[{id:'fixture-ticket',subject:'Synthetic support',message:'Question about delivery',status:'nouvelle',
    customer:{email:'shopper@example.test'},createdAt:verified}];
  writeDB(db);
  const owner=await login('owner');
  const manager=await login('manager');
  const path='/api/admin/support-requests/fixture-ticket';
  const changes={expectedUpdatedAt:'',status:'répondue',adminReply:'The requested information is ready.'};
  assert.equal((await request(path,{method:'PATCH',body:changes,cookie:manager})).status,403);
  const reply=await request(path,{method:'PATCH',body:changes,cookie:owner});
  assert.equal(reply.status,200);
  assert.equal((await reply.json()).emailStatus,'disabled');
  assert.equal((await request(path,{method:'PATCH',body:changes,cookie:owner})).status,409);
  const ticket=await (await request('/api/crm/website/support/fixture-ticket',{cookie:owner})).json();
  assert.equal(ticket.messages.filter(message=>message.role==='staff').length,1);
  const note=await request(path+'/note',{body:{expectedUpdatedAt:ticket.updatedAt,note:'Synthetic internal note'},cookie:owner});
  assert.equal(note.status,200);
  const order=await request('/api/admin/orders/fixture-order/status',{method:'PUT',cookie:owner,body:{
    expectedUpdatedAt:'',status:'en attente de paiement',tracking:{number:'REVIEW-1'},
  }});
  assert.equal(order.status,200);
  assert.equal(readDB().orders[0].tracking.number,'REVIEW-1');
  assert.equal((await request('/api/admin/orders/fixture-order/refund',{cookie:owner,body:{}})).status,409);
  assert.equal((await request('/api/admin/orders/fixture-order/refund',{cookie:manager,body:{}})).status,403);
  assert.equal((await request('/api/admin/orders/fixture-order/refund',{cookie:owner,body:{},from:'https://untrusted.example.test'})).status,401);
  const fullOrder=await (await request('/api/crm/website/orders/fixture-order',{cookie:owner})).json();
  assert.equal(fullOrder.email,'shopper@example.test');
  assert.equal(fullOrder.refund.canRefund,false);
  assert.equal(fullOrder.refund.refundedCents,200);
  const event=await request('/api/admin/event-requests/1',{method:'PATCH',cookie:owner,
    body:{expectedUpdatedAt:'',status:'contactée',adminNote:'Synthetic event note'}});
  assert.equal(event.status,200);
  assert.equal(readDB().eventRequests[0].status,'contactée');
});

test('an invitation created in Arty Admin provides the same credentials and permissions in the CRM',async t=>{
  const variables={ARTY_CRM_MAIL_DISABLED:'0',RESEND_API_KEY:'re_synthetic_crm',EMAIL_FROM:'Arty <sender@example.test>',ARTY_PUBLIC_URL:origin};
  const previous=Object.fromEntries(Object.keys(variables).map(key=>[key,process.env[key]]));
  Object.assign(process.env,variables);
  t.after(()=>{
    for(const [key,value] of Object.entries(previous)){
      if(value===undefined)delete process.env[key];
      else process.env[key]=value;
    }
  });
  const sent=new Map();
  t.mock.method(https,'request',(options,callback)=>{
    assert.equal(options.hostname,'api.resend.com');
    const outgoing=new EventEmitter();
    let body='';
    outgoing.setTimeout=()=>outgoing;
    outgoing.write=chunk=>{body+=chunk;};
    outgoing.end=()=>queueMicrotask(()=>{
      sent.set(options.headers['Idempotency-Key'],JSON.parse(body));
      const incoming=new EventEmitter();
      incoming.statusCode=200;
      callback(incoming);
      incoming.emit('data','{"id":"synthetic-message"}');
      incoming.emit('end');
    });
    return outgoing;
  });
  const admin=await request('/api/users/login',{body:{email:'owner@example.test',password}});
  const {token}=await admin.json();
  const email='new-staff@example.test';
  const created=await request('/api/admin/access-grants',{token,body:{email,name:'New Staff',permissions:['products'],crmTeamId:'studio'}});
  assert.equal(created.status,200);
  const {grant,emailStatus}=await created.json();
  assert.equal(emailStatus,'sent');
  assert.equal(grant.crmTeamId,'studio');
  const pending=await request('/api/crm/login',{body:{email,password}});
  assert.equal(pending.status,401);
  const invite=[...sent.values()].find(mail=>mail.to.includes(email));
  const invitationToken=invite.html.match(/staff-invite\/accept\?token=([a-f0-9]{64})/)[1];
  const accepted=await request('/api/staff-invite/accept?token='+invitationToken);
  assert.equal(accepted.status,302);
  assert.match(accepted.headers.get('location'),/#\/forgot-password$/);
  assert.equal((await request('/api/users/forgot-password',{body:{email}})).status,200);
  const reset=[...sent.values()].find(mail=>mail.html.includes('#/reset-password?token='));
  const resetToken=reset.html.match(/#\/reset-password\?token=([a-f0-9]{64})/)[1];
  assert.equal((await request('/api/users/reset-password',{body:{token:resetToken,password,confirmPassword:password}})).status,200);
  const websiteLogin=await request('/api/users/login',{body:{email,password}});
  assert.equal((await websiteLogin.json()).user.role,'staff');
  const cookie=await login('new-staff');
  assert.equal((await request('/api/crm/website/orders',{cookie})).status,403);
  const grantPath='/api/admin/access-grants/'+grant.id;
  assert.equal((await request(grantPath,{token,method:'PUT',body:{permissions:['orders']}})).status,200);
  assert.equal((await request('/api/crm/website/orders',{cookie})).status,200);
  assert.equal((await request(grantPath,{token,method:'DELETE'})).status,200);
  assert.equal((await request('/api/crm/session',{cookie})).status,401);
  assert.equal(readDB().users.filter(user=>user.email===email).length,1);
});

test('admin entry exchanges authorized website session and revokes it on logout',async()=>{
 const response=await request('/api/users/login',{body:{email:'owner@example.test',password}});
 assert.equal(response.status,200);
 const {token}=await response.json();
 const customer=await request('/api/users/login',{body:{email:'shopper@example.test',password}});
 assert.equal(customer.status,200);
 const customerToken=(await customer.json()).token;
 const path='/api/crm/admin-entry';
 assert.equal((await request(path,{body:{}})).status,401);
 assert.equal((await request(path,{token:customerToken,body:{}})).status,403);
 assert.equal((await request(path,{token,body:{},from:'https://unrelated.example.test'})).status,403);
 const entry=await request(path,{token,body:{}});
 assert.equal(entry.status,200);
 assert.deepEqual(await entry.json(),{path:'/crm'});
 const cookie=entry.headers.get('set-cookie').split(';')[0];
 assert.equal((await request('/api/crm/session',{cookie})).status,200);
 assert.equal((await request('/api/users/logout',{token,body:{}})).status,200);
 assert.equal((await request('/api/crm/session',{cookie})).status,401);
});
test('website badge follows CRM read receipts and preserves individual staff state',async()=>{
 const ownerLogin=await request('/api/users/login',{body:{email:'owner@example.test',password}});
 const {token}=await ownerLogin.json();
 const owner=await login('owner'), manager=await login('manager');
 const db=readDB(),at=new Date().toISOString();
 db.supportRequests.push({id:'shared-alert-test',subject:'New support request',status:'nouvelle',createdAt:at,messages:[{role:'customer',at}]});
 writeDB(db);
 const feed=await (await request('/api/crm/alerts',{cookie:owner})).json();
 const item=feed.items.find(row=>row.id==='shared-alert-test');
 assert(item);
 const before=await (await request('/api/admin/notifications',{token})).json();
 assert.equal(before.total,feed.items.filter(row=>!feed.read.includes(row.key)).length);
 assert(before.counts.support>0);
 assert.equal((await request('/api/crm/alerts/read',{cookie:owner,method:'PUT',body:{keys:[item.key]}})).status,204);
 const after=await (await request('/api/admin/notifications',{token})).json();
 assert.equal(after.total,before.total-1);
 assert.equal(after.counts.support,before.counts.support-1);
 assert(!(await (await request('/api/crm/alerts',{cookie:manager})).json()).read.includes(item.key));
});
test('public homepage remains storefront when CRM is enabled',async()=>{
 const home=await request('/');
 assert.equal(home.status,200);
 assert.doesNotMatch(await home.text(),/crm-assets\/shell\.js/);
 const crm=await request('/crm');
 assert.equal(crm.status,200);
 assert.match(await crm.text(),/crm-assets\/shell\.js/);
});


test('admin entry distinguishes explicitly disabled CRM from host or deployment errors',async t=>{
  const previous=process.env.ARTY_CRM_ENABLED;
  t.after(()=>{process.env.ARTY_CRM_ENABLED=previous;});
  process.env.ARTY_CRM_ENABLED='0';
  const response=await request('/api/crm/admin-entry',{body:{}});
  assert.equal(response.status,404);
  assert.deepEqual(await response.json(),{code:'CRM_DISABLED'});
  process.env.ARTY_CRM_ENABLED='1';
  assert.equal((await request('/api/crm/admin-entry',{body:{}})).status,401);
});


test('an issued unsigned private-event quote can be revised using the original link without changing the published offer early',async t=>{
  const variables={ARTY_CRM_MAIL_DISABLED:'0',ARTY_CRM_TRANSACTIONAL_EMAIL:'1',ARTY_CRM_QUOTE_PAYMENTS:'1',ARTY_CRM_QUOTE_EMAIL_QUEUE:'0',
    RESEND_API_KEY:'re_synthetic_crm',EMAIL_FROM:'Arty <sender@example.test>',ARTY_PUBLIC_URL:origin,
    PAYMENT_PROVIDER:'stripe',STRIPE_MODE:'test',STRIPE_SECRET_KEY:'sk_test_fixture',STRIPE_PUBLISHABLE_KEY:'pk_test_fixture'};
  const previous=Object.fromEntries(Object.keys(variables).map(key=>[key,process.env[key]]));
  Object.assign(process.env,variables);
  t.after(()=>{for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}});
  const sent=new Map();
  t.mock.method(https,'request',(options,callback)=>{
    // Issuing an unpaid offer must never create or charge a real Stripe intent.
    assert.equal(options.hostname,'api.resend.com');
    const outgoing=new EventEmitter();
    let body='';
    outgoing.setTimeout=()=>outgoing;
    outgoing.write=chunk=>{body+=chunk;};
    outgoing.end=()=>queueMicrotask(()=>{
      sent.set(options.headers['Idempotency-Key'],JSON.parse(body));
      const incoming=new EventEmitter();
      incoming.statusCode=200;
      callback(incoming);
      incoming.emit('data','{"id":"synthetic-quote-message"}');
      incoming.emit('end');
    });
    return outgoing;
  });
  const id=782, path='/api/crm/website/events/'+id;
  const db=readDB();
  db.eventRequests.push({id,reference:'EVT-REVISION-FIXTURE',name:'Original Contact',email:'shopper@example.test',userId:5,
    phone:'555-0100',eventType:'Private workshop',preferredDate:'2027-01-15',eventTime:'10:00',guests:12,
    address:{line1:'123 Example Street',city:'Gatineau',province:'QC',postal:'J8X 1A1',country:'Canada'},
    location:'123 Example Street, Gatineau, QC',servicePath:'custom',customKit:{productLabel:'Custom canvas',quantity:12,sourceImage:'data:image/png;base64,'+'A'.repeat(6*1024*1024),traceImage:'data:image/png;base64,'+'B'.repeat(2*1024*1024)},
    status:'nouvelle',locale:'en',createdAt:verified,updatedAt:verified,crm:{ownerUserId:'3',status:'new'}});
  writeDB(db);
  const owner=await login('owner');
  const customer=await request('/api/users/login',{body:{email:'shopper@example.test',password}});
  assert.equal(customer.status,200);
  const {token:customerToken}=await customer.json();
  const readRecord=async()=>{const r=await request(path,{cookie:owner});assert.equal(r.status,200);return r.json();};
  const save=async(record,qty,details)=>{
    const result=await request(path+'/project',{cookie:owner,method:'PUT',body:{...record.project,expectedUpdatedAt:record.updatedAt,
      ...(details?{requestDetails:details}:{}),lines:[{kind:'custom',name:'Custom canvas',quantity:qty,unitCents:2500,spec:'11x14'}]}});
    assert.equal(result.status,200);
    const data=await result.json();
    return {projectVersion:data.project.version,expectedUpdatedAt:data.updatedAt};
  };
  const quotePath='/api/admin/event-requests/'+id;
  const publish=async(input)=>{
    const preview=await request(quotePath+'/quote-preview',{cookie:owner,body:input});
    assert.equal(preview.status,200);
    const response=await request(quotePath+'/payment-link',{cookie:owner,body:input});
    assert.equal(response.status,200);
    const payload=await response.text();
    assert(payload.length<4096,'Quote response must not return Studio artwork or full record history');
    return JSON.parse(payload);
  };
  const first=await publish(await save(await readRecord(),12));
  assert.equal(first.emailStatus,'sent');
  const quoteToken=new URL(first.paymentLink).hash.split('/').at(-1);
  const publicPath='/api/event-quotes/'+quoteToken;
  const publicQuote=async()=>{const r=await request(publicPath);assert.equal(r.status,200);return r.json();};
  const profile=async()=>{const r=await request('/api/event-requests/mine',{token:customerToken});assert.equal(r.status,200);return (await r.json()).find(row=>row.id===id);};
  const original=await publicQuote();
  assert.equal(original.revision,1);
  assert.equal(original.guests,12);
  assert.equal(original.preferredDate,'2027-01-15');
  assert.equal(original.proposalSummary.guests,12);
  assert.equal((await profile()).guests,12);
  const revised={name:'Updated Contact',phone:'555-0101',eventType:'Private painting party',preferredDate:'2027-02-20',eventTime:'14:00',guests:18};
  const updated=await save(await readRecord(),18,revised);
  const draft=await readRecord();
  assert.equal(draft.pendingRequestDetails.guests,18);
  assert.equal(draft.guests,12);
  assert.equal((await publicQuote()).guests,12);
  assert.equal((await profile()).preferredDate,'2027-01-15');
  const preview=await request(quotePath+'/quote-preview',{cookie:owner,body:updated});
  assert.equal(preview.status,200);
  assert.equal((await preview.json()).quoteSubtotal,450);
  process.env.ARTY_CRM_QUOTE_EMAIL_QUEUE='1';
  const second=await publish(updated);
  assert.equal(second.paymentLink,first.paymentLink);
  assert.equal(second.linkReused,true);
  assert.equal(second.emailStatus,'queued');
  assert.equal([...sent.keys()].filter(key=>String(key).startsWith('event-quote-link-'+id+'-')).length,1,'Revised quote email is not sent in the publishing request');
  const status=async()=>{const r=await request(path+'/quote-delivery',{cookie:owner});assert.equal(r.status,200);return r.json();};
  assert.deepEqual(await status(),{revision:2,status:'queued'});
  assert.equal((await request(path+'/quote-delivery',{token:customerToken})).status,401);
  const current=await publicQuote();
  assert.equal(current.revision,2);
  assert.equal(current.guests,18);
  assert.equal(current.preferredDate,'2027-02-20');
  assert.equal(current.proposalSummary.customer,'Updated Contact');
  assert.equal(current.proposalSummary.guests,18);
  assert.equal(current.quoteSubtotal,450);
  assert.equal((await profile()).guests,18);
  assert.equal((await profile()).revision,2);
  assert.equal((await profile()).preferredDate,'2027-02-20');
  const profileLink=await request('/api/event-requests/'+id+'/quote-link',{token:customerToken});
  assert.equal(profileLink.status,200);
  assert.equal((await profileLink.json()).path,new URL(first.paymentLink).hash);
  assert.equal((await request(publicPath+'/respond',{body:{action:'accept',revision:1,token:original.offer?.token||''}})).status,409);
  const published=readDB().eventRequests.find(row=>row.id===id);
  assert.equal(published.quoteHistory[0].legalSnapshot.event.participants,12);
  assert.equal(published.quoteHistory[0].legalSnapshot.event.date,'2027-01-15');
  assert.equal(published.crmRequestDetailsDraft,undefined);
  assert.equal(published.email,'shopper@example.test');
  assert.equal(await eventQuoteDelivery.drain(),true);
  assert.deepEqual(await status(),{revision:2,status:'sent'});
  assert.equal(await eventQuoteDelivery.drain(),false);
  const quoteEmails=[...sent].filter(([key])=>String(key).startsWith('event-quote-link-'+id+'-'));
  assert.equal(quoteEmails.length,2);
  assert(quoteEmails.some(([key])=>key.includes('-r1-')));
  assert(quoteEmails.some(([key])=>key.includes('-r2-')));
  assert(quoteEmails.every(([,mail])=>mail.to.includes('shopper@example.test')));
  const paid=readDB(),record=paid.eventRequests.find(row=>row.id===id);
  record.quotePaidAt=verified;record.quotePaymentStatus='paid';
  writeDB(paid);
  assert.equal((await request(path+'/details',{cookie:owner,method:'PUT',body:{...revised,guests:20,expectedUpdatedAt:record.updatedAt}})).status,409);
});


test('redesign business APIs require a CRM session and owner-only finance/team access',async()=>{
 const owner=await login('owner'),manager=await login('manager');
 for(const path of ['/api/crm/business/team','/api/crm/business/refunds','/api/crm/business/finance','/api/crm/business/sales-analytics']){
   assert.equal((await request(path)).status,401);
   assert.equal((await request(path,{cookie:manager})).status,403);
   const response=await request(path,{cookie:owner});assert.equal(response.status,200,path);
   const data=await response.json();assert.doesNotMatch(JSON.stringify(data),/inviteTokenHash|stripeRefundId|paymentReference/);
 }
 assert.equal((await request('/api/crm/business/bookings',{cookie:manager})).status,403);
 assert.equal((await request('/api/crm/business/bookings',{cookie:owner})).status,200);
});
