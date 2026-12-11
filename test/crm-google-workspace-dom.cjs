'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {JSDOM}=require(process.env.ARTY_JSDOM_PATH||'./mobile-commerce/node_modules/jsdom');

const wait=()=>new Promise(resolve=>setTimeout(resolve,25));
const base='/api/admin/crm/sales';
const id='1bb00000-0000-4000-8000-000000000001';
const rec=base+'/workspace/opportunities/'+id;
const button=(w,name)=>[...w.document.querySelectorAll('button')].find(node=>node.textContent===name);
const control=(w,label)=>[...w.document.querySelectorAll('label')]
  .find(node=>node.firstElementChild?.textContent===label)?.querySelector('input,select,textarea');

function setup(lang) {
  const {window:w}=new JSDOM('<main id="page-admin"><nav class="admin-tabs"></nav><div class="admin-pro-container"></div></main>',
    {runScripts:'dangerously',url:'https://arty.example.test'});
  w.currentUser={role:'staff',name:'Alex',email:'rep@example.test',permissions:['leads']};
  w.I18n={language:()=>lang};
  w.authH=()=>({});
  w.switchAdminTab=()=>{};
  const calls=[];
  w.artyFetch=async(path,options)=>{
    const url=new URL(path,w.location.href).pathname;
    const request={url,method:options.method,body:options.body?JSON.parse(options.body):null};
    calls.push(request);
    let data;
    if(url===base+'/workspace/status')data={configured:true,allowed:true,syncAllowed:true,sendEnabled:true,status:'connected',
      email:'rep@example.test',features:['send','calendar','sync'],unread:1};
    else if(url===base+'/records')data={records:[{id,name:'Studio opportunity'}]};
    else if(url===base+'/records/'+id)data={id,name:'Studio opportunity'};
    else if(url===rec+'/mail')data={contact:{id:'contact',name:'Sample Client',email:'client@example.test'},drafts:[],attachments:[],
      watch:{active:true,state:'healthy'},threads:[{id:'fixture-thread',subject:'Workshop reply',unread:true}]};
    else if(url===rec+'/threads/fixture-thread/read')data={subject:'Workshop reply',messages:[{id:'m1',date:'2026-11-26T15:00:00Z',
      headers:{from:['client@example.test'],subject:'Workshop reply'},snippet:'<img src=x onerror=alert(1)>',attachments:[]}]};
    else if(url===base+'/workspace/templates')data=[];
    else if(url===base+'/workspace/signature')data={name:'Alex',email:'rep@example.test',enabled:true,showLogo:true,showEmail:true,titleEn:'Sales',titleFr:'Ventes'};
    else if(url.startsWith(base+'/workspace/drafts/')&&options.method==='PUT')data={id:'saved',revision:1};
    else if(url===rec+'/calendar')data=[{id:'event1',title:'Meeting',kind:'meeting',startsAt:'2026-12-01T15:00:00Z',endsAt:'2026-12-01T15:30:00Z',
      reminderMinutes:15,syncState:'synced',status:'active',canEdit:true,revision:1,owner:'Alex'}];
    else throw new Error('Unexpected provider request '+url);
    return {ok:true,status:200,json:async()=>data};
  };
  for(const file of ['crm-workspace'])w.eval(readFileSync(join(__dirname,'../public',file+'.js'),'utf8'));
  w.ARTYCRM={section:()=>w.ARTYWorkspace.mount(w.document.querySelector('main'))};
  return {w,calls};
}

test('Workspace composer saves with a verified sender display and private recipients',async()=>{
  const {w,calls}=setup('en');
  try{
    await w.ARTYWorkspace.open(id);
    assert(w.document.querySelector('.crm-workspace-badge').textContent.includes('1'));
    button(w,'New email').click();
    await wait();
    assert.equal(control(w,'To').value,'client@example.test');
    assert(w.document.querySelector('dialog.arty-mail-compose[open]'));
    assert(w.document.querySelector('.arty-email-signature-name').textContent.includes('Alex'));
    assert(!button(w,'Save as template'));
    assert(!control(w,'From'));
    control(w,'Subject').value='A new project';
    control(w,'BCC').value='finance@example.test';
    w.document.querySelector('.crm-workspace-rich').innerHTML='<strong>Hello</strong>';
    const save=button(w,'Save draft');
    save.form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
    await wait();
    const item=calls.find(call=>call.method==='PUT'&&call.url.includes('/drafts/'));
    assert.equal(item.body.subject,'A new project');assert.deepEqual(item.body.bcc,['finance@example.test']);
    assert.equal(item.body.html,'<strong>Hello</strong>');
    assert(!calls.some(call=>call.url.endsWith('/send')));
    button(w,'Close').click();
    assert.equal(w.document.querySelector('dialog.arty-mail-compose'),null);
    button(w,'● Workshop reply').click();
    await wait();
    assert.equal(w.document.querySelector('.crm-workspace-snippet').childElementCount,0);
  }finally{w.close();}
});

test('French Workspace opens related Calendar controls and status',async()=>{
  const {w}=setup('fr');
  try{
    await w.ARTYWorkspace.open(id);
    button(w,'Calendrier').click();await wait();
    assert(button(w,'Replanifier'));
    assert(w.document.querySelector('.crm-workspace-item').textContent.includes('Synchronisé'));
    button(w,'Nouvelle activité').click();
    assert(control(w,'Début (heure locale)'));
    assert(control(w,'Minutes avant le rappel'));
  }finally{w.close();}
});
