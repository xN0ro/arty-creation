'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const products = require('../public/product-storefront');
const {I18n,withLocale} = require('../localization');
const {harness} = require('./helpers/phase-one');
const h = harness();

const legacy = {
  ...h.kit(42,12,19.98),
  name:'Ruelle ensoleillée',
  includes:['Toile, peinture acrylique, pinceaux, palette et bâtonnet, papier carbone, croquis, guide d’instructions, tutoriel vidéo.'],
  translations:{en:{
    name:'Sunlit Alley',
    includes:['Painting canvas','Acrylic paint','Brushes suited to the project','Mixing palette and mixing stick',
      'Carbon paper for tracing','Black-and-white sketch','Step-by-step instruction guide','Video tutorial','Optional easel']
  }},
  sizeOptions:[{id:'large',label:'11 × 14 po',priceDelta:5},{id:'base',label:'9 × 12 po',priceDelta:0}],
  addOns:[{id:'easel',label:'Chevalet en option',priceDelta:7,translations:{en:{label:'Optional easel'}}}]
};
const update = body => h.api('/admin/kits/42',{method:'PUT',token:h.ownerToken,body});
const view = (kit,language,more = {}) => withLocale(language,()=>products.productView(kit,{
  language,field:(record,key)=>I18n.field(record,key,language),t:(key,args)=>I18n.t(key,args,language),
  currency:value=>Number(value).toFixed(2)+' CAD',link:value=>value,...more
}));

test('the catalog and gallery offer appropriately sized uploads while retaining the source artwork', () => {
  const image = '/uploads/painting.png';
  const kit = { ...legacy, images: [image] };
  const card = products.card(kit, {field:(record,key)=>record[key], href:'/products/painting-42', t:text=>text,
    currency:amount=>amount, priority:true, lead:true});
  assert.match(card, /src="\/uploads\/painting\.png" srcset="\/uploads\/painting\.png\?art=240 240w,/);
  assert.match(card, /loading="eager" fetchpriority="high"/);
  assert.match(view(kit,'en'), /\/uploads\/painting\.png\?art=960 960w/);
  assert.equal(products.artworkSourceSet('/uploads/painting.png.art-240.webp'), '');
  assert.equal(products.artworkSourceSet('https://example.test/painting.png'), '');
});

test('a name, price or image edit preserves all nine English entries and the one French entry',async () => {
  h.seed({kits:[legacy]});
  const edited = await update({name:'Ruelle au soleil',price:21,images:['/new-image.png'],translations:{en:{name:'Sunny Alley'}}});
  assert.equal(edited.status,200,JSON.stringify(edited.data));
  const kit=h.server.readDB().kits[0];
  assert.deepEqual(kit.includes,legacy.includes);
  assert.deepEqual(kit.translations.en.includes,legacy.translations.en.includes);
  assert.equal(kit.translations.en.name,'Sunny Alley');
  assert.equal(kit.price,21);
  assert.equal(kit.stockQty,12);
  const destructive = await update({includes:['Toile'],translations:{en:{includes:['Painting canvas']}}});
  assert.equal(destructive.status,400);
  assert.deepEqual(h.server.readDB().kits[0].translations.en.includes,legacy.translations.en.includes);
});

test('the public pages use the same item IDs, and the optional easel is outside the base kit',async () => {
  h.seed({kits:[legacy]});
  const en=await h.api('/kits/42',{headers:{'X-Arty-Language':'en'}});
  const fr=await h.api('/kits/42',{headers:{'X-Arty-Language':'fr'}});
  assert.equal(en.data.includedItems.length,7);
  assert.doesNotMatch(JSON.stringify(en.data.includedItems),/video|vidéo/i);
  assert.doesNotMatch(JSON.stringify([fr.data.includes,en.data.translations.en.includes]),/video|vidéo/i);
  assert.deepEqual(h.server.readDB().kits[0].includes,legacy.includes);
  assert.deepEqual(en.data.includedItems,fr.data.includedItems);
  for (const [language,kit] of [['en',en.data],['fr',fr.data]]) {
    const markup=view(kit,language);
    const included=markup.match(/<section class="product-detail-card product-included-card">[\s\S]*?<\/section>/)[0];
    assert.deepEqual([...included.matchAll(/data-included-id="([^"]+)"/g)].map(match=>match[1]),fr.data.includedItems.map(item=>item.id));
    assert.doesNotMatch(included,/chevalet|easel/i);
    assert.match(markup,language==='en'?/Optional easel/:/Chevalet en option/);
  }
});

test('ambiguous legacy copy remains reviewable and canonical edits require bilingual, unique and retained items',async () => {
  const record={...legacy,includes:[...legacy.includes,'Format de papier à confirmer']};
  h.seed({kits:[record]});
  const reviewed=products.reviewIncludes(record);
  assert.deepEqual(reviewed.unresolved,[{lang:'fr',value:'Format de papier à confirmer'}]);
  assert.equal(reviewed.separate[0].value,'Optional easel');
  const newRow={id:'paper',fr:'Papier pour les essais',en:'Practice paper'};
  assert.equal((await update({includedItems:[...reviewed.rows,newRow]})).status,400);
  for(const rows of [
    [...reviewed.rows,{...newRow,en:''}],
    [...reviewed.rows,{...newRow,id:'canvas'}],
    [...reviewed.rows,{...newRow,id:'!'}],
    [...reviewed.rows,{...newRow,en:'Optional easel'}]
  ])assert.equal((await update({includedItems:rows,confirmIncludedChanges:true})).status,400);
  const saved=await update({includedItems:[...reviewed.rows,newRow],confirmIncludedChanges:true});
  assert.equal(saved.status,200,JSON.stringify(saved.data));
  assert.deepEqual(saved.data.kit.includes,record.includes);
  assert.deepEqual(saved.data.kit.translations.en.includes,record.translations.en.includes);
  assert.equal((await update({includedItems:[newRow]})).status,400);
  assert.equal((await update({price:22})).status,200);
  assert.deepEqual(h.server.readDB().kits[0].includedItems.at(-1),newRow);
});

test('displayed default, options, quantity and subtotal agree with authoritative cart pricing',async () => {
  h.seed({kits:[legacy]});
  assert.equal(products.defaultVariant(legacy).id,'base');
  assert.equal(products.defaultVariant({...legacy,sizeOptions:[...legacy.sizeOptions].reverse()}).id,'base');
  assert.match(view(legacy,'en'),/value="base" checked/);
  assert.match(view(legacy,'en'),/24\.98 CAD/);
  const markup=view(legacy,'en',{selection:{sizeId:'large',addOnIds:['easel'],qty:2}});
  assert.match(markup,/id="productConfiguredPrice">31\.98 CAD/);
  assert.match(markup,/id="productSubtotal">63\.96 CAD/);
  assert.match(markup,/Selected extras · Optional easel/);
  const item={id:'kit-42-large-easel',type:'kit',qty:2,price:.01,customData:{kitId:42,sizeId:'large',addOnIds:['easel']}};
  const quoted=await h.api('/checkout-quote',{body:{items:[item],address:h.address}});
  assert.equal(quoted.status,200,JSON.stringify(quoted.data));
  assert.equal(quoted.data.subtotal,63.96);
  const order=await h.checkout([item],{total:.01});
  assert.equal(order.status,200,JSON.stringify(order.data));
  assert.equal(order.data.order.items[0].price,31.98);
  assert.equal(order.data.order.total,quoted.data.total);
  assert.equal((await update({defaultSizeId:'missing'})).status,400);
  const edited=await update({defaultSizeId:'large'});
  assert.equal(edited.status,200);
  assert.equal(products.defaultVariant(edited.data.kit).id,'large');
  assert.equal(products.startingPrice(edited.data.kit),19.98);
});

test('confirmed facts survive saving and a pretraced kit has painting instructions without transfer',async () => {
  h.seed({kits:[legacy]});
  const facts={type:'pretraced',difficulty:'beginner',minutes:75,supplies:{fr:'Un verre d’eau',en:'A cup of water'},tutorialLanguages:['fr','en']};
  assert.equal((await update({productFacts:facts})).status,200);
  assert.equal((await update({price:25})).status,200);
  const kit=h.server.readDB().kits[0];
  assert.deepEqual(kit.productFacts,facts);
  assert.match(view(kit,'en'),/The outline is already on the canvas/);
  assert.doesNotMatch(view(kit,'en'),/Transfer the sketch/);
  assert.match(view(kit,'fr'),/Un verre d’eau/);
  assert.equal((await update({productFacts:{supplies:{fr:'Eau'}}})).status,400);
});

test('shipping copy follows the configured threshold and eligible physical subtotal after discounts',async () => {
  const promo={id:4,mode:'automatic',type:'fixed',value:10,scope:'all',active:true};
  const shipping={enabled:true,defaultPrice:9,freeShippingEnabled:true,freeShippingThreshold:85};
  const seed=(flags={})=>h.seed({kits:[h.kit(1,10,46)],events:[h.event()],discounts:[promo],commerceConfig:{shipping:{...shipping,...flags}}});
  const announcement=()=>h.api('/announcement',{headers:{'X-Arty-Language':'en'}});
  const quote=qty=>h.api('/checkout-quote',{body:{items:[{id:1,qty},{id:'event-ticket-7',qty:1,type:'event-ticket'}],address:h.address}});
  const message=value=>products.shippingProgress(value,(key,args)=>I18n.t(key,args,'en'),amount=>amount+' CAD');
  seed();
  assert.match((await announcement()).data.message||'',/85/);
  const below=(await quote(2)).data;
  assert.equal(below.shippingQualifyingSubtotal,72);
  assert.equal(below.freeShippingThreshold,85);
  assert.match(message(below).message,/Add 13 CAD/);
  const above=(await quote(3)).data;
  assert.equal(message(above).achieved,true);
  seed({freeShippingEnabled:false});
  assert.equal((await announcement()).data.enabled,false);
  assert.equal(message((await quote(3)).data),null);
  seed({enabled:false,freeShippingThreshold:99});
  assert.equal((await announcement()).data.enabled,false);
  assert.equal(message((await quote(3)).data),null);
});

test('catalog query round-trips bilingual search, multi-category filtering, stock and sort',() => {
  const query='q=ruelle&cat=4&stock=in&min=10&sort=price-desc&source=mail';
  const filters=products.readFilters(query);
  assert.deepEqual(products.readFilters(products.filterQuery(filters,query)),filters);
  assert.match(products.filterQuery(filters,query),/source=mail/);
  const selection=products.filterKits([
    {...legacy,categoryId:3,categoryIds:[4]},
    {...legacy,id:44,categoryId:4,inStock:false},
    {...legacy,id:45,categoryId:4,price:10}
  ],filters,'en',(record,key)=>I18n.field(record,key,'en'));
  assert.deepEqual(selection.map(kit=>kit.id),[42,45]);
  assert.equal(products.readFilters('sort=unknown').sort,'featured');
});
