'use strict';
const {test,after,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const bcrypt=require('bcryptjs');

const temp=fs.mkdtempSync(path.join(os.tmpdir(),'arty-crm-access-'));
process.env.ARTY_DATA_DIR=temp;
process.env.RESEND_API_KEY='';
const server=require('../server');
const password='test-password';
const hash=bcrypt.hashSync(password,10);
const listener=server.app.listen(0,'127.0.0.1');
const ready=new Promise(resolve=>listener.once('listening',resolve));

beforeEach(()=>server.writeDB({
  adminEmails:['owner@example.test'],
  users:[
    {id:1,name:'Owner',email:'owner@example.test',password:hash,provider:'local',role:'admin',emailVerifiedAt:'2026-01-01T00:00:00Z'},
    {id:2,name:'Sales',email:'sales@example.test',password:hash,provider:'local',role:'staff',emailVerifiedAt:'2026-01-01T00:00:00Z'},
    {id:3,name:'Customer',email:'customer@example.test',password:hash,provider:'local',role:'user',emailVerifiedAt:'2026-01-01T00:00:00Z'},
    {id:4,name:'Manager',email:'manager@example.test',password:hash,provider:'local',role:'staff',emailVerifiedAt:'2026-01-01T00:00:00Z'},
    {id:5,name:'Other Customer',email:'other@example.test',password:hash,provider:'local',role:'user',emailVerifiedAt:'2026-01-01T00:00:00Z'},
    {id:6,name:'Other Team',email:'other-team@example.test',password:hash,provider:'local',role:'staff',emailVerifiedAt:'2026-01-01T00:00:00Z'}
  ],
  adminAccessGrants:[
    {id:'STAFF-SALES',email:'sales@example.test',name:'Sales',permissions:['crm_dashboard','customers','leads'],crmTeamId:'studio',active:true,emailVerifiedAt:'2026-01-01T00:00:00Z',acceptedAt:'2026-01-01T00:00:00Z'},
    {id:'STAFF-MANAGER',email:'manager@example.test',name:'Manager',permissions:['crm_dashboard','customers','leads','crm_manager'],crmTeamId:'studio',active:true,emailVerifiedAt:'2026-01-01T00:00:00Z',acceptedAt:'2026-01-01T00:00:00Z'},
    {id:'STAFF-OTHER-TEAM',email:'other-team@example.test',permissions:['crm_dashboard','customers','leads'],crmTeamId:'events',active:true,emailVerifiedAt:'2026-01-01T00:00:00Z'}
  ],
  sessions:[],passwordResetTokens:[],orders:[],eventRequests:[
    {id:101,reference:'EVT-OWN',name:'Customer',email:'customer@example.test',phone:'555-0101',eventType:'Corporate',status:'nouvelle',quoteAmount:0,createdAt:'2026-09-18T12:00:00Z',crm:{status:'new',owner:'sales@example.test',tags:[],statusHistory:[]}},
    {id:102,reference:'EVT-OTHER',name:'Other Customer',email:'other@example.test',phone:'555-0102',eventType:'Birthday',status:'nouvelle',quoteAmount:0,createdAt:'2026-09-18T13:00:00Z',crm:{status:'new',owner:'manager@example.test',tags:[],statusHistory:[]}},
    {id:103,reference:'EVT-OUTSIDE',name:'Outside Team',email:'customer@example.test',eventType:'Private',status:'payée',quoteAmount:900,quotePaymentStatus:'paid',createdAt:'2026-11-20T13:00:00Z',crm:{status:'won',owner:'other-team@example.test',ownerUserId:'6'}}
  ],bookings:[],contactRequests:[],crmLeads:[],crmCustomers:{},kits:[]
}));
after(async()=>{await new Promise(resolve=>listener.close(resolve));fs.rmSync(temp,{recursive:true,force:true});});

async function request(route,{method='GET',body,token}={}){
  await ready;
  const response=await fetch(`http://127.0.0.1:${listener.address().port}/api${route}`,{
    method,
    headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})
  });
  const text=await response.text();
  const data=response.headers.get('content-type')?.includes('application/json')?JSON.parse(text):text;
  return {status:response.status,data};
}
async function login(email){return request('/users/login',{method:'POST',body:{email,password}})}

test('sales preset can use CRM pages but cannot perform account security actions',async()=>{
  const sales=await login('sales@example.test');
  assert.equal(sales.status,200);
  assert.equal(sales.data.user.role,'staff');
  assert.deepEqual(new Set(sales.data.user.permissions),new Set(['crm_dashboard','customers','leads']));
  assert.equal((await request('/admin/crm/summary',{token:sales.data.token})).status,200);
  assert.equal((await request('/admin/crm/customers',{token:sales.data.token})).status,200);
  assert.equal((await request('/admin/crm/leads',{token:sales.data.token})).status,200);
  assert.equal((await request('/admin/crm/customers/customer%40example.test/disable',{method:'POST',body:{disabled:true},token:sales.data.token})).status,403);
});

test('sales staff only receive assigned CRM leads and customers',async()=>{
  const sales=await login('sales@example.test');
  const leads=await request('/admin/crm/leads',{token:sales.data.token});
  const customers=await request('/admin/crm/customers',{token:sales.data.token});
  assert.equal(leads.status,200);
  assert.equal(leads.data.length,1);
  assert.equal(leads.data[0].email,'customer@example.test');
  assert.equal(customers.status,200);
  assert.equal(customers.data.length,1);
  assert.equal(customers.data[0].email,'customer@example.test');
  assert.equal((await request('/admin/crm/customers/other%40example.test',{token:sales.data.token})).status,403);
});

test('sales staff can convert their manual lead to a quote-ready event without a duplicate pipeline card',async()=>{
  const db=server.readDB();
  db.crmLeads.push({
    id:'LEAD-PHONE-1',reference:'LEAD-PHONE-1',name:'Phone Lead',email:'phone@example.test',phone:'555-0199',title:'Private event',
    eventType:'Private event',preferredDate:'2026-10-10',value:600,source:'phone',campaign:'',medium:'',message:'Interested in a private ARTY event.',
    createdAt:'2026-09-18T14:00:00Z',updatedAt:'2026-09-18T14:00:00Z',
    crm:{status:'contacted',owner:'sales@example.test',nextFollowUp:'',tags:[],adminNote:'',statusHistory:[]}
  });
  server.writeDB(db);
  const sales=await login('sales@example.test');
  const converted=await request('/admin/crm/leads/manual/LEAD-PHONE-1/convert-event',{method:'POST',body:{eventType:'Private event',guests:12,preferredDate:'2026-10-10'},token:sales.data.token});
  assert.equal(converted.status,200);
  assert.equal(converted.data.lead.kind,'event');
  assert.equal(converted.data.lead.email,'phone@example.test');
  const leads=await request('/admin/crm/leads',{token:sales.data.token});
  assert.equal(leads.status,200);
  assert.equal(leads.data.filter(item=>item.email==='phone@example.test').length,1);
  assert.equal(leads.data.find(item=>item.email==='phone@example.test').kind,'event');
});

test('assigned sales staff can reach secure quote creation but cannot quote another rep lead',async()=>{
  const sales=await login('sales@example.test');
  const own=await request('/admin/event-requests/101/payment-link',{method:'POST',body:{quoteAmount:250,quoteDescription:'Corporate ARTY event'},token:sales.data.token});
  assert.equal(own.status,503);
  const other=await request('/admin/event-requests/102/payment-link',{method:'POST',body:{quoteAmount:250},token:sales.data.token});
  assert.equal(other.status,403);
});

test('staff can archive and restore their own manual leads',async()=>{
  const sales=await login('sales@example.test');
  const created=await request('/admin/crm/leads',{method:'POST',body:{name:'Manual Lead',email:'manual@example.test',title:'Instagram inquiry',source:'instagram',value:150},token:sales.data.token});
  assert.equal(created.status,200);
  assert.equal(created.data.lead.kind,'manual');
  assert.equal(created.data.lead.createdBy,'sales@example.test');

  const deleted=await request('/admin/crm/leads/manual/'+encodeURIComponent(created.data.lead.id),{method:'DELETE',token:sales.data.token});
  assert.equal(deleted.status,200);
  assert.equal(deleted.data.hidden,true);
  assert(server.readDB().crmLeads.some(item=>item.id===created.data.lead.id));
  assert((await request('/admin/crm/hidden-leads',{token:sales.data.token})).data.some(item=>item.id===created.data.lead.id));
  const restored=await request('/admin/crm/leads/manual/'+encodeURIComponent(created.data.lead.id)+'/visibility',{method:'PATCH',body:{hidden:false},token:sales.data.token});
  assert.equal(restored.status,200);
  assert((await request('/admin/crm/leads',{token:sales.data.token})).data.some(item=>item.id===created.data.lead.id));
});

test('archiving an assigned event keeps the event request',async()=>{
  const sales=await login('sales@example.test');
  const deleted=await request('/admin/crm/leads/event/101',{method:'DELETE',token:sales.data.token});
  assert.equal(deleted.status,200);
  assert.equal(deleted.data.hidden,true);
  assert.ok(server.readDB().eventRequests.some(item=>String(item.id)==='101'));
});

test('CRM manager cannot permanently delete another staff member manual lead',async()=>{
  const sales=await login('sales@example.test');
  const created=await request('/admin/crm/leads',{method:'POST',body:{name:'Sales Lead',email:'saleslead@example.test',title:'Phone lead',source:'phone'},token:sales.data.token});
  assert.equal(created.status,200);
  const manager=await login('manager@example.test');
  const deleted=await request('/admin/crm/leads/manual/'+encodeURIComponent(created.data.lead.id)+'/purge',{method:'DELETE',body:{reason:'Retention review'},token:manager.data.token});
  assert.equal(deleted.status,403);
  assert.ok(server.readDB().crmLeads.some(item=>String(item.id)===String(created.data.lead.id)));
});

test('a sales manager can see their team and its leads without seeing the other team',async()=>{
  const manager=await login('manager@example.test');
  assert.equal(manager.status,200);
  assert.ok(manager.data.user.permissions.includes('crm_manager'));
  const leads=await request('/admin/crm/leads',{token:manager.data.token});
  const customers=await request('/admin/crm/customers',{token:manager.data.token});
  assert.equal(leads.status,200);
  assert.equal(leads.data.length,2);
  assert.equal(customers.status,200);
  assert.equal(customers.data.length,2);
  assert(!leads.data.some(lead=>lead.id==='103'));
  assert.equal(customers.data.find(row=>row.email==='customer@example.test').lifetimeSpend,0);
  assert.deepEqual(new Set((await request('/admin/crm/team',{token:manager.data.token})).data.map(person=>person.email)),new Set(['sales@example.test','manager@example.test']));
  assert.equal((await request('/admin/crm/leads/event/103',{method:'PATCH',body:{status:'contacted'},token:manager.data.token})).status,403);
});

test('explicit account security permission revokes active customer sessions when disabling an account',async()=>{
  const db=server.readDB();
  db.adminAccessGrants[0].permissions.push('account_management');
  db.crmCustomerAssignments={'customer@example.test':{owner:'sales@example.test',ownerUserId:'2',accountUserId:'3'}};
  server.writeDB(db);
  const sales=await login('sales@example.test');
  const customer=await login('customer@example.test');
  assert.equal(customer.status,200);
  const disabled=await request('/admin/crm/customers/customer%40example.test/disable',{method:'POST',body:{disabled:true},token:sales.data.token});
  assert.equal(disabled.status,200);
  assert.equal(disabled.data.disabled,true);
  assert.equal((await request('/users/me',{token:customer.data.token})).status,401);
  assert.equal((await login('customer@example.test')).status,403);
});

test('owner always has all CRM permissions including account security',async()=>{
  const owner=await login('owner@example.test');
  assert.equal(owner.status,200);
  for(const permission of ['crm_dashboard','customers','leads','crm_manager','account_management'])assert.ok(owner.data.user.permissions.includes(permission));
});

test('support and contact records never appear as sales opportunities',async()=>{
  const db=server.readDB();
  db.contactRequests.push({id:'C-SUPPORT',name:'Help Only',email:'help-only@example.test',subject:'Technical support',channel:'contact',createdAt:new Date().toISOString()});
  db.supportRequests=[...(db.supportRequests||[]),{id:'S-SUPPORT',subject:'Technical support',customer:{email:'help-only@example.test'},createdAt:new Date().toISOString()}];
  server.writeDB(db);
  const owner=await login('owner@example.test');
  const leads=await request('/admin/crm/leads',{token:owner.data.token});
  const customers=await request('/admin/crm/customers',{token:owner.data.token});
  assert.equal(leads.status,200);
  assert(!leads.data.some(item=>item.id==='C-SUPPORT'));
  assert(!customers.data.some(item=>item.email==='help-only@example.test'));
  assert(server.readDB().supportRequests.some(item=>item.id==='S-SUPPORT'));
});

test('sales leads are removable from CRM and restorable without deleting event requests',async()=>{
  const owner=await login('owner@example.test');
  const before=await request('/admin/crm/leads',{token:owner.data.token});
  assert(before.data.some(item=>item.kind==='event'&&item.id==='101'));
  const archived=await request('/admin/crm/leads/event/101/visibility',{method:'PATCH',token:owner.data.token,body:{hidden:true}});
  assert.equal(archived.status,200);
  const hidden=await request('/admin/crm/hidden-leads',{token:owner.data.token});
  assert.equal(hidden.status,200);
  assert(hidden.data.some(item=>item.key==='event:101'));
  assert(!(await request('/admin/crm/leads',{token:owner.data.token})).data.some(item=>item.id==='101'));
  assert(server.readDB().eventRequests.some(item=>String(item.id)==='101'));
  const restored=await request('/admin/crm/leads/event/101/visibility',{method:'PATCH',token:owner.data.token,body:{hidden:false}});
  assert.equal(restored.status,200);
  assert((await request('/admin/crm/leads',{token:owner.data.token})).data.some(item=>item.id==='101'));
});

test('sales staff cannot remove another salesperson opportunity',async()=>{
  const sales=await login('sales@example.test');
  const action=await request('/admin/crm/leads/event/102/visibility',{method:'PATCH',token:sales.data.token,body:{hidden:true}});
  assert.equal(action.status,403);
  assert(!server.readDB().crmHiddenLeads?.some(item=>item.key==='event:102'));
});

test('website history and exports require independent grants and an explicit customer assignment',async()=>{
  const db=server.readDB();
  db.orders.push({id:'O-CUSTOMER',userId:3,customer:{email:'customer@example.test'},total:50,paymentStatus:'paid'});
  db.adminAccessGrants[0].permissions.push('crm_customer_history','account_management');
  server.writeDB(db);
  const sales=(await login('sales@example.test')).data.token;
  const manager=(await login('manager@example.test')).data.token;
  const owner=(await login('owner@example.test')).data.token;
  const customer='/admin/crm/customers/customer%40example.test';

  assert.equal((await request(customer,{token:sales})).data.summary.lifetimeSpend,0);
  assert.equal((await request(customer+'/account',{method:'PATCH',body:{name:'Unauthorized'},token:sales})).status,403);
  assert.equal((await request(customer+'/assignment',{method:'PUT',body:{owner:'sales@example.test'},token:sales})).status,403);
  assert.equal((await request(customer+'/assignment',{method:'PUT',body:{owner:'sales@example.test'},token:owner})).status,200);
  const detail=await request(customer,{token:sales});
  assert.equal(detail.data.summary.lifetimeSpend,50);
  assert.equal(detail.data.orders[0].customer,undefined);
  assert.equal((await request(customer,{token:manager})).data.summary.lifetimeSpend,0);
  assert.equal((await request('/admin/crm/export/leads.csv',{token:sales})).status,403);

  const grant=server.readDB().adminAccessGrants[0];
  const updated=await request('/admin/access-grants/STAFF-SALES',{method:'PUT',body:{permissions:[...grant.permissions,'crm_export']},token:owner});
  assert.equal(updated.status,200);
  const csv=await request('/admin/crm/export/leads.csv',{token:sales});
  assert.equal(csv.status,200);
  assert.match(csv.data,/EVT-OWN/);
  assert.doesNotMatch(csv.data,/EVT-OTHER|EVT-OUTSIDE/);
  assert.equal((await request('/admin/access-grants/audit',{token:sales})).status,403);
  const audit=(await request('/admin/access-grants/audit',{token:owner})).data.events;
  assert(audit.some(event=>event.action==='export.leads'&&event.actorUserId==='2'));
  assert(audit.some(event=>event.action==='staff.grantChanged'));
});

test('offboarding revokes sessions and transfers ownership without removing history',async()=>{
  const owner=(await login('owner@example.test')).data.token;
  const sales=(await login('sales@example.test')).data.token;
  const manager=(await login('manager@example.test')).data.token;
  assert.equal((await request('/admin/access-grants/STAFF-SALES/transfer',{method:'POST',body:{ownerEmail:'manager@example.test'},token:manager})).status,403);
  assert.equal((await request('/admin/access-grants/STAFF-SALES',{method:'DELETE',token:owner})).status,200);
  for(const route of ['/admin/crm/leads','/admin/notifications','/users/me']){
    assert.equal((await request(route,{token:sales})).status,401);
  }
  const transfer=await request('/admin/access-grants/STAFF-SALES/transfer',{method:'POST',body:{ownerEmail:'manager@example.test'},token:owner});
  assert.equal(transfer.data.leads,1);
  assert.equal((await request('/admin/access-grants/STAFF-SALES/transfer',{method:'POST',body:{ownerEmail:'manager@example.test'},token:owner})).data.leads,0);
  assert.equal(server.readDB().eventRequests.find(event=>event.id===101).crm.ownerUserId,'4');
  assert.equal((await login('sales@example.test')).data.user.role,'user');
  const audit=(await request('/admin/access-grants/audit',{token:owner})).data.events;
  assert(audit.some(event=>event.action==='staff.deactivated'));
  assert(audit.some(event=>event.action==='staff.ownershipTransferred'));
  assert(audit.some(event=>event.action==='assignment.changed'&&event.target==='event:101'));
});

test('permanent purge requires retention configuration, an archived record and a full administrator',async()=>{
  const owner=(await login('owner@example.test')).data.token;
  const sales=(await login('sales@example.test')).data.token;
  const created=await request('/admin/crm/leads',{method:'POST',body:{name:'Synthetic',email:'synthetic@example.test'},token:sales});
  const route='/admin/crm/leads/manual/'+created.data.lead.id;
  const body={reason:'Synthetic retention test'};
  assert.equal((await request(route+'/purge',{method:'DELETE',body,token:sales})).status,403);
  assert.equal((await request(route+'/purge',{method:'DELETE',body,token:owner})).status,409);
  const previous=process.env.ARTY_CRM_PURGE_MIN_AGE_DAYS;
  process.env.ARTY_CRM_PURGE_MIN_AGE_DAYS='0';
  try{
    assert.equal((await request(route+'/purge',{method:'DELETE',body,token:owner})).status,409);
    assert.equal((await request(route,{method:'DELETE',token:sales})).status,200);
    assert.equal((await request(route+'/purge',{method:'DELETE',body,token:owner})).status,200);
    assert(!server.readDB().crmLeads.some(item=>item.id===created.data.lead.id));
    assert(server.readDB().crmAuditEvents.some(event=>event.action==='lead.purged'));
  }finally{
    if(previous===undefined)delete process.env.ARTY_CRM_PURGE_MIN_AGE_DAYS;
    else process.env.ARTY_CRM_PURGE_MIN_AGE_DAYS=previous;
  }
});
