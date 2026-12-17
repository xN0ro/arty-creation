'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { merchantFeed } = require('../google-merchant-feed');
const { installStorefrontPages } = require('../storefront-pages');
const origin = 'https://creationarty.com';

function sunflower() {
  return {
    id:1, name:'Tournesol', publicPath:'/products/tournesol-1', image:'/uploads/art.png',
    translations:{en:{name:'Sunflower',description:'Yellow\tflower\nby the window'}},
    price:19.98, inStock:true, defaultSizeId:'small',
    sizeOptions:[
      {id:'large & new', label:'11 x 14 po', translations:{en:{label:'11 × 14 in.'}}, priceDelta:5},
      {id:'small', label:'9x12in', priceDelta:0},
      {id:'old', label:'10x12', active:false}
    ], addOns:[{id:'extra',label:'Easel',priceDelta:8}]
  };
}

function storefront(kits) {
  const routes = new Map();
  const app = { get(paths, handler) {
    for (const path of [paths].flat()) routes.set(path,handler);
  }};
  installStorefrontPages(app, {readDB:()=>({kits}), getPublicKits:db=>db.kits.filter(k=>k.visible!==false),
    getTutorialIndex:()=>({browse:()=>({total:0})})});
  return function request(link) {
    const url = new URL(link,origin);
    const slug = url.pathname.split('/').pop();
    const path = url.pathname;
    const req = {path, originalUrl:url.href, query:Object.fromEntries(url.searchParams), params:{slug}};
    const res = {code:200,headers:{},status(code){this.code=code;return this;},
      type(value){this.mime=value;return this;},set(key,value){this.headers[key]=value;return this;},
      send(body){this.body=body;return this;}};
    routes.get(path.replace(/\/products\/[^/]+$/, '/products/:slug'))(req,res);
    return res;
  };
}

test('public English feed preserves IDs, uses current CAD prices and omits unavailable options',()=>{
  const kit = sunflower();
  const kits = [kit,{...kit,id:2,visible:false},{...kit,id:3,image:''},{...kit,id:4,sizeOptions:[{active:false,label:'mini'}]}];
  const request = storefront(kits);
  const feed = request('/google-merchant-feed.tsv');
  assert.equal(feed.code,200);
  assert.equal(feed.headers['Cache-Control'],'no-store');
  const rows = feed.body.trim().split('\r\n').map(line=>line.split('\t'));
  assert.equal(rows.length,3);
  assert.ok(rows.every(row=>row.length===14));
  assert.deepEqual(rows[1].slice(0,4),['arty-1-11x14in','arty-1','Sunflower - DIY Painting Kit 11x14 in','Yellow flower by the window']);
  assert.equal(rows[1][5],origin+'/uploads/art.png');
  assert.equal(rows[1][7],'24.98 CAD');
  assert.equal(rows[2][0],'arty-1-9x12in');
  assert.equal(rows[2][7],'19.98 CAD');
  kit.effectivePrice=15;
  kit.inStock=false;
  kits.push({...kit,id:5,sizeOptions:[{id:'mini',label:'Size: 5 × 7 in'}]});
  const next = request('/google-merchant-feed.tsv').body;
  assert.match(next,/out_of_stock\t20.00 CAD/);
  assert.match(next,/arty-5-5x7in/);
  assert.ok(!next.includes('24.98 CAD'));
});

test('feed links select the advertised size in the page and offer, leaving the normal default intact',()=>{
  const kit = sunflower();
  const request = storefront([kit]);
  const link = request('/google-merchant-feed.tsv').body.split('\r\n')[1].split('\t')[4];
  assert.equal(new URL(link).searchParams.get('size'),'large & new');
  const html = request(link).body;
  assert.match(html,/name="productSize" value="large &amp; new" checked/);
  assert.match(html,/id="productConfiguredPrice">\s*\$24\.98/);
  const schema = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)[1]);
  assert.equal(schema.offers.price,24.98);
  assert.equal(schema.offers.url,link);
  for (const query of ['','?size=old','?size=unknown']) {
    assert.match(request('/en/products/tournesol-1'+query).body,/name="productSize" value="small" checked/);
  }
  assert.equal(kit.defaultSizeId,'small');
});

test('never serve empty or ambiguous catalogs as successful updates',()=>{
  const kit = sunflower();
  assert.throws(()=>merchantFeed([],origin),/No eligible/);
  assert.throws(()=>merchantFeed([kit,kit],origin),/Duplicate/);
  assert.equal(storefront([])('/google-merchant-feed.tsv').code,503);
});
