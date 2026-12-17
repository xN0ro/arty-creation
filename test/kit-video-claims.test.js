'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { withCatalogCopy } = require('../catalog-copy');
const products = require('../public/product-storefront');
const fs = require('node:fs');
const path = require('node:path');
const english = require('../public/i18n-en');

test('public supplies retain the bilingual materials and optional easel without promising a kit video', () => {
  const raw = {
    name:'Amis', productFacts:{ type:'trace', tutorialLanguages:['fr','en'] },
    includedItems:[
      {id:'row',fr:'Toile, pinceaux, tutoriel vidéo.  Chevalet en option.',en:'Canvas, brushes, video tutorial.  Optional easel.'},
      {id:'video',fr:'Tutoriel vidéo',en:'Video tutorial'}
    ],
    includes:['2 Toiles, peinture acrylique, tutoriel vid'],
    translations:{en:{includes:['Two canvases','Video tutorial']}}
  };
  const original = structuredClone(raw);
  const product = withCatalogCopy(raw);
  assert.deepEqual(products.inclusions(product),[
    {id:'row',fr:'Toile, pinceaux.  Chevalet en option.',en:'Canvas, brushes.  Optional easel.'}
  ]);
  assert.deepEqual(product.includes,['2 Toiles, peinture acrylique']);
  assert.deepEqual(product.translations.en.includes,['Two canvases']);
  assert.deepEqual(product.productFacts,{type:'trace',tutorialLanguages:[]});
  assert.deepEqual(raw,original);
});

test('bilingual kit copy and home supplies do not advertise video lessons', () => {
  for (const name of ['Tournesol à la fenêtre','Pivoine blanche','Fleurs abstraites','Nuit de Noël','Matin bleu en Grèce']) {
    const product = withCatalogCopy({name,description:'Kit de peinture créative à tracer et à peindre'});
    assert.doesNotMatch(product.description + product.translations.en.description,/tutorial|tutoriel|vid[eé]o/i);
  }
  const html = fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
  assert.doesNotMatch(html,/<li>Tutoriel vidéo|tutoriel vidéo inclus/i);
  for (const phrase of ['Si vous avez choisi','Matériel des kits de peinture','Le contenu varie selon']) {
    const key = Object.keys(english).find(k=>k.startsWith(phrase));
    assert.ok(key && html.includes(key) && english[key]);
  }
});
