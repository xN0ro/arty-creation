'use strict';

const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { once } = require('node:events');
const sharp = require('sharp');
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
const admin = (url = '', options = {}) => h.api('/admin/site-content/about' + url,{token:h.ownerToken,...options});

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
    assert.doesNotMatch(html,/<header class="about-hero about-wrap">[\s\S]*?painting-workshop\.webp[\s\S]*?<\/header>/);
    assert.match(html,/"@type":"AboutPage"/);
    const nav = html.match(/<div class="nav-submenu" id="discoverLinks">([\s\S]*?)<\/div>/)[1];
    assert.equal([...nav.matchAll(/<a href=/g)].length,2);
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

test('About editor is settings-scoped and safely publishes copy, links, pictures, and visibility',async () => {
  const productToken='only-products';
  const editorToken='website-settings';
  const db=h.server.readDB();
  db.users.push({id:201,email:'products@example.test',role:'user',emailVerifiedAt:'2026-01-01'},
    {id:202,email:'settings@example.test',role:'user',emailVerifiedAt:'2026-01-01'});
  db.adminAccessGrants.push({email:'products@example.test',permissions:['products'],active:true,acceptedAt:'2026-01-01',verifiedUserId:201},
    {email:'settings@example.test',permissions:['settings'],active:true,acceptedAt:'2026-01-01',verifiedUserId:202});
  db.sessions.push({userId:201,email:'products@example.test',tokenHash:h.hash(productToken)},
    {userId:202,email:'settings@example.test',tokenHash:h.hash(editorToken)});
  h.server.writeDB(db);
  const route='/admin/site-content/about';
  assert.equal((await h.api(route)).status,401);
  assert.equal((await h.api(route,{token:productToken})).status,403);
  assert.equal((await h.api(route+'/photos',{body:{},token:productToken})).status,403);
  const loaded=await h.api(route,{token:editorToken});
  assert.equal(loaded.status,200,JSON.stringify(loaded.data));
  const image=await sharp({create:{width:40,height:30,channels:3,background:'#1b9aaa'}}).png().toBuffer();
  const upload=await h.api(route+'/photos',{body:{dataUrl:'data:image/png;base64,'+image.toString('base64'),fileName:'about-test.png'},token:editorToken});
  assert.equal(upload.status,200,JSON.stringify(upload.data));
  assert.match(upload.data.url,/^\/uploads\/.+\.webp$/);
  const sections=loaded.data.sections;
  sections.hero.en.title='Paint & make <together>';
  sections.hero.images[0]=upload.data.url;
  sections.story.visible=false;
  sections.home.en.actions[0]={label:'Meet the team',href:'/en/about?from=home'};
  const saved=await h.api(route,{token:editorToken,method:'PUT',body:{sections,revision:loaded.data.revision}});
  assert.equal(saved.status,200,JSON.stringify(saved.data));
  assert.ok(saved.data.revision);
  const en=await (await fetch(origin+'/en/about')).text();
  assert.ok(en.includes('Paint &amp; make &lt;together&gt;'));
  assert.doesNotMatch(en,/class="about-story about-wrap"/);
  assert.ok(en.includes(upload.data.url));
  const fr=await (await fetch(origin+'/a-propos')).text();
  assert.match(fr,/<h1>L’histoire de Création Arty<\/h1>/);
  const teaser=await h.api('/site-content/about/teaser',{headers:{'X-Arty-Language':'en'}});
  assert.match(teaser.data.html,/Meet the team/);
  assert.match(teaser.data.html,/href="\/en\/about\?from=home"/);
  assert.equal((await admin('',{method:'PUT',body:{sections,revision:null}})).status,409);
  sections.home.en.actions[0].href='//example.test/redirect';
  const invalid=await admin('',{method:'PUT',body:{sections,revision:saved.data.revision}});
  assert.equal(invalid.status,400,JSON.stringify(invalid.data));
  assert.equal(invalid.data.field,'home.en.actions.0.href');
  assert.equal((await admin()).data.sections.home.en.actions[0].href,'/en/about?from=home');
});

test('About remains navigable without a hero or visible homepage teaser',async () => {
  const {data}=await admin();
  data.sections.hero.visible=false;
  data.sections.home.visible=false;
  assert.equal((await admin('',{method:'PUT',body:data})).status,200);
  const page=await (await fetch(origin+'/en/about')).text();
  assert.match(page,/<h1 class="about-wrap about-short-heading">About us<\/h1>/);
  assert.match(page,/<h2>Where the idea began<\/h2>/);
  const home=await (await fetch(origin+'/en/')).text();
  assert.doesNotMatch(home,/homeAboutTeaser|aboutTeasers|class="about-teaser"/);
});

test('founder edition replaces earlier saved copy while keeping homepage settings and subsequent edits',()=>{
  const a=require('../about-page');
  const old=a.normalizeAboutSections();
  old.hero.fr.title='Old saved heading';
  old.home.en.title='Custom homepage teaser';
  const migrated=a.currentAboutSections({sections:old});
  assert.equal(migrated.hero.fr.title,'L’histoire de Création Arty');
  assert.equal(migrated.home.en.title,'Custom homepage teaser');
  assert.equal(migrated.hero.images[0],'');
  assert.match(migrated.story.fr.description,/C’est ainsi qu’est née Création Arty/);
  assert.match(migrated.experiences.en.description,/We prepare the canvas and provide the materials and guidance/);
  migrated.hero.images[0]='/uploads/naira-portrait.webp';
  migrated.hero.en.title='Custom published heading';
  const published=a.currentAboutSections({contentVersion:a.contentVersion,sections:migrated});
  assert.equal(published.hero.en.title,'Custom published heading');
  const html=a.renderAbout(published,'en');
  assert.match(html,/class="about-portrait"/);
  assert.match(html,/\/uploads\/naira-portrait\.webp/);
});
