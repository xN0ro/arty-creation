'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createDatabase}=require('../database-write');
const {createQuoteDelivery}=require('../event-quote-delivery');

function fixture(t,initial){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arty-perf-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'db.json'),backup=file+'.bak';
 fs.writeFileSync(file,JSON.stringify(initial));
 return {file,backup,store:createDatabase({file,backup,normalize:db=>db,onWrite:()=>{}})};
}
test('large JSON snapshots share immutable strings but cannot leak mutations or bypass disk revision checks',t=>{
 const {file,backup,store}=fixture(t,{eventRequests:[{id:1,customKit:{sourceImage:'A'.repeat(8*1024*1024)},guestCount:12}],users:[{name:'Fixture'}]});
 const read=t.mock.method(fs,'readFileSync',fs.readFileSync);
 const a=store.read(), b=store.read();
 assert.equal(read.mock.callCount(),1);
 a.eventRequests[0].guestCount=18;
 a.eventRequests[0].customKit.sourceImage='replacement';
 assert.equal(b.eventRequests[0].guestCount,12);
 assert.equal(b.eventRequests[0].customKit.sourceImage.length,8*1024*1024);
 assert.equal(store.read().eventRequests[0].guestCount,12);
 assert.equal(read.mock.callCount(),1);
 b.users[0].name='Saved';
 store.write(b);
 assert.equal(store.read().users[0].name,'Saved');
 assert.throws(()=>store.write(a),e=>e.code==='DB_CONFLICT');
 const original=JSON.parse(fs.readFileSync(backup,'utf8'));
 assert.equal(original.users[0].name,'Fixture');
 const next=file+'.external';
 fs.writeFileSync(next,JSON.stringify({users:[{name:'External'}],eventRequests:[]}));
 fs.renameSync(next,file);
 assert.equal(store.read().users[0].name,'External');
});
function event(id,status='queued'){
 return {id,quoteRevision:2,paymentTokenHash:'fixture-'+id,quoteStage:'sent',status:'paiement prêt',
  paymentLinkUrl:'https://fixture.example.test/quote/'+id,paymentLinkExpiresAt:new Date(Date.now()+86400000).toISOString(),
  quoteEmailDelivery:{status,revision:2,actor:'staff@example.test'},customKit:{sourceImage:'A'.repeat(1024*1024),productLabel:'Canvas'},
  quoteHistory:[{privateHistory:'not part of email'}]};
}
test('durable quote worker permits other database requests during slow provider delivery and processes each job once',async t=>{
 const {store}=fixture(t,{eventRequests:[event(1),event(2)]});
 const locks=new Set(), calls=[];
 let releaseProvider,entered;
 const gate=new Promise(resolve=>releaseProvider=resolve),started=new Promise(resolve=>entered=resolve);
 const worker=createQuoteDelivery({read:store.read,mutate:store.mutate,
  claim:id=>{if(locks.has(id))return null;locks.add(id);return()=>locks.delete(id);},
  send:async request=>{calls.push(request.id);assert.equal(request.customKit.sourceImage,undefined);assert.equal(request.quoteHistory,undefined);
    if(request.id===1){entered();await gate;}return {status:'sent',id:'fixture'};},
  onSent:(_db,row)=>{row.workflowSynced=true;}});
 const inFlight=worker.drain();
 await started;
 assert.equal(store.read().eventRequests[0].quoteEmailDelivery.status,'sending');
 assert.equal(await worker.drain(),false);
 // A customer can accept the offer during email delivery; don't reset their stage.
 store.mutate(db=>{db.eventRequests[0].quoteStage='accepted';});
 releaseProvider();
 assert.equal(await inFlight,true);
 assert.equal(store.read().eventRequests[0].quoteStage,'accepted');
 assert.equal(store.read().eventRequests[0].quoteEmailDelivery.status,'sent');
 assert.equal(store.read().eventRequests[0].workflowSynced,undefined);
 assert.equal(await worker.drain(),true);
 assert.equal(await worker.drain(),false);
 assert.deepEqual(calls,[1,2]);
 assert.equal(store.read().eventRequests[1].workflowSynced,true);
 assert.equal(locks.size,0);
});
test('restart recovery never repeats uncertain sends and expired offers are not delivered',async t=>{
 const stale=event(3);stale.paymentLinkExpiresAt='2000-01-01T00:00:00Z';
 const {store}=fixture(t,{eventRequests:[event(1,'sending'),event(2),stale]});
 let calls=0;
 const worker=createQuoteDelivery({read:store.read,mutate:store.mutate,claim:()=>()=>{},
  send:async()=>{calls++;return {status:'failed',deliveryUncertain:true};},onSent:()=>assert.fail('Uncertain delivery cannot mark a quote sent')});
 worker.recover();
 assert.equal(store.read().eventRequests[0].quoteEmailDelivery.status,'requires_review');
 assert.equal(await worker.drain(),true);
 assert.equal(await worker.drain(),false);
 assert.equal(await worker.drain(),false);
 assert.equal(calls,1);
 assert.deepEqual(store.read().eventRequests.map(row=>row.quoteEmailDelivery.status),['requires_review','requires_review','requires_review']);
});
