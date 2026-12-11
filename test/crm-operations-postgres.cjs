'use strict';

const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {createHash,randomUUID}=require('node:crypto');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {createPool,migrate}=require('../db/postgres');
const {clock}=require('../crm-workflow');

const url=new URL(process.env.ARTY_TEST_DATABASE_URL||'http://invalid.test');
assert.equal(url.protocol,'postgresql:');
assert(['127.0.0.1','localhost'].includes(url.hostname)&&url.pathname.endsWith('_rehearsal'));
const temp=mkdtempSync(join(tmpdir(),'arty-operations-'));
Object.assign(process.env,{
  ARTY_DATA_DIR:temp,ARTY_CRM_SALES_DATABASE_URL:url.href,ARTY_CRM_SALES_DATABASE_NAME:url.pathname.slice(1),
  ARTY_CRM_MAIL_DISABLED:'1',PAYMENT_PROVIDER:'',ARTY_WORKSPACE_CLIENT_SECRET:'',
});
const server=require('../server');
const pool=createPool(url.href);
const verified='2026-01-01T00:00:00Z';
const prefix=randomUUID().slice(0,8);
const fixtures=[
  {id:401,name:'Operations owner',email:'owner-ops@example.test',role:'admin',permissions:[]},
  {id:402,name:'Sales rep',email:'rep-ops@example.test',role:'staff',permissions:['leads','crm_dashboard','orders','events'],crmTeamId:'sales'},
  {id:403,name:'Sales supervisor',email:'mgr-ops@example.test',role:'staff',permissions:['leads','crm_dashboard','crm_manager','orders','events'],crmTeamId:'sales'},
  {id:404,name:'Other team',email:'outside-ops@example.test',role:'staff',permissions:['leads','crm_dashboard','crm_manager','orders','events'],crmTeamId:'other'},
];
const token=person=>prefix+':'+person.id;
const digest=value=>createHash('sha256').update(value).digest('hex');
const [,rep,manager,other]=fixtures;
const day=clock().slice(0,10);
const month=day.slice(0,7);
let listener,origin;

before(async()=>{
  await migrate(pool);
  server.writeDB({
    adminEmails:[fixtures[0].email],users:fixtures.map(row=>({...row,emailVerifiedAt:verified,provider:'local'})),
    adminAccessGrants:fixtures.slice(1).map(row=>({id:'g-'+row.id,email:row.email,acceptedAt:verified,verifiedUserId:row.id,
      permissions:row.permissions,crmTeamId:row.crmTeamId,active:true})),
    sessions:fixtures.map(row=>({userId:row.id,tokenHash:digest(token(row)),expiresAt:'2099-01-01T00:00:00Z'})),
    eventRequests:[],orders:[],
  });
  await new Promise(resolve=>{listener=server.app.listen(0,'127.0.0.1',resolve);});
  origin='http://127.0.0.1:'+listener.address().port;
});
after(async()=>{
  if(listener)await new Promise(resolve=>listener.close(resolve));
  await server.app.locals.closeCrmSales();
  await pool.end();
  rmSync(temp,{force:true,recursive:true});
});

async function api(person,path,{body,method=body?'POST':'GET',status=200}={}){
  const response=await fetch(origin+'/api/admin/crm/sales'+path,{method,headers:{
    'Content-Type':'application/json','X-Arty-Language':'en',Authorization:'Bearer '+token(person),
  },...(body&&{body:JSON.stringify(body)})});
  const raw=await response.text();
  assert.equal(response.status,status,raw.slice(0,300));
  return raw ? JSON.parse(raw) : null;
}
const create=(person,body)=>api(person,'/records',{body,status:201});

test('linked tasks honor team scope, and stale edits do not reopen completed work',async()=>{
  const contact=await create(rep,{kind:'contact',details:{firstName:'Customer '+prefix,email:'ops-customer@example.test'}});
  const deal=await create(rep,{kind:'opportunity',name:'Task project '+prefix,contactId:contact.id});
  const id=randomUUID();
  const path='/tasks/'+id;
  const body={recordId:deal.id,title:'Review brief',dueOn:day,note:'Synthetic private note',completed:false,revision:0};
  const added=await api(rep,path,{method:'PUT',body});
  assert.equal(added.record.id,deal.id);
  assert.equal((await api(rep,'/tasks')).some(row=>row.id===id),true);
  assert.equal((await api(manager,'/tasks?team=1')).some(row=>row.id===id),true);
  assert.equal((await api(other,'/tasks?team=1')).some(row=>row.id===id),false);
  const range='/calendar-range?'+new URLSearchParams({start:day,end:day,tz:'America/Toronto',owner:'all'});
  assert((await api(manager,range)).some(row=>row.id===id&&row.allDay&&row.kind==='task'));
  assert(!(await api(other,range)).some(row=>row.id===id));
  assert((await api(rep,range)).some(row=>row.id===id));
  await api(other,path,{method:'PUT',body:{...body,revision:1},status:404});
  await api(manager,path,{method:'PUT',body:{...body,revision:1,assignee:other.email},status:403});
  await api(rep,path,{method:'PUT',body:{...body,revision:1,completed:true}});
  await api(rep,path,{method:'PUT',body:{...body,revision:1},status:409});
  assert.equal((await api(rep,'/tasks?completed=1')).some(row=>row.id===id),true);
  const workspace=await api(rep,'/records/'+contact.id+'/workspace');
  assert(workspace.opportunities.some(row=>row.id===deal.id));
  await api(other,'/records/'+contact.id+'/workspace',{status:404});
});

test('timed follow-up remains one CRM task and one calendar entry when edited or completed',async()=>{
  const deal=await create(rep,{kind:'opportunity',name:'Timed follow-up '+prefix});
  const id=randomUUID(),path='/tasks/'+id,startsAt=day+'T15:00:00.000Z';
  const body={recordId:deal.id,title:'Call customer',note:'Synthetic note',dueOn:day,completed:false,revision:0,timeZone:'America/Toronto',
    schedule:{startsAt,durationMinutes:30,reminderMinutes:15,sync:false}};
  let task=await api(rep,path,{method:'PUT',body});
  assert.equal(task.schedule.durationMinutes,30);
  const range='/calendar-range?'+new URLSearchParams({start:day,end:day,tz:'America/Toronto',owner:'all'});
  let rows=(await api(manager,range)).filter(row=>row.id===id);
  assert.equal(rows.length,1);assert.equal(rows[0].allDay,false);assert.equal(rows[0].date,startsAt);assert.equal(rows[0].kind,'task');
  assert(!(await api(other,range)).some(row=>row.id===id));
  await api(rep,'/workspace/calendar/'+id,{status:404});
  task=await api(rep,path,{method:'PUT',body:{...body,revision:task.revision,schedule:{...body.schedule,durationMinutes:45}}});
  assert.equal(task.schedule.durationMinutes,45);
  task=await api(rep,path,{method:'PUT',body:{...body,revision:task.revision,completed:true}});
  assert(!(await api(rep,range)).some(row=>row.id===id));
  await api(rep,path,{method:'PUT',body:{...body,revision:task.revision,completed:false}});
  assert.equal((await api(rep,range)).filter(row=>row.id===id).length,1);
});

test('a CRM-only appointment can be scheduled and cancelled with no connected provider',async()=>{
  const deal=await create(rep,{kind:'opportunity',name:'Local meeting '+prefix});
  const id=randomUUID();
  const now=Date.now();
  const saved=await api(rep,'/workspace/calendar/'+id,{method:'PUT',body:{
    opportunityId:deal.id,title:'Internal synthetic meeting',kind:'meeting',details:'',
    startsAt:new Date(now+600000).toISOString(),endsAt:new Date(now+2400000).toISOString(),reminderMinutes:10,revision:0,sync:false,
  }});
  assert.equal(saved.localOnly,true);
  const info=await api(rep,'/overview');
  assert(info.agenda.some(row=>row.id===id));
  await api(other,'/workspace/calendar/'+id+'/cancel',{body:{revision:1},status:404});
  const cancelled=await api(rep,'/workspace/calendar/'+id+'/cancel',{body:{revision:1}});
  assert.equal(cancelled.status,'cancelled');
  assert(!(await api(rep,'/overview')).agenda.some(row=>row.id===id));
  assert.deepEqual(await api(rep,'/workspace/inbox'),{enabled:false,threads:[]});
});

test('manual runs materialize one task per personal trigger, record and date',async()=>{
  const deal=await create(rep,{kind:'opportunity',name:'Due automation '+prefix,details:{followUpOn:day,nextAction:'Follow up on the brief'}});
  const outside=await create(other,{kind:'opportunity',name:'Other automation '+prefix,details:{followUpOn:day,nextAction:'Check availability'}});
  const rule='/automation/followup_due';
  assert.equal((await api(rep,rule+'/run',{body:{}})).enabled,false);
  await api(rep,rule,{method:'PUT',body:{enabled:true,leadDays:0,revision:0}});
  const attempts=await Promise.all([api(rep,rule+'/run',{body:{}}),api(rep,rule+'/run',{body:{}})]);
  assert.equal(attempts.reduce((sum,row)=>sum+row.tasksCreated,0),1);
  const tasks=await api(rep,'/tasks');
  assert.equal(tasks.filter(row=>row.automated&&row.record.id===deal.id).length,1);
  assert(!tasks.some(row=>row.record?.id===outside.id));
  const audit=await api(rep,'/automation');
  assert.equal(audit.history.length,2);
  assert.equal((await api(other,'/automation')).history.length,0);
});

test('team targets and reports distinguish estimates from test captures and refunds',async()=>{
  const deal=await create(rep,{kind:'opportunity',name:'Reported project '+prefix,details:{closeOn:day,amountCents:120000,probability:75}});
  const quoteId=randomUUID();
  await pool.query("INSERT INTO arty_crm.sales_quote (id,opportunity_id,pipeline_id) VALUES ($1,$2,'product')",[quoteId,deal.id]);
  const db=server.readDB();
  const stamp=new Date().toISOString();
  db.orders.push({id:'order-'+prefix,crmQuoteId:quoteId,isTest:true,paymentEnvironment:'test',paymentStatus:'paid',paymentReference:'pi_fixture',
    paymentCapturedAt:stamp,total:700,stripe:{amountReceived:700},refunds:[{id:'refund-fixture',providerStatus:'succeeded',completedAt:stamp,amount:50}]});
  server.writeDB(db);
  const target='/reports/targets/'+rep.id;
  const goal={month,targetCents:100000,revision:0};
  await api(rep,target,{method:'PUT',body:goal,status:404});
  await api(other,target,{method:'PUT',body:goal,status:404});
  await api(manager,target,{method:'PUT',body:goal});
  await api(manager,target,{method:'PUT',body:goal,status:409});
  const scope='/reports?team=1&month='+month;
  const live=await api(manager,scope);
  assert.equal(live.targetCents,100000);
  assert.equal(live.totals.forecastCents,120000);
  assert.equal(live.totals.weightedCents,90000);
  assert.equal(live.payment.netCents,0);
  const test=await api(manager,scope+'&mode=test');
  assert.equal(test.payment.capturedCents,70000);
  assert.equal(test.payment.refundedCents,5000);
  assert.equal(test.payment.netCents,65000);
  assert.equal(test.people.find(person=>person.id===String(rep.id)).netCents,65000);
  assert.equal((await api(other,scope+'&mode=test')).payment.netCents,0);
  await api(manager,target,{method:'PUT',body:{...goal,revision:1,targetCents:0}});
  assert.equal((await api(manager,scope)).targetCents,null);
});
