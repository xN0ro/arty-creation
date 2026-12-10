'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const p=require('../crm-projects');
const db={kits:[{id:1,name:'Kit',price:20,productFacts:{type:'trace'},sizeOptions:[{id:'small',label:'9x12',priceDelta:0},{id:'large',label:'11x14',priceDelta:5}],addOns:[{id:'easel',label:'Chevalet',priceDelta:8}]}]};
const request={eventType:'Workshop',guests:20,address:{province:'QC',country:'Canada'},inventoryItems:[{kitId:1,name:'Kit',quantity:20}],updatedAt:'fixture'};
test('catalog draft imports selections and calculates prices using the storefront resolver',()=>{
 const initial=p.draft(db,request);
 assert.equal(initial.lines[0].kitId,1);
 assert.equal(initial.lines[0].quantity,20);
 const draft=p.normalize(db,request,{...initial,expectedUpdatedAt:'fixture',lines:[{kind:'catalog',kitId:1,quantity:25,configuration:{sizeId:'large',addOnIds:['easel'],canvasTracing:'pretraced'},unitCents:1}]});
 assert.equal(draft.lines[0].unitCents,3300);
 assert.throws(()=>p.normalize(db,request,{...initial,expectedUpdatedAt:'fixture',lines:[{kind:'catalog',kitId:1,quantity:2,configuration:{sizeId:'large',canvasTracing:'untraced'}}]}));
});
test('custom drafts preserve original request and protect issued revisions and paid events',()=>{
 const row=structuredClone(request);
 row.crmProjectDraft=p.normalize(db,row,{...p.draft(db,row),expectedUpdatedAt:'fixture',lines:[{kind:'custom',name:'Custom canvas',quantity:25,unitCents:null,spec:'11x14'}]});
 const input={projectVersion:1,expectedUpdatedAt:'fixture'};
 assert.throws(()=>p.quoteInput(row,input),/price/);
 row.crmProjectDraft.lines[0].unitCents=2999;
 assert.equal(p.quoteInput(row,input).quoteLines[0].quantity,25);
 assert.throws(()=>p.quoteInput(row,{...input,projectVersion:0}));
 row.quoteProject={lines:structuredClone(row.crmProjectDraft.lines)};
 row.crmProjectDraft.lines[0].quantity=30;
 assert.equal(p.issuedItems(row,'en')[0].quantity,25);
 assert.equal(row.inventoryItems[0].quantity,20);
 row.quotePaidAt='2026-12-10';
 assert.throws(()=>p.quoteInput(row,input));
});

test('request details can change before a quote, without changing identity or issued agreements',()=>{
 const row={...request,name:'Customer',phone:'555-0100',email:'original@example.test'};
 const input={expectedUpdatedAt:'fixture',name:'Updated contact',phone:'555-0101',eventType:'Corporate workshop',preferredDate:'2027-01-15',eventTime:'10:00',guests:30,email:'other@example.test'};
 assert.deepEqual(p.requestDetails(row,input),{name:'Updated contact',phone:'555-0101',eventType:'Corporate workshop',preferredDate:'2027-01-15',eventTime:'10:00',guests:30});
 assert.equal(row.name,'Customer');
 assert.equal(row.email,'original@example.test');
 assert.throws(()=>p.requestDetails(row,{...input,expectedUpdatedAt:'old'}),e=>e.status===409);
 assert.throws(()=>p.requestDetails(row,{...input,guests:0}),e=>e.status===400);
 assert.throws(()=>p.requestDetails(row,{...input,eventTime:'99:99'}),e=>e.status===400);
 assert.throws(()=>p.requestDetails({...row,quoteRevision:1},input),e=>e.status===409);
 assert.throws(()=>p.requestDetails({...row,quotePaymentStatus:'paid'},input),e=>e.status===409);
});
