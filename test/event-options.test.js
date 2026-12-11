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
