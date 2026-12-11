'use strict';

const { randomBytes, randomUUID } = require('node:crypto');
const { mkdtempSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const bcrypt = require('bcryptjs');
const { createPool, migrate } = require('../db/postgres');
const { clock } = require('../crm-workflow');

function options() {
  let url;
  try { url=new URL(process.env.ARTY_CRM_REVIEW_DATABASE_URL); }
  catch { throw new Error('Set ARTY_CRM_REVIEW_DATABASE_URL to a new local PostgreSQL database ending in _review.'); }
  const name=url.pathname.slice(1);
  if(!['postgresql:','postgres:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||
    !/^[a-z][a-z0-9_]*_review$/.test(name)||url.search||url.hash) {
    throw new Error('The review requires a loopback PostgreSQL URL and a dedicated database ending in _review.');
  }
  const port=Number(process.env.ARTY_CRM_REVIEW_PORT||3342);
  if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('Set ARTY_CRM_REVIEW_PORT to a valid local port.');
  return { url,name,port,origin:'http://127.0.0.1:'+port };
}

const localDate=days=>clock(new Date(Date.now()+days*86400000)).slice(0,10);

async function checkAndMigrate({url,name}) {
  const pool=createPool(url.href);
  try {
    const {rows:[state]}=await pool.query("SELECT current_database() AS name,EXISTS(SELECT 1 FROM information_schema.tables " +
      "WHERE table_schema NOT IN ('pg_catalog','information_schema')) AS in_use");
    if(state.name!==name||state.in_use)throw new Error('Use an empty local review database. Existing databases are kept intact.');
    await migrate(pool);
  } finally {
    await pool.end();
  }
}

async function seedSales(origin,admin,password,server,internalOrigin=origin) {
  const request=(url,options={})=>fetch(internalOrigin+url,{...options,signal:AbortSignal.timeout(5000)});
  const post=async(url,body,method='POST',headers={})=>{
    const result=await request(url,{method,headers:{Origin:origin,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
    if(!result.ok)throw new Error('Synthetic setup failed at '+url+' ('+result.status+').');
    return result;
  };
  const login=await post('/api/crm/login',{email:admin,password});
  const cookie={Cookie:login.headers.get('set-cookie').split(';')[0]};
  const base='/api/admin/crm/sales';
  const call=async(path,body,method)=> (await post(base+path,body,method,cookie)).json();
  const company=await call('/records',{kind:'company',name:'Northline Studio',details:{industry:'Design',website:'https://northline.example.test'}});
  const contact=await call('/records',{kind:'contact',companyId:company.id,websiteUserId:'3',
    details:{firstName:'Jules',lastName:'Nguyen',email:'jules@example.test'}});
  async function opportunity(name,pipeline,stage,value){
    const row=await call('/records',{kind:'opportunity',name,contactId:contact.id,companyId:company.id,
      details:{amountCents:value,closeOn:localDate(0),probability:70,nextAction:'Confirm the details with the customer',followUpOn:localDate(0)}});
    return call('/records/'+row.id+'/pipeline',{pipeline,stage,revision:row.revision},'PATCH');
  }
  const wholesale=await opportunity('Winter studio kit order','product','qualified',128500);
  await opportunity('Team workshop partnership','partnership','prospecting',242000);
  const legacy=await call('/legacy',{kind:'event',id:'9101'});
  await call('/records/'+legacy.id+'/pipeline',{pipeline:'event',stage:'qualified',revision:legacy.revision},'PATCH');
  const quote=await call('/records/'+wholesale.id+'/quotes',{
    title:'Winter studio kit proposal',language:'en',recipient:'Jules Nguyen',company:'Northline Studio',email:'jules@example.test',
    expiresOn:localDate(7),address:{line1:'100 Example St',city:'Montréal',province:'QC',postal:'H2X 1X1',country:'Canada'},
    lines:[{name:'Workshop material kits',description:'Paint and canvas set',quantity:12,unitCents:8200}],
  });
  await call('/quotes/'+quote.id+'/issue',{revision:quote.revision});
  const sampleDeal=await opportunity('Completed studio order example','product','qualified',62000);
  const sampleQuote=await call('/records/'+sampleDeal.id+'/quotes',{
    title:'Completed studio order example',language:'fr',recipient:'Jules Nguyen',company:'Northline Studio',email:'jules@example.test',
    expiresOn:localDate(7),address:{province:'QC',country:'Canada'},
    lines:[{name:'Atelier créatif',quantity:2,unitCents:31000}],
  });
  const issued=await call('/quotes/'+sampleQuote.id+'/issue',{revision:sampleQuote.revision});
  const proposalAuth={Authorization:'Bearer '+issued.sharePath.split('#').at(-1)};
  const proposalResponse=await request('/api/sales-quote',{headers:proposalAuth});
  if(!proposalResponse.ok)throw new Error('The example quote could not be loaded.');
  const proposal=await proposalResponse.json();
  await post('/api/sales-quote/decision',{
    decision:'accepted',name:'Jules Nguyen',token:proposal.offer.token,language:'fr',accepted:true,frenchVersionPresented:true,
  },'POST',proposalAuth);
  const website=server.readDB();
  const amount=sampleQuote.document.totalCents/100;
  const timestamp=new Date().toISOString();
  website.orders.push({id:'ARTY-Q-'+sampleQuote.id,crmQuoteId:sampleQuote.id,userId:3,status:'expédiée',paymentStatus:'paid',
    isTest:true,paymentEnvironment:'test',paymentProvider:'stripe',paymentReference:'pi_synthetic_review_only',
    total:amount,paymentCapturedAt:timestamp,paidAt:timestamp,createdAt:timestamp,refundedTotal:25,
    stripe:{amountReceived:amount},refunds:[{id:'REVIEW-REFUND',amount:25,providerStatus:'succeeded',completedAt:timestamp}],
    tracking:{carrier:'Sample carrier',number:'REVIEW-1001'},
    customer:{name:'Jules Nguyen',email:'jules@example.test'},items:[{name:'Atelier créatif',qty:2,price:310,lineTotal:620}]});
  server.writeDB(website);
  await call('/tasks/'+randomUUID(),{recordId:wholesale.id,title:'Confirm studio kit quantities',dueOn:localDate(-1),note:'For the review fixture.',completed:false,revision:0},'PUT');
  await call('/tasks/'+randomUUID(),{recordId:contact.id,title:'Review quote with Jules',dueOn:localDate(0),completed:false,revision:0},'PUT');
  await call('/automation/followup_due',{enabled:true,leadDays:2,revision:0},'PUT');
  await call('/automation/followup_due/run',{});
  await call('/reports/targets/1',{month:localDate(0).slice(0,7),targetCents:400000,revision:0},'PUT');
  const start=new Date(Date.now()+3*86400000);
  await call('/workspace/calendar/'+randomUUID(),{
    opportunityId:wholesale.id,title:'Review studio workshop materials',kind:'meeting',startsAt:start.toISOString(),
    endsAt:new Date(+start+1800000).toISOString(),reminderMinutes:15,revision:0,sync:false,
  },'PUT');
}

const admin='reviewer@example.test';
const shopper='jules@example.test';

function enableCustomerReview(server,password) {
  const db=server.readDB();
  const customer=db.users.find(user=>user.id===3&&user.email===shopper&&user.role==='user');
  if (!customer || customer.provider!=='local') throw new Error('The synthetic review customer is missing.');
  let changed=false;
  if (!customer.password) {
    customer.password=bcrypt.hashSync(password,10);
    changed=true;
  }
  const sample=db.orders.find(order=>order.id==='REVIEW-TEST-CAPTURE'&&order.isTest===true&&order.userId===3&&
    order.crmQuoteId&&order.paymentReference==='pi_synthetic_review_only');
  if (sample&&!db.orders.some(order=>order.id==='ARTY-Q-'+sample.crmQuoteId)) {
    sample.id='ARTY-Q-'+sample.crmQuoteId;
    if (sample.status==='payée'&&!sample.tracking) {
      sample.status='expédiée';
      sample.tracking={carrier:'Sample carrier',number:'REVIEW-1001'};
    }
    changed=true;
  }
  if (changed) server.writeDB(db);
}

function seedWebsite(dataDir,password) {
  const stamp=new Date().toISOString();
  writeFileSync(join(dataDir,'db.json'),JSON.stringify({
    adminEmails:[admin],users:[
      {id:1,email:admin,name:'Camille Review',role:'admin',provider:'local',password:bcrypt.hashSync(password,10),emailVerifiedAt:stamp},
      {id:3,email:'jules@example.test',name:'Jules Nguyen',role:'user',provider:'local',emailVerifiedAt:stamp},
    ],sessions:[],orders:[{id:'REVIEW-ORDER',userId:3,status:'en attente de paiement',paymentStatus:'pending',isTest:true,createdAt:stamp,
      customer:{name:'Jules Nguyen',email:'jules@example.test'},items:[],total:74.50}],
    eventRequests:[{id:9101,userId:3,reference:'EVT-REVIEW',name:'Jules Nguyen',email:'jules@example.test',
      status:'nouvelle',eventType:'Private painting workshop',preferredDate:localDate(5),eventTime:'14:00',
      guests:18,location:'Montréal, QC',quoteAddress:{province:'QC',country:'Canada'},createdAt:stamp,
      crm:{status:'new',owner:admin,ownerUserId:'1'}}],
    supportRequests:[{id:'REVIEW-SUPPORT',userId:3,subject:'Workshop material delivery',status:'nouvelle',priority:'normal',
      department:'orders',message:'Could you confirm the delivery timing?',customer:{name:'Jules Nguyen',email:'jules@example.test'},createdAt:stamp},
      ...[['INFO','info','Painting kit information'],['TECH','technical','Cannot sign in to my account'],['BILL','billing','Question about an invoice'],['EVENT','events','Private workshop information'],['REVIEW','review','Message sent to several departments']].map(([key,department,subject])=>({id:'REVIEW-'+key,source:'gmail',department,subject,status:'nouvelle',priority:'normal',message:'Synthetic review conversation. No real customer or email delivery.',customer:{name:'Sample customer',email:key.toLowerCase()+'@example.test'},createdAt:stamp,updatedAt:stamp}))],
    kits:[],events:[],bookings:[],crmCustomers:{},
  }),{flag:'wx',mode:0o600});
}

function configureReview(dataDir,config) {
  Object.assign(process.env,{
    ARTY_DB_PATH:'',ARTY_DATA_DIR:dataDir,ARTY_CRM_ENABLED:'1',ARTY_CRM_ORIGIN:config.origin,
    ARTY_PUBLIC_URL:config.origin,ARTY_CRM_SALES_DATABASE_URL:config.url.href,ARTY_CRM_SALES_DATABASE_NAME:config.name,
    ARTY_CRM_MAIL_DISABLED:'1',ARTY_CRM_TRANSACTIONAL_EMAIL:'0',ARTY_CRM_QUOTE_PAYMENTS:'0',ARTY_CRM_LIVE_PAYMENTS_APPROVED:'0',ARTY_CRM_AUTOMATION_ENABLED:'0',
    ARTY_CRM_SYNTHETIC_REVIEW:'1',ARTY_DEPARTMENT_EMAIL_ENABLED:'1',ARTY_DEPARTMENT_INGEST_ENABLED:'0',
    ARTY_CRM_DRAFT_MODEL_URL:'',ARTY_CRM_DRAFT_MODEL:'',
    PAYMENT_PROVIDER:'',STRIPE_SECRET_KEY:'',STRIPE_PUBLISHABLE_KEY:'',STRIPE_WEBHOOK_SECRET:'',RESEND_API_KEY:'',
    ARTY_WORKSPACE_CLIENT_ID:'',ARTY_WORKSPACE_CLIENT_SECRET:'',ARTY_WORKSPACE_REUSE_CALENDAR_CLIENT:'0',ARTY_WORKSPACE_SEND_ENABLED:'0',ARTY_WORKSPACE_ALLOW_GMAIL_SYNC:'0',
    GOOGLE_CALENDAR_CLIENT_ID:'',GOOGLE_CALENDAR_CLIENT_SECRET:'',GOOGLE_CALENDAR_ACCESS_TOKEN:'',
    GOOGLE_CALENDAR_SERVICE_ACCOUNT_EMAIL:'',GOOGLE_CALENDAR_PRIVATE_KEY:'',GOOGLE_CLIENT_ID:'',
  });
}

async function main() {
  const config=options();
  await checkAndMigrate(config);
  const dataDir=mkdtempSync(join(tmpdir(),'arty-crm-review-'));
  const password=randomBytes(12).toString('base64url');
  const customerPassword=randomBytes(12).toString('base64url');
  seedWebsite(dataDir,password);
  process.env.NODE_ENV='development';
  configureReview(dataDir,config);
  const server=require('../server');
  const {app}=server;
  const listener=await new Promise((resolve,reject)=>{
    const httpServer=app.listen(config.port,'127.0.0.1',()=>resolve(httpServer));
    httpServer.once('error',reject);
  });
  const close=()=>listener.close(()=>app.locals.closeCrmSales?.());
  process.once('SIGINT',close);
  process.once('SIGTERM',close);
  try {
    await seedSales(config.origin,admin,password,server);
    enableCustomerReview(server,customerPassword);
    console.log('Review URL '+config.origin+'/crm');
    console.log('Synthetic staff email '+admin);
    console.log('Synthetic staff password '+password);
    console.log('Synthetic customer email '+shopper);
    console.log('Synthetic customer password '+customerPassword);
  } catch(error) {
    close();
    throw error;
  }
}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={admin,seedWebsite,seedSales,configureReview,enableCustomerReview};
