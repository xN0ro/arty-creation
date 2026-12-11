'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require(process.env.ARTY_JSDOM_PATH||'./mobile-commerce/node_modules/jsdom');
const source=name=>fs.readFileSync(path.join(__dirname,'../crm-ui',name+'.js'),'utf8');
const wait=()=>new Promise(resolve=>setTimeout(resolve,30));
async function setup({mobile=false,lang='en',role='admin',permissions=[],eventRoutes=false}={}){
  const {window:w}=new JSDOM('<a id="skip"></a><div id="app"></div>',{runScripts:'dangerously',url:'https://example.test/crm',pretendToBeVisual:true});
  w.localStorage.setItem('arty-crm-language',lang);
  w.matchMedia=()=>({matches:mobile});
  w.scrollTo=()=>{};
  w.HTMLElement.prototype.scrollIntoView=()=>{};
  const calls=[],created=[];
  w.fetch=async(url,options={})=>{
    calls.push({url,method:options.method});
    const data=url==='/api/crm/session'?{name:'Alex Test',email:'alex@example.test',role,permissions}:
      url==='/api/crm/config'?{}:url.includes('/alerts')?{items:[],read:[]}:url.includes('/records?')?{records:[]}:[]; 
    return {ok:true,status:200,json:async()=>data};
  };
  w.ARTYRecord={create:(kind,options)=>created.push({kind,options})};
  w.ARTYInbox={mount:async host=>host.textContent='Inbox content'};
  w.eval(source('routes')+'\n'+source('shell')+'\n'+source('desk')+'\n'+source('business-workspace')+'\n'+source('sales-analytics')+'\n'+(eventRoutes?source('event-workspace'):'')+'\nwindow.ARTYDesk.home=async host=>{host.textContent="Home content";};');
  await wait();return {w,calls,created};
}
test('navigation chrome keeps toolbar separate, pin persists, and workspace identity follows routing',async()=>{
  const {w}=await setup();
  try{
    const q=s=>w.document.querySelector(s);
    assert.equal(q('.topbar').parentElement,q('.desk-layout'));
    assert.equal(q('.toolbar-brand img').getAttribute('src'),'/logoarty.png');
    assert.equal(q('.toolbar-brand').textContent.trim(),'');
    assert.equal(q('.toolbar-brand .brand-word'),null);
    assert.equal(q('.sidebar').parentElement,q('.desk-layout'));
    assert.equal(q('.workspace-frame').parentElement,q('.desk-layout'));
    assert.ok(q('.topbar').compareDocumentPosition(q('.sidebar'))&w.Node.DOCUMENT_POSITION_FOLLOWING);
    assert.equal(q('.desk-layout').classList.contains('pinned'),false);
    q('.sidebar-pin').click();
    assert.equal(q('.desk-layout').classList.contains('pinned'),true);
    assert.equal(w.localStorage.getItem('arty-crm-sidebar-pin'),'on');
    q('.sidebar-pin').click();
    await w.ARTYCRM.section('inbox');
    assert.equal(q('.toolbar-workspace-name').textContent,'Inbox');
    assert.equal(q('.nav-link[aria-current=page]').getAttribute('aria-label'),'Inbox');
    assert.equal(q('.workspace-frame').textContent,'Inbox content');
  }finally{w.close();}
});
test('search is editable in place; create, alerts and account menus retain their functions',async()=>{
  const {w,created}=await setup();
  try{
    const q=s=>w.document.querySelector(s);
    q('.toolbar-create').click();
    assert.equal(q('#toolbar-create-menu').hidden,false);
    assert.ok(q('#toolbar-create-menu button[aria-label="New quote"]'));
    w.ARTYEventWorkspace={createRequest:options=>created.push({kind:'lead',options})};
    q('#toolbar-create-menu button[aria-label="New lead"]').click();
    assert.equal(created[0].kind,'lead');
    assert.equal(q('#toolbar-create-menu').hidden,true);
    q('.toolbar-account').click();
    assert.equal(q('#toolbar-account-menu').hidden,false);
    assert.equal(q('#toolbar-account-menu a').textContent,'Back to Arty website');
    assert.equal(new w.URL(q('#toolbar-account-menu a').href).pathname,'/');
    q('#toolbar-account-menu button[aria-label="Dark appearance"]').click();
    assert.equal(w.document.documentElement.dataset.theme,'dark');
    q('.desk-search input').focus();
    assert.equal(q('#desk-results').hidden,false);
    assert.equal(q('#toolbar-account-menu').hidden,true);
    q('.alert-bell').click();
    await wait();
    assert.equal(q('#desk-alerts').hidden,false);
    assert.equal(q('#desk-results').hidden,true);
    q('.toolbar-account').click();
    assert.equal(q('#desk-alerts').hidden,true);
    w.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape'}));
    assert.equal(q('#toolbar-account-menu').hidden,true);
  }finally{w.close();}
});
test('touch navigation closes after selecting a workspace; French labels and permissions are respected',async()=>{
  const {w}=await setup({mobile:true,lang:'fr',role:'staff',permissions:['leads']});
  try{
    const q=s=>w.document.querySelector(s);
    q('.sidebar-toggle').click();
    assert.ok(q('.desk-layout').classList.contains('mobile-open'));
    assert.equal(q('.sidebar-toggle').getAttribute('aria-expanded'),'true');
    q('.nav-link[aria-label="Boîte de réception"]').click();
    await wait();
    assert.equal(q('.desk-layout').classList.contains('mobile-open'),false);
    assert.equal(q('.sidebar-toggle').getAttribute('aria-expanded'),'false');
    assert.equal(q('.toolbar-workspace-name').textContent,'Boîte de réception');
    assert.equal(q('.nav-link[aria-label="Rapports"]'),null);
  }finally{w.close();}
});

test('customer service navigation is visible only to service roles and the owner',async()=>{
  for(const permission of ['leads','support','support_technical','support_billing']){
    const {w}=await setup({role:'staff',permissions:[permission]});
    try{
      assert.equal(w.document.querySelector('.nav-link[aria-label="Customer service"]')!==null,permission!=='leads');
      assert.equal(w.document.querySelector('.nav-link[aria-label="Customers"]')!==null,permission==='leads');
      assert.equal(w.document.querySelector('.nav-link[aria-label="Inbox"]')!==null,permission==='leads');
      assert.equal(w.document.querySelector('.nav-link[aria-label="Leads"]')!==null,permission==='leads');
    }finally{w.close();}
  }
});
test('product and partnership pipeline cards, quote directory and website events open full pages, not drawers',async()=>{
  const {w}=await setup({eventRoutes:true});
  const product='10000000-0000-4000-8000-000000000001',partnership='10000000-0000-4000-8000-000000000002',event='10000000-0000-4000-8000-000000000003',quote='10000000-0000-4000-8000-000000000004';
  const records={
    [product]:{id:product,kind:'opportunity',name:'Winter studio kit order',pipeline:'product'},
    [partnership]:{id:partnership,kind:'opportunity',name:'Partner request',pipeline:'partnership'},
    [event]:{id:event,kind:'opportunity',name:'Event request',pipeline:'event',legacy:{kind:'event',id:'123'}},
  };
  const originalFetch=w.fetch;
  w.fetch=async(url,options)=>{
    const path=String(url);
    const id=path.split('/').at(-1);
    if(path.includes('/sales/records/')&&records[id])return {ok:true,json:async()=>records[id]};
    if(path.endsWith('/sales/quotes/'+quote))return {ok:true,json:async()=>({id:quote,opportunityId:product})};
    return originalFetch(url,options);
  };
  w.ARTYRecord.mountOpportunityPage=async(host,detail,row)=>{host.textContent=row.name+' '+detail.tab;};
  w.ARTYEventWorkspace.mount=async(host,detail)=>{host.textContent='Event '+detail.id;};
  w.ARTYPipeline={mount:async host=>{host.textContent='Pipeline board';}};
  try{
    await w.ARTYCRM.section('pipelines');
    for(const [id,label] of [[product,'Winter studio kit order'],[partnership,'Partner request'],[event,'Event 123']]){
      await w.ARTYCRM.record('pipeline',id);
      assert.ok(w.document.querySelector('main .event-page'));
      assert.match(w.document.querySelector('main .event-page-content').textContent,new RegExp(label));
      assert.equal(w.document.querySelector('.record-drawer').open,false);
    }
    await w.ARTYCRM.record('quote',quote);
    assert.match(w.document.querySelector('main .event-page-content').textContent,/Winter studio kit order quote/);
    await w.ARTYCRM.record('events','123');
    assert.match(w.document.querySelector('main .event-page-content').textContent,/Event 123/);
    await w.ARTYCRM.section('pipelines');
    assert.equal(w.document.querySelector('.event-page'),null);
    assert.match(w.document.querySelector('main').textContent,/Pipeline board/);
  }finally{w.close();}
});


test('website admin CRM button bypasses late legacy navigation wrappers',async()=>{
 const {window:w}=new JSDOM('<div id="page-admin"><div class="admin-pro-container"><div class="admin-tabs"><button class="admin-tab">Dashboard</button></div><div id="adminDashboardPanel"></div></div></div>',{runScripts:'dangerously',url:'https://example.test/#/admin'});
 const calls=[],errors=[];
 try{
   w.currentUser={role:'admin',permissions:[]};w.I18n={language:()=> 'en'};
   w.authH=()=>({Authorization:'Bearer fixture','Content-Type':'application/json'});
   w.artyFetch=async(path,opts)=>{calls.push({path,method:opts.method});return {status:404,ok:false,json:async()=>({})};};
   w.showToast=(message,type)=>errors.push({message,type});
   w.switchAdminTab=()=>{};
   w.loadAdminData=async()=>{};
   w.eval(fs.readFileSync(path.join(__dirname,'../public/crm-admin.js'),'utf8'));
   w.ARTYCRM.install();
   await wait();
   const button=w.document.querySelector('[data-crm-main]');
   assert.ok(button);
   let legacyCalls=0;
   w.switchAdminTab=()=>{legacyCalls++;};
   button.click();await wait();
   assert.deepEqual(calls,[{path:'/api/crm/admin-entry',method:'POST'}]);
   assert.equal(legacyCalls,0);
   assert.equal(errors.length,1);
   assert.equal(button.disabled,false);
   assert.equal(w.document.getElementById('adminCrmOverviewPanel').style.display,'none');
 }finally{w.close();}
});


test('owner can open redesigned business workspaces; orders staff only see public sales',async()=>{
 const {w}=await setup();
 const fetch=w.fetch;
 w.fetch=async(url,options)=>{
   if(url.startsWith('/api/crm/business/')){
     let value=[];
     if(url.includes('/bookings?'))value={records:[{id:'BKG-FIXTURE',eventTitle:'Synthetic workshop',name:'Fixture',email:'fixture@example.test',guests:2,method:'interac',paymentStatus:'paid',totalCents:4000,date:'2026-12-11T16:00:00Z'}],more:false};
     if(url.includes('/refunds?'))value={records:[{reference:'ORDER-FIXTURE',recordId:'ORDER-FIXTURE',kind:'order',name:'Fixture',amountCents:500,status:'succeeded',date:'2026-12-11T16:00:00Z'}],more:false};
     if(url.includes('/sales-analytics?'))value={filters:{range:'all',mode:'live'},totals:{grossCents:4000,refundedCents:500,pendingCents:0,netCents:3500,count:1,averageCents:3500},sources:[{id:'publicEvents',count:1,grossCents:4000,netCents:3500}],people:[{id:'unassigned',name:'Unassigned',count:1,grossCents:4000,refundedCents:500,netCents:3500}],availablePeople:[{id:'unassigned',name:'Unassigned'}],warnings:{},timeline:[],records:[{id:'BKG-FIXTURE',reference:'BKG-FIXTURE',customer:'Fixture',kind:'booking',source:'publicEvents',method:'interac',date:'2026-12-11',owner:'unassigned',ownerName:'Unassigned',grossCents:4000,refundedCents:500,netCents:3500,status:'partial'}],totalRecords:1,more:false};
     if(url.endsWith('/team'))value=[{id:'fixture',name:'Fixture employee',email:'fixture@example.test',active:true,emailVerifiedAt:'2026-12-11',permissions:['orders']}];
     return {ok:true,status:200,json:async()=>value};
   }
   return fetch(url,options);
 };
 try{
   for(const [key,expected] of [['publicBookings','BKG-FIXTURE'],['refunds','ORDER-FIXTURE'],['finance','Net receipts'],['team','Fixture employee']]){
     await w.ARTYCRM.section(key);assert.ok(w.document.querySelector('main').textContent.includes(expected),key+': '+w.document.querySelector('main').textContent);
     if(key==='finance'){assert.ok(w.document.querySelector('main').textContent.includes('BKG-FIXTURE'));assert.equal(w.document.querySelector('select[aria-label="Date range"]').value,'all');assert.equal(w.document.querySelector('select[aria-label="Records"]').value,'live');assert.ok(w.document.querySelector('main').textContent.includes('Sales by salesperson'));}
   }
 }finally{w.close();}
 const staff=await setup({role:'staff',permissions:['orders'],lang:'fr',mobile:true});
 try{
   assert.equal(staff.w.ARTYCRM.canOpen('publicBookings'),true);
   for(const key of ['refunds','finance','team','events'])assert.equal(staff.w.ARTYCRM.canOpen(key),false,key);
 }finally{staff.w.close();}
});
