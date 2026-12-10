'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const p=require('../crm-request-board');
test('request stages reflect real request and quote payment state',()=>{
 for(const [row,stage] of [[{},'new'],[{status:'contactée'},'working'],[{crmProjectDraft:{version:1}},'working'],
  [{quoteRevision:1,quoteStage:'sent',quotePaymentStatus:'ready'},'quote'],[{quoteStage:'accepted'},'payment'],
  [{quotePaymentStatus:'paid'},'paid'],[{quoteRefundStatus:'refunded',quotePaymentStatus:'paid'},'closed'],[{status:'fermée'},'closed']]){
   assert.equal(p.stage(row),stage);
 }
});
test('canonical board includes unlinked and manual requests, excludes hidden and inaccessible records',()=>{
 const db={eventRequests:[{id:1,name:'First',status:'nouvelle'},{id:2,name:'Private'},{id:3,name:'Hidden'},{id:4,name:'Closed',status:'fermée'},{id:5,name:'Staff',crmManualRequest:true}],crmHiddenLeads:[{key:'event:3'}]};
 const board=p.board(db,row=>row.id!==2);
 assert.deepEqual(new Set(board.records.map(row=>row.id)),new Set(['1','5']));
 assert.equal(board.totals.new,2);
 assert.equal(p.board(db,row=>row.id!==2,{closed:'1'}).totals.closed,1);
 assert.equal(p.board(db,()=>true,{q:'staff'}).records[0].manual,true);
});
test('staff request is canonical, assigned and does not issue a quote or contact customer',()=>{
 const db={eventRequests:[{id:1000}]},actor={userId:4,email:'staff@example.test'};
 const input={name:'Customer',email:'CUSTOMER@example.test',title:'Painting kits',company:'Example Co',guests:30,message:'30 kits'};
 const row=p.create(db,input,actor,'en',()=>new Date(1000));
 assert.equal(row.id,1001);assert.equal(row.crm.ownerUserId,'4');assert.equal(row.email,'customer@example.test');
 assert.equal(row.quoteDetails.company,'Example Co');assert.equal(row.quotePaymentStatus,'not_created');
 assert.equal(row.userId,null);assert.equal(row.status,'nouvelle');assert.equal(db.eventRequests.length,1);
 assert.throws(()=>p.create(db,{...input,email:'invalid'},actor,'en'));
 assert.throws(()=>p.create(db,{...input,guests:0},actor,'en'));
});

test('single advanced event board combines website and linked records without duplicate cards',()=>{
 const config=[{id:'new',outcome:'open'},{id:'contacted',outcome:'open'},{id:'qualified',outcome:'open'},{id:'quoted',outcome:'open'},{id:'payment',outcome:'open'},{id:'booked',outcome:'won'},{id:'lost',outcome:'lost'}];
 const db={eventRequests:[{id:1,eventType:'Website request',name:'Sam',status:'nouvelle'},{id:2,eventType:'Linked request',name:'Jules',quoteRevision:1,quoteStage:'sent'},{id:3,eventType:'Restricted'},{id:4,eventType:'Hidden'}],crmHiddenLeads:[{key:'event:4'}]};
 const result=p.combine(db,[{id:'opportunity-id',eventId:'2',pipelineStage:'contacted',details:{},ownerId:'u1'}],config,{canRead:row=>row.id!==3});
 assert.equal(result.records.length,2);
 assert.equal(result.records.find(x=>x.eventId==='1').requestOnly,true);
 assert.equal(result.records.find(x=>x.eventId==='2').id,'opportunity-id');
 assert.equal(result.records.find(x=>x.eventId==='2').pipelineStage,'quoted');
 assert.equal(result.stageTotals.new.count,1);
 assert.equal(result.stageTotals.quoted.count,1);
 assert.equal(p.combine(db,[],config,{canRead:()=>true,term:'jules'}).records.length,1);
});
