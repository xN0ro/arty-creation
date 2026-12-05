'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const {randomUUID} = require('node:crypto');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const options = require('../product-options');
const products = require('../public/product-storefront');
const { harness } = require('./helpers/phase-one');
const h = harness();

const kit = {
  ...h.kit(18), categoryId:8, images:['/swan.webp'], name:'Cygne',
  translations:{en:{name:'Swan'}},
  sizeOptions:[{id:'small',label:'9 × 12 po',priceDelta:0},{id:'large',label:'11x14 po',priceDelta:5}],
  addOns:[{id:'stand',label:'Chevalet en option',translations:{en:{label:'Optional easel'}},priceDelta:7}]
};
const unrelated = {...h.kit(22), name:'Cadre',categoryId:10,sizeOptions:kit.sizeOptions};
const categories = [{id:8,name:'Saisonniers',slug:'saisonniers'},{id:10,name:'Cadres',slug:'cadres'}];
const admin = (route,body,method) => h.api(route,{body,method,token:h.ownerToken,headers:{'X-Arty-Language':'en'}});
const cartItem = (sizeId,canvasTracing,addOnIds = [], kitId = 18) =>
  ({id:'kit-'+kitId+'-'+sizeId+'-'+(canvasTracing || 'legacy'),qty:1,customData:{kitId,sizeId,canvasTracing,addOnIds}});

test('size rules validate authoritative checkout without changing prices or easel selection',async () => {
  h.seed({kits:[kit,unrelated],categories});
  const fr = (await h.api('/kits/18')).data;
  const en = (await h.api('/kits/18',{headers:{'X-Arty-Language':'en'}})).data;
  assert.equal(fr.canvasOptionsEnabled,true);
  assert.match(products.canvasControls(fr,fr.sizeOptions[0],'fr'),/Toile sans dessin prétracé/);
  assert.match(products.canvasControls(en,en.sizeOptions[0],'en'),/Untraced canvas/);
  assert.match(products.canvasControls(en,en.sizeOptions[1],'en'),/Pre-traced canvas included/);
  assert.doesNotMatch(products.canvasControls(en,en.sizeOptions[1],'en'),/Untraced/);
  assert.equal((await h.api('/kits/22')).data.canvasOptionsEnabled,false);

  for (const item of [cartItem('large','untraced'),cartItem('small','unknown'),cartItem('small','pretraced',[],22)]) {
    assert.equal((await h.api('/checkout-quote',{body:{items:[item],address:h.address}})).status,400);
    assert.equal((await h.checkout([item])).status,400);
  }
  const items = [cartItem('small','untraced',['stand']),cartItem('large','pretraced'),cartItem('small',undefined)];
  const placed = await h.checkout(items,{locale:'en'});
  assert.equal(placed.status,200,JSON.stringify(placed.data));
  const stored = h.server.readDB().orders[0];
  assert.deepEqual(stored.items.map(item=>item.price),[57,55,50]);
  assert.deepEqual(stored.items.map(item=>item.customData.canvasTracing),['untraced','pretraced','pretraced']);
  assert.deepEqual(stored.items[0].customData.addOnIds,['stand']);
  assert.match(h.server.buildOrderConfirmationEmailHTML({...stored,locale:'en'}),/Untraced canvas.*Optional easel/);
  assert.match(h.server.buildOrderConfirmationEmailHTML({...stored,locale:'fr'}),/Toile sans dessin prétracé.*Chevalet en option/);
});

test('bulk editing requires product permissions, an exact current preview, and applies one atomic update',async () => {
  const staffToken = 'test-staff-inventory-token';
  h.seed({kits:[kit,unrelated],categories,orders:[{id:'legacy-order',items:[{id:18,name:'Legacy',price:40}]}]});
  const db = h.server.readDB();
  db.users.push({id:101,email:'inventory@example.test',role:'user',emailVerifiedAt:'2026-01-01'});
  db.adminAccessGrants.push({email:'inventory@example.test',permissions:['inventory'],active:true});
  db.sessions.push({userId:101,email:'inventory@example.test',tokenHash:h.hash(staffToken)});
  h.server.writeDB(db);
  const previewPath = '/admin/kits/bulk/preview';
  const applyPath = '/admin/kits/bulk/apply';
  const body = {ids:[18,22],patch:{price:42,canvasTracingDefault:'untraced'}};
  assert.equal((await h.api(previewPath,{body})).status,401);
  assert.equal((await h.api(previewPath,{body,token:staffToken})).status,403);
  assert.equal((await admin(applyPath,body)).status,409);
  assert.equal((await admin(previewPath,{...body,ids:[18,999]})).status,400);
  assert.equal((await admin(previewPath,{...body,patch:{price:1,image:'/blank'}})).status,400);

  const first = await admin(previewPath,body);
  assert.equal(first.status,200,JSON.stringify(first.data));
  assert.deepEqual(first.data.products.map(product=>product.changes.map(c=>c.field)),[['price','canvasTracingDefault'],['price']]);
  assert.equal(h.server.readDB().kits[0].price,50);
  assert.equal((await admin('/admin/kits/18',{name:'Cygne blanc'},'PUT')).status,200);
  assert.equal((await admin(applyPath,{...body,token:first.data.token})).status,409);

  const current = await admin(previewPath,body);
  assert.equal((await admin(applyPath,{...body,token:current.data.token})).data.updated,2);
  assert.equal((await admin(applyPath,{...body,token:current.data.token})).status,409);
  const result = h.server.readDB();
  assert.equal(result.kits[0].name,'Cygne blanc');
  assert.deepEqual(result.kits[0].images,kit.images);
  assert.deepEqual(result.kits[0].sizeOptions,kit.sizeOptions);
  assert.deepEqual(result.kits[0].addOns,kit.addOns);
  assert.equal(result.kits[1].canvasTracingDefault,undefined);
  assert.deepEqual(result.orders[0].items,[{id:18,name:'Legacy',price:40}]);
});

test('shared template defaults update centrally and preserve product overrides and existing option IDs',async () => {
  h.seed({kits:[kit],categories});
  const sizeOptions = [{id:'template-large',label:'11 × 14',priceDelta:5},{id:'template-small',label:'9 × 12',priceDelta:0}];
  const offered = [{id:'template-stand',label:'Chevalet en option',priceDelta:6}];
  const template = await admin('/admin/product-templates',{name:'Kits adulte et enfant',sizeOptions,addOns:offered});
  assert.equal(template.status,200,JSON.stringify(template.data));
  const id = template.data.template.id;
  const linked = await admin('/admin/kits/18',{optionTemplateId:id,optionOverrides:['addOns']},'PUT');
  assert.equal(linked.status,200,JSON.stringify(linked.data));
  assert.equal(linked.data.kit.optionTemplateName,'Kits adulte et enfant');
  const update = await admin('/admin/product-templates/'+id,{
    canvasTracingDefault:'untraced',sizeOptions:[{...sizeOptions[1],priceDelta:3}],addOns:[{...offered[0],priceDelta:9}]
  },'PUT');
  assert.equal(update.status,200,JSON.stringify(update.data));
  const publicKit = (await h.api('/kits/18')).data;
  assert.equal(publicKit.optionTemplateId,undefined);
  assert.equal(publicKit.canvasTracingDefault,'untraced');
  assert.deepEqual(publicKit.sizeOptions.map(row=>[row.id,row.priceDelta]),[['small',3]]);
  assert.equal(publicKit.addOns[0].priceDelta,7);

  const bulkBody = {ids:[18],patch:{easel:{available:false,price:8},visible:false}};
  const preview = await admin('/admin/kits/bulk/preview',bulkBody);
  assert.equal((await admin('/admin/kits/bulk/apply',{...bulkBody,token:preview.data.token})).data.updated,1);
  assert.equal((await h.api('/kits/18')).status,404);
  assert.equal((await admin('/admin/product-templates/'+id,undefined,'DELETE')).status,200);
  const saved = h.server.readDB().kits[0];
  assert.equal(saved.optionTemplateId,undefined);
  assert.equal(saved.sizeOptions[0].id,'small');
  assert.equal(saved.addOns[0].id,'stand');
  assert.equal(saved.addOns[0].active,false);
  assert.equal(saved.addOns[0].priceDelta,8);
});

test('duplicate publishes a separately named and pictured kit and preserves source options, translations and legacy content',async () => {
  const source = {...kit, visible:false, active:false, homeFavorite:true, videoUrl:'private-original-video',
    categoryIds:[8,10], defaultSizeId:'large', canvasTracingDefault:'untraced', includes:['Toile','Élément original'],
    translations:{en:{name:'Swan',description:'Original description',includes:['Canvas','Original material'],imageAlt:'Old photo'}},
    stockQty:4, imageAlt:'Ancienne photo', productFacts:{difficulty:'beginner'}, description:'Texte original'};
  h.seed({kits:[source],categories,orders:[{id:'existing-order',items:[{id:18}]}]});
  const before = h.server.readDB();
  const route = '/admin/kits/18/duplicate';
  const upload = await admin('/admin/product-images',{fileName:'new.webp',
    dataUrl:'data:image/webp;base64,'+fs.readFileSync(path.join(__dirname,'../public/about-media/tracing-480.webp')).toString('base64')});
  assert.equal(upload.status,200);
  const body = {requestId:randomUUID(),name:'Aube',englishName:'Dawn',image:upload.data.url};
  assert.equal((await h.api(route,{body})).status,401);
  const staff = h.server.readDB();
  staff.users.push({id:101,email:'inventory@example.test',role:'user',emailVerifiedAt:'2026-01-01'});
  staff.adminAccessGrants.push({email:'inventory@example.test',permissions:['inventory'],active:true});
  staff.sessions.push({userId:101,email:'inventory@example.test',tokenHash:h.hash('inventory')});
  h.server.writeDB(staff);
  assert.equal((await h.api(route,{body,token:'inventory'})).status,403);
  assert.equal((await admin(route,{...body,name:' '})).status,400);
  assert.equal((await admin(route,{...body,image:'/uploads/missing.webp'})).status,400);
  assert.equal((await admin('/admin/kits/99/duplicate',body)).status,404);
  const replies = await Promise.all([admin(route,body),admin(route,body)]);
  assert.deepEqual(replies.map(reply=>reply.status).sort(),[200,201]);
  assert.equal(replies[0].data.id,replies[1].data.id);
  assert.equal((await admin(route,{...body,name:'Autre nom'})).status,409);
  const after = h.server.readDB();
  assert.deepEqual(after.orders,before.orders);
  assert.equal(after.kits.length,2);
  assert.deepEqual(after.kits[0],before.kits[0]);
  const copy = after.kits[1];
  assert.equal(copy.name,'Aube');
  assert.equal(copy.translations.en.name,'Dawn');
  assert.deepEqual(copy.images,[upload.data.url]);
  for (const key of ['stockQty','includes','price','description','defaultSizeId','canvasTracingDefault','categoryIds','productFacts','sizeOptions','addOns']) {
    assert.deepEqual(copy[key],source[key],key);
  }
  assert.deepEqual(copy.translations.en.includes,source.translations.en.includes);
  assert.equal(copy.translations.en.description,'Original description');
  assert.equal(copy.videoUrl,undefined);
  assert.equal(copy.homeFavorite,undefined);
  assert.equal(copy.translations.en.imageAlt,undefined);
  const live = await h.api('/kits/'+copy.id,{headers:{'X-Arty-Language':'en'}});
  assert.equal(live.status,200);
  assert.equal(live.data.name,'Dawn');
  assert.equal(live.data.copyRequestKey,undefined);
  const template = (await admin('/admin/product-templates',{name:'Shared',sizeOptions:kit.sizeOptions})).data.template;
  await admin('/admin/kits/18',{optionTemplateId:template.id,optionOverrides:['addOns']},'PUT');
  const second = await admin(route,{...body,name:'Rivage',englishName:'',requestId:randomUUID()});
  const secondCopy = h.server.readDB().kits.find(row=>row.id===second.data.id);
  assert.equal(secondCopy.translations.en.name,'Rivage');
  assert.equal(secondCopy.optionTemplateId,template.id);
  assert.deepEqual(secondCopy.optionOverrides,['addOns']);
});

test('startup backs up the exact legacy JSON bytes before its additive migration and keeps orders',() => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(),'arty-product-migration-'));
  try {
    const file = path.join(folder,'db.json');
    const orders = [{id:'untouched',items:[{id:'18',name:'Cygne',price:49,qty:1}]}];
    const original = JSON.stringify({kits:[kit],orders,categories,productTemplates:[]});
    fs.writeFileSync(file,original);
    const start = () => spawnSync(process.execPath,['-e',"require('./core-server')"],{
      encoding:'utf8',cwd:path.join(__dirname,'..'), env:{...process.env,ARTY_DB_PATH:file}
    });
    const first = start();
    assert.equal(first.status,0,first.stderr);
    const names = () => fs.readdirSync(folder).filter(name=>name.includes('before-product-options-v1'));
    assert.equal(names().length,1);
    assert.equal(fs.readFileSync(path.join(folder,names()[0]),'utf8'),original);
    const migrated = JSON.parse(fs.readFileSync(file,'utf8'));
    assert.equal(migrated.productOptionsVersion,options.VERSION);
    assert.deepEqual(migrated.kits,[kit]);
    assert.deepEqual(migrated.orders,orders);
    const second = start();
    assert.equal(second.status,0,second.stderr);
    assert.equal(names().length,1);
  } finally {
    fs.rmSync(folder,{force:true,recursive:true});
  }
});
