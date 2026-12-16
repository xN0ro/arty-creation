'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { migrate, names } = require('../kit-catalog-20261216');
const { resolveKit } = require('../product-options');
const products = require('../public/product-storefront');

const production = 'srv-d6mssecr85hc73db95f0';
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arty-kits-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const kits = names.map((name, i) => {
    const id = i + 1;
    const singleSize = id === 3 || id === 85;
    const duo = id === 64 || id === 65;
    const mini = (id >= 101 && id <= 107) || id === 113;
    const sizeOptions = [{id:'s',label:'Format:9X12 po',priceDelta:0}];
    if (!singleSize) sizeOptions.unshift({id:'l',label:'11 × 14 po',priceDelta:[68,71].includes(id) ? 0 : 5});
    const priceDelta = duo ? 14 : id === 71 ? 0 : id < 66 || [73,74,85].includes(id) || id > 107 ? 7 : 8;
    return {
      id, name, translations:{en:{name:'Artwork ' + id},es:{name:'Obra'}},
      price:duo ? 39.98 : singleSize ? 19.95 : [66,83].includes(id) ? 19.99 : 19.98,
      sizeOptions:mini ? [{id:'m',label:'5 × 7',priceDelta:0}] : sizeOptions,
      defaultSizeId:'s', addOns:mini ? [] : [{id:'e'+id,label:duo ? '2 Chevalets' : 'Chevalet',priceDelta}],
      stockQty:id === 1 ? 0 : id % 2 ? null : 1000, trackInventory:true, inStock:id !== 2, visible:id !== 4
    };
  });
  kits[2].optionTemplateId = 'linked';
  kits[2].optionOverrides = ['sizeOptions'];
  const productTemplates = [{id:'linked',addOns:[{id:'t',label:'Chevalet',priceDelta:7}],canvasTracingDefault:'untraced'}];
  return {dir,file:path.join(dir,'db.json'),db:{kits,productTemplates,orders:[{total:50}],events:[{capacity:6}],inventoryMovements:[{qty:1}]}};
}

test('one-time update preserves availability, IDs, templates, excluded prices, orders and verified recovery data', t => {
  const {dir,file,db} = fixture(t);
  const before = structuredClone(db);
  assert.deepEqual(migrate(db,file,production), {
    singles:103,base:4,large:2,easels:72,contents:29,descriptions:7,untracked:113
  });
  const backup = path.join(dir,fs.readdirSync(dir)[0]);
  assert.deepEqual(JSON.parse(fs.readFileSync(backup)),{kits:before.kits,productTemplates:before.productTemplates});
  assert.equal(fs.statSync(backup).mode & 0o077,0);
  for (const key of ['orders','inventoryMovements','events','productTemplates']) assert.deepEqual(db[key],before[key]);
  for (const kit of db.kits) {
    const original = before.kits[kit.id - 1];
    const resolved = resolveKit(db,kit);
    assert.equal(kit.stockQty,null);
    assert.equal(kit.trackInventory,false);
    assert.equal(kit.inStock,kit.id > 2);
    assert.equal(kit.visible,original.visible);
    assert.equal(kit.defaultSizeId,original.defaultSizeId);
    assert.deepEqual(resolved.addOns.map(a=>a.id),original.addOns.map(a=>a.id));
    assert.deepEqual(resolved.sizeOptions.map(a=>a.id),original.sizeOptions.map(a=>a.id));
    if (!kit.addOns.length || [64,65].includes(kit.id)) {
      for (const key of ['price','sizeOptions','addOns']) assert.deepEqual(kit[key],original[key]);
    } else for (const size of resolved.sizeOptions) {
      const large = size.id === 'l';
      assert.equal(products.unitPrice(resolved,size),large ? 24.98 : 19.98);
      assert.equal(products.unitPrice(resolved,size,resolved.addOns),large ? 32.98 : 27.98);
    }
    if (kit.includedItems) {
      assert.equal(products.inclusions(kit).length,kit.addOns.length ? 10 : 3);
      assert.doesNotMatch(JSON.stringify(kit.includedItems),/video|vidéo|easel|chevalet/i);
    }
    if (kit.description) {
      assert.ok(kit.translations.en.description);
      assert.equal(kit.translations.en.name,original.translations.en.name);
      assert.deepEqual(kit.translations.es,original.translations.es);
    }
  }
  assert.equal(resolveKit(db,db.kits[2]).canvasTracingDefault,'untraced');
  db.kits[0].price = 28;
  assert.equal(migrate(db,file,production),undefined);
  assert.equal(db.kits[0].price,28);
  assert.equal(fs.readdirSync(dir).length,1);
});

test('unrelated services, catalog drift and failed backups cannot partially update kits', t => {
  const {db,file,dir} = fixture(t);
  const before = structuredClone(db);
  assert.equal(migrate(db,file,'test'),undefined);
  assert.throws(()=>migrate(db,path.join(dir,'missing','db.json'),production),/ENOENT/);
  assert.deepEqual(db,before);
  db.kits[112].name = 'Different';
  assert.throws(()=>migrate(db,file,production),/identity/);
  db.kits[112].name = before.kits[112].name;
  db.kits[109].price = 25;
  assert.throws(()=>migrate(db,file,production),/base/);
  db.kits[109].price = before.kits[109].price;
  assert.deepEqual(db,before);
  assert.deepEqual(fs.readdirSync(dir),[]);
});

test('preserve intervening editorial changes and legacy contents', t => {
  const {db,file} = fixture(t);
  db.kits[68].includes = ['Pinceaux'];
  db.kits[70].translations.en.description = 'Edited';
  db.kits[100].includedItems = [{id:'custom',fr:'Toiles',en:'Canvases'}];
  migrate(db,file,production);
  assert.equal(products.inclusions(db.kits[68])[0].id,'brushes');
  assert.equal(db.kits[70].translations.en.description,'Edited');
  assert.equal(db.kits[100].includedItems[0].id,'custom');
});
