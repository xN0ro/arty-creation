'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {JSDOM}=require(process.env.ARTY_JSDOM_PATH||'./mobile-commerce/node_modules/jsdom');
const source=readFileSync(join(__dirname,'../crm-ui/unified-inbox.js'),'utf8');
const wait=()=>new Promise(resolve=>setTimeout(resolve,35));
const id='1bb00000-0000-4000-8000-000000000001';
const phoneId='1bb00000-0000-4000-8000-000000000002';
function setup(lang){
  const {window:w}=new JSDOM('<main></main>',{runScripts:'dangerously',pretendToBeVisual:true,url:'https://example.test'});
  const calls=[],nav=[],composer=[];
  const T=(en,fr)=>lang==='en'?en:fr;
  const names={inbox:'Inbox',inboxEmail:'Email',sms:'SMS',calls:'Calls',unread:'Unread',drafts:'Drafts',scheduled:'Scheduled',sent:'Sent',inboxArchived:'Archived',templates:'Templates'};
  const element=(tag,parent,options={})=>{const node=w.document.createElement(tag);for(const [key,value] of Object.entries(options)){
    if(key==='text')node.textContent=value;else if(key==='class')node.className=value;else if(value!=null)node.setAttribute(key,value);
  }parent?.append(node);return node;};
  const icon=(name,parent,kind='')=>element('span',parent,{class:'symbol '+kind,'aria-hidden':'true'});
  const button=(parent,label,run,options={})=>{const node=element('button',parent,{type:'button',class:options.class||'button','aria-label':label});
    if(options.icon)icon(options.icon,node);if(!options.iconOnly)element('span',node,{text:label});node.onclick=run;return node;};
  const field=(parent,label,options={})=>{const wrap=element('label',parent,{class:'field'});element('span',wrap,{text:label});return element(options.tag||'input',wrap,options.attrs||{});};
  const person={id,kind:'contact',name:'Marie Test',details:{email:'marie@example.test',phone:'+16135550123'},history:[]};
  const email={id:'thread1',contactId:id,contactName:'Marie Test',subject:'Workshop quote',unread:true,updatedAt:'2026-12-10T14:00:00Z'};
  const sms={id:phoneId,recordId:id,recordName:'Marie Test',phone:'+16135550123',kind:'sms',summary:'See you soon',unread:true,updatedAt:'2026-12-10T15:00:00Z'};
  Object.assign(w,{T,element,icon,button,field,text:(n,v)=>n.textContent=v??'',salesPath:'/api/admin/crm/sales',
    loading:host=>element('p',host,{text:'Loading'}),
    item:(host,row,run)=>button(host,row.title,run),describe:()=>{},
    routes:new Map(Object.entries(names).map(([key,en])=>[key,{en,fr:en}])),routeURL:key=>'#/'+key,
    navigate:async(...args)=>nav.push(args),updateViewParams:()=>{},quoteIdRule:/^[a-f0-9-]+$/,
    openRecordRoute:()=>{},ARTYOperations:{taskEditor:()=>{}},ARTYSales:{word:x=>x},
    ARTYWorkspace:{composeInline:async(host,options)=>{composer.push(options);element('textarea',host,{'aria-label':'Fixture composer'});}},
    api:async(path,method,body)=>{
      calls.push({path,method,body});
      if(path.includes('/workspace/inbox?'))return {threads:[email],more:false};
      if(path.includes('/threads/thread1/read'))return {messages:[{direction:'incoming',date:email.updatedAt,snippet:'<img src=x onerror=alert(1)>',body:'<img src=x onerror=alert(1)>',quotedText:'Older quoted message',headers:{messageId:'m',from:['marie@example.test']}}]};
      if(path.includes('/records?'))return {records:[person]};
      if(path.endsWith('/records/'+id))return person;
      throw Error('Unexpected '+path);
    },
    ARTYPhone:{status:async()=>({enabled:true,sms:true,voice:false,outbound:false}),channel:async(path,method,body)=>{
      calls.push({path,method,body});
      if(path.startsWith('/conversations?'))return {records:[sms],more:false};
      if(path.endsWith('/read'))return {};
      if(path==='/conversations/'+phoneId)return {...sms,ownerId:'',consent:{sms:{allowed:false},call:{allowed:false}},messages:[{direction:'incoming',kind:'sms',body:'Hello',status:'received',date:sms.updatedAt}]};
      throw Error('Unexpected phone '+path);
    }}});
  w.eval(source);return {w,calls,nav,composer};
}
test('unified inbox groups channels and folders; email reply and customer inspector stay inline',async()=>{
  for(const lang of ['en','fr']){
    const {w,calls,composer}=setup(lang);
    try{
      await w.ARTYInbox.mount(w.document.querySelector('main'),'inbox',new w.URLSearchParams());
      assert.equal(w.document.querySelectorAll('.inbox-filters a').length,4);
      assert.equal(w.document.querySelectorAll('.inbox-folder-bar option').length,7);
      const row=w.document.querySelector('[data-conversation="mail:thread1"]');
      assert.ok(row.textContent.includes('Marie Test'));
      assert.ok(row.classList.contains('is-unread'));
      row.click();await wait();
      assert.equal(row.getAttribute('aria-current'),'true');
      assert.ok(!row.classList.contains('is-unread'));
      assert.ok(w.document.querySelector('.email-stream').textContent.includes('<img src=x'));
      assert.equal(w.document.querySelector('.email-stream img'),null);
      const quote=w.document.querySelector('.email-stream details');
      assert.ok(quote);
      assert.equal(quote.open,false);
      assert.ok(quote.textContent.includes('Older quoted message'));
      const inspector=w.document.querySelector('.unified-context');
      assert.equal(inspector.hidden,true);
      w.document.querySelector('[data-inspector-toggle]').click();
      assert.equal(inspector.hidden,false);
      assert.ok(inspector.textContent.includes('Marie Test'));
      w.document.querySelector('.inbox-email-composer button').click();await wait();
      assert.equal(composer.length,1);assert.equal(composer[0].direct,true);
      assert.equal(composer[0].id,id);
      assert.ok(calls.some(c=>c.path.endsWith('/thread1/read')));
    }finally{w.close();}
  }
});
test('SMS uses conversation layout and keeps sending blocked when consent is absent',async()=>{
  const {w,calls}=setup('en');
  try{
    await w.ARTYInbox.mount(w.document.querySelector('main'),'sms',new w.URLSearchParams());
    w.document.querySelector('[data-conversation="phone:'+phoneId+'"]').click();await wait();
    assert.ok(w.document.querySelector('.phone-stream').textContent.includes('Hello'));
    assert.equal(w.document.querySelector('.sms-reply-form button[type=submit]').disabled,true);
    assert.ok(!calls.some(c=>c.path.endsWith('/sms')&&c.method==='POST'));
  }finally{w.close();}
});
