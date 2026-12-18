'use strict';
// Isolated touch checkout with real storefront assets. Every network request is intercepted.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {calculateCommerceTotals}=require('../../commerce-core');
const root=path.resolve(__dirname,'../../public');
const kit={id:1,name:'Tournesol à la fenêtre',translations:{en:{name:'Sunflower by the window'}},
  categoryId:1,price:19.98,effectivePrice:19.98,canvasOptionsEnabled:true,inStock:true,
  image:'/kit.webp',images:['/kit.webp'],publicPath:'/products/test-1',
  sizeOptions:[{id:'big',label:'11 × 14',priceDelta:5},{id:'small',label:'9 × 12',priceDelta:0}],
  addOns:[{id:'easel',label:'Chevalet en option',translations:{en:{label:'Optional easel'}},priceDelta:8}]};
const commerce={shipping:{enabled:true,defaultPrice:9.99,freeShippingEnabled:true,freeShippingThreshold:75,canadaOnly:true},
  taxes:{enabled:true,defaultProvince:'QC',collectGSTHST:true,collectQST:true}};
const config={commerce,stripeConfigured:true,ticketPaymentsConfigured:true,stripeMode:'test',
  stripePublishableKey:'pk_test_fixture',paymentProvider:'stripe'};
const order={id:'ARTY-TEST-12345678',total:48.56};
function quote({items,address,promoCode}){
  const lines=items.map(i=>({...i,lineTotal:i.qty*i.price}));
  const subtotal=lines.reduce((n,i)=>n+i.lineTotal,0);
  const promoCodeApplied=promoCode==='TEST5',discountTotal=promoCodeApplied?5:0;
  return {items:lines,subtotal,discountTotal,promoCode,promoCodeApplied,promoDiscountTotal:discountTotal,
    ...calculateCommerceTotals(commerce,lines,subtotal,discountTotal,address)};
}
async function check(browser,width,height,lang){
  const page=await browser.newPage({viewport:{width,height},isMobile:true,hasTouch:true,locale:lang+'-CA',serviceWorkers:'block'});
  const errors=[];
  let orders=0,confirmations=0;
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(6000);
  await page.route('**/*',async r=>{
    const url=new URL(r.request().url()),p=url.pathname;
    if(url.hostname!=='arty.test')return r.abort();
    if(p.startsWith('/api/')){
      const body=()=>r.request().postDataJSON();
      if(p==='/api/checkout-quote')return r.fulfill({json:quote(body())});
      if(p==='/api/checkout/agreement')return r.fulfill({json:{pricing:quote(body()),token:'fixture'}});
      if(p==='/api/orders'){
        orders++;
        return r.fulfill({json:{order,payment:{provider:'stripe',publishableKey:'pk_test_fixture',clientSecret:'fixture'}}});
      }
      if(p==='/api/stripe/confirm-order'){
        confirmations++;
        return r.fulfill({json:{order:{...order,paymentStatus:'paid'}}});
      }
      return r.fulfill({json:({'/api/config':config,'/api/kits':[kit],'/api/kits/1':kit,
        '/api/commerce-config':commerce,'/api/categories':[{id:1,name:'Nature'}],'/api/marketing-config':{}})[p]||[]});
    }
    if(p.endsWith('.webp'))return r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="400" height="500"/>'});
    if(p.endsWith(kit.publicPath))return r.fulfill({contentType:"text/html",body:fs.readFileSync(path.join(root,"index.html"),"utf8").replace("<head>",'<head><base href="/">')});
    const file=path.join(root,p==='/'?'index.html':p);
    return file.startsWith(root+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile()?r.fulfill({path:file}):r.abort();
  });
  await page.addInitScript(lang=>{
    localStorage.setItem('arty_language',lang);
    localStorage.setItem('arty_marketing_consent_v2',JSON.stringify({version:2,marketing:false,analytics:false}));
    if(location.pathname.endsWith('/products/test-1'))window.__ARTY_MARKETING_LANDING__={kind:'product',id:1};
    let attempts=0;
    window.Stripe=()=>({
      elements:()=>({create:()=>({mount:s=>{document.querySelector(s).textContent='Test payment form';}})}),
      confirmPayment:async()=>++attempts===1?{error:{message:'Test decline'}}:{paymentIntent:{id:'pi_test'}}
    });
  },lang);
  const loc=s=>page.locator(s);
  async function layout(step){
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
    assert.ok(overflow<=1,step+' overflow '+overflow);
    if(process.env.ARTY_TOUCH_SHOTS && width===390)await page.screenshot({path:path.join(process.env.ARTY_TOUCH_SHOTS,width+'-'+lang+'-'+step+'.png')});
  }
  try{
    await page.goto('https://arty.test/#/paintings');
    await loc('#kitsGrid .kit-card').first().tap();
    await loc('#page-product .product-size-option').first().tap();
    await loc('#page-product .product-addon-option').first().tap();
    await layout('kit');
    await loc('.product-add-button').tap();
    await loc('button[onclick*="openCart"]:visible').first().tap();
    await loc('.cart-qty-control button').last().tap();
    assert.equal(await loc('.cart-qty-control span').innerText(),'2');
    await loc('.cart-qty-control button').first().tap();
    assert.match(await loc('#cartTotal').innerText(),/32[.,]98/);
    await layout('cart');
    await loc('#cartFooter .btn-orange').tap();
    const promo=loc('#checkoutPromoInput'),summary=loc('.arty-mobile-order-summary');
    await loc('.checkout-layout > #checkoutPromoBox #checkoutPromoInput').waitFor();
    assert.equal(await summary.evaluate(el=>el.open),false);
    await page.waitForFunction(()=>scrollY===0);
    if(height<600)await promo.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    assert.equal(await promo.inputValue(),'');
    assert.equal(await promo.evaluate(el=>el.placeholder),'');
    assert.equal(await loc('label[for="checkoutPromoInput"]').innerText(),lang==='fr'?'Code promo':'Promo code');
    await layout('promo');
    await promo.tap();
    await promo.fill('TEST5');
    await loc('.checkout-promo-controls button').tap();
    await loc('#checkoutPromoStatus.success').waitFor();
    await loc('.arty-mobile-order-summary summary strong').filter({hasText:/43[.,]66/}).waitFor();
    assert.equal(await summary.evaluate(el=>el.open),false);
    await loc('.checkout-promo-remove').tap();
    assert.equal(await promo.inputValue(),'');
    const create=loc('.checkout-account-actions .btn-orange');
    await create.waitFor();
    const style=await create.evaluate(e=>[getComputedStyle(e).backgroundColor,getComputedStyle(e).color,e.offsetHeight]);
    assert.notEqual(style[0],style[1]);assert.ok(style[2]>=44);
    await create.tap();
    await loc('#authModal.active #tabRegister.active').waitFor();
    await loc('.arty-mobile-checkout-dock').waitFor({state:'hidden'});
    await loc('#authModal .modal-close').first().tap();
    await loc('.arty-mobile-order-summary summary').tap();
    await loc('.checkout-commerce-total strong').filter({hasText:/49[.,]41/}).waitFor();
    assert.equal(await promo.count(),1);
    assert.ok(await promo.isVisible());
    await layout('summary');
    await loc('.arty-mobile-order-summary summary').tap();
    await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
    await layout('checkout');
    await loc('.arty-mobile-checkout-dock button').tap();
    assert.equal(await loc('.arty-mobile-field-error').count(),5);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'coName');
    for(const [id,value] of Object.entries({coName:'Mobile Test',coEmail:'test@example.test',coAddress:'1 Test St',coCity:'Ottawa',coPostal:'123'}))
      await loc('#'+id).fill(value);
    await loc('#coProvince').selectOption('ON');
    await loc('#placeOrderBtn').tap();
    await loc('#coPostalMobileError').waitFor();
    assert.equal(orders,0);
    await loc('#coPostal').fill('k1a 0b1');
    await page.waitForFunction(()=>/48[.,]56/.test(document.querySelector('.arty-mobile-order-summary summary strong')?.textContent));
    await loc('#coNotes').fill('Ring once');
    const consent=loc('#coPolicyAccept');
    await consent.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await consent.tap();
    assert.equal(await consent.isChecked(),true);
    await loc('button[onclick*="openCart"]:visible').first().tap();
    await loc('.cart-qty-control button').last().tap();
    await loc('.arty-mobile-order-summary summary strong').filter({hasText:/85[.,]82/}).waitFor();
    await loc('.cart-qty-control button').first().tap();
    await page.keyboard.press('Escape');
    await loc('.arty-mobile-order-summary summary strong').filter({hasText:/48[.,]56/}).waitFor();
    for(const [id,value] of Object.entries({coName:'Mobile Test',coEmail:'test@example.test',coAddress:'1 Test St',coCity:'Ottawa',coProvince:'ON',coPostal:'k1a 0b1',coNotes:'Ring once'})){
      assert.equal(await loc('#'+id).inputValue(),value,id);
    }
    assert.equal(await loc('#coPolicyAccept').isChecked(),false);
    await loc('#placeOrderBtn').tap();
    await loc('#coPolicyError').waitFor();assert.equal(orders,0);
    assert.ok(await consent.evaluate(el=>{
      const rect=el.getBoundingClientRect();
      return document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)===el;
    }),'The agreement must be clear of the checkout dock after validation');
    await consent.tap();
    assert.equal(await consent.isChecked(),true);
    await page.evaluate(()=>{ window.testStripe=window.Stripe; delete window.Stripe; });
    await loc('#placeOrderBtn').tap();
    assert.equal(orders,0);
    await page.evaluate(()=>{ window.Stripe=window.testStripe; });
    await loc('#placeOrderBtn').tap();
    await loc('#stripePayBtn').waitFor();
    await layout('pay');
    await loc('#stripePayBtn').tap();
    await loc('#stripePaymentMessage.error').waitFor();
    await loc('#stripePayBtn').tap();
    await loc('#successModal.active').waitFor();
    assert.equal(orders,1);assert.equal(confirmations,1);assert.deepEqual(errors,[]);
    console.log('PASS',width,height,lang);
  }catch(e){
    console.log('FAIL',width,lang,page.url(),errors,e.message.slice(0,490));
    if(process.env.ARTY_TOUCH_SHOTS)await page.screenshot({path:path.join(process.env.ARTY_TOUCH_SHOTS,width+'-'+lang+'-failure.png')});
    process.exitCode=1;
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({args:['--disable-gpu','--disable-dev-shm-usage'],executablePath:process.env.CHROMIUM_PATH});
  try{
    for(const [w,h] of [[667,375],[390,844],[820,1180],[320,568],[360,740],[375,667],[430,932],[768,1024]]){
      if(process.env.ARTY_WIDTH && w!==+process.env.ARTY_WIDTH)continue;
      await Promise.all(["fr","en"].map(l=>check(browser,w,h,l)));
    }
  }finally{await browser.close();}
})();
