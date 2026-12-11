'use strict';
const {test,after,beforeEach} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'arty-event-options-'));
process.env.ARTY_DATA_DIR = temp;
process.env.RESEND_API_KEY = '';
const server = require('../server');
const listener = server.app.listen(0,'127.0.0.1');
const ready = new Promise(resolve => listener.once('listening',resolve));
const token = role => 'test-event-option-'+role;
beforeEach(() => server.writeDB({
  teamActivities:[{id:99,title:'Legacy activity'}],
  events:[{id:81,title:'Unrelated public event',status:'published'}],
  users:[{id:1,role:'admin',email:'owner@example.test'},{id:2,role:'user',email:'user@example.test'}],
  sessions:['admin','user'].map((role,index) => ({role,userId:index+1,tokenHash:crypto.createHash('sha256').update(token(role)).digest('hex'),expiresAt:new Date(Date.now()+60000).toISOString()}))
}));
after(async() => {await new Promise(resolve => listener.close(resolve));fs.rmSync(temp,{recursive:true,force:true});});
async function api(route,method='GET',body,role='admin',lang='fr') {
  await ready;
  const response = await fetch(`http://127.0.0.1:${listener.address().port}/api${route}`,{method,headers:{'Content-Type':'application/json','X-Arty-Language':lang,...(role ? {Authorization:'Bearer '+token(role)} : {})},...(body === undefined ? {} : {body:JSON.stringify(body)})});
  return {status:response.status,headers:response.headers,data:await response.json()};
}

const catalog=require('../event-offerings-catalog');
test('fixed bilingual offerings have approved rates, sizes and duration',async()=>{
 const fr=await api('/event-options','GET',undefined,null,'fr');
 assert.equal(fr.status,200);assert.equal(fr.data.length,5);
 assert.deepEqual(fr.data.map(o=>o.price),[30,150,30,30,39]);
 assert.deepEqual(fr.data.map(o=>o.priceUnit),['person','group','person','person','person']);
 assert.deepEqual(fr.data.map(o=>o.minimumParticipants),[6,null,6,6,6]);
 assert.ok(fr.data.every(o=>o.durationHours===2));
 assert.equal(fr.data[3].facilitatedPrice,35);
 assert.match(fr.data[0].includes[0],/9 × 12.*11 × 14.*12 × 16/);
 assert.match(fr.data[1].includes[0],/24 × 30.*24 × 36/);
 assert.ok(fr.data[1].includes.some(s=>s.includes('chevalet')));
 const en=await api('/event-options','GET',undefined,null,'en');
 assert.equal(en.headers.get('Content-Language'),'en');
 assert.equal(en.data[0].title,'Individual canvas painting');
 assert.equal(en.data[1].title,'Large collaborative canvas');
 assert.match(en.data[4].includes[0],/dried and artificial flowers/);
 assert.deepEqual(en.data.map(o=>o.price),[30,150,30,30,39]);
});
test('historic options are retained; retired admin endpoints remain authenticated and cannot mutate data',async()=>{
 const db=server.readDB();db.eventOptions=[{id:'historic',title:'Old offering',price:99,published:true}];server.writeDB(db);
 const before=server.readDB().eventOptions;
 assert.equal((await api('/event-options')).data.length,5);
 for(const [method,route,body] of [['GET','/admin/event-options'],['POST','/admin/event-options',{}],['PUT','/admin/event-options/historic',{price:1}],['DELETE','/admin/event-options/historic']]){
  for(const role of [null,'user'])assert.equal((await api(route,method,body,role)).status,role?403:401);
  assert.equal((await api(route,method,body,'admin')).status,410);
 }
 assert.deepEqual(server.readDB().eventOptions,before);
 assert.equal(server.readDB().teamActivities[0].id,99);assert.equal(server.readDB().events[0].id,81);
});
test('chosen activity reaches the quote request, without setting a price or modifying public events',async()=>{
 const body={name:'Fixture Guest',email:'guest@example.test',eventName:'Team building',guests:8,address:{line1:'Fixture venue',city:'Ottawa'},servicePath:'expert',expertBrief:'We would like to discuss a group activity.',offeringId:'floral-boxes',notes:'Spring colours',price:1};
 assert.equal((await api('/event-requests','POST',{...body,offeringId:'unknown'},null,'en')).status,400);
 const r=await api('/event-requests','POST',body,null,'en');assert.ok([200,201].includes(r.status),JSON.stringify(r.data));
 const db=server.readDB(),request=db.eventRequests.at(-1);
 assert.equal(request.offeringId,'floral-boxes');assert.equal(request.offeringTitle,'Floral box painting and decorating');assert.match(request.message,/Selected activity: Floral box painting and decorating/);assert.match(request.message,/Spring colours/);
 assert.equal(request.quoteAmount,0);assert.equal(request.quotePaymentStatus,'not_created');assert.equal(db.events[0].id,81);
});

test('bilingual cards render the five choices with valid quote actions and no editable admin menu',()=>{
 const nodes=Object.fromEntries(['eventOptionsGrid','eventOfferIntro','eventOfferFooter'].map(id=>[id,{innerHTML:''}])),calls=[];
 // Use the real browser I18n bundle in an isolated context. The server's
 // AsyncLocalStorage language provider intentionally ignores setLanguage().
 const localeContext=vm.createContext({});
 for(const name of ['i18n-en.js','i18n-core.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../public',name),'utf8'),localeContext);
 const I18n=localeContext.I18n;I18n.setLanguage('fr');
 const escape=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const context={I18n,Intl,document:{getElementById:id=>nodes[id]},safeText:escape,safeAttr:escape,prefillPrivateEventType:(title,o)=>calls.push([title,o.id]),fixture:catalog.list()};
 vm.createContext(context);vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/event-options.js'),'utf8'),context);
 const run=code=>vm.runInContext(code,context);
 run('eventOptions=fixture;renderEventOptions()');
 assert.equal((nodes.eventOptionsGrid.innerHTML.match(/data-offering=/g)||[]).length,5);
 assert.match(nodes.eventOptionsGrid.innerHTML,/Grande toile collaborative/);
 assert.match(nodes.eventOfferIntro.innerHTML,/30 participants et plus/);
 assert.match(nodes.eventOfferFooter.innerHTML,/Tarifs de base sans animateur/);
 run("selectEventOption('collaborative-canvas')");
 assert.deepEqual(calls[0],['Grande toile collaborative','collaborative-canvas']);
 run("I18n.setLanguage('en');renderEventOptions();selectEventOption('fabric-accessories')");
 assert.match(nodes.eventOptionsGrid.innerHTML,/With an on-site facilitator/);
 assert.deepEqual(calls[1],['Fabric and accessory painting','fabric-accessories']);
 assert.match(nodes.eventOfferIntro.innerHTML,/30 participants or more/);
 assert.match(nodes.eventOfferFooter.innerHTML,/Base rates without a facilitator/);
 run("eventOptionsError=true;renderEventOptions()");assert.match(nodes.eventOptionsGrid.innerHTML,/Try again/);
 const nav=require('../public/admin-shell');assert.equal(nav.groups.flatMap(g=>g.tabs).some(t=>t[0]==='eventOptions'),false);
});
test('quote prefill supports wood and other non-catalog activities without losing existing contact details',()=>{
 const app=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8'),a=app.indexOf('function prefillPrivateEventType('),b=app.indexOf('// ===== SCROLL =====',a),calls=[];
 const context={I18n:require('../public/i18n-core'),eventBuilderState:{step:3,expertBrief:'',notes:'Keep this note',servicePath:'inventory'},eventQuoteConfirmation:null,navigate:p=>calls.push(p)};
 vm.createContext(context);vm.runInContext(app.slice(a,b),context);
 vm.runInContext("prefillPrivateEventType('Peinture sur bois',{id:'wood-painting'})",context);
 assert.equal(context.eventBuilderState.offeringId,'wood-painting');assert.equal(context.eventBuilderState.step,1);assert.equal(context.eventBuilderState.servicePath,'expert');assert.equal(context.eventBuilderState.notes,'Keep this note');assert.match(context.eventBuilderState.expertBrief,/Peinture sur bois/);assert.deepEqual(calls,['#/event-builder']);
 assert.match(app,/offeringId:eventBuilderState.offeringId/);
});
