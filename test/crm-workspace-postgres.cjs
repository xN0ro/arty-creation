'use strict';

const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {createPool,migrate}=require('../db/postgres');

const pg=new URL(process.env.ARTY_TEST_DATABASE_URL||'http://invalid.test');
assert(pg.protocol==='postgresql:'&&['127.0.0.1','localhost'].includes(pg.hostname)&&pg.pathname.endsWith('_rehearsal'));
const pool=createPool(pg.href), fixture=crypto.randomUUID().slice(0,8);
const domain='workspace.example.test', clientId='fixture.apps.googleusercontent.com';
const fakeTokenKey=crypto.randomBytes(32).toString('base64');
Object.assign(process.env,{
  ARTY_DATA_DIR:fs.mkdtempSync(join(tmpdir(),'arty-workspace-')),
  ARTY_CRM_SALES_DATABASE_URL:pg.href,ARTY_CRM_SALES_DATABASE_NAME:pg.pathname.slice(1),
  ARTY_WORKSPACE_CLIENT_ID:clientId,ARTY_WORKSPACE_CLIENT_SECRET:'phase4-fixture',ARTY_WORKSPACE_DOMAIN:domain,
  ARTY_WORKSPACE_REDIRECT_URI:'https://crm.example.test/api/google-workspace/oauth/callback',
  ARTY_WORKSPACE_TOKEN_KEYS:'v1:'+fakeTokenKey,ARTY_WORKSPACE_ALLOW_GMAIL_SYNC:'1',ARTY_WORKSPACE_SEND_ENABLED:'1',
  RESEND_API_KEY:'',PAYMENT_PROVIDER:'',
});
const app=require('../server');
const g=require('../google-workspace');
const originalFetch=global.fetch;
const key=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
const kid='workspace-test-key';
const callback='/api/google-workspace/oauth/callback';
const sales='/api/admin/crm/sales', workspace=sales+'/workspace';
const roles=[['admin',201,''],['rep',202,'studio'],['manager',203,'studio'],['other',204,'outside']];
const box=name=>name+'@'+domain;
const contactEmail=fixture+'@customer.example.test';
const session=name=>fixture+'-session-'+name;
const codes=new Map(),sent=new Map(),events=new Map(),operations=[];
const refreshValue='fixture-refresh-'+fixture;
let listener,origin,opportunity,contact,docId,refreshes=0,sendCount=0,sendResult='',discovered=0,revoked=0,refreshFailure=false;
const approvedThread='thread_'+fixture;
const replyId='reply_'+fixture;
const privateId='personal_'+fixture;

function jwt(request) {
  const now=Math.floor(Date.now()/1000);
  const claims={iss:'https://accounts.google.com',aud:clientId,hd:domain,iat:now,exp:now+1200,
    email:request.email,email_verified:true,sub:'sub-'+request.name+'-'+fixture,nonce:request.nonce};
  const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const body=encode({kid,alg:'RS256'})+'.'+encode(claims);
  return body+'.'+crypto.sign('RSA-SHA256',Buffer.from(body),key.privateKey).toString('base64url');
}
function reply(data,status=200) { return new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}}); }
function providerMessage(id, threadId, from, to, number, extra={}) {
  const headers=Object.entries({From:from,To:to,Subject:'Studio follow-up','Message-ID':number,...extra}).map(([name,value])=>({name,value}));
  return {id,threadId,internalDate:String(Date.now()),labelIds:[from===box('rep')?'SENT':'INBOX'],
    payload:{headers,mimeType:'text/html',body:{data:Buffer.from('<p>Thanks for your <b>proposal</b>.</p><script>HIDDEN-FIXTURE</script>').toString('base64url')}}};
}

before(async()=>{
  await migrate(pool);
  global.fetch=async(input,options={})=>{
    const url=new URL(input);
    if(url.hostname==='127.0.0.1')return originalFetch(input,options);
    operations.push({host:url.hostname,path:url.pathname,method:options.method||'GET'});
    if(url.href==='https://www.googleapis.com/oauth2/v3/certs')return reply({keys:[{...key.publicKey.export({format:'jwk'}),kid,use:'sig'}]});
    if(url.hostname==='oauth2.googleapis.com'){
      if(url.pathname==='/revoke'){assert.equal(options.body.get('token'),refreshValue);revoked++;return reply({});}
      assert.equal(url.pathname,'/token');
      const form=options.body;
      if(form.get('grant_type')==='refresh_token'){
        assert.equal(form.get('refresh_token'),refreshValue);
        refreshes++;
        if(refreshFailure){refreshFailure=false;return reply({error:'invalid_grant'},400);}
        return reply({access_token:'fixture-access',expires_in:3600});
      }
      const request=codes.get(form.get('code'));
      assert(request);
      assert.equal(Buffer.from(g.hash(form.get('code_verifier')),'hex').toString('base64url'),request.challenge);
      return reply({id_token:jwt(request),scope:request.scope.replace('email','https://www.googleapis.com/auth/userinfo.email'),
        access_token:'fixture-unused',refresh_token:refreshValue});
    }
    assert.equal(options.headers.Authorization,'Bearer fixture-access');
    if(url.hostname==='gmail.googleapis.com'){
      const path=url.pathname.replace('/gmail/v1/users/me','');
      if(options.method==='POST'&&path==='/messages/send'){
        sendCount++;
        const packet=JSON.parse(options.body), raw=Buffer.from(packet.raw,'base64url').toString('utf8');
        assert.match(raw,/From: .*rep@workspace\.example\.test/);
        assert(!raw.includes('imposter@'));
        const ref=/^Message-ID:\s*(<[^>]+>)/mi.exec(raw)?.[1];
        assert(ref);
        if(sendResult==='rejected'){sendResult='';return reply({error:{message:'quota'}},429);}
        if(sendResult==='expired'){sendResult='';refreshFailure=true;return reply({error:{message:'expired'}},401);}
        const id='sent_'+sendCount+'_'+fixture,threadId=packet.threadId||approvedThread;
        sent.set(id,{raw,packet,data:providerMessage(id,threadId,box('rep'),contactEmail,ref)});
        if(sendResult==='uncertain'){sendResult='';return reply({error:{message:'lost receipt'}},500);}
        return reply({id,threadId});
      }
      if(path==='/messages'){
        assert.match(url.searchParams.get('q'),/^in:sent rfc822msgid:/);
        const match=url.searchParams.get('q').split(':').at(-1);
        return reply({messages:[...sent.values()].filter(item=>item.data.payload.headers.some(h=>h.name==='Message-ID'&&h.value==='<'+match+'>'))
          .map(item=>({id:item.data.id,threadId:item.data.threadId}))});
      }
      if(path==='/threads'){
        discovered++;
        assert.equal(url.searchParams.get('q'),'newer_than:14d {from:'+contactEmail+' to:'+contactEmail+'}');
        return reply({threads:[{id:approvedThread},{id:privateId}]});
      }
      if(path.startsWith('/threads/')){
        assert.equal(url.searchParams.get('format'),'metadata');
        const id=path.split('/').at(-1);
        if(id===privateId)return reply({id,messages:[providerMessage(privateId,privateId,box('rep'),'unrelated@example.test','<other@example.test>')]});
        const messages=Array.from(sent.values(),item=>item.data);
        messages.push(providerMessage(replyId,approvedThread,contactEmail,box('rep'),'<reply@customer.example.test>',{Cc:'colleague@'+domain}));
        return reply({id,messages});
      }
      if(path.startsWith('/messages/')){
        const id=path.split('/').at(-1);
        assert.notEqual(id,privateId,'Unrelated full message fetch');
        return reply(id===replyId?providerMessage(id,approvedThread,contactEmail,box('rep'),'<reply@customer.example.test>'):
          sent.get(id).data);
      }
    }
    if(url.hostname==='www.googleapis.com'){
      if(url.pathname==='/calendar/v3/users/me/calendarList')return reply({items:[
        {id:'primary',summary:'Work calendar',primary:true,accessRole:'owner'},
        {id:'studio-calendar',summary:'Studio meetings',accessRole:'writer',timeZone:'America/Toronto'},
        {id:'read-only-calendar',summary:'Read only',accessRole:'reader'},
      ]});
      const match=url.pathname.match(/^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/(.+))?$/);
      assert(match);
      const [,calendar,id]=match;
      const entryKey=(id)=>calendar+':'+id;
      if(['POST','PATCH','DELETE'].includes(options.method))assert.equal(url.searchParams.get('sendUpdates'),'none');
      if(options.method==='GET'){
        if(id)return events.has(entryKey(id))?reply(events.get(entryKey(id))):reply({},404);
        assert.equal(url.searchParams.get('singleEvents'),'true');
        return reply({items:[...events].filter(([key])=>key.startsWith(calendar+':')).map(([,row])=>row)});
      }
      const existing=events.get(entryKey(id));
      if(options.headers['If-Match']&&options.headers['If-Match']!==existing?.etag)return reply({},412);
      if(options.method==='DELETE'){events.delete(entryKey(id));return new Response(null,{status:204});}
      const value=JSON.parse(options.body);
      assert(!Object.hasOwn(value,'attendees'));
      const eventId=id||value.id;
      const saved={...existing,...value,id:eventId,etag:'"'+crypto.randomUUID()+'"',htmlLink:'https://calendar.google.com/calendar/event?eid='+eventId};
      events.set(entryKey(eventId),saved);
      return reply(saved);
    }
    assert.fail('Unexpected end point '+url.origin+url.pathname);
  };
  const verified='2026-01-01T00:00:00Z';
  app.writeDB({
    adminEmails:[box('admin')],users:roles.map(([name,id])=>({id,name,email:box(name),provider:'local',emailVerifiedAt:verified,role:name==='admin'?'admin':'user'})),
    adminAccessGrants:roles.filter(([, ,team])=>team).map(([name,id,crmTeamId])=>({id:'WS-'+id,verifiedUserId:id,acceptedAt:'2026-01-01T00:00:00Z',email:box(name),name,
      active:true,emailVerifiedAt:verified,crmTeamId,permissions:['leads',...(name==='manager'?['crm_manager']:[])]})),
    sessions:roles.map(([name,userId])=>({userId,tokenHash:g.hash(session(name)),expiresAt:'2099-01-01T00:00:00Z'})),
    crmIntegrations:{googleCalendar:{email:'legacy@example.test',fixtureEvent:'calendar-legacy-id'}},
  });
  await new Promise(resolve=>{listener=app.app.listen(0,'127.0.0.1',resolve);});
  origin='http://127.0.0.1:'+listener.address().port;
  contact=await call(sales+'/records',post({kind:'contact',details:{firstName:'Fixture',lastName:'Client',email:contactEmail}},201));
  opportunity=await call(sales+'/records',post({kind:'opportunity',name:'Fixture sale '+fixture,contactId:contact.id},201));
  await call(sales+'/records/'+opportunity.id+'/attachments',post({name:'fixture.pdf',base64:Buffer.from('%PDF-1.4 fixture').toString('base64')},204));
  docId=(await call(sales+'/records/'+opportunity.id)).attachments[0].id;
});

after(async()=>{
  global.fetch=originalFetch;
  if(listener)await new Promise(resolve=>listener.close(resolve));
  await app.app.locals.closeCrmSales();
  await pool.end();
});

async function call(path,{method='GET',body,actor='rep',code=200}={}) {
  const res=await originalFetch(origin+path,{method,headers:{'Content-Type':'application/json','X-Arty-Language':'en',
    ...(actor?{Authorization:'Bearer '+session(actor)}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const data=res.headers.get('content-type')?.includes('application/json')?await res.json():await res.text();
  assert.equal(res.status,code,JSON.stringify(data).slice(0,400));
  return data;
}
const post=(body,code=200)=>({method:'POST',body,code});
const put=(body,code=200)=>({method:'PUT',body,code});
const pathFor=id=>workspace+'/drafts/'+id;
const recordPath=()=>workspace+'/opportunities/'+opportunity.id;
const features=['send','sync','calendar'];
async function authorize(email=box('rep'),code=200){
  const request=await call(workspace+'/connect',post({features}));
  const q=new URL(request.url).searchParams, auth=crypto.randomUUID();
  assert.equal(q.get('code_challenge_method'),'S256');
  assert.equal(q.get('access_type'),'offline');
  codes.set(auth,{email,name:'rep',nonce:q.get('nonce'),challenge:q.get('code_challenge'),scope:q.get('scope')});
  const path=callback+'?'+new URLSearchParams({state:q.get('state'),code:auth});
  await call(path,{actor:null,code});
  return path;
}
async function draft(input={}){
  const id=crypto.randomUUID();
  return call(pathFor(id),put({revision:0,opportunityId:opportunity.id,to:[contactEmail],bcc:['finance@'+domain],subject:'Studio follow-up',
    html:'<p>Hello <strong>team</strong><img src="https://outside.example.test"></p>',attachments:[docId],from:'imposter@example.test',...input}));
}
const tick=()=>app.app.locals.runCrmWorkspaceJobs();

test('OAuth verifies the work identity, exchanges PKCE, seals tokens and rejects state reuse',async()=>{
  await authorize(box('other'),400);
  const path=await authorize();
  await call(path,{actor:null,code:400});
  const state=await call(workspace+'/status');
  assert.equal(state.email,box('rep'));
  assert.equal(state.status,'connected');
  const {rows:[row]}=await pool.query('SELECT credential FROM arty_crm.workspace_connection WHERE user_id=$1',['202']);
  assert(row.credential.startsWith('v1.'));
  assert(!row.credential.includes(refreshValue));
  assert.equal(g.unseal(g.config(),'202','refresh:sub-rep-'+fixture,row.credential),refreshValue);
  assert.throws(()=>g.unseal(g.config(),'204','refresh:sub-rep-'+fixture,row.credential));
});

test('drafts and templates are private, scheduled sends use the verified identity and durable claims',async()=>{
  const templateId=crypto.randomUUID();
  const template=await call(workspace+'/templates/'+templateId,put({title:'Follow-up',subject:'Studio follow-up',html:'<p>Hi<script>discard()</script></p>'}));
  assert(!template.html.includes('discard'));
  assert.deepEqual(await call(workspace+'/templates',{actor:'manager'}),[]);
  const item=await draft();
  const pipelinePath=sales+'/records/'+opportunity.id;
  const original=await call(pipelinePath);
  await call(pipelinePath+'/pipeline',{method:'PATCH',body:{pipeline:'partnership',stage:'prospecting',revision:original.revision}});
  assert(!item.content.html.includes('<img'));
  await call(pathFor(item.id),{actor:'manager',code:404});
  const date=new Date(Date.now()+3600000).toISOString();
  await Promise.all([1,2].map(()=>call(pathFor(item.id)+'/send',post({revision:item.revision,sendAt:date},202))));
  await tick();
  // Existing customer mail is discovered even before anyone opens a record.
  const automatic=await call(workspace+'/contacts/'+contact.id+'/mail');
  assert(automatic.watch.active);
  assert(automatic.threads.some(row=>row.id===approvedThread));
  assert.equal(sendCount,0);
  assert.equal((await call(pipelinePath)).pipelineStage,'prospecting');
  await pool.query('UPDATE arty_crm.workspace_draft SET send_at=now() WHERE id=$1',[item.id]);
  await Promise.all([tick(),tick()]);
  const receipt=await call(pathFor(item.id));
  assert.equal(receipt.status,'sent');
  const reached=await call(pipelinePath);
  assert.equal(reached.pipelineStage,'contacted');
  assert.equal(reached.pipelineProgress.reason,'contact');
  assert.equal(sendCount,1);
  assert.equal(receipt.threadId,approvedThread);
  assert.match(sent.get(receipt.providerId).raw,/Bcc: finance@workspace\.example\.test/);
  assert.match(sent.get(receipt.providerId).raw,/fixture\.pdf/);
  assert.equal(refreshes,1);
});

test('automatic contact sync imports only related messages without a tracking action and supports linked deals',async()=>{
  await call(recordPath()+'/sync',post({},202));
  await tick();
  let view=await call(recordPath()+'/mail');
  assert.equal(view.threads.length,1);
  assert.equal(view.threads[0].unread,true);
  const thread=await call(recordPath()+'/threads/'+approvedThread+'/read',post({}));
  assert.equal(thread.messages.length,2);
  assert(!thread.messages.find(item=>item.id===replyId).snippet.includes('HIDDEN-FIXTURE'));
  await call(recordPath()+'/sync',post({},202));
  await tick();
  view=await call(recordPath()+'/mail');
  assert.equal(view.threads[0].unread,false);
  await call(recordPath()+'/threads/'+approvedThread,{actor:'manager',code:403});
  const item=await draft({mode:'reply_all',anchor:replyId});
  await call(pathFor(item.id)+'/send',post({revision:item.revision},202));
  await tick();
  const receipt=await call(pathFor(item.id));
  const reply=sent.get(receipt.providerId);
  assert.equal(reply.packet.threadId,approvedThread);
  assert.match(reply.raw,/In-Reply-To: <reply@customer\.example\.test>/);
  assert.match(reply.raw,/Cc: colleague@workspace\.example\.test/);
  const second=await call(sales+'/records',post({kind:'opportunity',name:'Ambiguous fixture '+fixture,contactId:contact.id},201));
  const count=discovered;
  await call(recordPath()+'/sync',post({},202));
  await tick();
  assert.equal((await call(recordPath()+'/mail')).watch.state,'healthy');
  assert(discovered>count);
  assert((await call(workspace+'/opportunities/'+second.id+'/mail')).threads.some(row=>row.id===approvedThread));
  await call(sales+'/records/'+second.id+'/archive',{method:'PATCH',body:{revision:second.revision,archived:true}});
});

test('explicit provider rejection is retryable and uncertain sends reconcile without resending',async()=>{
  let item=await draft();
  sendResult='rejected';
  await call(pathFor(item.id)+'/send',post({revision:item.revision},202));
  await tick();
  assert.equal((await call(pathFor(item.id))).status,'failed');
  await call(pathFor(item.id)+'/retry',post({revision:item.revision},202));
  await tick();
  assert.equal((await call(pathFor(item.id))).status,'sent');
  item=await draft();
  sendResult='uncertain';
  await call(pathFor(item.id)+'/send',post({revision:item.revision},202));
  await tick();
  const afterSend=sendCount;
  await call(pathFor(item.id)+'/retry',post({revision:item.revision},409));
  assert.equal((await call(pathFor(item.id))).status,'uncertain');
  assert.equal((await call(pathFor(item.id)+'/check-sent',post({}))).status,'sent');
  assert.equal(sendCount,afterSend);
});

test('customer and opportunity share one Gmail conversation without per-contact tracking',async()=>{
  const direct=workspace+'/contacts/'+contact.id, thread='/threads/'+approvedThread;
  await call(direct+'/watch',put({active:false},409));
  const view=await call(direct+'/mail');
  assert(view.threads.some(row=>row.id===approvedThread));
  const details=await call(direct+thread);
  assert(details.messages.some(item=>item.id===replyId));
  const directDraft=await call(pathFor(crypto.randomUUID()),put({revision:0,contactId:contact.id,mode:'reply',anchor:replyId,
    to:[contactEmail],html:'<p>Thanks for your message.</p>'}));
  assert.equal(directDraft.content.threadId,approvedThread);
  await call(direct+thread+'/archive',put({archived:true}));
  assert(!(await call(workspace+'/inbox')).threads.some(row=>row.id===approvedThread));
  const archived=(await call(workspace+'/inbox?archived=1&q=studio')).threads.find(row=>row.id===approvedThread);
  assert.equal(archived.contactId,contact.id);
  assert.equal(archived.opportunityId,null);
  await call(direct+thread+'/archive',put({archived:false}));
  assert((await call(recordPath()+'/mail')).threads.some(row=>row.id===approvedThread));
  assert.equal((await call(workspace+'/inbox')).threads.filter(row=>row.id===approvedThread).length,1);
});

test('outgoing-only conversations stay out of inbox and unread until a customer replies',async()=>{
  const threadId='outgoing_'+fixture, messageId='outgoing_message_'+fixture, inboundId='incoming_message_'+fixture;
  const direct=workspace+'/contacts/'+contact.id;
  const baseUnread=(await call(workspace+'/status')).unread;
  await pool.query(`INSERT INTO arty_crm.workspace_thread (user_id,provider_id,opportunity_id,subject,unread)
    SELECT user_id,$1,opportunity_id,'Outgoing-only fixture',true FROM arty_crm.workspace_thread WHERE user_id='202' AND provider_id=$2`,[threadId,approvedThread]);
  try{
    await pool.query(`INSERT INTO arty_crm.workspace_message (user_id,provider_id,thread_id,direction,provider_date,headers,snippet)
      VALUES ('202',$1,$2,'outgoing',now(),'{}'::jsonb,'Original message')`,[messageId,threadId]);
    assert(!(await call(workspace+'/inbox')).threads.some(row=>row.id===threadId));
    assert(!(await call(workspace+'/inbox?unread=1')).threads.some(row=>row.id===threadId));
    assert.equal((await call(workspace+'/status')).unread,baseUnread);
    assert((await call(direct+'/mail')).threads.some(row=>row.id===threadId));
    await pool.query(`INSERT INTO arty_crm.workspace_message (user_id,provider_id,thread_id,direction,provider_date,headers,snippet)
      VALUES ('202',$1,$2,'incoming',now(),'{}'::jsonb,'Customer reply')`,[inboundId,threadId]);
    assert((await call(workspace+'/inbox')).threads.some(row=>row.id===threadId));
    assert((await call(workspace+'/inbox?unread=1')).threads.some(row=>row.id===threadId));
    assert.equal((await call(workspace+'/status')).unread,baseUnread+1);
    assert.equal((await call(direct+'/threads/'+threadId)).messages.length,2);
    await call(direct+'/threads/'+threadId+'/archive',put({archived:true}));
    assert(!(await call(workspace+'/inbox')).threads.some(row=>row.id===threadId));
    assert((await call(workspace+'/inbox?archived=1')).threads.some(row=>row.id===threadId));
    assert.equal((await call(workspace+'/status')).unread,baseUnread);
  }finally{
    await pool.query("DELETE FROM arty_crm.workspace_thread_state WHERE user_id='202' AND provider_id=$1",[threadId]);
    await pool.query("DELETE FROM arty_crm.workspace_message WHERE user_id='202' AND thread_id=$1",[threadId]);
    await pool.query("DELETE FROM arty_crm.workspace_thread WHERE user_id='202' AND provider_id=$1",[threadId]);
  }
});

test('individual Calendar events are idempotent, scoped and leave the shared connection intact',async()=>{
  const id=crypto.randomUUID();
  const startsAt=new Date(Date.now()+86400000).toISOString(),endsAt=new Date(Date.now()+88200000).toISOString();
  let item=await call(workspace+'/calendar/'+id,put({opportunityId:opportunity.id,title:'Client fixture meeting',kind:'meeting',
    startsAt,endsAt,revision:0,reminderMinutes:30}));
  await tick();
  const own=(await call(recordPath()+'/calendar'))[0], managed=(await call(recordPath()+'/calendar',{actor:'manager'}))[0];
  assert.equal(own.syncState,'synced');assert.match(own.calendarUrl,/calendar\.google\.com/);
  assert.equal(managed.title,own.title);assert.equal(managed.canEdit,false);assert.equal(managed.calendarUrl,'');
  await call(recordPath()+'/calendar',{actor:'other',code:404});
  item=await call(workspace+'/calendar/'+id,put({opportunityId:opportunity.id,title:'Rescheduled fixture',kind:'followup',
    startsAt,endsAt,revision:item.revision,reminderMinutes:60}));
  await tick();
  assert.equal(events.size,1);
  assert.equal([...events.values()][0].summary,'Rescheduled fixture');
  await call(workspace+'/calendar/'+id+'/cancel',post({revision:item.revision}));
  await tick();
  assert.equal(events.size,0);
  assert.equal(app.readDB().crmIntegrations.googleCalendar.fixtureEvent,'calendar-legacy-id');
});

test('scheduled follow-up task syncs to the authorized Google calendar once and completes cleanly',async()=>{
  const id=crypto.randomUUID(),path=sales+'/tasks/'+id;
  const startsAt=new Date(Date.now()+86400000).toISOString(),day=startsAt.slice(0,10);
  const body={recordId:opportunity.id,title:'Timed task '+fixture,note:'Synthetic follow-up',dueOn:day,completed:false,revision:0,timeZone:'UTC',
    schedule:{startsAt,durationMinutes:30,reminderMinutes:15,sync:true}};
  let task=await call(path,put(body));
  await tick();
  let matches=[...events.values()].filter(row=>row.extendedProperties?.private?.artyWorkspaceId===id);
  assert.equal(matches.length,1);assert.equal(matches[0].summary,body.title);
  const calendarRange=sales+'/calendar-range?'+new URLSearchParams({start:day,end:day,tz:'UTC'});
  assert.equal((await call(calendarRange)).filter(row=>row.id===id).length,1);
  assert.equal((await call(sales+'/tasks')).find(row=>row.id===id).schedule.syncState,'synced');
  task=await call(path,put({...body,revision:task.revision,schedule:{...body.schedule,durationMinutes:45}}));
  await tick();
  matches=[...events.values()].filter(row=>row.extendedProperties?.private?.artyWorkspaceId===id);
  assert.equal(matches.length,1);
  assert.equal(Date.parse(matches[0].end.dateTime)-Date.parse(matches[0].start.dateTime),45*60000);
  await call(path,put({...body,revision:task.revision,completed:true}));
  await tick();
  assert.equal([...events.values()].filter(row=>row.extendedProperties?.private?.artyWorkspaceId===id).length,0);
  assert(!(await call(calendarRange)).some(row=>row.id===id));
});

test('Calendar lists authorized calendars, reconciles Google changes and uses ETags for mutations',async()=>{
  const hub=workspace+'/google-calendar';
  const calendars=await call(hub+'/calendars');
  assert.equal(calendars.calendars.find(row=>row.id==='studio-calendar').role,'writer');
  const day=offset=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
  const range=hub+'/range?calendarId=studio-calendar&start='+day(-1)+'&end='+day(4)+'&tz=America%2FToronto';
  const startsAt=new Date(Date.now()+86400000).toISOString(),endsAt=new Date(Date.now()+88200000).toISOString();
  const id=crypto.randomUUID();
  const values={opportunityId:null,title:'CRM staff appointment',kind:'meeting',startsAt,endsAt,revision:0,reminderMinutes:15,sync:true};
  await call(workspace+'/calendar/'+id,put({...values,calendarId:'read-only-calendar'},404));
  await call(workspace+'/calendar/'+id,put({...values,calendarId:'studio-calendar'}));
  await tick();
  const [key,created]=[...events].find(([,row])=>row.extendedProperties?.private?.artyWorkspaceId===id);
  const external={id:'recurring-instance-1',summary:'Google meeting instance',recurringEventId:'weekly',iCalUID:'fixture-weekly',
    originalStartTime:{dateTime:startsAt},etag:'"remote-v1"',start:{dateTime:startsAt},end:{dateTime:endsAt},organizer:{self:true}};
  events.set('studio-calendar:'+external.id,external);
  const shown=await call(range);
  assert.equal(shown.events.filter(row=>row.linkedId===id).length,1);
  assert.equal(shown.events.find(row=>row.id===external.id).recurring,true);
  const externalEdit={id:external.id,etag:external.etag,calendarId:'studio-calendar',title:'Edited from CRM',startsAt,endsAt};
  assert.equal((await call(hub+'/event',{method:'PATCH',body:externalEdit})).title,'Edited from CRM');
  await call(hub+'/event',{method:'PATCH',body:externalEdit,code:409});
  const updatedAt=new Date(Date.now()+2*86400000).toISOString();
  events.set(key,{...created,summary:'Edited in Google',etag:'"remote-v2"',start:{dateTime:updatedAt},
    end:{dateTime:new Date(Date.parse(updatedAt)+1800000).toISOString()}});
  await call(range);
  const pulled=await call(workspace+'/calendar/'+id);
  assert.equal(pulled.title,'Edited in Google');
  assert.equal(pulled.startsAt,updatedAt);
  events.delete(key);
  await call(range);
  assert.equal((await call(workspace+'/calendar/'+id)).status,'cancelled');
  events.delete('studio-calendar:'+external.id);
  await call(workspace+'/calendar/'+id,{actor:'other',code:404});
});

test('a standalone contact can draft and send with the same account and ownership checks',async()=>{
  const id=crypto.randomUUID();
  const data={revision:0,contactId:contact.id,subject:'Message for the contact',html:'<p>Review this message.</p>',to:[contactEmail]};
  await call(pathFor(id),{actor:'other',...put(data,404)});
  const draft=await call(pathFor(id),put(data));
  const mailbox=await call(workspace+'/contacts/'+contact.id+'/mail');
  assert(mailbox.drafts.some(row=>row.id===id));
  assert.equal((await call(pathFor(id))).opportunityId,null);
  await call(pathFor(draft.id)+'/send',post({revision:draft.revision},202));
  await tick();
  assert.equal((await call(pathFor(id))).status,'sent');
  assert((await call(workspace+'/outbox?view=sent')).messages.some(row=>row.id===id&&row.contactId===contact.id));
});

test('expired Google consent pauses delivery until the same staff member reconnects',async()=>{
  const item=await draft();
  sendResult='expired';
  const before=sendCount;
  await call(pathFor(item.id)+'/send',post({revision:item.revision},202));
  await tick();
  assert.equal((await call(workspace+'/status')).status,'reconnect');
  assert.equal((await call(pathFor(item.id))).status,'failed');
  assert.equal(sendCount,before+1);
  await authorize();
  assert.equal((await call(workspace+'/status')).status,'connected');
  await call(pathFor(item.id)+'/retry',post({revision:item.revision},202));await tick();
  assert.equal((await call(pathFor(item.id))).status,'sent');
});

test('offboarding cancels mail and revokes the disconnected account before any queued dispatch',async()=>{
  const pending=await draft();
  await call(pathFor(pending.id)+'/send',post({revision:pending.revision,sendAt:new Date(Date.now()+3600000).toISOString()},202));
  const before=sendCount;
  await call('/api/admin/access-grants/WS-202',{actor:'admin',method:'DELETE'});
  await tick();
  await tick();
  const {rows:[row]}=await pool.query('SELECT status,credential FROM arty_crm.workspace_connection WHERE user_id=$1',['202']);
  assert.equal(row.status,'disconnected');assert.equal(row.credential,null);
  assert.equal(revoked,1);assert.equal(sendCount,before);
  const {rows:[item]}=await pool.query('SELECT status FROM arty_crm.workspace_draft WHERE id=$1',[pending.id]);
  assert.equal(item.status,'cancelled');
  const {rows:[cache]}=await pool.query("SELECT count(*)::int AS remaining FROM arty_crm.workspace_message WHERE user_id='202'");
  assert.equal(cache.remaining,0);
  await call(workspace+'/status',{code:401});
});
