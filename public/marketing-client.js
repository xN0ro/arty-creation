/* ARTY marketing readiness: clean campaign links, attribution, consent and analytics hooks */
(() => {
  if(window.__ARTY_MARKETING_CLIENT_LOADED__)return;
  window.__ARTY_MARKETING_CLIENT_LOADED__=true;

  const FALLBACK={
    version:1,siteUrl:'https://creationarty.com',brandName:'ARTY',
    defaultTitle:'ARTY — Kits de peinture & événements créatifs',
    defaultDescription:'Kits de peinture créatifs, tutoriels et événements ARTY. Découvrez nos activités et créez à votre rythme.',
    defaultSocialImage:'/logoarty.png',verification:{google:'',facebook:''},
    analytics:{ga4:{enabled:false,measurementId:''},meta:{enabled:false,pixelId:''}},
    consent:{enabled:true,analyticsDefault:false,marketingDefault:false},
    pages:{products:{},events:{},collections:{}}
  };
  const ATTRIBUTION_KEY='arty_marketing_attribution_v1';
  const CONSENT_KEY='arty_marketing_consent_v2';
  const CONSENT_VERSION=2;
  const PURCHASES_KEY='arty_marketing_paid_order_ids_v2';
  const PENDING_KEY='arty_marketing_pending_purchase_v2';
  let config=clone(FALLBACK),providersStarted=false,serverChoice=Promise.resolve();
  let sessionChoice=null;
  const seenViews=new Set();

  function clone(value){return JSON.parse(JSON.stringify(value))}
  function text(value,max=260){return String(value??'').replace(/\s+/g,' ').trim().slice(0,max)}
  function slugify(value,fallback='page'){const slug=String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,80);return slug||fallback}
  function normalizeConfig(raw){
    const source=raw&&typeof raw==='object'?raw:{};
    return {version:1,siteUrl:text(source.siteUrl||FALLBACK.siteUrl,500).replace(/\/$/,''),brandName:text(source.brandName||FALLBACK.brandName,60),defaultTitle:text(source.defaultTitle||FALLBACK.defaultTitle,120),defaultDescription:text(source.defaultDescription||FALLBACK.defaultDescription,260),defaultSocialImage:text(source.defaultSocialImage||FALLBACK.defaultSocialImage,600),verification:{...FALLBACK.verification,...(source.verification||{})},analytics:{ga4:{...FALLBACK.analytics.ga4,...(source.analytics?.ga4||{})},meta:{...FALLBACK.analytics.meta,...(source.analytics?.meta||{})}},consent:{...FALLBACK.consent,...(source.consent||{})},pages:{products:{...(source.pages?.products||{})},events:{...(source.pages?.events||{})},collections:{...(source.pages?.collections||{})}}};
  }
  function keyForKind(kind){return kind==='event'?'events':kind==='collection'||kind==='category'?'collections':'products'}
  function contentId(kind,id){return `ARTY-${kind==='event'?'EVENT':kind==='collection'||kind==='category'?'CATEGORY':'PRODUCT'}-${id}`}
  function entityName(kind,entity){return text(kind==='event'?(entity?.title||entity?.name):(entity?.name||entity?.title),120)}
  function overrideFor(kind,id){return config.pages?.[keyForKind(kind)]?.[String(id)]||{}}
  function entitySlug(kind,entity){return overrideFor(kind,entity?.id).slug||`${slugify(entityName(kind,entity)||kind,kind)}-${entity?.id}`}
  function publicUrl(kind,entity){const prefix=kind==='event'?'events':kind==='collection'||kind==='category'?'collections':'products';return `${config.siteUrl}/${prefix}/${entitySlug(kind,entity)}`}
  function visitorUrl(kind, entity) {
    if (!entity.publicPath) return publicUrl(kind, entity);
    return config.siteUrl + artyLocalizedPath(entity.publicPath);
  }
  function absoluteImage(value){const raw=text(value||config.defaultSocialImage,600);return /^https?:\/\//i.test(raw)?raw:`${config.siteUrl}${raw.startsWith('/')?'':'/'}${raw}`}
  function localized(entity,field){try{return I18n.field(entity,field)}catch{return entity?.[field]}}

  function setMeta(name,value,property=false){
    if(!value)return;const selector=property?`meta[property="${name}"]`:`meta[name="${name}"]`;let tag=document.head.querySelector(selector);if(!tag){tag=document.createElement('meta');tag.setAttribute(property?'property':'name',name);document.head.append(tag)}tag.setAttribute('content',value);
  }
  function updateDocumentMeta(kind,entity){
    if (!entity) return;
    const landing = window.__ARTY_MARKETING_LANDING__;
    if (!location.hash && landing?.kind === kind && String(landing.id) === String(entity.id)) return;
    const override=overrideFor(kind,entity.id),name=entityName(kind,entity),description=text(override.description||localized(entity,'shortDesc')||localized(entity,'description')||config.defaultDescription,260),title=text(override.title||`${name} | ${config.brandName}`,120),image=absoluteImage(override.image||entity.image),url=visitorUrl(kind,entity);
    document.title=title;setMeta('description',description);setMeta('og:title',title,true);setMeta('og:description',description,true);setMeta('og:image',image,true);setMeta('og:url',url,true);setMeta('twitter:title',title);setMeta('twitter:description',description);setMeta('twitter:image',image);
    let canonical=document.head.querySelector('link[rel="canonical"]');if(!canonical){canonical=document.createElement('link');canonical.rel='canonical';document.head.append(canonical)}canonical.href=url;
  }

  function marketingParams(){
    const normal=new URLSearchParams(location.search||'');
    const hashQuery=(location.hash||'').includes('?')?new URLSearchParams(location.hash.split('?').slice(1).join('?')):new URLSearchParams();
    const get=key=>normal.get(key)||hashQuery.get(key)||'';
    return {utm_source:get('utm_source'),utm_medium:get('utm_medium'),utm_campaign:get('utm_campaign'),utm_content:get('utm_content'),utm_term:get('utm_term'),fbclid:get('fbclid'),gclid:get('gclid'),msclkid:get('msclkid')};
  }
  function safeReferrer(){try{if(!document.referrer)return'';const ref=new URL(document.referrer);if(ref.origin===location.origin)return'';return `${ref.origin}${ref.pathname}`.slice(0,700)}catch{return''}}
  function deriveTouch(){
    const p=marketingParams(),referrer=safeReferrer();let source=p.utm_source,medium=p.utm_medium;
    if(!source&&p.gclid){source='google';medium=medium||'cpc'}
    if(!source&&p.fbclid){source='facebook';medium=medium||'paid_social'}
    if(!source&&p.msclkid){source='microsoft';medium=medium||'cpc'}
    if(!source&&referrer){try{source=new URL(referrer).hostname.replace(/^www\./,'');medium='referral'}catch{}}
    if(!source){source='direct';medium='none'}
    return {source:text(source,80),medium:text(medium||'none',80),campaign:text(p.utm_campaign,140),content:text(p.utm_content,140),term:text(p.utm_term,140),fbclid:text(p.fbclid,300),gclid:text(p.gclid,300),msclkid:text(p.msclkid,300),landingPage:`${location.origin}${location.pathname}`.slice(0,700),referrer,capturedAt:new Date().toISOString()};
  }
  function hasCampaignSignal(touch){return !!(touch.campaign||touch.fbclid||touch.gclid||touch.msclkid||touch.referrer||touch.source!=='direct')}
  function randomId(){try{return crypto.randomUUID()}catch{return `arty-${Date.now()}-${Math.random().toString(36).slice(2)}`}}
  function readAttribution(){try{return JSON.parse(localStorage.getItem(ATTRIBUTION_KEY)||'{}')||{}}catch{return{}}}
  function captureAttribution(){
    if (!currentConsent().marketing || isPrivateRoute()) return {};
    const now=Date.now(),touch=deriveTouch(),saved=readAttribution(),lastSession=Number(saved.lastSessionAt)||0,newSession=!saved.sessionId||now-lastSession>30*60*1000;
    if(!saved.firstTouch)saved.firstTouch=touch;
    if(hasCampaignSignal(touch)||!saved.lastTouch)saved.lastTouch=touch;
    if(newSession)saved.sessionId=randomId();saved.lastSessionAt=now;
    try{localStorage.setItem(ATTRIBUTION_KEY,JSON.stringify(saved))}catch{}
    return saved;
  }
  function orderAttribution(){if(!currentConsent().marketing) return {};const saved=readAttribution();return{firstTouch:saved.firstTouch||{},lastTouch:saved.lastTouch||{},sessionId:saved.sessionId||''}}

  function isPrivateRoute(hash=location.hash){
    return hash==='#privacy-preferences' || /^#\/(?:admin|profile|checkout|payment-complete|event-quote|event-builder|studio|reset-password|forgot-password|contact|privacy-request|ticket|order|account|unsubscribe)(?:[/?]|$)/.test(hash) ||
      /^\/(?:en\/)?(?:contact|privacy-request|account|admin)(?:[/?]|$)/.test(location.pathname);
  }
  function readConsent(){
    if (sessionChoice) return sessionChoice;
    try {
      const saved=JSON.parse(localStorage.getItem(CONSENT_KEY)||'null');
      return saved?.version===CONSENT_VERSION && typeof saved.analytics==='boolean' && typeof saved.marketing==='boolean' ? saved : null;
    } catch { return null; }
  }
  function currentConsent(){return readConsent()||{version:CONSENT_VERSION,necessary:true,analytics:false,marketing:false};}
  function clearOptionalKeys(choice){
    try {
      localStorage.removeItem('arty_marketing_consent_v1');
      if(!choice.marketing||!choice.analytics)googleLanding='';
      if(!choice.marketing) localStorage.removeItem(ATTRIBUTION_KEY);
      if(!choice.analytics){localStorage.removeItem('arty_insights_visitor');sessionStorage.removeItem('arty_insights_session');}
      if(!choice.marketing&&!choice.analytics){localStorage.removeItem(PURCHASES_KEY);sessionStorage.removeItem(PENDING_KEY);}
    }catch{}
    const expire=document.cookie.split(';').map(item=>item.split('=')[0].trim()).filter(name=>
      ((!choice.marketing||!choice.analytics) && /^_gcl_/.test(name)) || (!choice.marketing && /^_fb[pc]$/.test(name)) || (!choice.analytics && /^_ga(?:_|$)|^_gid$|^_gat(?:_|$)/.test(name)));
    for(const name of expire){
      document.cookie=name+'=;Max-Age=0;Path=/';
      document.cookie=name+'=;Max-Age=0;Path=/;Domain='+location.hostname;
      if(location.hostname==='www.creationarty.com')document.cookie=name+'=;Max-Age=0;Path=/;Domain=creationarty.com';
    }
  }
  function registerConsent(choice){
    serverChoice=serverChoice.catch(()=>{}).then(()=>fetch('/api/privacy/preferences',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(choice)
    })).catch(()=>{});
    return serverChoice;
  }
  function saveConsent(next){
    const before=currentConsent();
    const consent={version:CONSENT_VERSION,necessary:true,analytics:next.analytics===true,marketing:next.marketing===true,updatedAt:new Date().toISOString()};
    sessionChoice=consent;
    try{localStorage.setItem(CONSENT_KEY,JSON.stringify(consent));}catch{}
    clearOptionalKeys(consent);
    registerConsent(consent);
    hideConsent();
    if(consent.marketing&&!before.marketing)captureAttribution();
    startProviders();
    if((consent.analytics&&!before.analytics)||(consent.marketing&&!before.marketing)){track('page_view');trackCurrentLanding();flushPendingPurchases();}
    return consent;
  }
  function trackingConfigured(){return true} // ARTY first-party analytics also requires optional consent.
  function consentCopy(){const en=typeof I18n!=='undefined'&&I18n.language?.()==='en';return en?{title:'Your privacy choices',body:'ARTY uses optional analytics and advertising technologies only with your permission. Essential site functions always remain active.',reject:'Reject optional',accept:'Accept all',manage:'Customize',save:'Save choices',analytics:'Analytics',marketing:'Advertising / remarketing'}:{title:'Vos choix de confidentialité',body:'ARTY utilise les outils de mesure d’audience et de publicité seulement avec votre permission. Les fonctions essentielles du site restent toujours actives.',reject:'Refuser les options',accept:'Tout accepter',manage:'Personnaliser',save:'Enregistrer mes choix',analytics:'Mesure d’audience',marketing:'Publicité / remarketing'} }
  function ensureConsentUi(){
    if(document.getElementById('artyConsentBanner'))return;const copy=consentCopy(),banner=document.createElement('div');banner.id='artyConsentBanner';banner.className='arty-consent-banner';banner.innerHTML=`<div><strong>${safe(copy.title)}</strong><p>${safe(copy.body)}</p></div><div class="arty-consent-actions"><button type="button" class="btn btn-ghost btn-sm" onclick="ARTYMarketing.rejectOptional()">${safe(copy.reject)}</button><button type="button" class="btn btn-ghost btn-sm" onclick="ARTYMarketing.openConsent()">${safe(copy.manage)}</button><button type="button" class="btn btn-orange btn-sm" onclick="ARTYMarketing.acceptAll()">${safe(copy.accept)}</button></div>`;document.body.append(banner);
    const modal=document.createElement('div');modal.id='artyConsentModal';modal.className='arty-consent-modal';modal.innerHTML=`<div class="arty-consent-card"><button class="modal-close" type="button" onclick="ARTYMarketing.closeConsent()">×</button><h3>${safe(copy.title)}</h3><p>${safe(copy.body)}</p>${window.ArtyLegalLinks?.links(['cookies','privacy'])||''}<label><span><strong>${safe(copy.analytics)}</strong><small>ARTY / Google Analytics 4</small></span><input type="checkbox" id="artyConsentAnalytics"></label><label><span><strong>${safe(copy.marketing)}</strong><small>Meta Pixel / remarketing</small></span><input type="checkbox" id="artyConsentMarketing"></label><button type="button" class="btn btn-orange" onclick="ARTYMarketing.saveConsentFromModal()">${safe(copy.save)}</button></div>`;document.body.append(modal);injectStyles();
  }
  function showConsentIfNeeded(){if(!trackingConfigured()||readConsent())return;ensureConsentUi();document.getElementById('artyConsentBanner')?.classList.add('show')}
  function hideConsent(){document.getElementById('artyConsentBanner')?.classList.remove('show');document.getElementById('artyConsentModal')?.classList.remove('show')}
  function safe(value){return typeof safeText==='function'?safeText(value):String(value).replace(/[&<>\"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))}

  function loadGA4(){
    const id=text(config.analytics.ga4.measurementId,40).toUpperCase();if(!config.analytics.ga4.enabled||!/^G-[A-Z0-9]+$/.test(id)||document.querySelector(`script[data-arty-ga4="${id}"]`))return;
    window.dataLayer=window.dataLayer||[];window.gtag=window.gtag||function(){window.dataLayer.push(arguments)};window.gtag('consent','default',{analytics_storage:'denied',ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied'});
    window.gtag('consent','update',googleConsent(true,currentConsent().marketing));
    window.gtag('js',new Date());window.gtag('config',id,{send_page_view:false,allow_google_signals:false,allow_ad_personalization_signals:false,page_location:googleLanding||location.origin+location.pathname,page_referrer:''});
    const script=document.createElement('script');script.async=true;script.src=`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;script.dataset.artyGa4=id;document.head.append(script);
  }
  function loadMeta(){
    const id=text(config.analytics.meta.pixelId,40);if(!config.analytics.meta.enabled||!/^[0-9]{5,25}$/.test(id)||window.fbq?.__artyInitialized)return;
    !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');
    window.fbq('set','autoConfig',false,id);
    window.fbq('consent','grant');
    window.fbq('init',id);
    window.fbq.__artyInitialized=true;
  }
  // Only the intended vendor receives its own validated click identifier.
  // Keep arbitrary query strings, contact information and private routes out of tags.
  let googleLanding='';
  function googleConsent(analytics,marketing){
    const ads=analytics&&marketing?'granted':'denied';
    return {analytics_storage:analytics?'granted':'denied',ad_storage:ads,ad_user_data:ads,ad_personalization:'denied'};
  }
  function captureAdClick(url,choice){
    if(!choice.marketing)return;
    const click=key=>{
      const value=url.searchParams.get(key)||'';
      return /^[A-Za-z0-9_-]{8,300}$/.test(value)?value:'';
    };
    const fb=click('fbclid');
    if(fb&&config.analytics.meta.enabled&&location.protocol==='https:'){
      try{
        const saved=/(?:^|;\s*)_fbc=fb\.\d\.(\d{13})\.([A-Za-z0-9_-]{8,300})(?:;|$)/.exec(document.cookie);
        const age=saved?Date.now()-Number(saved[1]):-1;
        if(saved?.[2]!==fb||age<0||age>7776000000)
          document.cookie='_fbc=fb.1.'+Date.now()+'.'+fb+'; Path=/; Max-Age=7776000; SameSite=Lax; Secure';
      }catch{}
    }
    if(choice.analytics&&config.analytics.ga4.enabled){
      const landing=new URL(url.pathname,url.origin);
      for(const key of ['gclid','gbraid','wbraid']){
        const value=click(key);
        if(value)landing.searchParams.set(key,value);
      }
      if(landing.search)googleLanding=landing.href;
    }
  }
  // Preserve the public section jump even if the storefront router starts later.
  // No free-form or repeated section values may reach advertising scripts.
  function publicEventSection(url){
    if(!/^\/(?:en\/)?events\/?$/.test(url.pathname))return '';
    const sections=url.searchParams.getAll('section');
    return sections.length===1&&['options','team','calendar','occasions'].includes(sections[0])?sections[0]:'';
  }
  function safeTagLocation(){
    if(location.hash||isPrivateRoute())return false;
    if(!location.search)return true;
    const section=publicEventSection(new URL(location.href));
    return !!section&&location.search==='?section='+section;
  }
  function cleanAdvertisingUrl(){
    if(isPrivateRoute()||location.hash||!location.search)return;
    const url=new URL(location.href);
    const allowed=new Set(['lang','gbraid','wbraid','gad_source','gad_campaignid','gad_adgroupid','utm_id','utm_source_platform','utm_source','utm_medium','utm_campaign','utm_term','utm_content','fbclid','gclid','msclkid']);
    const section=publicEventSection(url);
    if(section)allowed.add('section');
    if([...url.searchParams.keys()].some(key=>!allowed.has(key)))return;
    captureAdClick(url,currentConsent());
    url.search=section?'?section='+section:'';
    if(url.href!==location.href)history.replaceState(history.state,'',url.href);
  }
  function startProviders(){
    const choice=currentConsent(),privatePage=isPrivateRoute();
    const analytics=!privatePage&&choice.analytics;
    const marketing=!privatePage&&choice.marketing;
    const gaId=text(config.analytics.ga4.measurementId,40).toUpperCase();
    if(gaId)window['ga-disable-'+gaId]=!analytics;
    if(typeof window.gtag==='function')window.gtag('consent','update',googleConsent(analytics,marketing));
    if(typeof window.fbq==='function')window.fbq('consent',marketing?'grant':'revoke');
    // Do not boot vendor scripts on URLs that can contain customer or campaign data.
    if(analytics||marketing)cleanAdvertisingUrl();
    if(safeTagLocation()){
      if(analytics)loadGA4();
      if(marketing)loadMeta();
    }
    providersStarted=providersStarted||!!document.querySelector('script[data-arty-ga4]')||!!window.fbq?.__artyInitialized;
  }
  function metaEventName(name){return({page_view:'PageView',view_item:'ViewContent',view_event:'ViewContent',add_to_cart:'AddToCart',begin_checkout:'InitiateCheckout',lead:'Lead',generate_lead:'Lead',purchase:'Purchase'})[name]||''}
  function testingMeta(){
    try{return Number(sessionStorage.getItem('arty_meta_test_until'))>Date.now()&&currentUser?.role==='admin';}
    catch{return false}
  }
  function track(name,payload={},only=null){
    const consent=currentConsent();
    if(isPrivateRoute()||(!consent.analytics&&!consent.marketing))return null;
    const event={event:name,content_id:payload.content_id,item_id:payload.item_id,
      value:Number.isFinite(payload.value)?payload.value:undefined,currency:'CAD',quantity:payload.quantity,
      arty_event_id:payload.arty_event_id||randomId(),page_location:location.origin+location.pathname};
    const delivered=[];
    if(consent.analytics&&(!only||only.includes('ga'))){
      window.dispatchEvent(new CustomEvent('arty:marketing-event',{detail:event}));
      if(config.analytics.ga4.enabled&&typeof window.gtag==='function'){
        const gaPayload={...event,transaction_id:payload.transaction_id,items:payload.items};delete gaPayload.arty_event_id;
        if(name==='page_view'&&googleLanding&&consent.marketing){
          gaPayload.page_location=googleLanding;
          googleLanding='';
        }
        if(name==='generate_lead')gaPayload.lead_source='event_request';
        window.gtag('event',name,gaPayload);delivered.push('ga');
      }
    }
    const metaName=metaEventName(name);
    if(metaName&&consent.marketing&&(!only||only.includes('meta'))&&config.analytics.meta.enabled&&window.fbq?.__artyInitialized){
      const metaPayload=window.ARTYPurchase.metaPayload(payload);
      if((config.analytics.meta.serverEvents||testingMeta()) && ['PageView','ViewContent','AddToCart','InitiateCheckout'].includes(metaName)){
        serverChoice.then(()=>{
          if(!currentConsent().marketing)return;
          return fetch('/api/marketing/meta-events',{method:'POST',keepalive:true,referrerPolicy:'no-referrer',
            headers:testingMeta()?authH():{'Content-Type':'application/json'},
            body:JSON.stringify({name:metaName,id:event.arty_event_id,data:metaPayload})});
        }).catch(()=>{});
      }
      window.fbq('track',metaName,metaPayload,{eventID:event.arty_event_id});delivered.push('meta');
    }
    return {...event,delivered};
  }
  // Keep checkout private. Queue only the sanitized paid receipt, never customer data.
  // Flush once the buyer returns to a clean public URL; use the stable Stripe-order event ID.
  function pendingPurchases(){
    try{const rows=JSON.parse(sessionStorage.getItem(PENDING_KEY)||'[]');return Array.isArray(rows)?rows:[]}catch{return []}
  }
  function flushPendingPurchases(){
    if(!safeTagLocation())return;
    const consent=currentConsent();
    let seen={};
    try{seen=JSON.parse(localStorage.getItem(PURCHASES_KEY)||'{}')||{};}catch{}
    const remaining=[];
    for(const row of pendingPurchases()){
      if(!row?.payload||Date.now()-row.at>24*60*60*1000)continue;
      const payload=row.payload;
      const wanted=row.providers.filter(p=>(p==='meta'?consent.marketing:consent.analytics)&&!(seen[payload.transaction_id]||[]).includes(p));
      const sent=wanted.length?(track('purchase',payload,wanted)?.delivered||[]):[];
      seen[payload.transaction_id]=[...new Set([...(seen[payload.transaction_id]||[]),...sent])];
      const unsent=wanted.filter(p=>!sent.includes(p));
      if(unsent.length)remaining.push({...row,providers:unsent});
    }
    try{localStorage.setItem(PURCHASES_KEY,JSON.stringify(Object.fromEntries(Object.entries(seen).slice(-100))));sessionStorage.setItem(PENDING_KEY,JSON.stringify(remaining.slice(-20)));}catch{}
  }
  function reportConfirmedPurchase(order){
    // Match the server's 24-hour receipt window. Old Stripe returns must
    // not become new purchases after local storage is cleared.
    const age=Date.now()-Date.parse(order?.paidAt);
    if(!Number.isFinite(age)||age< -300000||age>86400000)return false;
    const payload=window.ARTYPurchase?.buildPurchasePayload?.(order);
    if(!payload)return false;
    const consent=currentConsent(),providers=[];
    if(consent.marketing&&config.analytics.meta.enabled)providers.push('meta');
    if(consent.analytics&&config.analytics.ga4.enabled)providers.push('ga');
    if(!providers.length)return false;
    try{
      const pending=pendingPurchases().filter(row=>row.payload?.transaction_id!==payload.transaction_id);
      pending.push({payload,providers,at:Date.now()});
      sessionStorage.setItem(PENDING_KEY,JSON.stringify(pending.slice(-20)));
      flushPendingPurchases();return true;
    }catch{return false}
  }
  function itemPayload(kind,entity,qty=1){return{content_id:contentId(kind,entity.id),item_id:contentId(kind,entity.id),content_category:kind,value:(Number(entity.price)||0)*qty,currency:'CAD',quantity:qty}}
  function trackEntityView(kind,entity){
    if(!entity)return;
    const key=kind+':'+entity.id+':'+location.pathname+':'+location.hash;
    if(seenViews.has(key))return;
    const result=track(kind==='event'?'view_event':'view_item',itemPayload(kind,entity));
    if(result?.delivered?.length)seenViews.add(key);
  }
  function trackCurrentLanding(){
    const route=typeof artyRoute==='function'?artyRoute():location.hash;
    const match=route.match(/^#\/(product|event)\/(\d+)/);
    if(match){const list=match[1]==='event'?allEvents:allKits;trackEntityView(match[1],(list||[]).find(item=>String(item.id)===match[2]));}
  }

  function wrapSiteEvents(){
    if(window.__ARTY_MARKETING_WRAPPED__)return;window.__ARTY_MARKETING_WRAPPED__=true;
    if(typeof window.renderProductPage==='function'){const original=window.renderProductPage;window.renderProductPage=async function(id,...rest){const result=await original.call(this,id,...rest),entity=(allKits||[]).find(item=>String(item.id)===String(id));if(entity){updateDocumentMeta('product',entity);trackEntityView('product',entity)}return result}}
    if(typeof window.renderEventPage==='function'){const original=window.renderEventPage;window.renderEventPage=function(id,...rest){const result=original.call(this,id,...rest),entity=(allEvents||[]).find(item=>String(item.id)===String(id));if(entity){updateDocumentMeta('event',entity);trackEntityView('event',entity)}return result}}
    if(typeof window.addToCart==='function'){const original=window.addToCart;window.addToCart=function(id,...rest){const before=clone(cart),result=original.call(this,id,...rest),payload=window.ARTYPurchase.addedCartPayload(before,cart,'product',id);if(result!==false&&payload.num_items)track('add_to_cart',payload);return result}}
    if(typeof window.confirmBooking==='function'){const original=window.confirmBooking;window.confirmBooking=function(...args){const eid=document.getElementById('bookingModal')?.dataset.eid,before=clone(cart),result=original.apply(this,args),payload=window.ARTYPurchase.addedCartPayload(before,cart,'event',eid);if(payload.num_items)track('add_to_cart',payload);return result}}
    if(typeof window.goToCheckout==='function'){const original=window.goToCheckout;window.goToCheckout=function(...args){const payload=window.ARTYPurchase.cartPayload(cart);if(payload.num_items)track('begin_checkout',payload);return original.apply(this,args)}}

  }


  // A quote is only a lead after the server accepts it. Start a fresh document
  // without the form, its input values, query or hash. Never pass the reference to a tag.
  const LEAD_KEY='arty_event_receipt_v1';
  function openEventReceipt(data){
    const choice=currentConsent();
    if(data?.success!==true||typeof data.reference!=='string'||!/^EVT-[A-Z0-9]{1,20}$/.test(data.reference)||location.hash!=='#/event-builder')return false;
    const ga=choice.analytics&&config.analytics.ga4.enabled;
    const meta=choice.marketing&&config.analytics.meta.enabled;
    if(!ga&&!meta)return false;
    try{
      const metaEventId=meta?data.metaEventId:undefined;
      sessionStorage.setItem(LEAD_KEY,JSON.stringify({reference:data.reference,at:Date.now(),ga,meta,metaEventId}));
      location.replace((I18n.language()==='en'?'/en':'')+'/events');
      return true;
    }catch{try{sessionStorage.removeItem(LEAD_KEY);}catch{}return false;}
  }
  function takeEventReceipt(){
    try{
      const raw=sessionStorage.getItem(LEAD_KEY);
      if(!raw)return null;
      sessionStorage.removeItem(LEAD_KEY);
      if(location.hash||location.search||!/^\/(?:en\/)?events\/?$/.test(location.pathname))return null;
      const value=JSON.parse(raw);
      if(typeof value.reference!=='string'||!/^EVT-[A-Z0-9]{1,20}$/.test(value.reference)||!Number.isFinite(value.at)||Math.abs(Date.now()-value.at)>120000)return null;
      return value;
    }catch{return null;}
  }
  let receipt=takeEventReceipt();
  const eventReference=receipt?.reference;
  function flushEventReceipt(){
    if(!receipt||isPrivateRoute()||location.hash||location.search)return;
    const providers=[];
    if(receipt.ga===true)providers.push('ga');
    if(receipt.meta===true)providers.push('meta');
    const id=receipt.metaEventId;
    receipt=null;
    const payload=typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)?{arty_event_id:id}:{};
    track('generate_lead',payload,providers);
  }
  function interceptOrderAttribution(){
    if(typeof window.artyFetch!=='function'||window.artyFetch.__marketingWrapped)return;const original=window.artyFetch;
    const wrapped=async function(input,options={}){
      const path=typeof input==='string'?input.split('?')[0]:'',method=String(options.method||'GET').toUpperCase();
      const attributedPost=method==='POST'&&['/api/orders','/api/event-requests','/api/contact'].includes(path);
      if(attributedPost&&typeof options.body==='string'){
        try{
          const body=JSON.parse(options.body);
          delete body.marketingAttribution;
          delete body.metaLeadReceipt;
          if(currentConsent().marketing){
            await serverChoice;
            if(currentConsent().marketing){
              body.marketingAttribution=orderAttribution();
              if(path==='/api/event-requests'&&location.hash==='#/event-builder'&&config.analytics.meta.enabled)
                body.metaLeadReceipt=true;
            }
          }
          options={...options,body:JSON.stringify(body)};
        }catch{}
      }
      const response=await original.call(this,input,options);
      if(response?.ok&&method==='POST'&&path==='/api/contact')track('lead',{lead_type:'contact',currency:'CAD'});
      if(response?.ok&&method==='POST'&&path==='/api/stripe/confirm-order'){
        try{const confirmed=await response.clone().json();if(confirmed?.success===true&&confirmed.stripeStatus==='succeeded')reportConfirmedPurchase(confirmed.order)}catch(error){console.warn('ARTY purchase receipt:',error?.message||error)}
      }
      return response;
    };wrapped.__marketingWrapped=true;window.artyFetch=wrapped;
  }

  let adminEntities=null,adminView='all';
  function pageEntities(){if(adminEntities)return adminEntities;return[{kind:'product',title:'Produits',items:Array.isArray(allKits)?allKits:[]},{kind:'event',title:'Événements',items:Array.isArray(allEvents)?allEvents:[]},{kind:'collection',title:'Catégories',items:Array.isArray(allCategories)?allCategories:[]}]}
  function marketingRow(kind,entity){const override=overrideFor(kind,entity.id),url=publicUrl(kind,entity),id=String(entity.id),name=entityName(kind,entity);return `<details class="marketing-page-row" data-marketing-page data-kind="${kind}" data-id="${safe(id)}"><summary><span><strong>${safe(name)}</strong><small>${safe(contentId(kind,id))}</small></span><button type="button" class="btn btn-ghost btn-sm" onclick="event.preventDefault();event.stopPropagation();ARTYMarketing.copy('${safe(url)}')">Copier le lien</button></summary><div class="marketing-page-fields"><div class="marketing-public-url"><code>${safe(url)}</code></div><div class="form-row"><div class="form-group"><label>URL / slug personnalisé</label><input data-page-field="slug" value="${safe(override.slug||'')}" placeholder="${safe(entitySlug(kind,entity))}"></div><div class="form-group"><label>Image sociale (URL)</label><input data-page-field="image" value="${safe(override.image||'')}" placeholder="${safe(entity.image||config.defaultSocialImage)}"></div></div><div class="form-group"><label>Titre Facebook / Google</label><input data-page-field="title" value="${safe(override.title||'')}" placeholder="${safe(`${name} | ${config.brandName}`)}"></div><div class="form-group"><label>Description sociale / SEO</label><textarea data-page-field="description" rows="2" placeholder="Description du produit, de l’événement ou de la catégorie">${safe(override.description||'')}</textarea></div></div></details>`}
  function campaignDestinations(){const out=[];pageEntities().forEach(group=>group.items.forEach(entity=>out.push({label:`${group.title} — ${entityName(group.kind,entity)}`,url:publicUrl(group.kind,entity)})));return out}
  function attributionSummary(){
    const rows=new Map();(Array.isArray(adminOrders)?adminOrders:[]).filter(order=>!order.isTest&&order.paymentStatus==='paid'&&order.refundStatus!=='refunded').forEach(order=>{const touch=order.marketingAttribution?.lastTouch||order.marketingAttribution?.firstTouch;if(!touch)return;const source=touch.source||'direct',campaign=touch.campaign||'—',key=`${source}|${campaign}`,current=rows.get(key)||{source,campaign,orders:0,revenue:0};current.orders+=1;current.revenue+=Number(order.total)||0;rows.set(key,current)});
    const list=[...rows.values()].sort((a,b)=>b.revenue-a.revenue);if(!list.length)return '<div class="marketing-empty">Les nouvelles commandes commenceront à enregistrer leur source/campagne automatiquement.</div>';
    return `<div class="marketing-attribution-table"><div class="head"><span>Source</span><span>Campagne</span><span>Commandes</span><span>Ventes</span></div>${list.slice(0,20).map(row=>`<div><span>${safe(row.source)}</span><span>${safe(row.campaign)}</span><span>${row.orders}</span><strong>${I18n.currency(row.revenue.toFixed(2))}</strong></div>`).join('')}</div>`;
  }
  function canManageMarketingAdmin(){
    return currentUser?.role==='admin'||(currentUser?.role==='staff'&&Array.isArray(currentUser?.permissions)&&currentUser.permissions.includes('marketing'));
  }
  function ensureAdminScaffold(){
    if(!canManageMarketingAdmin()){
      document.querySelector('[data-admin-marketing-tab]')?.remove();
      const existing=document.getElementById('adminMarketingPanel');if(existing)existing.style.display='none';
      return;
    }
    const tabs=document.querySelector('.admin-tabs');if(tabs&&!tabs.querySelector('[data-admin-marketing-tab]')){const button=document.createElement('button');button.type='button';button.className='admin-tab';button.dataset.adminMarketingTab='true';button.dataset.adminTabKey='marketing';button.textContent='Marketing';button.onclick=()=>switchAdminTab('marketing',button);tabs.append(button)}
    if(!document.getElementById('adminMarketingPanel')){const panel=document.createElement('div');panel.id='adminMarketingPanel';panel.style.display='none';(document.getElementById('adminCommercePanel')||document.getElementById('adminAnnouncementPanel'))?.insertAdjacentElement('afterend',panel)}
  }
  async function loadMarketingConfig(admin=false,strict=false){try{const response=await artyFetch(admin?'/api/admin/marketing-config':'/api/marketing-config',{headers:admin?authH():undefined,cache:'no-store'});if(!response.ok)throw Error('Marketing configuration unavailable');const value=await response.json();if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid marketing configuration');config=normalizeConfig(value)}catch(error){if(strict)throw error}return config}
  async function loadAdminEntities(){
    const sources=[['product','Produits','/api/kits?lang=fr'],['event','Événements','/api/events?lang=fr'],['collection','Catégories','/api/categories?lang=fr']];
    return Promise.all(sources.map(async ([kind,title,path])=>{const r=await artyFetch(path,{cache:'no-store'});if(!r.ok)throw Error('Campaign destinations unavailable');const items=await r.json();if(!Array.isArray(items))throw Error('Invalid campaign destinations');return {kind,title,items};}));
  }
  window.renderAdminMarketing=async function(view='all'){
    if(!canManageMarketingAdmin())throw Error('Forbidden');
    ensureAdminScaffold();adminView=view;
    await loadMarketingConfig(true,true);adminEntities=view==='tracking'?[]:await loadAdminEntities();
    const panel=document.getElementById('adminMarketingPanel');if(!panel)return;const destinations=campaignDestinations();
    panel.innerHTML=`<div class="marketing-admin-head"><div><span>Acquisition & mesure</span><h3>Marketing</h3><p>Préparez les liens publicitaires, les aperçus sociaux, l’attribution des ventes et les futures connexions GA4 / Meta.</p></div><span class="marketing-ready-badge">Infrastructure prête</span></div>
    <div class="marketing-admin-grid"><section class="admin-form-card" data-marketing-area="seo"><div class="admin-form-head"><div><h3>Configuration du site</h3><p>Ces valeurs contrôlent les liens canoniques et les aperçus partagés.</p></div></div><div class="form-group"><label>URL officielle</label><input id="marketingSiteUrl" value="${safe(config.siteUrl)}"></div><div class="form-group"><label>Titre par défaut</label><input id="marketingDefaultTitle" value="${safe(config.defaultTitle)}"></div><div class="form-group"><label>Description par défaut</label><textarea id="marketingDefaultDescription" rows="3">${safe(config.defaultDescription)}</textarea></div><div class="form-group"><label>Image sociale par défaut</label><input id="marketingDefaultImage" value="${safe(config.defaultSocialImage)}"></div></section>
    <section class="admin-form-card" data-marketing-area="tracking"><div class="admin-form-head"><div><h3>Google & Meta</h3><p>Vous pouvez enregistrer les identifiants maintenant ou plus tard. Rien ne se charge tant que l’outil n’est pas activé et accepté par le visiteur.</p></div></div><div class="form-row"><div class="form-group"><label>GA4 Measurement ID</label><input id="marketingGa4Id" value="${safe(config.analytics.ga4.measurementId||'')}" placeholder="G-XXXXXXXXXX"></div><label class="catalog-check marketing-enable"><input type="checkbox" id="marketingGa4Enabled" ${config.analytics.ga4.enabled?'checked':''}> Activer GA4</label></div><div class="form-row"><div class="form-group"><label>Meta Pixel ID</label><input id="marketingMetaId" value="${safe(config.analytics.meta.pixelId||'')}" placeholder="123456789..."></div><label class="catalog-check marketing-enable"><input type="checkbox" id="marketingMetaEnabled" ${config.analytics.meta.enabled?'checked':''}> Activer Meta Pixel</label></div><div class="form-group"><label>Google Search Console — balise de vérification</label><input id="marketingGoogleVerification" value="${safe(config.verification.google||'')}" placeholder="Valeur content de la balise Google"></div><div class="form-group"><label>Meta — vérification du domaine</label><input id="marketingFacebookVerification" value="${safe(config.verification.facebook||'')}" placeholder="Valeur content de la balise Meta"></div><div class="marketing-note">Meta Conversions API utilise un jeton sécurisé côté serveur (Render). Le jeton ne sera jamais placé dans le navigateur ou dans cette page Admin.</div></section></div>
    <section class="admin-form-card marketing-campaign-card" data-marketing-area="campaignLinks"><div class="admin-form-head"><div><h3>Générateur de lien de campagne</h3><p>Créez un lien de suivi vers une page ARTY. La destination choisit la page à ouvrir; le nom de campagne sert seulement à reconnaître les résultats dans vos statistiques.</p></div></div><div class="form-row"><div class="form-group"><label>Destination</label><select id="marketingCampaignDestination">${destinations.map((item,index)=>`<option value="${safe(item.url)}" ${index===0?'selected':''}>${safe(item.label)}</option>`).join('')}</select></div><div class="form-group"><label>Plateforme / source</label><input id="marketingCampaignSource" value="facebook" placeholder="facebook, instagram, google, email"></div></div><div class="form-row"><div class="form-group"><label>Type de trafic</label><input id="marketingCampaignMedium" value="paid_social" placeholder="paid_social, organic_social, email"></div><div class="form-group"><label>Nom de campagne (suivi interne)</label><input id="marketingCampaignName" placeholder="art_brunch_octobre"></div><div class="form-group"><label>Contenu (optionnel)</label><input id="marketingCampaignContent" placeholder="publication_01"></div></div><div class="marketing-note">Le nom de campagne ne change jamais la page de destination. Il sert uniquement à identifier la campagne dans les statistiques.</div><div class="marketing-campaign-output"><input id="marketingCampaignOutput" readonly><button type="button" class="btn btn-ghost btn-sm" onclick="ARTYMarketing.openCampaign()">Tester le lien</button><button type="button" class="btn btn-orange btn-sm" onclick="ARTYMarketing.copyCampaign()">Copier</button></div></section>
    <section class="admin-form-card" data-marketing-area="seo"><div class="admin-form-head"><div><h3>Pages prêtes pour la publicité</h3><p>Chaque produit, événement et catégorie possède un lien public stable, un identifiant marketing et des métadonnées personnalisables.</p></div></div>${pageEntities().map(group=>`<div class="marketing-page-group"><h4>${safe(group.title)}</h4>${group.items.map(entity=>marketingRow(group.kind,entity)).join('')||'<p class="admin-muted">Aucun élément.</p>'}</div>`).join('')}</section>
    <div class="marketing-admin-save"><button type="button" class="btn btn-orange" onclick="saveAdminMarketing()">Sauvegarder le marketing</button></div>`;
    if(currentUser?.role==='admin'){
      const button=document.createElement('button');
      button.type='button';button.className='btn btn-orange';
      const en=typeof I18n!=='undefined'&&I18n.language?.()==='en';
      button.textContent=en?'Test Meta for 15 minutes':'Tester Meta pendant 15 minutes';
      button.onclick=async()=>{
        if(!currentConsent().marketing)return alert(en?'Accept marketing cookies first.':'Acceptez d’abord les témoins marketing.');
        button.disabled=true;
        try{
          const reply=await artyFetch('/api/admin/marketing/meta-test',{method:'POST',headers:authH(),body:'{}'});
          if(!reply.ok)throw Error();
          sessionStorage.setItem('arty_meta_test_until',String((await reply.json()).until));
          location.assign('/');
        }catch{button.disabled=false;alert(en?'Test unavailable. Check the Pixel and Render settings.':'Test indisponible. Vérifiez le pixel et les paramètres Render.');}
      };
      panel.querySelector('[data-marketing-area="tracking"] .marketing-note')?.append(' ',button);
    }
    window.ARTYAdminContent?.decorateMarketing(panel,view);
    injectStyles();['marketingCampaignDestination','marketingCampaignSource','marketingCampaignMedium','marketingCampaignName','marketingCampaignContent'].forEach(id=>document.getElementById(id)?.addEventListener('input',updateCampaignOutput));document.getElementById('marketingCampaignDestination')?.addEventListener('change',updateCampaignOutput);updateCampaignOutput();
  };
  function pageUpdates(){const updates=[];document.querySelectorAll('#adminMarketingPanel [data-marketing-page]').forEach(row=>{const id=row.dataset.id,kind=keyForKind(row.dataset.kind),value={};row.querySelectorAll('[data-page-field]').forEach(input=>value[input.dataset.pageField]=input.value.trim());const prior=config.pages?.[kind]?.[id]||{};if(Object.entries(value).some(([key,v])=>v!==String(prior[key]||'')))updates.push({kind,id,value});});return updates;}
  function collectPageOverrides(){const pages=clone(config.pages);for(const row of pageUpdates()){if(Object.values(row.value).some(Boolean))pages[row.kind][row.id]=row.value;else delete pages[row.kind][row.id];}return pages;}
  window.saveAdminMarketing=async function(){
    if(!canManageMarketingAdmin())return;
    const payload={version:1,siteUrl:document.getElementById('marketingSiteUrl')?.value.trim()||config.siteUrl,brandName:config.brandName,defaultTitle:document.getElementById('marketingDefaultTitle')?.value.trim()||FALLBACK.defaultTitle,defaultDescription:document.getElementById('marketingDefaultDescription')?.value.trim()||FALLBACK.defaultDescription,defaultSocialImage:document.getElementById('marketingDefaultImage')?.value.trim()||FALLBACK.defaultSocialImage,verification:{google:document.getElementById('marketingGoogleVerification')?.value.trim()||'',facebook:document.getElementById('marketingFacebookVerification')?.value.trim()||''},analytics:{ga4:{enabled:!!document.getElementById('marketingGa4Enabled')?.checked,measurementId:document.getElementById('marketingGa4Id')?.value.trim()||''},meta:{enabled:!!document.getElementById('marketingMetaEnabled')?.checked,pixelId:document.getElementById('marketingMetaId')?.value.trim()||''}},consent:config.consent,pages:collectPageOverrides()};
    if(adminView==='campaignLinks'||adminView==='marketing')return;
    const scoped=adminView==='seo'||adminView==='tracking';
    const body=adminView==='seo'?{scope:'seo',siteUrl:payload.siteUrl,defaultTitle:payload.defaultTitle,defaultDescription:payload.defaultDescription,defaultSocialImage:payload.defaultSocialImage,pageUpdates:pageUpdates()}:adminView==='tracking'?{scope:'tracking',analytics:payload.analytics,verification:payload.verification}:payload;
    const button=document.querySelector('#adminMarketingPanel .marketing-admin-save button');if(button?.disabled)return;if(button)button.disabled=true;
    window.ARTYAdminContent?.setSaving(true);
    try{const response=await artyFetch('/api/admin/marketing-config',{method:scoped?'PATCH':'PUT',headers:authH(),body:JSON.stringify(body)}),data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'Erreur');config=normalizeConfig(data.config||payload);window.ARTYAdminContent?.markSaved(adminView);showToast(I18n.language()==='en'?'Settings saved':'Paramètres sauvegardés','success');await renderAdminMarketing(adminView)}catch(error){showToast(error.message||'Erreur','error')}finally{if(button)button.disabled=false;window.ARTYAdminContent?.setSaving(false);}
  };
  function updateCampaignOutput(){const base=document.getElementById('marketingCampaignDestination')?.value||'',source=document.getElementById('marketingCampaignSource')?.value.trim(),medium=document.getElementById('marketingCampaignMedium')?.value.trim(),campaign=document.getElementById('marketingCampaignName')?.value.trim(),content=document.getElementById('marketingCampaignContent')?.value.trim(),output=document.getElementById('marketingCampaignOutput');if(!output||!base)return;try{const url=new URL(base);if(source)url.searchParams.set('utm_source',source);if(medium)url.searchParams.set('utm_medium',medium);if(campaign)url.searchParams.set('utm_campaign',campaign);if(content)url.searchParams.set('utm_content',content);output.value=url.toString()}catch{output.value=base}}

  function injectStyles(){if(document.getElementById('artyMarketingStyles'))return;const style=document.createElement('style');style.id='artyMarketingStyles';style.textContent=`
    .marketing-admin-head{display:flex;justify-content:space-between;gap:20px;align-items:end;margin:8px 0 18px}.marketing-admin-head>div>span{font-size:.76rem;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:var(--teal)}.marketing-admin-head h3{font-size:1.55rem;margin:3px 0}.marketing-admin-head p{color:var(--muted);margin:0;max-width:780px}.marketing-ready-badge{background:rgba(27,154,170,.1);color:var(--teal);font-size:.78rem;font-weight:800;padding:8px 12px;border-radius:999px;white-space:nowrap}.marketing-admin-grid{display:grid;grid-template-columns:1fr 1fr;gap:18px}.marketing-enable{align-self:end;margin-bottom:13px}.marketing-note,.marketing-empty{padding:12px 14px;border-radius:12px;background:rgba(27,154,170,.07);font-size:.84rem;color:var(--muted)}.marketing-campaign-card{margin-top:18px}.marketing-campaign-output{display:flex;gap:10px}.marketing-campaign-output input{flex:1;font-family:monospace;font-size:.82rem}.marketing-attribution-table{display:grid;gap:0;border:1px solid rgba(50,45,38,.08);border-radius:12px;overflow:hidden}.marketing-attribution-table>div{display:grid;grid-template-columns:1fr 1.5fr 100px 120px;gap:10px;padding:10px 12px;border-bottom:1px solid rgba(50,45,38,.07);align-items:center}.marketing-attribution-table>div:last-child{border-bottom:0}.marketing-attribution-table .head{font-size:.76rem;font-weight:800;background:rgba(27,154,170,.06);text-transform:uppercase;letter-spacing:.04em}.marketing-page-group{margin-top:22px}.marketing-page-group>h4{margin:0 0 8px}.marketing-page-row{border:1px solid rgba(50,45,38,.09);border-radius:12px;margin-bottom:8px;background:#fff}.marketing-page-row summary{cursor:pointer;display:flex;justify-content:space-between;gap:14px;align-items:center;padding:12px 14px;list-style:none}.marketing-page-row summary::-webkit-details-marker{display:none}.marketing-page-row summary>span{display:grid}.marketing-page-row summary small{color:var(--muted);font-size:.72rem;font-family:monospace}.marketing-page-fields{padding:4px 14px 14px;border-top:1px solid rgba(50,45,38,.07)}.marketing-public-url{margin:10px 0;padding:9px 11px;border-radius:9px;background:rgba(27,154,170,.05);overflow:auto}.marketing-public-url code{font-size:.78rem}.marketing-admin-save{display:flex;justify-content:flex-end;margin:18px 0 6px}.arty-consent-banner{position:fixed;left:18px;right:18px;bottom:18px;z-index:10000;background:#fff;border:1px solid rgba(50,45,38,.12);box-shadow:0 18px 50px rgba(20,20,20,.18);border-radius:16px;padding:16px 18px;display:none;gap:20px;align-items:center;justify-content:space-between}.arty-consent-banner.show{display:flex}.arty-consent-banner p{margin:4px 0 0;color:var(--muted);font-size:.85rem;max-width:760px}.arty-consent-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}.arty-consent-modal{position:fixed;inset:0;z-index:10001;background:rgba(0,0,0,.45);display:none;place-items:center;padding:20px}.arty-consent-modal.show{display:grid}.arty-consent-card{position:relative;background:#fff;width:min(520px,100%);border-radius:18px;padding:24px}.arty-consent-card>p{color:var(--muted)}.arty-consent-card label{display:flex;justify-content:space-between;gap:20px;padding:13px 0;border-top:1px solid rgba(50,45,38,.08)}.arty-consent-card label span{display:grid}.arty-consent-card label small{color:var(--muted)}.arty-consent-card>.btn{width:100%;justify-content:center;margin-top:12px}@media(max-width:900px){.marketing-admin-grid{grid-template-columns:1fr}.marketing-attribution-table>div{grid-template-columns:1fr 1fr}.marketing-attribution-table .head span:nth-child(n+3){display:none}.arty-consent-banner{align-items:stretch;flex-direction:column}}@media(max-width:640px){.marketing-admin-head{align-items:flex-start;flex-direction:column}.marketing-campaign-output{flex-direction:column}.marketing-page-row summary{align-items:flex-start;flex-direction:column}.arty-consent-actions{justify-content:stretch}.arty-consent-actions .btn{flex:1}.arty-consent-banner{left:10px;right:10px;bottom:10px}}`;
    document.head.append(style)}

  const originalSwitch=window.switchAdminTab;if(typeof originalSwitch==='function')window.switchAdminTab=function(tab,button){
    ensureAdminScaffold();
    const marketingPanel=document.getElementById('adminMarketingPanel');
    if(tab==='marketing'){
      if(!canManageMarketingAdmin())return;
      try{window.closeAdminOrderDetail?.()}catch{}
      document.querySelectorAll('.admin-tab').forEach(item=>item.classList.remove('active'));
      if(button)button.classList.add('active');
      document.querySelectorAll('#page-admin [id^="admin"][id$="Panel"]').forEach(panel=>panel.style.display='none');
      if(marketingPanel)marketingPanel.style.display='block';
      return renderAdminMarketing();
    }
    if(marketingPanel)marketingPanel.style.display='none';
    return originalSwitch.call(this,tab,button);
  };
  const originalAdminLoad=window.loadAdminData;if(typeof originalAdminLoad==='function')window.loadAdminData=async function(...args){const result=await originalAdminLoad.apply(this,args);ensureAdminScaffold();return result};

  window.ARTYMarketing={
    openEventReceipt,eventReference,track,hasPendingPurchase:()=>pendingPurchases().length>0,analyticsEnabled:()=>!isPrivateRoute()&&currentConsent().analytics,registerChoice:()=>serverChoice,
    contentId,publicUrl:(kind,id)=>{const list=kind==='event'?allEvents:kind==='collection'||kind==='category'?allCategories:allKits;const entity=(list||[]).find(item=>String(item.id)===String(id));return entity?visitorUrl(kind,entity):''},getAttribution:orderAttribution,
    copy:async value=>{try{await navigator.clipboard.writeText(value);showToast?.('Lien copié','success')}catch{prompt('Copier le lien',value)}},
    copyCampaign:()=>{updateCampaignOutput();const value=document.getElementById('marketingCampaignOutput')?.value||'';return window.ARTYMarketing.copy(value)},
    openCampaign:()=>{updateCampaignOutput();const value=document.getElementById('marketingCampaignOutput')?.value||'';if(value)window.open(value,'_blank','noopener')},
    enterPrivateRoute:hash=>{
      if(!providersStarted||!isPrivateRoute(hash))return false;
      startProviders();
      location.reload();
      return true;
    },
    acceptAll:()=>saveConsent({analytics:true,marketing:true}),rejectOptional:()=>saveConsent({analytics:false,marketing:false}),
    openConsent:()=>{ensureConsentUi();const consent=currentConsent();document.getElementById('artyConsentAnalytics').checked=!!consent.analytics;document.getElementById('artyConsentMarketing').checked=!!consent.marketing;document.getElementById('artyConsentModal').classList.add('show')},closeConsent:()=>document.getElementById('artyConsentModal')?.classList.remove('show'),
    saveConsentFromModal:()=>saveConsent({analytics:!!document.getElementById('artyConsentAnalytics')?.checked,marketing:!!document.getElementById('artyConsentMarketing')?.checked})
  };

  async function init(){
    const choice=currentConsent();
    clearOptionalKeys(choice);
    if(readConsent())registerConsent(choice);
    if(choice.marketing)captureAttribution();
    interceptOrderAttribution();wrapSiteEvents();
    await loadMarketingConfig(false);
    injectStyles();showConsentIfNeeded();startProviders();track('page_view');trackCurrentLanding();flushPendingPurchases();flushEventReceipt();
    if(location.hash==='#privacy-preferences')window.ARTYMarketing.openConsent();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>setTimeout(init,0));else setTimeout(init,0);
  window.addEventListener('storage',event=>{
    if(event.key!==CONSENT_KEY&&event.key!==null)return;
    sessionChoice=null;
    const choice=currentConsent();
    clearOptionalKeys(choice);
    registerConsent(choice);
    startProviders();flushPendingPurchases();
  });
  window.addEventListener('hashchange',()=>setTimeout(()=>{startProviders();track('page_view');trackCurrentLanding();flushPendingPurchases();},80));
})();
