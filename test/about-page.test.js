'use strict';

const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { once } = require('node:events');
const { harness } = require('./helpers/phase-one');
const h = harness();

let listener;
let origin;
before(async () => {
  listener = h.server.app.listen(0,'127.0.0.1');
  await once(listener,'listening');
  origin = 'http://127.0.0.1:' + listener.address().port;
});
after(() => new Promise((resolve,reject)=>listener.close(error=>error ? reject(error) : resolve())));

test('About has localized server-rendered routes, navigation, SEO, and a footer link on the homepage',async () => {
  h.seed({marketingConfig:{siteUrl:'https://test.example.test'}});
  const locales = [
    {url:'/a-propos',other:'/en/about',lang:'fr',title:'L’histoire de Création Arty',nav:'Découvrir Arty'},
    {url:'/en/about',other:'/a-propos',lang:'en',title:'The Story Behind Creation Arty',nav:'Discover Arty'}
  ];
  for (const locale of locales) {
    const response = await fetch(origin + locale.url);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('content-language'),locale.lang+'-CA');
    const html = await response.text();
    assert.ok(html.includes('<h1>'+locale.title+'</h1>'));
    assert.ok(html.includes('class="page active" id="page-about"'));
    assert.ok(html.includes(locale.nav));
    for (const heading of locale.lang === 'en' ? ['Our Mission','A word from Naira','Our philosophy','Your Imagination. Your Choice. Your Creation.'] :
      ['Notre mission','Un mot de Naira','Notre philosophie','Votre imagination. Votre rythme. Votre choix. Votre création.']) {
      assert.ok(html.includes('<h2>'+heading+'</h2>'),heading);
    }
    assert.ok(html.includes('href="https://test.example.test'+locale.url+'"'));
    assert.ok(html.includes('hreflang="'+(locale.lang==='en'?'fr-CA':'en-CA')+'" href="https://test.example.test'+locale.other+'"'));
    assert.match(html,/og:image" content="https:\/\/test\.example\.test\//);
    assert.match(html,/Naira Berujanyan/);
    assert.match(html,/src="\/IMG-20261209-WA0007\.jpg"/);
    assert.doesNotMatch(html,/<header class="about-hero about-wrap">[\s\S]*?painting-workshop\.webp[\s\S]*?<\/header>/);
    assert.match(html,/"@type":"AboutPage"/);
    const nav = html.match(/<div class="nav-submenu" id="discoverLinks">([\s\S]*?)<\/div>/)[1];
    assert.equal([...nav.matchAll(/<a href=/g)].length,3);
    assert.ok(nav.includes('href="'+(locale.lang==='en'?'/en/gallery':'/gallery')+'"'));
    assert.ok(nav.includes('href="'+locale.url+'"'));
    assert.ok(nav.includes('href="'+(locale.lang==='en'?'/en/contact':'/contact')+'"'));
    assert.doesNotMatch(nav,/<svg|<img/);
    const home = await (await fetch(origin + (locale.lang==='en'?'/en/':'/'))).text();
    assert.doesNotMatch(home,/homeAboutTeaser|aboutTeasers|class="about-teaser"/);
    assert.match(home,/<footer[\s\S]*?data-public-path="\/a-propos"/);
  }
  const alias = await fetch(origin + '/en/a-propos?utm_source=test',{redirect:'manual'});
  assert.equal(alias.status,301);
  assert.equal(alias.headers.get('location'),'/en/about?utm_source=test');
  const sitemap = await (await fetch(origin + '/sitemap.xml')).text();
  assert.match(sitemap,/<loc>https:\/\/test\.example\.test\/a-propos<\/loc>/);
  assert.match(sitemap,/<loc>https:\/\/test\.example\.test\/en\/about<\/loc>/);
  assert.equal(h.server.readDB().aboutPage,undefined);
});

test('About is static, ignores previous database drafts, and has no admin editor',async()=>{
  const db=h.server.readDB();
  const previous={revision:'old',sections:{hero:{visible:false,fr:{title:'OUTDATED CONTENT'},en:{title:'OUTDATED CONTENT'}}}};
  db.aboutPage=previous;
  h.server.writeDB(db);
  for(const url of ['/a-propos','/en/about']){
    const html=await (await fetch(origin+url)).text();
    assert.match(html,/Naira Berujanyan/);
    assert.match(html,/src="\/IMG-20261209-WA0007\.jpg"/);
    assert.doesNotMatch(html,/OUTDATED CONTENT|aboutAdminHost|about-admin\.js/);
  }
  const route='/api/admin/site-content/about';
  for(const [method,suffix] of [['GET',''],['PUT',''],['POST','/photos']]){
    const response=await fetch(origin+route+suffix,{method,headers:{Authorization:'Bearer '+h.ownerToken,'Content-Type':'application/json'},...(method!=='GET'&&{body:JSON.stringify({sections:{}})})});
    assert.equal(response.status,404);
  }
  assert.deepEqual(h.server.readDB().aboutPage,previous);
});
test('founder portrait uses the uploaded JPEG and no old hero image',()=>{
  const a=require('../about-page');
  const data=a.staticAboutSections();
  assert.match(data.story.fr.description,/C’est ainsi qu’est née Création Arty/);
  assert.match(data.experiences.en.description,/We prepare the canvas and provide the materials and guidance/);
  const defaults=require('../about-content.json');
  assert.equal(defaults.hero.images[0],'/IMG-20261209-WA0007.jpg');
  assert.equal(data.hero.images[0],defaults.hero.images[0]);
  const html=a.renderAbout(data,'en');
  assert.match(html,/class="about-portrait"/);
  assert.match(html,/src="\/IMG-20261209-WA0007\.jpg"/);
  assert.doesNotMatch(html,/naira-portrait-480\.webp|painting-workshop\.webp/);
  assert.equal(a.staticAboutSections().hero.en.title,'The Story Behind Creation Arty');
});
