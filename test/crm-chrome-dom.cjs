'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require(process.env.ARTY_JSDOM_PATH||'./mobile-commerce/node_modules/jsdom');
const source=name=>fs.readFileSync(path.join(__dirname,'../crm-ui',name+'.js'),'utf8');
const wait=()=>new Promise(resolve=>setTimeout(resolve,30));
async function setup({mobile=false,lang='en',role='admin',permissions=[]}={}){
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
  w.eval(source('routes')+'\n'+source('shell')+'\n'+source('desk')+'\nwindow.ARTYDesk.home=async host=>{host.textContent="Home content";};');
  await wait();return {w,calls,created};
}
test('navigation chrome keeps toolbar separate, pin persists, and workspace identity follows routing',async()=>{
  const {w}=await setup();
  try{
    const q=s=>w.document.querySelector(s);
    assert.equal(q('.topbar').parentElement,q('.desk-layout'));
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
    q('#toolbar-create-menu button[aria-label=Lead]').click();
    assert.equal(created[0].kind,'lead');
    assert.equal(q('#toolbar-create-menu').hidden,true);
    q('.toolbar-account').click();
    assert.equal(q('#toolbar-account-menu').hidden,false);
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
