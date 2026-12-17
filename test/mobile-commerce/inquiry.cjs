// Offline touch integration check. All traffic is intercepted, including both ad providers.
const fs=require('fs'), path=require('path'),assert=require('node:assert/strict');
(async()=>{
const engine=process.env.ENGINE||'chromium';
const browser=await require('playwright')[engine].launch(engine==='webkit'?{}:{executablePath:process.env.CHROMIUM_PATH,args:['--disable-gpu','--disable-dev-shm-usage']});
const root=path.resolve(__dirname,'../../public');
async function run(lang,analytics,marketing){
const page=await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:390,height:844},locale:lang+'-CA',serviceWorkers:'block'});
const sends=[],errors=[],requests=[];
const metaEventId='18e20110-37cd-4aa6-83a9-89fce058d452';let accepted=false;
page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(6500);
await page.exposeFunction('reportTag',args=>sends.push(args));
await page.addInitScript(({lang,analytics,marketing})=>{
 localStorage.setItem('arty_language',lang);
 localStorage.setItem('arty_marketing_consent_v2',JSON.stringify({version:2,marketing,analytics}));
 window.__ARTY_MARKETING_LANDING__={kind:'events'};
 window.fbq=(...args)=>window.reportTag(['meta',...args]);window.gtag=(...args)=>window.reportTag(['ga',...args]);
},{lang,analytics,marketing});
await page.route('**/*',r=>{
 const url=new URL(r.request().url()),p=url.pathname;
 if(url.hostname!=='arty.test')return r.abort();
 if(p==='/api/event-requests')requests.push(r.request().postDataJSON().metaLeadReceipt);
 if(p==='/api/event-requests')return r.fulfill(accepted?{json:{success:true,metaEventId:marketing?metaEventId:undefined,reference:'EVT-ABC123',emailStatus:'sent'}}:{status:400,json:{error:'Fixture error'}});
 if(p.startsWith('/api/'))return r.fulfill({json:({'/api/config':{},'/api/marketing-config':{analytics:{ga4:{enabled:true,measurementId:'G-TEST123'},meta:{enabled:true,pixelId:'123456789',serverEvents:true}}}})[p]||[]});
 if(p.endsWith('/events'))return r.fulfill({contentType:'text/html',body:fs.readFileSync(path.join(root,'index.html'),'utf8').replace('<head>','<head><base href="/">')});
 const f=path.join(root,p);
 return f.startsWith(root+'/')&&fs.existsSync(f)&&fs.statSync(f).isFile()?r.fulfill({path:f}):r.abort()
});
try{
const dest='https://arty.test/'+(lang==='en'?'en/':'')+'events';
await page.goto(dest+'?section=options&gad_source=1&gad_campaignid=99999&gclid=GoogleTest_123&fbclid=FacebookTest_123&utm_content=HiddenValue');
await page.waitForFunction(()=>document.querySelector('#artyMarketingStyles')&&document.querySelector('#page-party.active'));
if(analytics||marketing)assert.equal(page.url(),dest+'?section=options');
assert.equal(sends.filter(x=>x[2]==='PageView').length,Number(marketing));
const clickGa=JSON.stringify(sends.filter(x=>x[0]==='ga')).includes('GoogleTest_123');
assert.equal(clickGa,analytics&&marketing);assert.equal((await page.context().cookies()).some(c=>c.name==='_fbc'&&c.value.endsWith('.FacebookTest_123')),marketing);
await page.locator(lang==='en'?'.event-options-grid .event-option-card:last-child button':'.event-builder-promo-card button').tap();
await page.locator('#page-event-builder.active input').first().waitFor();
await page.waitForFunction(()=>document.querySelector('#artyMarketingStyles')&&!window.fbq.__artyInitialized);
assert.equal(await page.locator('script[data-arty-ga4]').count(),0);
if(lang==='en')assert.equal(await page.locator('#page-event-builder.active input').first().inputValue(),'Corporate activity');
async function submit(){await page.evaluate(()=>{Object.assign(eventBuilderState,{servicePath:'expert',hostName:'Sensitive Person',email:'secret@example.test',eventName:'SecretEvent',expertBrief:'Secret creative concept',guests:10,address:{line1:'secret address'},customKit:{size:'moyen',quantity:10}});return submitEventQuoteRequest()})}
await submit();assert.equal(sends.filter(x=>['Lead','generate_lead'].includes(x[2])).length,0);
accepted=true;await submit().catch(e=>{if(!e.message.includes('context was destroyed'))throw e});
await page.locator('.event-quote-success').filter({hasText:'EVT-ABC123'}).waitFor();
if(analytics||marketing){
 await page.waitForURL(dest);await page.waitForFunction(()=>document.querySelector('#artyMarketingStyles'));await page.reload();await page.waitForFunction(()=>document.querySelector('#artyMarketingStyles'));
}
assert.deepEqual(requests,[marketing||undefined,marketing||undefined]);
if(marketing)assert.equal(sends.find(x=>x[2]==='Lead')?.[4]?.eventID,metaEventId);
const count=k=>sends.filter(x=>x[2]===k).length;
assert.equal(count('generate_lead'),Number(analytics));assert.equal(count('Lead'),Number(marketing));
assert.doesNotMatch(JSON.stringify(sends),/EVT-ABC123|secret|Sensitive|FacebookTest|HiddenValue/i);
assert.deepEqual(errors,[]); console.log('PASS',engine,lang,analytics,marketing);
}catch(e){console.log('FAIL',lang,analytics,marketing,page.url(),errors,e.message.slice(0,310),sends.map(x=>x[2]).slice(-12));process.exitCode=1}
finally{await page.close()}
}
try{for(let [a,m] of [[true,true],[true,false],[false,true],[false,false]])await Promise.all(['en','fr'].map(l=>run(l,a,m)))}finally{await browser.close()}
})()
