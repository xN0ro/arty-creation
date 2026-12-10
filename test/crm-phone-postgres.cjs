'use strict';

const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const express=require('express');
const {createPool,migrate}=require('../db/postgres');
const {SalesError}=require('../crm-sales-fields');
const access=require('../crm-access');
const twilio=require('../crm-twilio');
const {install}=require('../crm-phone-routes');

const database=new URL(process.env.ARTY_TEST_DATABASE_URL||'http://invalid.test');
assert(database.protocol==='postgresql:'&&['127.0.0.1','localhost'].includes(database.hostname)&&database.pathname.endsWith('_rehearsal'));
const pool=createPool(database.href);
const app=express();
app.use(express.urlencoded({extended:false}));app.use(express.json());
const base='/test-sales',hook=twilio.prefix;
const suite=randomUUID().replaceAll('-','');
const id=suffix=>suite.slice(0,30)+suffix;
const biz='+15145550101',known='+15145550102',unknown='+15145550103';
const at='2000-01-01T00:00:00Z';
const users=[{id:'11',name:'Administrator',email:'admin@example.test',role:'admin',emailVerifiedAt:at},
  {id:'12',name:'Assigned agent',email:'rep@example.test',role:'user',emailVerifiedAt:at},
  {id:'13',name:'Outside agent',email:'other@example.test',role:'user',emailVerifiedAt:at}];
const grants=users.slice(1).map((user,index)=>({email:user.email,verifiedUserId:user.id,active:true,acceptedAt:at,
  emailVerifiedAt:at,crmTeamId:index?'other':'studio',permissions:['leads']}));
const db={users,adminEmails:['admin@example.test'],adminAccessGrants:grants};
let listener,origin,personId,opportunityId,phone,deliveries=0;
const config={mode:'twilio',auth:'fixture-webhook-auth',account:'AC'+id('00'),origin:'https://phone-fixture.example.test',
  voice:true,approved:true,outbound:true,identityLink:'https://arty.example.test/contact',voicemail:true,lines:[biz],primary:biz};
const provider={...twilio,config:()=>config,send:async(config,data)=>{
  deliveries++;
  assert.equal(data.to,known);
  assert.match(data.body,/Arty Création · https:\/\/arty\.example\.test\/contact · STOP$/);
  return {sid:'SM'+id('03'),status:'queued'};
},recording:async()=>Buffer.from('synthetic audio')};

function authorize(req){
  const account=users.find(user=>user.id===req.get('X-Test-Actor'));
  if(!account)throw new SalesError(401,'Unauthorized','Non autorisé');
  const actor=account.role==='admin'?{userId:account.id,role:'admin',email:account.email,permissions:[]}:
    {userId:account.id,role:'staff',email:account.email,permissions:['leads']};
  const scope=access.forActor(db,actor);
  return {actor,scope,actorId:actor.userId,ids:[actor.userId,...scope.people.map(p=>p.id)],accessKey:actor.userId};
}
function route(method,path,action){
  app[method](base+path,async(req,res,next)=>{
    try{await action(req,res);}catch(error){
      if(error instanceof SalesError)return res.status(error.status).json({error:error.message});
      return next(error);
    }
  });
}
before(async()=>{
  await migrate(pool);
  personId=randomUUID();opportunityId=randomUUID();
  await pool.query("INSERT INTO arty_crm.sales_record(id,kind,name,owner_user_id,details) VALUES ($1,'contact','Synthetic Caller','12',$2)",
    [personId,{phone:'514 555-0102',phoneKey:'5145550102'}]);
  await pool.query("INSERT INTO arty_crm.sales_record(id,kind,name,owner_user_id,contact_id,details) VALUES ($1,'opportunity','Synthetic Project','12',$2,$3)",
    [opportunityId,personId,{stage:'new'}]);
  install(app,{pool,authorize,route,readDb:()=>db},provider);
  await new Promise(resolve=>{listener=app.listen(0,'127.0.0.1',resolve);});
  origin='http://127.0.0.1:'+listener.address().port;
});
after(async()=>{
  if(listener)await new Promise(resolve=>listener.close(resolve));
  await pool.end();
});
async function request(path,{method='GET',body,actor='12',code=200,signed}={}){
  const headers={};
  if(actor)headers['X-Test-Actor']=actor;
  let payload;
  if(signed!==undefined){
    const form={AccountSid:config.account,...body};
    payload=new URLSearchParams(form);
    headers['Content-Type']='application/x-www-form-urlencoded';
    headers['X-Twilio-Signature']=signed?twilio.signature(config.auth,config.origin+path,form):'invalid';
  }else if(body!==undefined){headers['Content-Type']='application/json';payload=JSON.stringify(body);}
  const response=await fetch(origin+path,{method,headers,body:payload});
  const mime=response.headers.get('content-type')||'';
  const value=mime.includes('json')?await response.json():await response.text();
  assert.equal(response.status,code,JSON.stringify(value).slice(0,500));
  return value;
}
const api=(path,opts)=>request(base+'/phone'+path,opts);
const event=(path,body,opts={})=>request(hook+path,{method:'POST',signed:true,body,actor:null,...opts});
const post=(body,code=200)=>({method:'POST',body,code});
const patch=(body,code=200)=>({method:'PATCH',body,code});
const put=(body,code=200)=>({method:'PUT',body,code});

test('signed SMS events are scoped, deduplicated and respect documented consent and STOP',async()=>{
  const sms={MessageSid:'SM'+id('01'),To:biz,From:known,Body:'Reply about the workshop'};
  await event('/sms',sms,{signed:false,code:403});
  await event('/sms',sms);
  await event('/sms',sms);
  const {records}=await api('/conversations?kind=sms&q=workshop');
  assert.equal(records.length,1);
  phone=records[0].id;
  assert.equal(records[0].recordId,personId);
  assert.equal(records[0].unread,true);
  assert.equal((await api('/conversations/'+phone)).messages.length,1);
  await api('/conversations/'+phone,{actor:'13',code:404});
  await api('/conversations/'+phone+'/read',put({},204));
  assert.deepEqual((await api('/conversations?unread=1')).records,[]);
  const path='/conversations/'+phone;
  const outbound={id:randomUUID(),body:'Thanks for your update'};
  await api(path+'/sms',post(outbound,403));
  await api(path+'/consent',put({kind:'sms',allowed:true,evidence:'Test signed consent form'}));
  assert.equal((await api(path+'/sms',post(outbound))).status,'queued');
  assert.equal((await api(path+'/sms',post(outbound))).status,'queued');
  assert.equal(deliveries,1);
  await event('/delivery?id='+outbound.id,{MessageSid:'SM'+id('03'),MessageStatus:'delivered'},{code:204});
  await event('/delivery?id='+outbound.id,{MessageSid:'SM'+id('03'),MessageStatus:'sent'},{code:204});
  assert.equal((await api(path)).messages.find(row=>row.id===outbound.id).status,'delivered');
  await event('/sms',{...sms,MessageSid:'SM'+id('02'),Body:'STOP'});
  assert.equal((await api(path)).consent.sms.allowed,false);
  await api(path+'/sms',post({id:randomUUID(),body:'Should stay blocked'},403));
  const {rows}=await pool.query("SELECT action FROM arty_crm.sales_history WHERE record_id=$1 AND action LIKE 'phone%' ORDER BY id",[opportunityId]);
  assert.deepEqual(rows.map(row=>row.action),['phoneSmsReply','phoneSmsSent']);
});

test('unknown callers are assigned deliberately, missed calls and voicemail are recorded once',async()=>{
  const input={CallSid:'CA'+id('01'),To:biz,From:unknown};
  const response=await event('/voice/incoming',input);
  assert.match(response,/<Record maxLength="120"/);
  assert.doesNotMatch(response,/<Dial/);
  await event('/voice/incoming',input);
  const payload={CallSid:input.CallSid,RecordingSid:'RE'+id('01'),RecordingStatus:'completed',RecordingDuration:'12'};
  await event('/voice/voicemail',payload,{code:204});
  await event('/voice/voicemail',payload,{code:204});
  const all=await api('/conversations?kind=call',{actor:'11'});
  const row=all.records.find(item=>item.phone===unknown);
  assert(row&&!row.recordId&&!row.ownerId);
  const path='/conversations/'+row.id;
  await api(path,{actor:'12',code:404});
  const details=await api(path,{actor:'11'});
  assert.deepEqual(details.messages.map(entry=>entry.kind).sort(),['call','voicemail']);
  assert.equal(details.messages.find(entry=>entry.kind==='call').status,'missed');
  await api('/voicemail/'+details.messages.find(entry=>entry.playable).id,{actor:'13',code:404});
  const linked=await api(path,{actor:'11',...patch({revision:details.revision,recordId:personId})});
  assert.equal(linked.ownerId,'12');
  assert.equal((await api(path)).recordId,personId);
  await api(path,patch({revision:linked.revision,archived:true}));
  assert((await api('/conversations?archived=1')).records.some(item=>item.id===row.id));
});

test('browser call intent prevents unauthorized dialing, rejects replay and records a completed call',async()=>{
  const path='/conversations/'+phone;
  await api(path+'/call',post({},403));
  await api(path+'/consent',put({kind:'call',allowed:true,evidence:'Test approved service call'}));
  const {intent}=await api(path+'/call',post({}));
  const call={CallSid:'CA'+id('02'),From:'client:arty-12',Intent:intent,To:'+19055550123'};
  const reject=await event('/voice/outbound',{...call,From:'client:arty-13'});
  assert.match(reject,/<Hangup/);
  const accepted=await event('/voice/outbound',call);
  assert.match(accepted,/<Number>\+15145550102<\/Number>/);
  assert.doesNotMatch(accepted,/19055550123|record=/i);
  assert.match(await event('/voice/outbound',{...call,CallSid:'CA'+id('03')}),/<Hangup/);
  await event('/voice/dial-end',{CallSid:call.CallSid,DialCallStatus:'completed',DialCallDuration:'14'});
  await event('/voice/dial-end',{CallSid:call.CallSid,DialCallStatus:'completed',DialCallDuration:'14'});
  const {rows}=await pool.query("SELECT COUNT(*)::int AS count FROM arty_crm.sales_history WHERE record_id=$1 AND action='phoneCallCompleted'",[opportunityId]);
  assert.equal(rows[0].count,1);
});
