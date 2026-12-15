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

test('manual prospect can be created without a request and retain the canonical ID',()=>{
 const actor={userId:4,email:'rep@example.test'};
 const lead=p.create({}, {name:'Future customer',email:'future@example.test',title:'',prospect:true},actor,'en',()=>new Date(1000));
 assert.equal(lead.crmProspectOnly,true);
 assert.equal(lead.eventType,'');
 assert.equal(p.leadStage({},lead),'prospect');
 const request={...lead,eventType:'Painting kits',crmProspectOnly:false};
 assert.equal(request.id,lead.id);assert.equal(p.leadStage({},request),'new');
});
test('customer pipeline includes old leads and website requests but excludes business pipelines',()=>{
 const db={eventRequests:[{id:1,name:'Website',eventType:'Workshop'},{id:2,name:'Linked',eventType:'Kits',quoteRevision:1,quoteStage:'sent'},{id:3,name:'Future',crmProspectOnly:true},{id:4,name:'Restricted'}],
 crmLeads:[{id:'manual',name:'Old lead',title:'Old lead'},{id:'converted',convertedEventRequestId:1}]};
 const records=[{id:'lead',kind:'lead',name:'Cold lead',details:{}},{id:'opportunity',kind:'opportunity',pipeline:'product',pipelineStage:'payment',name:'Wholesale',details:{}},{id:'linked',eventId:'2',kind:'opportunity',details:{}}];
 const result=p.unified(db,records,{canRead:row=>row.id!==4});
 assert.equal(result.records.length,5);
 assert.equal(result.stageTotals.prospect.count,3);
 assert.equal(result.stageTotals.quoted.count,1);
 assert.equal(result.stageTotals.payment,undefined);
 assert.equal(result.records.some(row=>row.id==='opportunity'),false);
 assert.equal(result.records.filter(row=>row.eventId==='2').length,1);
 assert.equal(p.unified(db,records,{canRead:()=>true,term:'linked'}).records.length,1);
});

test('separate lead categories preserve the quote-engine bridge and legacy customer requests',()=>{
 const db={eventRequests:[{id:1,name:'Website',eventType:'Corporate workshop'}],crmLeads:[{id:2,name:'Manual lead'}]};
 const records=[
  {id:'wholesale',kind:'opportunity',pipeline:'product',name:'Retail reseller',details:{}},
  {id:'partner',kind:'opportunity',pipeline:'partnership',name:'Cafe',details:{}},
  {id:'old-customer',kind:'opportunity',pipeline:'product',category:'event',name:'Customer quote',details:{}},
  {id:'marked-customer',kind:'opportunity',pipeline:'product',name:'Customer lead',details:{crmLeadCategory:'event'}},
  {id:'website-link',kind:'opportunity',pipeline:'product',eventId:'1',name:'Workshop',details:{}},
  {id:'manual-link',kind:'opportunity',pipeline:'product',manualId:'2',name:'Manual quote',details:{}},
  {id:'new-wholesale',kind:'opportunity',pipeline:'product',name:'Wholesale',details:{crmLeadCategory:'product'}},
 ];
 assert.equal(p.leadCategory(records[0]),'product');assert.equal(p.leadCategory(records[1]),'partnership');
 assert.equal(p.leadCategory(records[2]),'event');assert.equal(p.leadCategory(records[4]),'event');
 const result=p.unified(db,records,{canRead:()=>true});
 assert.deepEqual(result.records.map(row=>row.id).sort(),['manual-link','marked-customer','old-customer','website-link']);
 assert.equal(Object.values(result.stageTotals).reduce((n,x)=>n+x.count,0),4);
});


test('phone-only prospect is captured without inventing quantity',()=>{
 const actor={userId:4,email:'rep@example.test'};
 const lead=p.create({}, {name:'Company',email:'',phone:'8195550100',title:'',prospect:true},actor,'en');
 assert.equal(lead.guests,null);assert.equal(lead.email,'');assert.equal(lead.contactPreference,'phone');
 assert.throws(()=>p.create({}, {name:'Company',email:'',title:'',prospect:true},actor,'en'));
});
test('pipeline filters recorded outreach and followups before pagination and retains archived prospect',()=>{
 const db={eventRequests:[{id:1,name:'A',crmProspectOnly:true,crmManualRequest:true},{id:2,name:'B',crmProspectOnly:true,crmManualRequest:true},{id:3,name:'Archived',crmManualRequest:true,crmProspectOnly:true}],crmHiddenLeads:[{key:'event:3'}]};
 const records=[{id:'a',eventId:'1',details:{},prospecting:{lastContact:'2026-12-01T00:00:00Z',followUp:'2026-12-10'}},{id:'b',eventId:'2',details:{},prospecting:{lastContact:'2026-12-01T00:00:00Z',lastReply:'2026-12-02T00:00:00Z'}}];
 const opts={canRead:()=>true,today:'2026-12-14'};
 assert.equal(p.unified(db,records,{...opts,activityFilter:'waiting'}).records[0].id,'a');
 assert.equal(p.unified(db,records,{...opts,activityFilter:'overdue'}).records[0].id,'a');
 assert.equal(p.unified(db,records,{...opts,activityFilter:'replied'}).records[0].id,'b');
 assert.equal(p.unified(db,records,opts).stats.contacted,2);
 assert.equal(p.unified(db,records,{...opts,visibility:'archived'}).records[0].eventId,'3');
});


test('prospecting status filters preserve original seven Kanban stages and saved views',()=>{
 const db={eventRequests:[{id:11,name:'Contacted company',crmProspectOnly:true,crmProspectStage:'contacted',crmProspectContactedAt:'2026-12-14T00:00:00Z'},{id:12,name:'Interested company',crmProspectOnly:true,crmProspectStage:'interested'},{id:13,name:'Website request',eventType:'Workshop'}]};
 const opts={canRead:()=>true};
 const all=p.unified(db,[],opts);
 assert.deepEqual(all.stages.map(s=>s.id),['prospect','new','discussion','quoted','payment','won','lost']);
 assert.equal(all.stageTotals.prospect.count,2);
 assert.equal(all.stageTotals.new.count,1);
 assert.equal(p.unified(db,[],{...opts,activityFilter:'contacted'}).records[0].eventId,'11');
 assert.equal(p.unified(db,[],{...opts,activityFilter:'interested'}).records[0].eventId,'12');
 assert.equal(p.unified(db,[],{...opts,stageFilter:'contacted'}).records[0].eventId,'11');
 assert.equal(p.unified(db,[],{...opts,stageFilter:'interested'}).records[0].eventId,'12');
});
