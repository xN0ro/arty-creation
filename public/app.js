/* Arty! — Application v3 */
let marketingSignup=null;
let currentUser=null,authToken=null,allKits=[],allEvents=[],allCategories=[],allBundles=[],cart=[],currentFilter='all',googleClientId='',adminEvents=[],adminBookings=[],eventRequests=[],adminOrders=[];
let paymentProvider='not_connected',stripeMode='test',stripePublishableKey='',stripeConfigured=false,ticketPaymentsConfigured=false,stripeInstance=null,stripeElements=null,currentStripeOrder=null,currentStripePayment=null;
let ticketSeatHoldTimer=null,stripePaymentInProgress=false;
let bundleDealRules=[],bundleBuilderState={people:10,customText:'',selected:{},purpose:'group'},eventBuilderState={step:1,eventName:'',guests:10,date:'',eventTime:'',address:{line1:'',city:'',province:'QC',postal:'',country:'Canada'},hostName:'',email:'',phone:'',notes:'',contactPreference:'email',servicePath:'inventory',selected:{},customKit:{size:'moyen',quantity:10,notes:''},expertBrief:''};
let catalogFilters={category:'all',stock:'all',search:'',priceMin:'',priceMax:'',sort:'featured'};
let siteAnnouncement={enabled:false,message:''},transactionalEmailConfigured=false,ticketEmailConfigured=false,lastTicketEmailStatus='',adminGuestEventId='';
let eventCustomSourceData='',eventCustomTraceData='',eventStudioDesign=null,eventStudioDraftState=null,eventQuoteConfirmation=null,currentEventQuoteToken='',currentEventQuote=null,eventQuoteStripe=null,eventQuoteElements=null,eventQuotePaymentIntentId='';
let partyCalendarMonth='',partyCalendarSelectedDate='';
let artyScrollObserver=null;
let artyDeferredAboutData=false;

document.addEventListener('DOMContentLoaded',async()=>{
  document.addEventListener('mousedown',e=>{
    if(!e.target.closest('input, textarea, select, [contenteditable="true"]')){
      const a=document.activeElement;
      if(a && a!==document.body && typeof a.blur==='function') a.blur();
    }
  });
  authToken=localStorage.getItem('arty_token');
  const u=localStorage.getItem('arty_user'); if(u) currentUser=JSON.parse(u);
  const c=localStorage.getItem('arty_cart'); if(c) cart=JSON.parse(c);
  const route=artyRoute();
  const isShop=/^#\/(?:paintings(?:\?|$)|product\/)/.test(route);
  const initial=window.__ARTY_MARKETING_LANDING__?.shop;
  const setup=prepareStorefrontConfig();
  if(isShop && initial && !location.hash) {
    allKits=initial.kits || [initial.product,...initial.related];
    allCategories=initial.categories;
    catalogDataLoaded=Boolean(initial.kits);
  } else if(isShop) {
    if(route.startsWith('#/paintings')) await Promise.all([loadKits(),loadCategories()]);
    else await loadCategories();
  } else if (route==='#/about'||route==='#/gallery') {
    artyDeferredAboutData=true;
    await setup;
  } else {
    await Promise.all([setup,loadKits(),loadCategories(),loadBackgroundStorefrontData()]);
  }
  localizeCart();initNavbar();updateAuthUI();updateCartUI();renderSiteAnnouncement();initGoogleSignIn();initAuthValidation();
  window.addEventListener('hashchange',handleRoute);
  window.addEventListener('popstate',()=>{if(!location.hash && artyRoute().startsWith('#/paintings'))renderPaintingsPage()});
  const eventReference=window.ARTYMarketing?.eventReference;
  if(eventReference&&!location.hash&&!location.search){
    eventQuoteConfirmation={reference:eventReference};
    document.querySelectorAll('.page').forEach(p=>p.classList.remove('active'));
    show('page-event-builder');
    renderEventBuilderPage();
    eventQuoteConfirmation=null;
    window.scrollTo(0,0);
  }else await handleRoute();
  try{if(!location.hash&&!location.search&&sessionStorage.getItem('arty_paid_confirmation')==='1'){sessionStorage.removeItem('arty_paid_confirmation');showToast(I18n.language()==='en'?'Payment confirmed. Your order confirmation will arrive by email.':'Paiement confirmé. Votre confirmation de commande sera envoyée par courriel.','success')}}catch{}
  if(isShop) {
    setup.then(()=>{
      localizeCart();updateAuthUI();updateCartUI();renderSiteAnnouncement();initGoogleSignIn();
      const note=document.getElementById('productShippingNote');
      const threshold=ArtyProducts.shippingOffer(storefrontCommerce);
      if(note&&storefrontCommerce)note.textContent=threshold?ArtyProducts.formatShippingOffer(threshold,I18n.t,I18n.currency):I18n.t('Les frais de livraison et les taxes sont calculés au paiement.');
    });
  }
});

let storefrontBackground, storefrontCommerce;
function loadBackgroundStorefrontData(){
  return storefrontBackground ||= Promise.all([loadEvents(),loadEventOptions(),loadBundles(),loadBundleDealRules()]);
}
async function prepareStorefrontConfig(){
  try{const r=await artyFetch('/api/config');const cfg=await r.json();googleClientId=cfg.googleClientId||'';paymentProvider=cfg.paymentProvider||'not_connected';stripeMode=cfg.stripeMode||'test';stripePublishableKey=cfg.stripePublishableKey||'';stripeConfigured=!!cfg.stripeConfigured;ticketPaymentsConfigured=!!cfg.ticketPaymentsConfigured;transactionalEmailConfigured=!!cfg.emailConfigured;ticketEmailConfigured=!!cfg.ticketEmailConfigured;siteAnnouncement=cfg.announcement||siteAnnouncement;marketingSignup=cfg.marketingSignup||null;storefrontCommerce=cfg.commerce||storefrontCommerce}catch{}
  if(authToken&&currentUser){try{const r=await artyFetch('/api/users/me',{headers:authH()});if(!r.ok)throw 0;currentUser=await r.json();localStorage.setItem('arty_user',JSON.stringify(currentUser))}catch{logout(1)}}
}

function authH(){return authToken?{'Authorization':'Bearer '+authToken,'Content-Type':'application/json'}:{'Content-Type':'application/json'}}
function navigate(h){window.location.hash=h}
function safeText(v){return String(v??'').replace(/[&<>\"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;'}[c]))}
function safeAttr(v){return safeText(v).replace(/'/g,'&#39;')}
function toMoney(v){return Number(v||0).toFixed(2)}
function storefrontLink(kind, entity) {
  const path = entity.publicPath || (kind === 'event' ? '/events/event-' : '/products/kit-') + entity.id;
  return artyLocalizedPath(path);
}

// ===== ROUTER =====
let artyLastRouteAdmin=false;
function artyRoute() {
  if (location.hash.startsWith('#/') || location.hash === '#contact') return location.hash;
  const landing = window.__ARTY_MARKETING_LANDING__;
  switch (landing?.kind) {
    case 'product': return '#/product/' + landing.id;
    case 'event': return '#/event/' + landing.id;
    case 'collection':
    case 'catalog': return '#/paintings' + location.search;
    case 'events': return '#/party' + location.search;
    case 'contact': return '#/contact';
    case 'about': return '#/about';
    case 'gallery': return '#/gallery';
    case 'tutorials': return '#/tutorials' + location.search;
    case 'tutorial': return '#/tutorials/' + landing.id;
    default: return /^\/(?:en\/)?contact\/?$/.test(location.pathname) ? '#/contact' : '#/';
  }
}
async function handleRoute(){
  if(artyLastRouteAdmin&&location.hash!=='#/admin')await Promise.all([loadKits(),loadCategories(),loadEvents(),loadEventOptions(),loadBundles()]);
  artyLastRouteAdmin=location.hash==='#/admin';
  if(!artyLastRouteAdmin)window.ARTYWebsiteAdmin?.leave();
  const h = artyRoute();
  if (window.ARTYMarketing?.enterPrivateRoute?.(h)) return;
  if (artyDeferredAboutData && h!=='#/about' && h!=='#/gallery') {
    artyDeferredAboutData=false;
    await Promise.all([loadKits(),loadCategories(),loadBackgroundStorefrontData()]);
  }
  if (!h.startsWith('#/product/')) closeProductLightbox();
  if (h==='#/' || /^#\/(?:bundle-builder|event-builder|event|admin|checkout|party|team)(?:[/?]|$)/.test(h)) {
    await loadBackgroundStorefrontData();
    if(!catalogDataLoaded && h!=='#/admin') await loadKits();
  }
  const isTutorial = /^#\/(?:tutorials?|tutoriels?)(?:[/?]|$)/.test(h);
  if (!isTutorial) window.ArtyLearning?.leave();
  if(h!=='#/gallery')window.ArtyGallery?.leave();
  document.querySelectorAll('[data-gallery-link]').forEach(link=>{if(h==='#/gallery')link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');});
  if(h!=='#/admin'){
    window.ArtyTutorialAdmin?.stopPreview();
    window.ArtyLegalAdmin?.clear();
  }
  document.querySelectorAll('[data-learning-link]').forEach(link => {
    if (isTutorial) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  updateStorefrontMeta();
  document.querySelectorAll('[data-contact-link]').forEach(link=>{if(h==='#/contact'||h.startsWith('#/contact?')||h==='#contact')link.setAttribute('aria-current','page');else link.removeAttribute('aria-current')});
  window.ArtyAbout?.setCurrent(h);
  closeMobileNavigation();closeMobileFilters();
  const toastEl=document.getElementById('toast');
  if(toastEl){toastEl.classList.remove('show');}
  if(document.activeElement && typeof document.activeElement.blur==='function') document.activeElement.blur();
  document.querySelectorAll('.page').forEach(p=>p.classList.remove('active'));
  document.getElementById('mainFooter').style.display='';
  document.body.classList.remove('design-studio-open');
  document.getElementById('navLinks').classList.remove('open');
  document.getElementById('navAuth').classList.remove('open');

  if(h.startsWith('#/product/')){show('page-product');await renderProductPage(parseInt(h.split('/')[2]));window.scrollTo(0,0)}
  else if(h.startsWith('#/event/')){show('page-event');renderEventPage(parseInt(h.split('/')[2]));window.scrollTo(0,0)}
  else if(h.startsWith('#/ticket/')){show('page-ticket');await renderPublicTicket(decodeURIComponent(h.split('/').slice(2).join('/')));window.scrollTo(0,0)}
  else if(h==='#/profile'){if(!currentUser){navigate('#/');openModal('auth');return}show('page-profile');await renderProfilePage();window.scrollTo(0,0)}
  else if(h==='#/admin'){
    if(!currentUser||!['admin','staff'].includes(currentUser.role)){navigate('#/');showToast(I18n.t('Accès admin requis'),'error');return}
    show('page-admin');
    const legalTab = document.querySelector('[data-admin-tab-key="legal"]');
    if(legalTab)legalTab.hidden=currentUser.role!=='admin';
    if(currentUser.role!=='admin')window.ArtyLegalAdmin?.clear();
    const tutorialTab = document.querySelector('[data-admin-tab-key="tutorials"]');
    if (tutorialTab) tutorialTab.hidden = currentUser.role !== 'admin';
    const tutorialPanel = document.getElementById('adminTutorialsPanel');
    if (tutorialPanel && currentUser.role !== 'admin') {
      tutorialPanel.style.display = 'none';
      tutorialPanel.replaceChildren();
    }
    const reviewsTab = document.getElementById('postEventAdminTab');
    const reviewsPanel = document.getElementById('adminReviewsPanel');
    if (reviewsTab) reviewsTab.hidden = currentUser.role !== 'admin';
    if (reviewsPanel && currentUser.role !== 'admin') {
      reviewsPanel.style.display = 'none';
      window.ArtyPostEventAdmin?.clear();
    }
    document.getElementById('mainFooter').style.display='none';
    await loadAdminData();
    await window.ARTYWebsiteAdmin?.enter();
    if(!window.ARTYWebsiteAdmin&&currentUser?.role==='admin'&&new URLSearchParams(location.search).get('staff')==='access')document.getElementById('adminAccessTab')?.click();
    if (!window.ARTYWebsiteAdmin && reviewsPanel?.style.display === 'block' && currentUser?.role === 'admin') window.ArtyPostEventAdmin?.open();
    if (tutorialPanel?.style.display === 'block') await window.ArtyTutorialAdmin?.open();
    if(currentUser?.role==='admin'&&document.getElementById('adminLegalPanel')?.style.display==='block')window.ArtyLegalAdmin?.open();
    window.scrollTo(0,0)
  }
  else if(h.startsWith('#/paintings')){show('page-paintings');if(!catalogDataLoaded) await loadKits();renderPaintingsPage();restoreCatalogPosition()}
  else if(h==='#/custom-photo'||h==='#/custom-bag'){navigate('#/studio');return}
  else if(h.startsWith('#/studio')){prepareDesignStudioRoute(h);show('page-design-studio');document.getElementById('mainFooter').style.display='none';document.body.classList.add('design-studio-open');renderDesignStudioPage();window.scrollTo(0,0)}
  else if(h==='#/bundle-builder'){show('page-bundle-builder');renderBundleBuilderPage();window.scrollTo(0,0)}
  else if(h==='#/event-builder'){
    restoreEventSelection();
    show('page-event-builder');renderEventBuilderPage();window.scrollTo(0,0);
  }
  else if(h.startsWith('#/event-quote/')){show('page-event-quote');await renderEventQuotePaymentPage(decodeURIComponent(h.split('/')[2]?.split('?')[0]||''));window.scrollTo(0,0)}
  else if(isTutorial){show('page-tutorials');window.ArtyLearning.show(h);window.scrollTo(0,0)}
  else if(h==='#/checkout'){show('page-checkout');renderCheckoutPage();window.scrollTo(0,0)}
  else if(h.startsWith('#/payment-complete')){show('page-checkout');await renderPaymentCompletePage();window.scrollTo(0,0)}
  else if(h.startsWith('#/reset-password')){show('page-home');renderHomePage();const token=new URLSearchParams(h.split('?')[1]||'').get('token')||'';openModal('auth','reset');const input=document.getElementById('resetPasswordToken');if(input)input.value=token;if(!token)showToast(I18n.t('Le lien de réinitialisation est incomplet'),'error');window.scrollTo(0,0)}
  else if(h==='#/forgot-password'){show('page-home');renderHomePage();openModal('auth','forgot');window.scrollTo(0,0)}
  else if(h==='#/contact'||h.startsWith('#/contact?')||h==='#contact'){show('page-contact');renderContactPage();window.scrollTo(0,0)}
  else if(h==='#/gallery'){show('page-gallery');window.ArtyGallery?.show();window.scrollTo(0,0)}
  else if(h==='#/about'){
    if(!document.getElementById('aboutPageContent').firstElementChild || document.querySelector('#aboutPageContent .about-page')?.lang!==I18n.language()){
      location.assign(artyLocalizedPath('/a-propos'));return;
    }
    show('page-about');window.ArtyAbout?.observe();window.scrollTo(0,0);
  }
  else if(h==='#/privacy'||h==='#/policies'){
    const key=h==='#/privacy'?'privacy':'sales';
    location.replace((I18n.language()==='en'?'/en':'')+'/legal/'+key);
    return;
  }
  else if(h.startsWith('#/party')){show('page-party');renderPartyPage();handlePartySection(h);window.scrollTo(0,0)}
  else if(h==='#/team'){show('page-party');renderPartyPage();setTimeout(scrollToTeamEvents,220)}
  else{show('page-home');renderHomePage()}
}
function show(id){
  const el=document.getElementById(id);
  if(!el){
    console.warn('Page container missing:',id);
    const home=document.getElementById('page-home');
    if(home){home.classList.add('active');try{renderHomePage()}catch(e){console.error(e)}}
    return;
  }
  el.classList.add('active');
}
function renderSiteAnnouncement(){
  const bar=document.getElementById('siteAnnouncement');
  const message=document.getElementById('siteAnnouncementMessage');
  if(!bar||!message)return;
  const visible=siteAnnouncement?.enabled===true&&String(siteAnnouncement?.message||'').trim().length>0;
  message.textContent=visible?I18n.field(siteAnnouncement,'message').trim():'';
  bar.hidden=!visible;
  document.body.classList.toggle('has-site-announcement',visible);
  updateMobileHeaderOffset();
}
function scrollToSection(id){if(id==='contact'){navigate('#/contact');return}navigate('#/');setTimeout(()=>{const el=document.getElementById(id);if(el)el.scrollIntoView({behavior:'smooth'})},200)}

// ===== HOME PAGE RENDERING =====
function renderHomePage(){
  renderHomePopularKits();
  renderHomeCats();
  renderHomeEvents();
  initScrollEffects();
}

function getHomeFavoriteKits(){
  const selected=allKits.filter(k=>k.homeFavorite===true).slice(0,5);
  if(selected.length)return selected;

  const source=allKits.filter(k=>k.inStock!==false);
  const pool=source.length?source:allKits;
  if(pool.length<=5)return [...pool];

  const storageKey='arty_home_random_favorite_ids_v1';
  try{
    const stored=JSON.parse(sessionStorage.getItem(storageKey)||'[]');
    if(Array.isArray(stored)&&stored.length===5){
      const storedKits=stored.map(id=>pool.find(k=>String(k.id)===String(id))).filter(Boolean);
      if(storedKits.length===5)return storedKits;
    }
  }catch{}

  const shuffled=[...pool];
  for(let i=shuffled.length-1;i>0;i--){
    const j=Math.floor(Math.random()*(i+1));
    [shuffled[i],shuffled[j]]=[shuffled[j],shuffled[i]];
  }
  const random=shuffled.slice(0,5);
  try{sessionStorage.setItem(storageKey,JSON.stringify(random.map(k=>k.id)))}catch{}
  return random;
}


function renderHomeCats(){
  document.getElementById('homeCatGrid').innerHTML=allCategories.map(c=>
    `<div class="cat-card" onclick="navigate('#/paintings?cat=${c.id}')"><img src="${c.image}" alt="${safeText(I18n.field(c,'name'))}" loading="lazy"><div class="cat-card-overlay"><span class="cat-card-name">${safeText(I18n.field(c,'name'))}</span></div></div>`
  ).join('');
}

function renderHomeEvents(){
  const grid = document.getElementById('homeEventsGrid');
  if(!grid) return;
  const upcoming = [...allEvents].filter(event=>!eventHasFinished(event)).sort((a,b)=>new Date(a.date)-new Date(b.date)).slice(0,3);
  grid.innerHTML = upcoming.map(ev=>{
    const d = new Date(ev.date+'T00:00:00');
    const dateStr = d.toLocaleDateString(I18n.locale(),{weekday:'long',day:'numeric',month:'long'});
    const spotsLeft = Math.max(0,Number(ev.remainingSpots ?? ev.bookingLimit ?? 0));
    return I18n.html`<a class="event-card" href="${safeAttr(storefrontLink('event',ev))}">
      <div class="event-card-img"><img src="${safeAttr(ev.image)}" alt="${safeAttr(ev.title)}" loading="lazy"></div>
      <div class="event-card-body">
        <div class="event-card-date">${dateStr} · ${ev.time||''}</div>
        <h3 class="event-card-title">${ev.title}</h3>
        <p class="event-card-desc">${ev.description}</p>
        <div class="event-card-footer">
          <span class="event-card-price">${I18n.currency(ev.price.toFixed(2))}</span>
          <span class="event-card-spots">${spotsLeft} place${spotsLeft!==1?'s':''} restante${spotsLeft!==1?'s':''}</span>
        </div>
      </div>
    </a>`;
  }).join('');
}

// ===== NAVBAR =====
function initNavbar(){
  for (const group of document.querySelectorAll('.nav-has-submenu')) {
    const trigger = group.querySelector('.nav-main-link');
    const links = [...group.querySelectorAll('.nav-submenu a')];
    group.addEventListener('pointerenter', () => group.classList.remove('submenu-dismissed'));
    group.addEventListener('focusin', () => group.classList.remove('submenu-dismissed'));
    group.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !artyMobileNavigation.matches) {
        trigger.focus();
        group.classList.add('submenu-dismissed');
      } else if (['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
        group.classList.remove('submenu-dismissed');
        const current = links.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? links.length - 1 :
          event.key === 'ArrowDown' ? (current + 1) % links.length : current <= 0 ? links.length - 1 : current - 1;
        links[next]?.focus();
      } else return;
      event.preventDefault();
    });
  }
  window.addEventListener('scroll',()=>document.getElementById('navbar').classList.toggle('scrolled',window.scrollY>60));
  document.addEventListener('click',e=>{
    if(!e.target.closest('.nav-dropdown'))document.querySelectorAll('.nav-dropdown-menu').forEach(m=>m.classList.remove('open'));
    const navLink=e.target.closest('.nav-links a');
    if(navLink){
      const parent=navLink.closest('.nav-has-submenu');
      if(parent){parent.classList.add('submenu-closing');setTimeout(()=>parent.classList.remove('submenu-closing'),350)}
      document.querySelectorAll('.nav-submenu').forEach(m=>m.classList.remove('open'));
      document.activeElement?.blur?.();
      document.getElementById('navLinks')?.classList.remove('open');
      document.getElementById('navAuth')?.classList.remove('open');
    }
  });
}
function toggleMobile(){setMobileNavigation(!document.getElementById('navDrawer')?.classList.contains('open'))}
function toggleDropdown(){document.querySelector('.nav-dropdown-menu')?.classList.toggle('open')}
// One quantity/label policy for the desktop header and the mobile cart.
function navCartQuantity(){
  return (Array.isArray(cart)?cart:[]).reduce((sum,item)=>sum+Math.max(0,parseInt(item?.qty,10)||0),0);
}
function navCartCountText(quantity){return quantity>99?'99+':quantity>0?String(quantity):'';}
function navCartLabel(quantity){return quantity>0?I18n.t('Panier, {0} article{1}',[quantity,quantity===1?'':'s']):I18n.t('Panier');}
function renderNavCartCount(buttonId,countId,quantity){
  const button=document.getElementById(buttonId),count=document.getElementById(countId);
  if(button)button.setAttribute('aria-label',navCartLabel(quantity));
  if(count){count.textContent=navCartCountText(quantity);count.hidden=quantity<=0;}
}
function updateAuthUI(){
  const a=document.getElementById('navAuth');
  if(!a)return;
  const quantity=navCartQuantity();
  const cartH=`<button type="button" class="btn-cart nav-cart-btn" onclick="openCart()" id="cartBtn" aria-label="${safeAttr(navCartLabel(quantity))}"><span class="cart-icon" aria-hidden="true">${designStudioIcon('cart')}</span><span id="cartCount" class="cart-count-badge" aria-hidden="true"${quantity<=0?' hidden':''}>${navCartCountText(quantity)}</span></button>`;
  if(currentUser){
    const av=currentUser.picture?`<img src="${currentUser.picture}">`:`${currentUser.name.charAt(0).toUpperCase()}`;
    const adm=['admin','staff'].includes(currentUser.role)?`<a href="#/admin" class="admin-link">${currentUser.role==='staff'?I18n.t('Espace équipe'):I18n.t('Admin')}</a>`:'';
    a.innerHTML=I18n.html`${cartH}<div class="nav-dropdown"><div class="nav-user" onclick="toggleDropdown()"><div class="nav-user-avatar">${av}</div><span class="nav-user-name">${currentUser.name.split(' ')[0]}</span></div><div class="nav-dropdown-menu"><a href="#/profile">Mon Profil</a>${adm}<button class="logout-btn" onclick="logout()">Déconnexion</button></div></div>`;
  }else{a.innerHTML=I18n.html`${cartH}<button type="button" class="btn btn-ghost btn-sm nav-signin" onclick="openModal('auth')">Connexion</button><button type="button" class="btn btn-orange btn-sm nav-signup" onclick="openModal('auth','register')">S'inscrire</button>`}
  window.ARTYAdminAlerts?.render();
}

// ===== DATA =====
let catalogDataLoaded=false;
async function loadKits(){
  const previous=Array.isArray(allKits)?allKits:[];
  let lastError=null;
  for(let attempt=0;attempt<3;attempt++){
    try{
      const response=await artyFetch('/api/kits?lang=fr',{cache:'no-store'});
      if(!response.ok)throw new Error(`Products request failed (${response.status})`);
      const data=await response.json();
      if(!Array.isArray(data))throw new Error('Invalid products response');
      allKits=data;
      catalogDataLoaded=true;
      try{sessionStorage.setItem('arty_kits_cache',JSON.stringify(data))}catch{}
      return allKits;
    }catch(error){
      lastError=error;
      if(attempt<2)await new Promise(resolve=>setTimeout(resolve,180*(attempt+1)));
    }
  }
  if(previous.length){allKits=previous;console.warn('Using previously loaded products after refresh failure',lastError);return allKits}
  try{
    const cached=JSON.parse(sessionStorage.getItem('arty_kits_cache')||'[]');
    if(Array.isArray(cached)&&cached.length){allKits=cached;catalogDataLoaded=true;console.warn('Using cached products after network failure',lastError);return allKits}
  }catch{}
  allKits=[];
  console.warn('Could not load products',lastError);
  return allKits;
}
async function loadCategories(){
  try {
    const response=await artyFetch(location.hash==='#/admin'?'/api/admin/categories':'/api/categories?lang=fr',{headers:authH()});
    if (!response.ok) return;
    const categories=await response.json();
    if (Array.isArray(categories)) allCategories=categories;
  } catch {}
}
async function loadEvents(){try{allEvents=await(await artyFetch('/api/events')).json()}catch{allEvents=[]}}
async function loadBundles(){try{allBundles=await(await artyFetch('/api/bundles')).json()}catch{allBundles=[]}}
async function loadBundleDealRules(){try{bundleDealRules=await(await artyFetch('/api/bundle-deals')).json()}catch{bundleDealRules=[]}}
async function loadAdminEvents(strict=false){try{const r=await artyFetch('/api/admin/events',{headers:authH(),cache:'no-store'});if(!r.ok)throw Error('Events unavailable');const rows=await r.json();if(!Array.isArray(rows))throw Error('Invalid events');adminEvents=rows}catch(error){adminEvents=[];if(strict)throw error}}
async function loadAdminBookings(strict=false){try{const r=await artyFetch('/api/admin/bookings',{headers:authH(),cache:'no-store'});if(!r.ok)throw Error('Bookings unavailable');const rows=await r.json();if(!Array.isArray(rows))throw Error('Invalid bookings');adminBookings=rows}catch(error){adminBookings=[];if(strict)throw error}}
async function loadAdminOrders(){try{adminOrders=await(await artyFetch('/api/admin/orders',{headers:authH()})).json()}catch{adminOrders=[]}}
async function loadEventRequests(){try{eventRequests=await(await artyFetch('/api/admin/event-requests',{headers:authH()})).json()}catch{eventRequests=[]}}
function formatEventDate(ev,withYear=false){
  if(!ev?.date)return I18n.t('Date à confirmer');
  const d=new Date(ev.date+'T00:00:00');
  return d.toLocaleDateString(I18n.locale(),{weekday:'long',day:'numeric',month:'long',year:withYear?'numeric':undefined});
}
function eventHasFinished(ev){const end=Date.parse(String(ev?.endsAt||''));return Number.isFinite(end)&&Date.now()>=end}
function spotsLeft(ev){if(eventHasFinished(ev))return 0;if(Number.isFinite(Number(ev?.remainingSpots)))return Math.max(0,parseInt(ev.remainingSpots)||0);if(Number.isFinite(Number(ev?.bookingLimit)))return Math.max(0,parseInt(ev.bookingLimit)||0);return Math.max(0,(parseInt(ev?.maxSpots)||0)-(parseInt(ev?.bookedSpots)||0))}
function publicEventScarcity(ev){
  if(eventHasFinished(ev))return {show:true,left:0,label:I18n.language?.()==='en'?'Finished':'Terminé',className:'is-full'};
  const left=spotsLeft(ev);
  if(left<=0)return {show:true,left:0,label:I18n.t('Complet'),className:'is-full'};
  if(left>5)return {show:false,left,label:'',className:''};
  const english=I18n.language?.()==='en';
  return {show:true,left,label:english?`Only ${left} spot${left===1?'':'s'} left`:`Plus que ${left} place${left===1?'':'s'}`,className:'is-low'};
}
function eventIncludes(ev){
  const raw=ev?.includes||[];
  if(Array.isArray(raw))return raw.map(x=>String(x).trim()).filter(Boolean);
  return String(raw||'').split(',').map(x=>x.trim()).filter(Boolean);
}
function scrollToPartyEvents(){document.getElementById('partyEvents')?.scrollIntoView({behavior:'smooth',block:'start'})}
function scrollToEventRequest(){navigate('#/event-builder')}
function scrollToTeamEvents(){document.getElementById('groupEventOptions')?.scrollIntoView({behavior:'smooth',block:'start'})}
function handlePartySection(hash){
  const q=hash.split('?')[1]||'';
  const section=new URLSearchParams(q).get('section');
  if(!section)return;
  setTimeout(()=>{
    if(section==='calendar')scrollToPartyEvents();
    if(section==='occasions')document.getElementById('eventOccasions')?.scrollIntoView({behavior:'smooth',block:'start'});
    if(section==='private')navigate('#/event-builder');
    if(section==='team'||section==='options')scrollToTeamEvents();
  },240);
}
// The privacy boundary reloads the page before displaying a quote form.
// Carry only the public button selection across it, never the form fields.
function restoreEventSelection(){
  let selection;
  try{
    selection=JSON.parse(sessionStorage.getItem('arty_event_selection')||'null');
    sessionStorage.removeItem('arty_event_selection');
  }catch{return;}
  if(!selection||!Number.isFinite(selection.at)||Math.abs(Date.now()-selection.at)>60000)return;
  if(selection.corporate)prefillPrivateEventType('Activité d’entreprise');
  else if(selection.id&&typeof selectEventOption==='function')selectEventOption(selection.id);
}
function prefillPrivateEventType(type,offering=null){
  if(typeof location!=='undefined'&&location.hash!=='#/event-builder'&&(offering?.id||type==='Activité d’entreprise')){
    try{sessionStorage.setItem('arty_event_selection',JSON.stringify({at:Date.now(),corporate:!offering,id:offering?.id}));}catch{}
  }
  if(eventQuoteConfirmation)resetEventQuoteBuilder();
  eventBuilderState.step=1;
  eventBuilderState.eventName=I18n.t(String(type||''));
  if(eventBuilderState.expertBrief===eventBuilderState.offeringAutoBrief)eventBuilderState.expertBrief='';
  eventBuilderState.offeringId=offering?.id||'';
  eventBuilderState.offeringAutoBrief='';
  if(offering){
    eventBuilderState.servicePath='expert';
    if(!eventBuilderState.expertBrief){
      eventBuilderState.offeringAutoBrief=(I18n.language()==='en'?'I am interested in: ':'Je souhaite en savoir plus sur : ')+String(type)+'.';
      eventBuilderState.expertBrief=eventBuilderState.offeringAutoBrief;
    }
  }
  navigate('#/event-builder');
}

// ===== SCROLL =====
function initScrollEffects(){
  const scope=document.querySelector('.page.active')||document;
  const targets=Array.from(scope.querySelectorAll('.fade-up,.stagger-children'));
  if(!targets.length)return;

  // Only animate the page that is actually visible. The previous implementation
  // observed every hidden route in the document and could leave a newly-opened
  // page at opacity:0 if the observer did not fire after the route changed.
  if(artyScrollObserver){
    artyScrollObserver.disconnect();
    artyScrollObserver=null;
  }

  const reveal=el=>el?.classList.add('visible');
  if(typeof window.IntersectionObserver!=='function'){
    targets.forEach(reveal);
    return;
  }

  targets.forEach(el=>el.classList.remove('visible'));
  try{
    artyScrollObserver=new IntersectionObserver(entries=>{
      entries.forEach(entry=>{
        if(!entry.isIntersecting)return;
        reveal(entry.target);
        artyScrollObserver?.unobserve(entry.target);
      });
    },{threshold:.02,rootMargin:'0px 0px 80px 0px'});
    targets.forEach(el=>artyScrollObserver.observe(el));

    // Reveal anything already in the viewport immediately. This avoids a blank
    // first paint while waiting for the observer callback after hash navigation.
    requestAnimationFrame(()=>{
      targets.forEach(el=>{
        const rect=el.getBoundingClientRect();
        if(rect.bottom>=0&&rect.top<=window.innerHeight+80)reveal(el);
      });
    });
  }catch(error){
    console.warn('Scroll effects disabled:',error);
    targets.forEach(reveal);
  }
}

// ===== PAINTINGS PAGE =====
function shopOptions(){
  return {language:I18n.language(),field:(record,key)=>I18n.field(record,key),link:value=>artyLocalizedPath(value),t:(key,args)=>I18n.t(key,args),currency:value=>I18n.currency(value)};
}
function catalogPath(language=I18n.language()){
  const landing=window.__ARTY_MARKETING_LANDING__;
  return artyLocalizedPath(landing?.kind==='collection' && !location.hash ? landing.path : '/products',language);
}
function catalogQuery(){return location.hash?location.hash.split('?')[1]||'':location.search}
function catalogDefaultCategory(){
  const landing=window.__ARTY_MARKETING_LANDING__;
  return !location.hash && landing?.kind==='collection' ? landing.id : 'all';
}
function catalogURL(language=I18n.language()){
  const query=ArtyProducts.filterQuery(catalogFilters,catalogQuery());
  return catalogPath(language)+(query?'?'+query:'');
}
function catalogLocationKey(){return 'arty_catalog_scroll:'+catalogURL('fr')}
function rememberCatalogPosition(){
  if(!document.getElementById('page-paintings')?.classList.contains('active'))return;
  try{
    sessionStorage.setItem(catalogLocationKey(),String(window.scrollY));
    sessionStorage.setItem('arty_catalog_return',catalogURL('fr'));
  }catch{}
}
function restoreCatalogPosition(){
  let y=0;
  try{y=Number(sessionStorage.getItem(catalogLocationKey()))||0}catch{}
  requestAnimationFrame(()=>window.scrollTo(0,y));
}
function productCatalogReturn(){
  let path='';
  try{path=sessionStorage.getItem('arty_catalog_return')||''}catch{}
  return artyLocalizedPath(/^\/(?:products|collections\/[a-z0-9-]+)(?:\?|$)/i.test(path)?path:'/products');
}
window.addEventListener('pagehide',rememberCatalogPosition);
document.addEventListener('click',event=>{if(event.target.closest?.('#kitsGrid [data-catalog-product]'))rememberCatalogPosition()});
function renderPaintingsPage(){
  catalogFilters=ArtyProducts.readFilters(catalogQuery(),catalogDefaultCategory());
  renderCatalogFilterOptions();
  syncCatalogInputs();
  renderKitsGrid();
}
function renderCatalogFilterOptions(){
  const host=document.getElementById('categoryFilterList');
  if(!host)return;
  const {field,t}=shopOptions();
  const markup=ArtyProducts.categoryFilters(allKits,allCategories,catalogFilters,field,t);
  if(host.innerHTML!==markup)host.innerHTML=markup;
}
function saveCatalogFilters(){
  const url=new URL(location.href);
  const query=ArtyProducts.filterQuery(catalogFilters,catalogQuery());
  if(url.hash)url.hash='#/paintings'+(query?'?'+query:'');
  else{
    url.pathname=catalogPath();
    if(catalogFilters.category==='all' && window.__ARTY_MARKETING_LANDING__?.kind==='collection') {
      url.pathname=artyLocalizedPath('/products');
      window.__ARTY_MARKETING_LANDING__.kind='catalog';
      window.__ARTY_MARKETING_LANDING__.path='/products';
    }
    url.search=query;
  }
  history.replaceState(history.state,'',url);
}
function setCatalogFilter(key,value){
  catalogFilters[key]=value;
  if(key==='category')currentFilter=value;
  saveCatalogFilters();syncCatalogInputs();renderKitsGrid();
}
function updateCatalogFromInput(key,el){
  catalogFilters[key]=el.type==='checkbox' ? (el.checked?'in':'all') : el.validity.valid ? el.value : '';
  saveCatalogFilters();renderKitsGrid();
}
function syncCatalogInputs(){
  for(const [id,key] of Object.entries({kitSearchInput:'search',kitSortSelect:'sort',priceMinInput:'priceMin',priceMaxInput:'priceMax'})){
    const input=document.getElementById(id);if(input)input.value=catalogFilters[key];
  }
  const stock=document.getElementById('stockOnlyInput');if(stock)stock.checked=catalogFilters.stock==='in';
  document.querySelectorAll('#categoryFilterList [data-category]').forEach(button=>{
    const active=String(button.dataset.category)===String(catalogFilters.category);
    button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));
  });
}
function resetCatalogFilters(){
  catalogFilters=ArtyProducts.blankFilters();currentFilter='all';saveCatalogFilters();syncCatalogInputs();renderKitsGrid();
}
function removeCatalogFilter(key){setCatalogFilter(key,ArtyProducts.blankFilters()[key])}
function filterByCat(catId){setCatalogFilter('category',String(catId))}
function renderActiveFilters(filtered){
  const wrap=document.getElementById('activeFilters'), result=document.getElementById('catalogResultText');
  if(result)result.textContent=ArtyProducts.countLabel(filtered.length);
  if(!wrap)return;
  const labels={category:I18n.field(allCategories.find(c=>String(c.id)===String(catalogFilters.category)),'name'),
    stock:catalogFilters.stock==='in'?I18n.t('En stock seulement'):'',search:catalogFilters.search,
    priceMin:catalogFilters.priceMin?I18n.t('Minimum {0}',[I18n.currency(Number(catalogFilters.priceMin))]):'',
    priceMax:catalogFilters.priceMax?I18n.t('Maximum {0}',[I18n.currency(Number(catalogFilters.priceMax))]):''};
  wrap.innerHTML=Object.entries(labels).filter(([,label])=>label).map(([key,label])=>`<button type="button" onclick="removeCatalogFilter('${key}')" aria-label="${safeAttr(I18n.t('Retirer le filtre {0}',[label]))}">${safeText(label)} <span aria-hidden="true">×</span></button>`).join('');
}

function toggleCatalogFilters(){
  document.getElementById('catalogSidebar')?.classList.toggle('open');
  syncMobileFilters();
  if(document.getElementById('catalogSidebar')?.classList.contains('open'))document.getElementById('catalogSidebar').querySelector('button,input')?.focus();
}

function switchImg(th,src){document.getElementById('pMainImg').src=src;document.querySelectorAll('.product-thumb').forEach(t=>t.classList.remove('active'));th.classList.add('active')}
function chgQty(d){const i=document.getElementById('pQty');if(!i)return;i.value=Math.min(10,Math.max(1,parseInt(i.value)+d));if(i.dataset.kitId)updateProductPrice(i.dataset.kitId)}

// ===== EVENT DETAIL PAGE =====
function eventShareUrl(id){
  try{
    const marketingUrl=window.ARTYMarketing?.publicUrl?.('event',id);
    if(marketingUrl)return marketingUrl;
  }catch{}
    if(!location.hash && window.__ARTY_MARKETING_LANDING__?.kind === 'event')return location.href;
  return `${location.origin}/?#/event/${encodeURIComponent(id)}`;
}
async function shareEvent(id){
  const ev=allEvents.find(item=>String(item.id)===String(id));
  if(!ev)return;
  const url=eventShareUrl(id);
  const title=I18n.field(ev,'title')||ev.title||'ARTY';
  const text=I18n.language?.()==='en'
    ? `Join me at ${title} by ARTY.`
    : `Rejoignez-moi à ${title} avec ARTY.`;
  try{
    if(navigator.share){
      await navigator.share({title,text,url});
      return;
    }
  }catch(error){
    if(error?.name==='AbortError')return;
  }
  try{
    await navigator.clipboard.writeText(url);
    showToast(I18n.t('Lien de l’événement copié!'),'success');
  }catch{
    window.prompt(I18n.t('Copiez le lien de l’événement'),url);
  }
}
function eventShareIcon(){
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="2.5"></circle><circle cx="6" cy="12" r="2.5"></circle><circle cx="18" cy="19" r="2.5"></circle><path d="m8.2 10.8 7.5-4.4M8.2 13.2l7.5 4.4"></path></svg>';
}
function eventTicketTierPricesHTML(ev,context='detail'){
  const options=window.ARTYTicketPricingCore?.eventOptions?.(ev)||[];
  if(!options.length)return I18n.currency(toMoney(ev.price));
  const english=I18n.language?.()==='en';
  const rows=options.map(option=>{
    const label=english?option.labelEn:option.labelFr;
    return '<span class="arty-native-ticket-tier"><span>'+safeText(label)+'</span><strong>'+I18n.currency(toMoney(option.price))+'</strong></span>';
  }).join('');
  return '<span class="arty-tier-native '+(context==='card'?'arty-tier-native-card':'arty-tier-native-detail')+'">'+rows+'</span>';
}
function renderEventPage(id){
  const past = location.hash ? null : window.__ARTY_MARKETING_LANDING__?.pastEvent;
  const ev = allEvents.find(event => Number(event.id) === id) || (Number(past?.id) === id ? past : null);
  const c=document.getElementById('eventPageContent');
  if (!ev && !location.hash && c.querySelector('[data-storefront-preview]')) return;
  if(!ev){c.innerHTML=I18n.html('<div class="empty-state" style="padding:60px 0"><div class="empty-state-icon">📅</div><p>Événement non trouvé</p></div>');return}
  const left=spotsLeft(ev);
  const scarcity=publicEventScarcity(ev);
  const includes=eventIncludes(ev);
  c.innerHTML=I18n.html`
    <a class="product-back" href="${artyLocalizedPath('/events')}">← Retour aux événements</a>
    <div class="event-detail-modern">
      <div class="event-detail-media">
        <img src="${safeAttr(ev.image||'photoacceuil.jpg')}" alt="${safeAttr(ev.title)}" class="event-detail-img">
        <button type="button" class="event-share-button" onclick="shareEvent(${ev.id})" aria-label="${safeAttr(I18n.t('Partager cet événement'))}">${eventShareIcon()}<span>${safeText(I18n.t('Partager'))}</span></button>
        ${scarcity.show?`<div class="event-detail-floating-card ${scarcity.className}"><strong>${safeText(scarcity.label)}</strong></div>`:''}
      </div>
      <div class="event-detail-info event-detail-modern-info">
        <div class="event-type-badge">${safeText(I18n.t(ev.eventType)||I18n.t('Atelier peinture'))}</div>
        <div class="event-detail-date">${formatEventDate(ev,true)} · ${safeText(ev.time||'18:00')}</div>
        <h1>${safeText(I18n.field(ev,'title'))}</h1>
        <div class="product-price">${eventTicketTierPricesHTML(ev)}${!(window.ARTYTicketPricingCore?.eventOptions?.(ev)||[]).length?' <span>/personne</span>':''}</div>
        <p class="product-desc">${safeText(I18n.field(ev,'description')||I18n.t('Une activité créative Arty avec tout le matériel inclus.'))}</p>
        <div class="event-detail-meta">
          <span class="event-meta-tag">⏱ ${safeText(ev.duration||I18n.t('2 heures'))}</span>
          <span class="event-meta-tag">📍 ${safeText(ev.location||I18n.t('Lieu à confirmer'))}</span>
        </div>
        ${includes.length?I18n.html`<div class="event-includes-box"><h3>Inclus dans l’événement</h3><ul>${includes.map(i=>`<li>${safeText(i)}</li>`).join('')}</ul></div>`:''}
        ${scarcity.show?`<div class="event-spots-info event-scarcity-only ${scarcity.className}"><strong>${safeText(scarcity.label)}</strong></div>`:''}
        ${ev.hostNote?`<p class="event-host-note">${safeText(ev.hostNote)}</p>`:''}
        <div class="event-detail-actions">
          <button class="btn btn-orange" onclick="openBooking(${ev.id})" ${left<=0?'disabled style="opacity:.45"':''}>${left<=0?I18n.t('Complet'):I18n.t('Réserver mes billets →')}</button>
          <button class="btn btn-ghost" onclick="navigate('#/party');setTimeout(scrollToEventRequest,250)">Demander un événement privé</button>
        </div>
      </div>
    </div>`;
}

// ===== PARTY PAGE EVENTS =====
function renderPartyPage(){
  renderPartyEvents();
  renderEventOptions();
  initScrollEffects();
}

function parseCalendarDate(value){
  const match=String(value||'').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if(!match)return null;
  const date=new Date(Number(match[1]),Number(match[2])-1,Number(match[3]));
  return Number.isNaN(date.getTime())?null:date;
}
function calendarDateKey(date){
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
function calendarMonthKey(date){return calendarDateKey(date).slice(0,7)}
function partyCalendarTodayKey(){
  const parts = new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
  return values.year+'-'+values.month+'-'+values.day;
}
function getDatedPartyEvents(){
  return allEvents.filter(event=>parseCalendarDate(event.date)&&!eventHasFinished(event)).sort((a,b)=>{
    const dateCompare=String(a.date).localeCompare(String(b.date));
    return dateCompare||String(a.time||'00:00').localeCompare(String(b.time||'00:00'));
  });
}
function ensurePartyCalendarState(){
  const todayKey=partyCalendarTodayKey(),currentMonth=todayKey.slice(0,7);
  if(!/^[0-9]{4}-[0-9]{2}$/.test(partyCalendarMonth)||partyCalendarMonth<currentMonth)partyCalendarMonth=currentMonth;
  if(!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(partyCalendarSelectedDate)||partyCalendarSelectedDate<todayKey||!partyCalendarSelectedDate.startsWith(partyCalendarMonth)){
    const upcoming=getDatedPartyEvents().find(event=>event.date>=todayKey&&event.date.startsWith(partyCalendarMonth));
    partyCalendarSelectedDate=upcoming?.date||(partyCalendarMonth===currentMonth?todayKey:partyCalendarMonth+'-01');
  }
}
function changePartyCalendarMonth(offset){
  ensurePartyCalendarState();
  const [year,month]=partyCalendarMonth.split('-').map(Number);
  const next=new Date(year,month-1+Number(offset||0),1);
  const nextMonth=calendarMonthKey(next),todayKey=partyCalendarTodayKey();
  if(nextMonth<todayKey.slice(0,7))return;
  partyCalendarMonth=nextMonth;
  const firstEvent=getDatedPartyEvents().find(event=>String(event.date).startsWith(partyCalendarMonth)&&event.date>=todayKey);
  partyCalendarSelectedDate=firstEvent?.date||(nextMonth===todayKey.slice(0,7)?todayKey:nextMonth+'-01');
  renderPartyCalendar();
}
function showCurrentPartyCalendarMonth(){
  const todayKey=partyCalendarTodayKey();
  partyCalendarMonth=todayKey.slice(0,7);
  partyCalendarSelectedDate=todayKey;
  renderPartyCalendar();
}
function selectPartyCalendarDate(dateKey){
  const date=parseCalendarDate(dateKey);if(!date||dateKey<partyCalendarTodayKey())return;
  partyCalendarMonth=calendarMonthKey(date);
  partyCalendarSelectedDate=dateKey;
  renderPartyCalendar();
}
function partyCalendarArrow(direction){
  const path=direction==='left'?'<path d="m15 18-6-6 6-6"></path>':'<path d="m9 18 6-6-6-6"></path>';
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
}
function renderPartyCalendarAgenda(eventsByDate){
  const agenda=document.getElementById('partyCalendarAgenda');if(!agenda)return;
  const selectedDate=parseCalendarDate(partyCalendarSelectedDate);
  const events=eventsByDate.get(partyCalendarSelectedDate)||[];
  const heading=selectedDate?selectedDate.toLocaleDateString(I18n.locale(),{weekday:'long',day:'numeric',month:'long',year:'numeric'}):I18n.t('Sélectionnez une date');
  const cards=events.map(event=>{
    const left=spotsLeft(event);
    return `<a class="party-calendar-event" href="${safeAttr(storefrontLink('event',event))}">
      <img src="${safeAttr(event.image||'photoacceuil.jpg')}" alt="${safeAttr(event.title)}" loading="lazy">
      <div class="party-calendar-event-copy">
        <span>${safeText(event.time||I18n.t('Heure à confirmer'))} · ${safeText(I18n.t(event.eventType)||I18n.t('Atelier'))}</span>
        <h4>${safeText(I18n.field(event,'title'))}</h4>
        <p>${safeText(event.location||I18n.t('Lieu à confirmer'))}</p>
        <div><strong>${I18n.currency(toMoney(event.price))}</strong><small class="${left<=0?'is-full':''}">${safeText(publicEventScarcity(event).show?publicEventScarcity(event).label:I18n.t('Billets disponibles'))}</small></div>
      </div>
      <span class="party-calendar-event-arrow">${partyCalendarArrow('right')}</span>
    </a>`;
  }).join('');
  agenda.innerHTML=I18n.html`<div class="party-calendar-agenda-head"><span>Votre sélection</span><h3>${safeText(heading)}</h3><p>${events.length?I18n.msg`${events.length} événement${events.length>1?'s':''} à cette date`:I18n.t('Aucun événement public à cette date')}</p></div>
    <div class="party-calendar-agenda-list">${cards||I18n.html`<div class="party-calendar-no-event"><span>${eventExperienceIcon('calendar')}</span><h4>Cette date est libre</h4><p>Vous pouvez demander un événement privé et nous préparerons une proposition adaptée à votre groupe.</p><button class="btn btn-orange btn-sm" type="button" onclick="navigate('#/event-builder')">Créer mon événement</button></div>`}</div>`;
}
function renderPartyCalendar(){
  const grid=document.getElementById('partyCalendarGrid');
  const title=document.getElementById('partyCalendarTitle');
  if(!grid||!title)return;
  ensurePartyCalendarState();
  const [year,month]=partyCalendarMonth.split('-').map(Number);
  const monthStart=new Date(year,month-1,1);
  title.textContent=monthStart.toLocaleDateString(I18n.locale(),{month:'long',year:'numeric'});
  const datedEvents=getDatedPartyEvents();
  const eventsByDate=new Map();
  datedEvents.forEach(event=>{
    if(!eventsByDate.has(event.date))eventsByDate.set(event.date,[]);
    eventsByDate.get(event.date).push(event);
  });
  const mondayOffset=(monthStart.getDay()+6)%7;
  const firstCell=new Date(year,month-1,1-mondayOffset);
  const todayKey=partyCalendarTodayKey();
  const prevMonthButton=document.getElementById('partyCalendarPrevious');
  if(prevMonthButton)prevMonthButton.disabled=partyCalendarMonth<=todayKey.slice(0,7);
  const cells=[];
  for(let index=0;index<42;index++){
    const date=new Date(firstCell.getFullYear(),firstCell.getMonth(),firstCell.getDate()+index);
    const key=calendarDateKey(date);
    const events=eventsByDate.get(key)||[];
    const outside=date.getMonth()!==month-1;
    const isPast=key<todayKey;
    const classes=['party-calendar-day',outside?'is-outside':'',isPast?'is-past':'',events.length?'has-events':'',key===todayKey?'is-today':'',key===partyCalendarSelectedDate?'is-selected':''].filter(Boolean).join(' ');
    const eventLabel=events.length?I18n.msg`${events.length} événement${events.length>1?'s':''}`:I18n.t('Aucun événement');
    cells.push(`<button type="button" class="${classes}" ${isPast?'disabled':''} onclick="selectPartyCalendarDate('${key}')" aria-pressed="${key===partyCalendarSelectedDate?'true':'false'}" aria-label="${safeAttr(date.toLocaleDateString(I18n.locale(),{day:'numeric',month:'long',year:'numeric'}))}, ${eventLabel}"><span class="party-calendar-day-number">${date.getDate()}</span>${events.length?`<span class="party-calendar-day-event"><i></i><small>${events.length>1?events.length+I18n.t(' événements'):I18n.t('Événement')}</small></span>`:''}</button>`);
  }
  grid.innerHTML=cells.join('');
  renderPartyCalendarAgenda(eventsByDate);
}
function renderPartyEvents(){
  const partyGrid=document.getElementById('partyEventsGrid');
  const count=document.getElementById('eventPublishedCount');
  if(!partyGrid)return;
  const sorted=[...allEvents].filter(event=>!eventHasFinished(event)).sort((a,b)=>new Date((a.date||'')+'T'+(a.time||'00:00'))-new Date((b.date||'')+'T'+(b.time||'00:00')));
  if(count)count.textContent=String(sorted.length);
  renderPartyCalendar();
  partyGrid.innerHTML=sorted.map(ev=>{
    const left=spotsLeft(ev);
    const scarcity=publicEventScarcity(ev);
    return I18n.html`<article class="event-card event-card-modern">
      <div class="event-card-img"><img src="${safeAttr(ev.image||'photoacceuil.jpg')}" alt="${safeAttr(ev.title)}" loading="lazy"><span class="event-card-type">${safeText(I18n.t(ev.eventType)||I18n.t('Atelier'))}</span></div>
      <div class="event-card-body">
        <div class="event-card-date">${formatEventDate(ev)} · ${safeText(ev.time||'18:00')}</div>
        <h3 class="event-card-title"><a class="event-card-link" href="${safeAttr(storefrontLink('event',ev))}">${safeText(I18n.field(ev,'title'))}</a></h3>
        <p class="event-card-desc">${safeText(ev.description||I18n.t('Réservez votre place pour une activité peinture Arty.'))}</p>
        <div class="event-card-mini-meta"><span>${safeText(ev.duration||I18n.t('2 heures'))}</span><span>${safeText(ev.location||I18n.t('Lieu à confirmer'))}</span></div>
        <div class="event-card-footer">
          <span class="event-card-price">${eventTicketTierPricesHTML(ev,'card')}</span>
          ${scarcity.show?`<span class="event-card-spots ${scarcity.className}">${safeText(scarcity.label)}</span>`:''}
        </div>
        <button class="btn btn-orange btn-sm" onclick="openBooking(${ev.id})" ${left<=0?'disabled style="opacity:.45"':''}>Réserver des billets</button>
      </div>
    </article>`;
  }).join('');
  if(!sorted.length)partyGrid.innerHTML=I18n.html`<div class="event-empty-card"><h3>Aucun événement publié pour le moment</h3><p>Vous pouvez quand même demander un événement privé pour un anniversaire, mariage, fête ou activité familiale.</p><button class="btn btn-orange" onclick="scrollToEventRequest()">Demander un événement →</button></div>`;
}
// ===== PROFILE =====
async function renderProfilePage(){
  const c=document.getElementById('profilePageContent');if(!currentUser)return;
  const av=currentUser.picture?`<img src="${currentUser.picture}">`:`${currentUser.name.charAt(0).toUpperCase()}`;
  const badge=currentUser.role==='admin'?'<span class="profile-badge admin">Admin</span>':currentUser.role==='staff'?I18n.html('<span class="profile-badge admin">Équipe ARTY</span>'):I18n.html('<span class="profile-badge user">Membre</span>');
  const prov=currentUser.provider==='google'?'Google':I18n.t('Courriel & mot de passe');
  c.innerHTML=I18n.html`<div style="padding-top:20px"><div class="profile-header"><div class="profile-avatar">${av}</div><div class="profile-meta"><h2>${currentUser.name}</h2><p>${currentUser.email} · ${prov}</p>${badge}</div></div><div class="profile-tabs"><button class="profile-tab active" onclick="switchPTab('orders',this)">Commandes</button><button class="profile-tab" onclick="switchPTab('bookings',this)">Réservations</button><button class="profile-tab" onclick="switchPTab('settings',this)">Paramètres</button></div><div class="profile-panel active" id="panel-orders"><div class="profile-card"><h3>Historique des Commandes</h3><div id="ordersWrap"><p style="color:var(--text-faint)">Chargement...</p></div></div></div><div class="profile-panel" id="panel-bookings"><div class="profile-card"><h3>Mes Réservations</h3><div id="bookingsWrap"><p style="color:var(--text-faint)">Chargement...</p></div></div></div><div class="profile-panel" id="panel-settings"><div class="profile-card"><h3>Paramètres du Compte</h3><div class="form-group"><label>Nom</label><input type="text" id="profileName" value="${currentUser.name}"></div><div class="form-group"><label>Courriel</label><input type="email" value="${currentUser.email}" disabled style="opacity:.5"></div>${currentUser.provider==='local'?I18n.html`<div class="form-group"><label>Mot de passe actuel</label><input type="password" id="pCurPw" placeholder="Requis pour changer"></div><div class="form-group"><label>Nouveau mot de passe</label><input type="password" id="pNewPw" placeholder="Laisser vide pour garder"></div>`:I18n.html('<p style="font-size:.86rem;color:var(--text-light);margin:14px 0">Mot de passe géré par Google.</p>')}<button class="btn btn-teal" onclick="updateProfile()">Sauvegarder</button></div></div></div>`;
  try{const r=await artyFetch('/api/orders/mine',{headers:authH()});const orders=await r.json();document.getElementById('ordersWrap').innerHTML=orders.length?orders.map(o=>`<div class="order-item"><div><div class="order-id">${o.id}</div><div class="order-date">${new Date(o.createdAt).toLocaleDateString(I18n.locale())}</div><div class="order-items-list">${o.items.map(i=>i.name+' ×'+i.qty).join(', ')}</div></div><div style="text-align:right"><div class="order-total">${I18n.currency(o.total.toFixed(2))}</div><span class="order-status">${I18n.status(o.status)}</span></div></div>`).join(''):I18n.html('<div class="empty-state"><div class="empty-state-icon">📦</div><p>Aucune commande</p></div>')}catch{}
  try{const r=await artyFetch('/api/bookings/mine',{headers:authH()});const bks=await r.json();document.getElementById('bookingsWrap').innerHTML=bks.length?bks.map(b=>I18n.html`<div class="order-item"><div><div class="order-id">${b.event?.title||I18n.t('Événement')}</div><div class="order-date">${b.event?.date||''} · ${b.guests} personne(s)</div></div><div><span class="order-status">${I18n.status(b.status)}</span></div></div>`).join(''):I18n.html('<div class="empty-state"><div class="empty-state-icon">🎫</div><p>Aucune réservation</p></div>')}catch{}
}
function switchPTab(t,btn){document.querySelectorAll('.profile-tab').forEach(b=>b.classList.remove('active'));document.querySelectorAll('.profile-panel').forEach(p=>p.classList.remove('active'));btn.classList.add('active');document.getElementById('panel-'+t).classList.add('active')}
async function updateProfile(){const body={name:document.getElementById('profileName').value};if(currentUser.provider==='local'){const cp=document.getElementById('pCurPw')?.value,np=document.getElementById('pNewPw')?.value;if(np){body.currentPassword=cp;body.newPassword=np}}try{const r=await artyFetch('/api/users/me',{method:'PUT',headers:authH(),body:JSON.stringify(body)});const d=await r.json();if(!r.ok)return showToast(d.error,'error');currentUser=d.user;localStorage.setItem('arty_user',JSON.stringify(currentUser));updateAuthUI();showToast(I18n.t('Profil mis à jour!'),'success')}catch{showToast(I18n.t('Erreur'),'error')}}

// ===== CART & CHECKOUT =====
function normalizeCartId(id){return String(id)}
function cleanCart(){
  cart=(cart||[]).map(i=>({
    id:normalizeCartId(i.id),
    name:String(i.name||''),
    price:Number(i.price)||0,
    image:i.image||'',
    qty:Math.max(1,parseInt(i.qty)||1),
    type:i.type || (String(i.id).startsWith('bundle-')?'bundle':'kit'),
    customData:i.customData||null,
    discountLabel:i.discountLabel||'',
    originalPrice:Number(i.originalPrice)||Number(i.price)||0
  })).filter(i=>i.id&&i.name&&i.qty>0);
}
function addToCart(kitId){
  const kit=allKits.find(k=>String(k.id)===String(kitId));
  if(!kit)return;
  if(kit.inStock===false)return showToast(I18n.t('Ce produit est épuisé'),'error');
  const qty=parseInt(document.getElementById('pQty')?.value||1);
  const id=normalizeCartId(kit.id);
  const ex=cart.find(i=>String(i.id)===id);
  if(ex)ex.qty+=qty;
  else cart.push({id,name:kit.name,price:Number(kit.price)||0,image:kit.image,qty,type:'kit'});
  saveCart();updateCartUI();showToast(I18n.msg`${kit.name} ajouté au panier!`,'success');
}
function buyNow(id){if(addToCart(id)!==false)setTimeout(()=>goToCheckout(),250)}
function addBundleToCart(bundleId){
  const b=allBundles.find(x=>String(x.id)===String(bundleId));
  if(!b)return;
  const id='bundle-'+b.id;
  const ex=cart.find(i=>String(i.id)===id);
  if(ex)ex.qty+=1;
  else cart.push({id,name:b.name+I18n.t(' (Ensemble)'),price:Number(b.price)||0,image:b.image,qty:1,type:'bundle'});
  saveCart();updateCartUI();showToast(I18n.t('Ensemble ajouté au panier!'),'success')
}
function removeFromCart(id){
  const sid=String(id);
  cart=cart.filter(i=>String(i.id)!==sid);
  saveCart();updateCartUI();renderCartItems();refreshCheckoutIfOpen();
}
function changeCartQty(id,delta){
  const item=cart.find(i=>String(i.id)===String(id));
  if(!item)return;
  item.qty=Math.max(1,(parseInt(item.qty)||1)+delta);
  saveCart();updateCartUI();renderCartItems();refreshCheckoutIfOpen();
}
function clearCart(){cart=[];saveCart();updateCartUI();renderCartItems();refreshCheckoutIfOpen()}
function saveCart(){cleanCart();localStorage.setItem('arty_cart',JSON.stringify(cart))}
function updateCartUI(){const n=navCartQuantity();renderNavCartCount('cartBtn','cartCount',n);syncMobileCart(n)}
function getSubtotal(){return cart.reduce((s,i)=>s+(Number(i.price)||0)*(parseInt(i.qty)||0),0)}
function getTotal(){return getSubtotal()}
function openCart(){closeMobileNavigation();renderCartItems();document.getElementById('cartOverlay').classList.add('open');document.getElementById('cartSidebar').classList.add('open');document.body.style.overflow='hidden'}
function closeCart(){document.getElementById('cartOverlay').classList.remove('open');document.getElementById('cartSidebar').classList.remove('open');document.body.style.overflow=''}
function goToCheckout(){if(!cart.length)return showToast(I18n.t('Panier vide'),'error');closeCart();navigate('#/checkout')}
function renderCartItems(){
  const c=document.getElementById('cartItems'),f=document.getElementById('cartFooter');
  if(!c||!f)return;
  if(!cart.length){c.innerHTML=I18n.html('<div class="cart-empty"><div class="cart-empty-icon">Panier</div><p>Panier vide</p></div>');f.style.display='none';return}
  f.style.display='block';
  c.innerHTML=cart.map(i=>I18n.html`<div class="cart-item">
    <img src="${safeAttr(i.image)}" class="cart-item-img" alt="${safeAttr(i.name)}">
    <div class="cart-item-info"><div class="cart-item-name">${safeText(i.name)}</div><div class="cart-item-price">${I18n.currency(toMoney(i.price))}</div>
      <div class="cart-qty-control"><button onclick="changeCartQty('${safeAttr(i.id)}',-1)">−</button><span>${i.qty}</span><button onclick="changeCartQty('${safeAttr(i.id)}',1)">+</button></div>
    </div>
    <button class="cart-item-remove" onclick="removeFromCart('${safeAttr(i.id)}')" aria-label="Retirer">×</button>
  </div>`).join('');
  document.getElementById('cartTotal').textContent=`${I18n.currency(getTotal().toFixed(2))}`;
}
function checkout(){goToCheckout()}
function refreshCheckoutIfOpen(){
  if(location.hash!=='#/checkout')return;
  // A cart edit rebuilds the summary and the form. Restore only the current
  // buyer's text fields before the province selector and quote are mounted.
  // Never persist the draft or carry an agreement over to a changed order.
  const draft=new Map();
  for(const id of ['coName','coEmail','coPhone','coAddress','coCity','coProvince','coPostal','coCountry','coNotes']){
    const field=document.getElementById(id);
    if(field)draft.set(id,field.value);
  }
  renderCheckoutPage();
  for(const [id,value] of draft){
    const field=document.getElementById(id);
    if(field)field.value=value;
  }
}
function validateEmail(email){return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email||'').trim())}
function marketingOptInMarkup(id){
  if (!marketingSignup) return '';
  return `<div class="marketing-opt-in">
    <label for="${id}"><input type="checkbox" id="${id}" aria-describedby="${id}Details">
      <span>${I18n.t('Je souhaite recevoir les courriels d’Arty Création sur les ateliers, les nouveautés et les offres.')} </span></label>
    <small id="${id}Details">${I18n.t('Facultatif. Vous pouvez vous désabonner en tout temps.')}<br>
      ARTY Création · ${safeText(marketingSignup.address)} · <a href="mailto:${safeAttr(marketingSignup.contact)}">${safeText(marketingSignup.contact)}</a></small>
  </div>`;
}
function selectedMarketingOptIn(id){
  return marketingSignup && document.getElementById(id)?.checked ? { marketingConsent:true, marketingConsentVersion:marketingSignup.version } : {};
}
function clearMarketingOptIn(id){
  const checkbox=document.getElementById(id);
  if(checkbox && !checkbox.disabled) checkbox.checked=false;
}
function renderCheckoutPage(){
  const c=document.getElementById('checkoutPageContent');
  if(!c)return;
  if(!cart.length){c.innerHTML=I18n.html`<div class="checkout-empty"><div class="section-tag">Panier</div><h2 class="section-heading">Votre panier est <span class="accent">vide</span></h2><p class="section-sub">Ajoutez un kit ou un ensemble avant de continuer.</p><a href="#/paintings" class="btn btn-orange">Voir les kits →</a></div>`;return}
  const hasEventTickets=cart.some(item=>item.type==='event-ticket'),needsShipping=cart.some(item=>item.type!=='event-ticket'),ticketOnly=hasEventTickets&&!needsShipping;
  const savedAddress=currentUser?.defaultAddress||{};
  const checkoutName=currentUser?.name||'',checkoutEmail=currentUser?.email||'',checkoutPhone=currentUser?.phone||'';
  const userBox=currentUser?I18n.html`<div class="checkout-account-box connected"><strong>Connecté comme ${safeText(currentUser.name)}</strong><span>${safeText(currentUser.email)}</span></div>`:I18n.html`<div class="checkout-account-box"><strong>Pas de compte?</strong><span>Vous pouvez créer un compte ou acheter comme invité. Le courriel est obligatoire pour recevoir la confirmation.</span><div class="checkout-account-actions"><button class="btn btn-orange btn-sm" onclick="openModal('auth','register')">Créer un compte</button><button class="btn btn-ghost btn-sm" onclick="openModal('auth','login')">Connexion</button></div></div>`;
  const summary=cart.map(i=>`<div class="checkout-line"><img src="${safeAttr(i.image)}" alt="${safeAttr(i.name)}"><div><strong>${safeText(i.name)}</strong>${configuredKitDetailsHTML(i,'checkout-config-details')}<small>${i.type==='event-ticket'?I18n.msg`${i.qty} personne${i.qty>1?'s':''}`:I18n.msg`Qté ${i.qty}`} × ${I18n.currency(toMoney(i.price))}</small></div><span>${I18n.currency(toMoney(i.price*i.qty))}</span></div>`).join('');
  const shippingStep=needsShipping?I18n.html`<div class="checkout-step-title"><span>2</span><div><h3>Livraison</h3><p>Adresse pour recevoir les produits physiques.</p></div></div>
        <div class="form-group"><label>Adresse complète *</label><input type="text" id="coAddress" value="${safeAttr(savedAddress.line1||'')}" placeholder="Numéro, rue, appartement"></div>
        <div class="form-row"><div class="form-group"><label>Ville</label><input type="text" id="coCity" value="${safeAttr(savedAddress.city||'')}" placeholder="Ville"></div><div class="form-group"><label>Province</label><input type="text" id="coProvince" value="${safeAttr(savedAddress.province||'QC')}"></div></div>
        <div class="form-row"><div class="form-group"><label>Code postal</label><input type="text" id="coPostal" value="${safeAttr(savedAddress.postal||'')}" placeholder="A1A 1A1"></div><div class="form-group"><label>Pays</label><input type="text" id="coCountry" value="${safeAttr(savedAddress.country||'Canada')}"></div></div>
        <div class="form-group"><label>Note de livraison</label><textarea id="coNotes" placeholder="Instructions spéciales pour la livraison"></textarea></div>`:I18n.html`<div class="checkout-step-title"><span>2</span><div><h3>Billets électroniques</h3><p>Aucune adresse de livraison n’est nécessaire.</p></div></div><div class="checkout-ticket-delivery"><strong>Vos billets sont protégés jusqu’au paiement.</strong><p>Après confirmation du paiement, les billets avec leurs codes d’entrée seront créés et envoyés au courriel indiqué ci-dessus.</p></div>`;
  const paymentUnavailable=hasEventTickets&&!ticketPaymentsConfigured;
  const english=I18n.language()==='en';
  const legalBase=english?'/en/legal':'/legal';
  const policyLinks=`<a href="${legalBase}/sales" data-checkout-policy="sales" target="_blank" rel="noopener">${english?'Terms of sale':'Conditions de vente'}</a>
    · <a href="${legalBase}/privacy" target="_blank" rel="noopener">${english?'Privacy policy':'Politique de confidentialité'}</a>
    · <a href="${legalBase}" target="_blank" rel="noopener">${english?'All policies':'Toutes les politiques'}</a>
    ${needsShipping?`· <a href="${legalBase}/shipping" data-checkout-policy="shipping" target="_blank" rel="noopener">${english?'Shipping':'Livraison'}</a>
    · <a href="${legalBase}/returns" data-checkout-policy="returns" target="_blank" rel="noopener">${english?'Returns':'Retours'}</a>`:''}
    ${hasEventTickets?`· <a href="${legalBase}/public-events" data-checkout-policy="public-events" target="_blank" rel="noopener">${english?'Workshop terms':'Conditions des ateliers'}</a>`:''}
    ${cart.some(item=>['custom-photo','custom-studio','custom-bag'].includes(item.type))?
      `· <a href="${legalBase}/studio" data-checkout-policy="studio" target="_blank" rel="noopener">${english?'Studio terms':'Conditions du Studio'}</a>`:''}
    ${english?'· <a href="/legal/sales" data-checkout-policy="sales" target="_blank" rel="noopener" lang="fr">Conditions en français</a>':''}`;
  c.innerHTML=I18n.html`
    <div class="checkout-hero-clean">
      <div><div class="section-tag">Paiement</div><h2 class="section-heading">Finaliser votre <span class="accent">commande</span></h2><p>${hasEventTickets?I18n.t('Les billets sont émis uniquement après la confirmation du paiement.'):I18n.t('Vérifiez vos coordonnées, votre livraison et le résumé avant de payer.')}</p></div>
      <button class="btn btn-ghost" onclick="navigate('${ticketOnly?'#/party':'#/paintings'}')">← Continuer à magasiner</button>
    </div>
    <div class="checkout-layout">
      <section class="checkout-card-main">
        <div class="checkout-step-title"><span>1</span><div><h3>Client</h3><p>Compte ou achat invité.</p></div></div>
        ${userBox}
        <div class="form-row"><div class="form-group"><label>Nom complet</label><input type="text" id="coName" value="${safeAttr(checkoutName)}" placeholder="Votre nom"></div><div class="form-group"><label>Courriel *</label><input type="email" id="coEmail" value="${safeAttr(checkoutEmail)}" placeholder="nom@exemple.com"></div></div>
        <div class="form-group"><label>Téléphone</label><input type="text" id="coPhone" value="${safeAttr(checkoutPhone)}" placeholder="Optionnel"></div>
        ${marketingOptInMarkup('coMarketingOptIn')}
        ${shippingStep}
        <div class="checkout-step-title"><span>3</span><div><h3>Paiement sécurisé</h3><p>${paymentUnavailable?I18n.t('Le paiement et sa confirmation automatique doivent être configurés avant la vente de billets.'):stripeConfigured?I18n.t('Paiement intégré avec Stripe. ARTY ne reçoit jamais le numéro complet de la carte.'):I18n.t('Le paiement en ligne n’est pas encore connecté.')}</p></div></div>
        <div class="payment-provider-box ${stripeConfigured&&!paymentUnavailable?'stripe-ready':''} ${paymentUnavailable?'payment-required':''}"><strong>${paymentUnavailable?I18n.t('Paiement des billets indisponible'):stripeConfigured?I18n.t('Paiement sécurisé par Stripe'):I18n.t('Paiement en ligne indisponible')}</strong><p>${paymentUnavailable?I18n.t('La commande ne peut pas être passée et aucun billet ne sera créé tant que la confirmation sécurisée du paiement n’est pas active.'):stripeConfigured?I18n.t('Cliquez sur Continuer au paiement pour afficher le formulaire sécurisé.'):I18n.t('La commande sera enregistrée en attente de paiement.')}</p></div>
        <fieldset class="checkout-agreement" id="checkoutAgreement">
          <legend>${english?'Order agreement':'Contrat de commande'}</legend>
          <label for="coPolicyAccept"><input type="checkbox" id="coPolicyAccept" required aria-describedby="coPolicyLinks coPolicyError">
            <span>${english?'I accept the terms of sale, acknowledge the privacy policy, and choose English for this order.':'J’accepte les conditions de vente et j’ai pris connaissance de la politique de confidentialité.'}</span>
          </label>
          <div class="checkout-agreement-links" id="coPolicyLinks">${policyLinks}</div>
          <p class="checkout-agreement-error" id="coPolicyError" role="alert" hidden></p>
        </fieldset>
        <div class="stripe-payment-panel" id="stripePaymentPanel" style="display:none">
          <div class="stripe-payment-head"><strong>Paiement par carte</strong><span id="stripeOrderLabel"></span></div>
          <div id="ticketSeatHoldCountdown" class="stripe-payment-message" role="status" aria-live="polite" hidden></div>
          <div id="payment-element"></div>
          <div id="stripePaymentMessage" class="stripe-payment-message"></div>
          <button class="btn btn-orange checkout-submit" id="stripePayBtn" onclick="confirmStripePayment()">Payer maintenant →</button>
        </div>
        <button class="btn btn-orange checkout-submit" id="placeOrderBtn" onclick="placeOrder()" ${paymentUnavailable?'disabled':''}>${paymentUnavailable?I18n.t('Paiement requis pour acheter les billets'):stripeConfigured?I18n.t('Continuer au paiement sécurisé →'):I18n.t('Créer la commande →')}</button>
      </section>
      <aside class="checkout-summary-card">
        <h3>Résumé</h3>${summary}
        <div class="checkout-total-row"><span>Sous-total</span><strong>${I18n.currency(toMoney(getSubtotal()))}</strong></div>
        <div class="checkout-note-small">${hasEventTickets?(needsShipping?I18n.t('Les accès seront envoyés après paiement. Les produits physiques seront livrés à l’adresse indiquée.'):I18n.t('Un seul billet par événement indiquera le nombre total de personnes admises.')):I18n.t('Les taxes et frais de livraison applicables sont confirmés au paiement.')}</div>
      </aside>
    </div>`;
  document.getElementById('coEmail')?.addEventListener('input',()=>clearMarketingOptIn('coMarketingOptIn'));
  document.getElementById('coPolicyAccept').addEventListener('change',event=>{
    if(event.target.checked){
      event.target.removeAttribute('aria-invalid');
      document.getElementById('coPolicyError').hidden=true;
    }
  });
  c.oninput=event=>{
    const id=event.target.id;
    if(id.startsWith('co')&&!['coPolicyAccept','coMarketingOptIn'].includes(id)){
      document.getElementById('coPolicyAccept').checked=false;
    }
  };
}
function showCheckoutAgreementError(message){
  const checkbox=document.getElementById('coPolicyAccept');
  const error=document.getElementById('coPolicyError');
  if(!checkbox||!error)return;
  error.textContent=message;
  error.hidden=false;
  checkbox.setAttribute('aria-invalid','true');
  checkbox.focus({preventScroll:true});
  checkbox.scrollIntoView({block:'center',behavior:'instant'});
}

async function placeOrder(){
  if(!cart.length)return showToast(I18n.t('Panier vide'),'error');
  const hasEventTickets=cart.some(item=>item.type==='event-ticket'),needsShipping=cart.some(item=>item.type!=='event-ticket');
  const name=document.getElementById('coName')?.value.trim();
  const email=document.getElementById('coEmail')?.value.trim();
  const phone=document.getElementById('coPhone')?.value.trim();
  const address=document.getElementById('coAddress')?.value.trim()||'';
  const city=document.getElementById('coCity')?.value.trim()||'';
  const province=document.getElementById('coProvince')?.value.trim()||'';
  const postal=document.getElementById('coPostal')?.value.trim()||'';
  const country=document.getElementById('coCountry')?.value.trim()||'';
  const notes=document.getElementById('coNotes')?.value.trim()||'';
  if(!name)return showToast(I18n.t('Entrez votre nom'),'error');
  if(!email||!validateEmail(email))return showToast(I18n.t('Entrez un courriel valide'),'error');
  if(needsShipping&&!address)return showToast(I18n.t('Entrez l’adresse de livraison'),'error');
  if(hasEventTickets&&!ticketPaymentsConfigured)return showToast(I18n.t('Le paiement sécurisé doit être entièrement configuré avant de vendre des billets'),'error');
  const checkbox=document.getElementById('coPolicyAccept');
  const english=I18n.language()==='en';
  if(!checkbox?.checked)return showCheckoutAgreementError(english?'Accept the terms of sale to continue.':'Acceptez les conditions de vente pour continuer.');
  const btn=document.getElementById('placeOrderBtn');
  if(!btn||btn.disabled)return;
  if(stripeConfigured && typeof window.Stripe!=='function'){
    return showToast(I18n.t('Stripe ne s’est pas chargé. Rechargez la page.'),'error');
  }
  const payload={items:cart,total:getTotal(),customer:{name,email,phone},address:{line1:address,city,province,postal,country,notes},checkoutMode:currentUser?'account':'guest',...selectedMarketingOptIn('coMarketingOptIn')};
  const marketingCheckbox=document.getElementById('coMarketingOptIn');
  if(marketingCheckbox)marketingCheckbox.disabled=true;
  const originalLabel=btn.textContent;
  btn.disabled=true;
  btn.textContent=I18n.t('Préparation du paiement...');
  let paymentStarted=false;
  try{
    const preview=await artyFetch('/api/checkout/agreement',{method:'POST',headers:authH(),body:JSON.stringify(payload)});
    const offer=await preview.json();
    if(!preview.ok)throw new Error(offer.error||I18n.t('Erreur'));
    if(!btn.isConnected||!document.getElementById('page-checkout').classList.contains('active')||!checkbox.checked)return;
    if(!window.ArtyConfirmCheckoutQuote?.(offer.pricing)){
      checkbox.checked=false;
      showCheckoutAgreementError(english?'Your order total or terms have changed. Review them and accept the terms again.':
        'Le total ou les conditions ont changé. Vérifiez-les, puis acceptez de nouveau les conditions.');
      return;
    }
    const agreement={token:offer.token,accepted:true,frenchVersionPresented:true,language:english?'en':'fr',englishChoice:english};
    const r=await artyFetch('/api/orders',{method:'POST',headers:authH(),body:JSON.stringify({...payload,agreement})});
    const d=await r.json();
    if(!r.ok){
      if(d.code==='agreement_required'){
        checkbox.checked=false;
        window.refreshArtyCheckoutQuote?.();
        showCheckoutAgreementError(d.error);
        return;
      }
      throw new Error(d.error||I18n.t('Erreur'));
    }
    if(d.payment?.provider==='stripe' && d.payment?.clientSecret){
      await mountStripePayment(d.order,d.payment);
      paymentStarted=true;
      btn.style.display='none';
      document.getElementById('checkoutAgreement').hidden=true;
      return;
    }
    cart=[];saveCart();updateCartUI();
    showOrderSuccess(d.order,I18n.t('Paiement: en attente. Stripe n’est pas encore disponible pour cette commande.'));
    renderCheckoutPage();
  }catch(err){
    showToast(err.message||I18n.t('Erreur lors de la commande'),'error');
  }finally{
    if(!paymentStarted){
      if(marketingCheckbox)marketingCheckbox.disabled=false;
      btn.disabled=false;
      btn.textContent=originalLabel;
    }
  }
}
function showOrderSuccess(order,paymentNote){
  document.getElementById('successTitle').textContent=I18n.t('Commande reçue!');
  document.getElementById('successSubtitle').textContent=I18n.t('Nous avons enregistré votre commande.');
  document.getElementById('successOrderId').textContent=I18n.msg`Commande #${order.id}`;
  document.getElementById('successPaymentNote').innerHTML=paymentNote||'';
  document.getElementById('successModal').classList.add('active');
  document.body.style.overflow='hidden';
}
function stopTicketSeatHoldTimer(){
  if(ticketSeatHoldTimer)clearInterval(ticketSeatHoldTimer);
  ticketSeatHoldTimer=null;
}
function renderTicketSeatHoldCountdown(){
  const timer=document.getElementById('ticketSeatHoldCountdown');
  const order=currentStripeOrder,expiresAt=Date.parse(String(order?.eventHoldExpiresAt||''));
  if(!timer||!Number.isFinite(expiresAt))return;
  timer.hidden=false;
  const seconds=Math.max(0,Math.ceil((expiresAt-Date.now())/1000));
  const english=I18n.language?.()==='en';
  if(seconds>0){
    const clock=String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');
    timer.textContent=english?'Your tickets are reserved for '+clock+' while you pay.':'Vos places sont réservées pendant '+clock+' pour terminer le paiement.';
    return;
  }
  if(stripePaymentInProgress){
    timer.textContent=english?'Payment is being processed.':'Paiement en cours de traitement.';
    return;
  }
  timer.innerHTML=english?'Your 10-minute ticket reservation expired. <button type="button" class="btn btn-ghost btn-sm" onclick="restartExpiredTicketCheckout()">Start again</button>':'Votre réservation de 10 minutes a expiré. <button type="button" class="btn btn-ghost btn-sm" onclick="restartExpiredTicketCheckout()">Recommencer</button>';
  const payBtn=document.getElementById('stripePayBtn');
  if(payBtn)payBtn.disabled=true;
  stopTicketSeatHoldTimer();
}
function restartExpiredTicketCheckout(){
  stopTicketSeatHoldTimer();
  stripeInstance=null;stripeElements=null;currentStripeOrder=null;currentStripePayment=null;
  renderCheckoutPage();
  showToast(I18n.language?.()==='en'?'Reservation expired. Please start a new checkout.':'Réservation expirée. Veuillez recommencer le paiement.','error');
}
async function mountStripePayment(order,payment){
  if(!window.Stripe)return showToast(I18n.t('Stripe ne s’est pas chargé. Rechargez la page.'),'error');
  if(!payment.publishableKey)return showToast(I18n.t('Clé publishable Stripe manquante'),'error');
  stripeInstance=Stripe(payment.publishableKey);
  stopTicketSeatHoldTimer();
  currentStripeOrder=order;
  currentStripePayment=payment;
  const appearance={theme:'flat',variables:{colorPrimary:'#1B9AAA',colorText:'#2C2418',colorDanger:'#D44',borderRadius:'14px',fontFamily:'Outfit, sans-serif'}};
  stripeElements=stripeInstance.elements({clientSecret:payment.clientSecret,appearance,locale:I18n.language()});
  const paymentElement=stripeElements.create('payment',{layout:{type:'accordion',defaultCollapsed:false,radios:'always'},business:{name:'Arty Création'}});
  const panel=document.getElementById('stripePaymentPanel');
  const label=document.getElementById('stripeOrderLabel');
  const message=document.getElementById('stripePaymentMessage');
  if(label)label.textContent=`Commande ${order.id} · ${I18n.currency(toMoney(order.total))}`;
  if(message)message.textContent='';
  if(panel)panel.style.display='block';
  paymentElement.mount('#payment-element');
  if(order.eventHoldExpiresAt){renderTicketSeatHoldCountdown();ticketSeatHoldTimer=setInterval(renderTicketSeatHoldCountdown,1000)}
  panel?.scrollIntoView({behavior:'smooth',block:'center'});
  showToast(I18n.t('Commande créée. Entrez la carte pour payer.'),'success');
}
async function confirmStripePayment(){
  if(!stripeInstance||!stripeElements||!currentStripeOrder||!currentStripePayment)return showToast(I18n.t('Paiement Stripe non prêt'),'error');
  if(currentStripeOrder.eventHoldExpiresAt && Date.now()>=Date.parse(currentStripeOrder.eventHoldExpiresAt))return restartExpiredTicketCheckout();
  stripePaymentInProgress=true;
  const btn=document.getElementById('stripePayBtn');
  const msg=document.getElementById('stripePaymentMessage');
  if(btn){btn.disabled=true;btn.textContent=I18n.t('Paiement en cours...')}
  if(msg){msg.textContent=I18n.t('Traitement du paiement...');msg.className='stripe-payment-message'}
  try{
    const result=await stripeInstance.confirmPayment({
      elements:stripeElements,
      confirmParams:{return_url:window.location.origin+window.location.pathname+`#/payment-complete?order=${encodeURIComponent(currentStripeOrder.id)}`},
      redirect:'if_required'
    });
    if(result.error){
      if(msg){msg.textContent=result.error.message||I18n.t('Paiement refusé');msg.className='stripe-payment-message error'}
      if(btn){btn.disabled=false;btn.textContent=I18n.t('Réessayer le paiement →')}
      return;
    }
    const pi=result.paymentIntent;
    const r=await artyFetch('/api/stripe/confirm-order',{method:'POST',headers:authH(),body:JSON.stringify({orderId:currentStripeOrder.id,paymentIntentId:pi?.id||currentStripePayment.paymentIntentId})});
    const d=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(d.error||I18n.t('Paiement traité, mais confirmation serveur impossible'));
    stopTicketSeatHoldTimer();
    cart=[];saveCart();updateCartUI();
    const issuedTicket=Array.isArray(d.tickets)?d.tickets[0]:null;
    if(issuedTicket?.code){
      lastTicketEmailStatus=d.emailStatus||'';
      currentStripeOrder=null;currentStripePayment=null;stripeElements=null;
      showToast(I18n.t('Paiement confirmé. Vos billets sont prêts.'),'success');
      navigate(`#/ticket/${encodeURIComponent(issuedTicket.code)}`);
      return;
    }
    if((d.order?.paymentStatus||'')!=='paid'){
      showToast(I18n.t('Paiement en traitement. Les billets seront envoyés après confirmation.'),'success');
      navigate(`#/payment-complete?order=${encodeURIComponent(currentStripeOrder.id)}`);
      return;
    }
    if(window.ARTYMarketing?.hasPendingPurchase?.()&&openCleanPaidConfirmation())return;
    showOrderSuccess(d.order||currentStripeOrder,I18n.t('Paiement Stripe confirmé. La commande est maintenant marquée comme payée.'));
    renderCheckoutPage();
  }catch(err){
    console.error(err);
    if(msg){msg.textContent=err.message||I18n.t('Erreur de paiement');msg.className='stripe-payment-message error'}
    if(btn){btn.disabled=false;btn.textContent=I18n.t('Réessayer le paiement →')}
  } finally {
    stripePaymentInProgress=false;
    renderTicketSeatHoldCountdown();
  }
}
function openCleanPaidConfirmation(){
  try{sessionStorage.setItem('arty_paid_confirmation','1');location.assign(I18n.language()==='en'?'/en/':'/');return true}catch{return false}
}
async function renderPaymentCompletePage(){
  const c=document.getElementById('checkoutPageContent');
  if(!c)return;
  c.innerHTML=I18n.html`<div class="checkout-empty"><div class="section-tag">Paiement</div><h2 class="section-heading">Vérification du <span class="accent">paiement</span></h2><p class="section-sub">Votre banque peut prendre un moment pour confirmer le paiement. Si votre commande contient des billets, ils seront créés et envoyés par courriel uniquement après cette confirmation.</p><a href="#/profile" class="btn btn-orange">Voir mon compte</a></div>`;
  // Stripe appends the payment intent to the return URL after bank authentication.
  // Confirm it with the server; never send the return URL or client secret to marketing.
  const orderId=new URLSearchParams(location.hash.split('?')[1]||'').get('order');
  const query=new URLSearchParams(location.search);
  const intentId=query.get('payment_intent');
  if(!orderId||!/^pi_[A-Za-z0-9_]+$/.test(intentId||''))return;
  try{
    const response=await artyFetch('/api/stripe/confirm-order',{method:'POST',headers:authH(),body:JSON.stringify({orderId,paymentIntentId:intentId})});
    const result=await response.json();
    if(!response.ok||result.order?.paymentStatus!=='paid')return;
    cart=[];saveCart();updateCartUI();
    const ticket=Array.isArray(result.tickets)?result.tickets[0]:null;
    if(ticket?.code){history.replaceState(history.state,'',location.pathname);navigate('#/ticket/'+encodeURIComponent(ticket.code));return;}
    openCleanPaidConfirmation();
  }catch(error){console.warn('Payment return confirmation unavailable',error?.name||'Error')}
}

// ===== AUTH =====
function openModal(t,tab){
  closeMobileNavigation();
  const modal=document.getElementById(t+'Modal');
  if(t==='auth')modal.inert=false;
  modal.classList.add('active');
  document.body.style.overflow='hidden';
  if(t==='auth')switchAuthTab(['register','forgot','reset'].includes(tab)?tab:'login');
  if(t==='auth')setTimeout(()=>initGoogleSignIn(),120);
}
function closeModal(t){
  const modal=document.getElementById(t+'Modal');
  modal.classList.remove('active');
  document.body.style.overflow='';
  if(t==='auth'){modal.inert=true;clearMarketingOptIn('regMarketingOptIn')}
}
function switchAuthTab(t){
  const active=['login','register','forgot','reset'].includes(t)?t:'login';
  document.getElementById('tabLogin')?.classList.toggle('active',active==='login');
  document.getElementById('tabRegister')?.classList.toggle('active',active==='register');
  const tabs=document.querySelector('#authModal .modal-tabs');if(tabs)tabs.style.display=['login','register'].includes(active)?'flex':'none';
  const googleOptions=document.getElementById('authGoogleOptions');
  const googleSlot=document.getElementById(active==='register'?'registerGoogleSlot':'loginGoogleSlot');
  if(googleOptions && googleSlot && googleOptions.parentElement!==googleSlot) googleSlot.append(googleOptions);
  const google=document.getElementById('googleBtnWrap'),divider=document.querySelector('#authModal .divider');
  if(google)google.style.display=['login','register'].includes(active)?'block':'none';
  if(divider)divider.style.display=['login','register'].includes(active)?'flex':'none';
  ['login','register','forgotPassword','resetPassword'].forEach(name=>{const el=document.getElementById(name+'Form');if(el)el.style.display=name===(active==='forgot'?'forgotPassword':active==='reset'?'resetPassword':active)?'block':'none'});
  const copy={login:[I18n.t('Bienvenue'),I18n.t('Connectez-vous à votre compte.')],register:[I18n.t('Créer un compte'),I18n.t('Inscription rapide et sécurisée.')],forgot:[I18n.t('Mot de passe oublié'),I18n.t('Recevez un lien sécurisé par courriel.')],reset:[I18n.t('Nouveau mot de passe'),I18n.t('Choisissez votre nouveau mot de passe.')]}[active];
  document.getElementById('authModalTitle').textContent=copy[0];
  document.getElementById('authModalSub').textContent=copy[1];
  if(active==='register'){
    const slot=document.getElementById('registerMarketingSlot');
    if(slot){
      const checked=slot.querySelector('input')?.checked===true;
      slot.innerHTML=marketingOptInMarkup('regMarketingOptIn');
      if(checked && slot.firstElementChild) slot.querySelector('input').checked=true;
    }
    updatePasswordMatchUI();
  } else clearMarketingOptIn('regMarketingOptIn');
}
async function doLogin(){
  const e=document.getElementById('loginEmail').value.trim().toLowerCase(),p=document.getElementById('loginPassword').value;
  if(!e||!p)return showToast(I18n.t('Remplissez tous les champs'),'error');
  try{const r=await artyFetch('/api/users/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:e,password:p})});const d=await r.json();if(!r.ok)return showToast(d.error||I18n.t('Connexion impossible'),'error');authToken=d.token;currentUser=d.user;localStorage.setItem('arty_token',authToken);localStorage.setItem('arty_user',JSON.stringify(currentUser));updateAuthUI();closeModal('auth');refreshCheckoutIfOpen();showToast(I18n.msg`Bienvenue, ${currentUser.name}!`,'success')}catch{showToast(I18n.t('Erreur de connexion'),'error')}
}
function initAuthValidation(){['regPassword','regPasswordConfirm'].forEach(id=>document.getElementById(id)?.addEventListener('input',updatePasswordMatchUI));document.getElementById('regEmail')?.addEventListener('input',()=>clearMarketingOptIn('regMarketingOptIn'))}
function togglePasswordField(id,btn){const input=document.getElementById(id);if(!input)return;const show=input.type==='password';input.type=show?'text':'password';if(btn)btn.textContent=show?I18n.t('Cacher'):I18n.t('Voir')}
function updatePasswordMatchUI(){
  const p=document.getElementById('regPassword')?.value||'';
  const c=document.getElementById('regPasswordConfirm')?.value||'';
  const f=document.getElementById('passwordFeedback');
  if(!f)return;
  f.classList.remove('ok','bad');
  if(!p&&!c){f.textContent=I18n.t('Utilisez au moins 6 caractères. Les deux mots de passe doivent être identiques.');return}
  if(p.length<6){f.textContent=I18n.t('Le mot de passe doit contenir au moins 6 caractères.');f.classList.add('bad');return}
  if(c&&p!==c){f.textContent=I18n.t('Les deux mots de passe ne sont pas identiques.');f.classList.add('bad');return}
  if(c&&p===c){f.textContent=I18n.t('Parfait, les mots de passe correspondent.');f.classList.add('ok');return}
  f.textContent=I18n.t('Confirmez le mot de passe pour éviter une erreur.');
}
async function doRegister(){
  const n=document.getElementById('regName').value.trim(),e=document.getElementById('regEmail').value.trim().toLowerCase(),p=document.getElementById('regPassword').value,pc=document.getElementById('regPasswordConfirm').value;
  if(!n||!e||!p||!pc)return showToast(I18n.t('Remplissez tous les champs'),'error');
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))return showToast(I18n.t('Entrez un courriel valide'),'error');
  if(p.length<6)return showToast(I18n.t('Mot de passe: 6 caractères minimum'),'error');
  if(p!==pc){updatePasswordMatchUI();return showToast(I18n.t('Les mots de passe ne correspondent pas'),'error')}
  try{const r=await artyFetch('/api/users/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:n,email:e,password:p,confirmPassword:pc,...selectedMarketingOptIn('regMarketingOptIn')})});const d=await r.json();if(!r.ok)return showToast(d.error||I18n.t('Inscription impossible'),'error');authToken=d.token;currentUser=d.user;localStorage.setItem('arty_token',authToken);localStorage.setItem('arty_user',JSON.stringify(currentUser));updateAuthUI();closeModal('auth');refreshCheckoutIfOpen();showToast(d.emailStatus==='sent'?I18n.t('Compte créé. Un courriel de bienvenue vous a été envoyé.'):I18n.msg`Bienvenue chez ARTY, ${currentUser.name}!`,'success')}catch{showToast(I18n.t('Erreur'),'error')}
}
async function requestPasswordReset(){
  const email=document.getElementById('forgotEmail')?.value.trim().toLowerCase(),button=document.getElementById('forgotPasswordButton');
  if(!email||!validateEmail(email))return showToast(I18n.t('Entrez un courriel valide'),'error');
  if(button){button.disabled=true;button.textContent=I18n.t('Envoi en cours...')}
  try{const r=await artyFetch('/api/users/forgot-password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email})});const d=await r.json().catch(()=>({}));if(!r.ok)return showToast(d.error||I18n.t('Envoi impossible'),'error');showToast(d.message||I18n.t('Si le compte existe, le lien a été envoyé.'),'success');switchAuthTab('login');document.getElementById('loginEmail').value=email}catch{showToast(I18n.t('Erreur de connexion'),'error')}finally{if(button){button.disabled=false;button.textContent=I18n.t('Envoyer le lien')}}
}
async function submitPasswordReset(){
  const token=document.getElementById('resetPasswordToken')?.value.trim(),password=document.getElementById('resetPassword')?.value||'',confirmPassword=document.getElementById('resetPasswordConfirm')?.value||'',button=document.getElementById('resetPasswordButton');
  if(!token)return showToast(I18n.t('Lien de réinitialisation invalide'),'error');
  if(password.length<6)return showToast(I18n.t('Le mot de passe doit contenir au moins 6 caractères'),'error');
  if(password!==confirmPassword)return showToast(I18n.t('Les mots de passe ne correspondent pas'),'error');
  if(button){button.disabled=true;button.textContent=I18n.t('Modification...')}
  try{const r=await artyFetch('/api/users/reset-password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,password,confirmPassword})});const d=await r.json().catch(()=>({}));if(!r.ok)return showToast(d.error||I18n.t('Modification impossible'),'error');history.replaceState(null,'',window.location.pathname+'#/');switchAuthTab('login');document.getElementById('resetPassword').value='';document.getElementById('resetPasswordConfirm').value='';showToast(d.message||I18n.t('Mot de passe modifié'),'success')}catch{showToast(I18n.t('Erreur de connexion'),'error')}finally{if(button){button.disabled=false;button.textContent=I18n.t('Modifier le mot de passe')}}
}
function logout(s){artyFetch('/api/users/logout',{method:'POST',headers:authH()}).catch(()=>{});authToken=null;currentUser=null;localStorage.removeItem('arty_token');localStorage.removeItem('arty_user');window.ArtyPostEventAdmin?.clear();updateAuthUI();navigate('#/');if(!s)showToast(I18n.t('Déconnecté'),'success')}

// ===== GOOGLE =====
function googleIcon(){return `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>`}
let initializedGoogleClient = '';
let googleLinkAction = null;
function initializeGoogleClient(){
  if(initializedGoogleClient===googleClientId)return;
  google.accounts.id.initialize({client_id:googleClientId,callback:handleGoogle,auto_select:false,cancel_on_tap_outside:true});
  initializedGoogleClient=googleClientId;
}
function initGoogleSignIn(retry=0){
  const w=document.getElementById('googleBtnWrap');if(!w)return;
  if(!googleClientId||googleClientId==='YOUR_GOOGLE_CLIENT_ID_HERE'){
    w.innerHTML=I18n.html`<button type="button" class="google-btn google-btn-disabled" onclick="showToast('Google non configuré. Ajoutez GOOGLE_CLIENT_ID dans Render ou googleClientId dans db.json','error')">${googleIcon()}Continuer avec Google</button><div class="google-help">Google sera actif dès que le Client ID est configuré.</div>`;
    return;
  }
  if(!window.google?.accounts?.id){
    w.innerHTML=I18n.html`<button class="google-btn google-btn-disabled" disabled>${googleIcon()}Chargement de Google...</button>`;
    if(retry<24)setTimeout(()=>initGoogleSignIn(retry+1),250);else w.innerHTML=I18n.html`<button type="button" class="google-btn google-btn-disabled" onclick="showToast('Google ne s’est pas chargé. Vérifiez le domaine autorisé et le script Google.','error')">${googleIcon()}Google non disponible</button>`;
    return;
  }
  try{
    initializeGoogleClient();
    w.innerHTML='';
    google.accounts.id.renderButton(w,{theme:'outline',size:'large',width:380,text:'continue_with',shape:'pill',locale:I18n.language()});
  }catch(err){
    console.error('Google init error',err);
    w.innerHTML=I18n.html`<button type="button" class="google-btn google-btn-disabled" onclick="showToast('Google non disponible pour ce domaine. Vérifiez Authorized JavaScript origins.','error')">${googleIcon()}Google non disponible</button>`;
  }
}
function renderProfileGoogleLink(){
  if(currentUser.googleLinked)return I18n.html`<p class="account-security-note">Identité Google associée</p>`;
  if(!googleClientId || googleClientId==='YOUR_GOOGLE_CLIENT_ID_HERE')return '';
  if(!currentUser.emailVerified)return I18n.html`<p class="account-security-note">Vérifiez votre courriel avant d’associer Google.</p>`;
  return I18n.html`<div class="account-provider-card"><div><strong>Associer Google</strong><p>Choisissez une identité Google qui utilise le courriel de ce compte.</p><div id="profileGoogleLinkButton"></div></div></div>`;
}
function initProfileGoogleLink(retry=0){
  const button=document.getElementById('profileGoogleLinkButton');
  if(!button || !currentUser?.emailVerified || currentUser.googleLinked || !authToken)return;
  if(googleLinkAction?.button===button && googleLinkAction.token===authToken)return;
  if(!window.google?.accounts?.id){
    button.textContent=I18n.t(retry<24?'Chargement de Google...':'Google non disponible');
    if(retry<24)setTimeout(()=>initProfileGoogleLink(retry+1),250);
    return;
  }
  try{
    initializeGoogleClient();
    const state='link-'+crypto.randomUUID();
    googleLinkAction={state,button,token:authToken,userId:currentUser.id};
    button.textContent='';
    google.accounts.id.renderButton(button,{theme:'outline',size:'large',text:'continue_with',shape:'pill',locale:I18n.language(),state});
  }catch{
    googleLinkAction=null;
    button.textContent=I18n.t('Google non disponible');
  }
}
async function completeGoogleLink(response){
  const action=googleLinkAction;
  if(!action || response.state!==action.state || authToken!==action.token || currentUser?.id!==action.userId)return;
  try{
    const result=await artyFetch('/api/users/google/link',{method:'POST',headers:authH(),body:JSON.stringify({credential:response.credential})});
    const data=await result.json().catch(()=>({}));
    if(authToken!==action.token || currentUser?.id!==action.userId)return;
    if(!result.ok)return showToast(data.error||I18n.t('Association Google impossible'),'error');
    currentUser=data.user;
    if(data.identityRenamed&&data.token){authToken=data.token;localStorage.setItem('arty_token',authToken);}
    googleLinkAction=null;
    localStorage.setItem('arty_user',JSON.stringify(currentUser));
    updateAuthUI();
    if(document.getElementById('profileGoogleLinkButton')===action.button)await renderProfilePage();
    showToast(I18n.t('Identité Google associée'),'success');
  }catch{showToast(I18n.t('Association Google impossible'),'error')}
}
async function handleGoogle(r){if(String(r.state||'').startsWith('link-'))return completeGoogleLink(r);try{const res=await artyFetch('/api/users/google',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({credential:r.credential,...(document.getElementById('tabRegister')?.classList.contains('active') ? selectedMarketingOptIn('regMarketingOptIn') : {})})});const d=await res.json();if(!res.ok)return showToast(d.error||I18n.t('Connexion Google impossible'),'error');authToken=d.token;currentUser=d.user;localStorage.setItem('arty_token',authToken);localStorage.setItem('arty_user',JSON.stringify(currentUser));updateAuthUI();closeModal('auth');refreshCheckoutIfOpen();showToast(I18n.msg`Bienvenue, ${currentUser.name}!`,'success')}catch{showToast(I18n.t('Échec Google'),'error')}}

// ===== BOOKING =====
function openBooking(eventId){
  const ev=allEvents.find(e=>e.id===eventId);
  if(!ev)return;
  if(eventHasFinished(ev))return showToast(I18n.language?.()==='en'?'This event has finished.':'Cet événement est terminé.','error');
  const left=spotsLeft(ev);
  if(left<=0)return showToast(I18n.t('Cet événement est complet'),'error');
  document.getElementById('bookingEventTitle').textContent=ev.title;
  document.getElementById('bookingPrice').textContent=toMoney(ev.price);
  const sel=document.getElementById('bookingGuests');
  if(sel)sel.innerHTML=Array.from({length:Math.min(left,10)},(_,i)=>I18n.html`<option value="${i+1}">${i+1} personne${i?'s':''}</option>`).join('');
  const summary=document.getElementById('bookingSummaryText');
  if(summary){const scarcity=publicEventScarcity(ev);summary.textContent=`${formatEventDate(ev,true)} à ${ev.time||'18:00'}${scarcity.show?' · '+scarcity.label:''}`}
  document.getElementById('bookingModal').classList.add('active');
  document.getElementById('bookingModal').dataset.eid=eventId;
  updateBookingTotal();
  window.ARTYTicketPricingUI?.showBookingOptions?.(ev);
  document.body.style.overflow='hidden';
}
function updateBookingTotal(){const modal=document.getElementById('bookingModal'),eventId=parseInt(modal?.dataset.eid),event=allEvents.find(item=>item.id===eventId),guests=Math.max(1,parseInt(document.getElementById('bookingGuests')?.value)||1),total=document.getElementById('bookingTotal');if(total)total.textContent=toMoney((Number(event?.price)||0)*guests)}
function confirmBooking(){
  const modal=document.getElementById('bookingModal');
  const eid=modal.dataset.eid;
  const g=document.getElementById('bookingGuests').value;
  const button=document.getElementById('bookingSubmitButton');
  const event=allEvents.find(item=>String(item.id)===String(eid));if(!event)return showToast(I18n.t('Événement introuvable'),'error');
  if(eventHasFinished(event))return showToast(I18n.language?.()==='en'?'This event has finished.':'Cet événement est terminé.','error');
  const qty=Math.max(1,parseInt(g)||1),id=`event-ticket-${event.id}`,existing=cart.find(item=>String(item.id)===id),combined=(Number(existing?.qty)||0)+qty;
  if(combined>spotsLeft(event)){const remaining=spotsLeft(event);return showToast(remaining<=5?(I18n.language?.()==='en'?`Only ${remaining} ticket${remaining===1?'':'s'} left`:`Il reste seulement ${remaining} billet${remaining===1?'':'s'}`):I18n.t('Cette quantité de billets n’est pas disponible'),'error')}
  if(button){button.disabled=true;button.textContent=I18n.t('Ajout au panier...')}
  const item={id,name:I18n.msg`Billet — ${event.title}`,price:Number(event.price)||0,image:event.image||'logoarty.png',qty,type:'event-ticket',customData:{kind:'event-ticket',eventId:event.id,eventDate:event.date||'',eventTime:event.time||'',eventLocation:event.location||''}};
  if(existing)existing.qty=combined;else cart.push(item);
  saveCart();updateCartUI();closeModal('booking');showToast(I18n.msg`Accès pour ${qty} personne${qty>1?'s':''} ajouté au panier`,'success');setTimeout(openCart,120);
  if(button){button.disabled=false;button.textContent=I18n.t('Ajouter au panier')}
}
async function submitPrivateEventRequest(){
  const payload={
    name:document.getElementById('reqName')?.value.trim(),
    email:document.getElementById('reqEmail')?.value.trim(),
    phone:document.getElementById('reqPhone')?.value.trim(),
    eventType:document.getElementById('reqType')?.value,
    preferredDate:document.getElementById('reqDate')?.value,
    guests:document.getElementById('reqGuests')?.value,
    location:document.getElementById('reqLocation')?.value.trim(),
    budget:document.getElementById('reqBudget')?.value.trim(),
    message:document.getElementById('reqMessage')?.value.trim()
  };
  if(!payload.name||!payload.email||!payload.eventType)return showToast(I18n.t('Nom, courriel et type d’événement requis'),'error');
  try{
    const r=await artyFetch('/api/event-requests',{method:'POST',headers:{'Content-Type':'application/json',...(currentUser?authH():{})},body:JSON.stringify(payload)});
    const d=await r.json();
    if(!r.ok)return showToast(d.error,'error');
    showToast(I18n.t('Demande envoyée! Arty pourra vous répondre bientôt.'),'success');
    ['reqName','reqEmail','reqPhone','reqDate','reqGuests','reqLocation','reqBudget','reqMessage'].forEach(id=>{const el=document.getElementById(id);if(el)el.value=''});
    const type=document.getElementById('reqType');if(type)type.value=I18n.t('Anniversaire');
  }catch{showToast(I18n.t('Erreur de connexion'),'error')}
}


// ===== ADMIN =====
function renderAdminOrders(){
  const panel=document.getElementById('adminOrdersPanel');
  if(!panel)return;
  const rows=(adminOrders||[]).map(o=>{
    const cust=o.customer||{};
    const itemText=(o.items||[]).map(i=>`${safeText(i.name)} ×${i.qty}`).join('<br>');
    return I18n.html`<tr><td><strong>${safeText(o.id)}</strong><br><span class="admin-muted">${new Date(o.createdAt).toLocaleDateString(I18n.locale())}</span></td><td>${safeText(cust.name||'')}<br><span class="admin-muted">${safeText(cust.email||o.guestEmail||'')}</span></td><td>${itemText}</td><td>${I18n.currency(toMoney(o.total))}</td><td><span class="admin-status ${o.paymentStatus==='paid'?'ok':'out'}">${safeText(I18n.status(o.paymentStatus||'pending'))}</span></td><td><select class="admin-status-select" onchange="updateOrderStatus('${safeAttr(o.id)}',this.value)"><option value="en attente de paiement" ${o.status==='en attente de paiement'?'selected':''}>En attente paiement</option><option value="payée" ${o.status==='payée'?'selected':''}>Payée</option><option value="préparation" ${o.status==='préparation'?'selected':''}>Préparation</option><option value="expédiée" ${o.status==='expédiée'?'selected':''}>Expédiée</option><option value="annulée" ${o.status==='annulée'?'selected':''}>Annulée</option></select></td></tr>`;
  }).join('');
  panel.innerHTML=I18n.html`<div class="admin-form-card"><h3>Commandes clients</h3><p class="admin-help">Les commandes invitées et connectées restent sauvegardées dans la base persistante.</p></div><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Commande</th><th>Client</th><th>Articles</th><th>Total</th><th>Paiement</th><th>Statut</th></tr></thead><tbody>${rows||I18n.html('<tr><td colspan="6" class="admin-muted">Aucune commande pour le moment.</td></tr>')}</tbody></table></div>`;
}
async function updateOrderStatus(id,status){
  try{const r=await artyFetch(`/api/admin/orders/${encodeURIComponent(id)}/status`,{method:'PUT',headers:authH(),body:JSON.stringify({status})});const d=await r.json().catch(()=>({}));if(!r.ok)return showToast(d.error||I18n.t('Erreur'),'error');showToast(I18n.t('Statut mis à jour'),'success');await loadAdminOrders();renderAdminOrders()}catch{showToast(I18n.t('Erreur'),'error')}
}

async function deleteKit(id){if(!confirm(I18n.t('Supprimer ce kit?')))return;await artyFetch(`/api/admin/kits/${id}`,{method:'DELETE',headers:authH()});showToast(I18n.t('Supprimé'),'success');await loadKits();loadAdminData()}

let categoryImageRequest=0,categorySaving=false;
function renderAdminCategories(){categoryImageRequest++;document.getElementById('adminCategoriesPanel').innerHTML=I18n.html`<div class="admin-form-card" id="categoryFormCard"><h3 id="catFormTitle">Ajouter une Catégorie</h3><input type="hidden" id="editCatId"><div class="form-row"><div class="form-group"><label>Nom</label><input type="text" id="aCatName"></div><div class="form-group"><label>Type</label><select id="aCatParent"><option value="individual">Individuel</option><option value="group">Groupe</option><option value="none">Autre</option></select></div></div><div class="form-group"><label>Image de la catégorie</label><input type="hidden" id="aCatImg"><label class="admin-image-upload"><input type="file" id="aCatImageUpload" accept="image/jpeg,image/png,image/webp,image/avif" onchange="uploadCategoryImage(this)"><span>Téléverser une image</span><small>JPG, PNG, WEBP ou AVIF · maximum 10 Mo par image</small></label><div class="admin-upload-status" id="aCatUploadStatus" aria-live="polite"></div><div class="category-image-preview" id="aCatImagePreview" hidden></div><button type="button" class="btn btn-ghost btn-sm" id="aCatRemoveImage" onclick="removeCategoryImage()" hidden>Retirer l’image</button></div><div style="display:flex;gap:10px"><button class="btn btn-orange" id="saveCatButton" onclick="saveCat()">Sauvegarder</button><button class="btn btn-ghost" onclick="resetCatForm()" style="display:none" id="cancelCat">Annuler</button></div></div><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Catégorie</th><th>Type</th><th>Actions</th></tr></thead><tbody>${allCategories.map(c=>I18n.html`<tr><td><strong>${safeText(I18n.field(c,'name'))}</strong></td><td>${I18n.t({individual:'Individuel',group:'Groupe',none:'Autre'}[c.parent]||c.parent)}</td><td><div class="admin-actions"><button class="admin-btn admin-btn-edit" onclick="editCat(${c.id})">Modifier</button><button class="admin-btn admin-btn-delete" onclick="deleteCat(${c.id})">Supprimer</button></div></td></tr>`).join('')}</tbody></table></div>`}
function refreshCategoryImagePreview(){
  const url=document.getElementById('aCatImg')?.value||'',preview=document.getElementById('aCatImagePreview'),remove=document.getElementById('aCatRemoveImage');
  if(preview){preview.hidden=!url;preview.innerHTML=url?I18n.html`<img src="${safeAttr(url)}" alt="Aperçu">`:'';}
  if(remove)remove.hidden=!url;
}
function cancelCategoryImageUpload(){
  categoryImageRequest++;
  const input=document.getElementById('aCatImageUpload'),save=document.getElementById('saveCatButton'),status=document.getElementById('aCatUploadStatus');
  if(input){input.disabled=false;input.value='';}if(save)save.disabled=false;if(status)status.textContent='';
}
function removeCategoryImage(){
  if(categorySaving)return;
  cancelCategoryImageUpload();document.getElementById('aCatImg').value='';refreshCategoryImagePreview();
}
async function uploadCategoryImage(input){
  const file=input.files?.[0];if(!file||categorySaving)return;
  if(!['image/jpeg','image/png','image/webp','image/avif'].includes(file.type)){input.value='';showToast(I18n.t('Format accepté: JPG, PNG, WEBP ou AVIF'),'error');return;}
  if(file.size>10*1024*1024){input.value='';showToast(I18n.t('L’image doit faire moins de 10 Mo'),'error');return;}
  const request=++categoryImageRequest,status=document.getElementById('aCatUploadStatus'),save=document.getElementById('saveCatButton');
  const active=()=>request===categoryImageRequest&&document.getElementById('aCatImageUpload')===input;
  input.disabled=true;save.disabled=true;status.textContent=I18n.t('Téléversement de l’image…');
  try{
    const dataUrl=await readAdminImageFile(file);if(!active())return;
    const response=await artyFetch('/api/admin/product-images',{method:'POST',headers:authH(),body:JSON.stringify({fileName:file.name,dataUrl})});
    const data=await response.json().catch(()=>({}));if(!active())return;
    if(!response.ok||typeof data.url!=='string')throw new Error(data.error||I18n.t('Téléversement impossible'));
    document.getElementById('aCatImg').value=data.url;refreshCategoryImagePreview();window.ARTYAdminCatalog?.markDirty();
    status.textContent=I18n.t('Image ajoutée. Cliquez sur Sauvegarder pour enregistrer la catégorie.');
  }catch(error){if(active()){status.textContent='';showToast(error.message||I18n.t('Téléversement impossible'),'error');}}
  finally{if(active()){input.disabled=false;input.value='';save.disabled=false;}}
}
async function saveCat(){
  const button=document.getElementById('saveCatButton');if(categorySaving||button.disabled)return;
  const eid=document.getElementById('editCatId').value,p={name:document.getElementById('aCatName').value.trim(),parent:document.getElementById('aCatParent').value,image:document.getElementById('aCatImg').value};
  if(!p.name)return showToast(I18n.t('Nom requis'),'error');
  categorySaving=true;const controls=[...document.getElementById('categoryFormCard').querySelectorAll('input,select,textarea,button')];controls.forEach(control=>control.disabled=true);
  try{
    const response=await artyFetch(eid?`/api/admin/categories/${encodeURIComponent(eid)}`:'/api/admin/categories',{method:eid?'PUT':'POST',headers:authH(),body:JSON.stringify(p)});
    const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||I18n.t('Enregistrement impossible.'));
    showToast(eid?I18n.t('Modifié!'):I18n.t('Ajouté!'),'success');await loadCategories();renderAdminCategories();
  }catch(error){showToast(error.message||I18n.t('Enregistrement impossible.'),'error');}
  finally{categorySaving=false;controls.forEach(control=>control.disabled=false);}
}
function editCat(id){
  if(categorySaving)return;const c=allCategories.find(x=>String(x.id)===String(id));if(!c)return;cancelCategoryImageUpload();
  document.getElementById('editCatId').value=c.id;document.getElementById('aCatName').value=c.name;document.getElementById('aCatParent').value=c.parent;document.getElementById('aCatImg').value=c.image||'';
  document.getElementById('catFormTitle').textContent=I18n.t('Modifier');document.getElementById('cancelCat').style.display='inline-flex';refreshCategoryImagePreview();
}
function resetCatForm(){
  if(categorySaving)return;cancelCategoryImageUpload();['editCatId','aCatName','aCatImg'].forEach(id=>document.getElementById(id).value='');
  document.getElementById('catFormTitle').textContent=I18n.t('Ajouter une Catégorie');document.getElementById('cancelCat').style.display='none';refreshCategoryImagePreview();
}
async function deleteCat(id){if(!confirm(I18n.t('Supprimer?')))return;try{const r=await artyFetch(`/api/admin/categories/${encodeURIComponent(id)}`,{method:'DELETE',headers:authH()});const data=await r.json().catch(()=>({}));if(!r.ok)throw Error(data.error||I18n.t('Erreur'));showToast(I18n.t('Supprimé'),'success');await loadAdminData()}catch(error){showToast(error.message||I18n.t('Erreur'),'error')}}


function renderAdminEvents(){
  const panel=document.getElementById('adminEventsPanel');
  const requestRows=eventRequests.map(r=>I18n.html`<tr><td><strong>${safeText(r.name)}</strong><br><small>${safeText(r.email)} ${r.phone?'· '+safeText(r.phone):''}</small></td><td>${safeText(r.eventType)}<br><small>${r.preferredDate?safeText(r.preferredDate):I18n.t('Date flexible')} · ${r.guests||'?'} pers.</small></td><td>${safeText(r.location||I18n.t('À confirmer'))}</td><td><span class="admin-status-badge">${safeText(I18n.status(r.status||'nouvelle'))}</span></td><td><div class="admin-actions"><button class="admin-btn admin-btn-edit" onclick="updateEventRequestStatus(${r.id},'contactée')">Contactée</button><button class="admin-btn admin-btn-delete" onclick="deleteEventRequest(${r.id})">Supprimer</button></div></td></tr>`).join('');
  const bookingRows=adminBookings.slice(0,25).map(b=>I18n.html`<tr><td><strong>${safeText(b.name)}</strong><br><small>${safeText(b.email)} ${b.phone?'· '+safeText(b.phone):''}</small></td><td>${safeText(b.event?.title||I18n.t('Événement supprimé'))}</td><td>${b.guests} place${b.guests>1?'s':''}</td><td>${new Date(b.bookedAt).toLocaleDateString(I18n.locale())}</td><td>${safeText(I18n.status(b.status||'confirmée'))}</td></tr>`).join('');
  const eventRows=adminEvents.map(e=>I18n.html`<tr><td><strong>${safeText(I18n.field(e,'title'))}</strong><br><small>${safeText(I18n.t(e.eventType)||'atelier')} · ${safeText(e.location||I18n.t('Lieu à confirmer'))}</small></td><td>${safeText(e.date||'')} ${safeText(e.time||'')}</td><td><span class="admin-status-badge ${e.status==='draft'?'draft':e.status==='cancelled'?'cancelled':''}">${safeText(I18n.status(e.status||'published'))}</span></td><td>${I18n.currency(toMoney(e.price))}</td><td>${e.bookedSpots||0}/${e.maxSpots||0}</td><td><div class="admin-actions"><button class="admin-btn admin-btn-edit" onclick="editEv(${e.id})">Modifier</button><button class="admin-btn admin-btn-delete" onclick="deleteEv(${e.id})">Supprimer</button></div></td></tr>`).join('');
  panel.innerHTML=I18n.html`
    <div class="admin-event-dashboard">
      <div class="admin-event-card"><span>${adminEvents.filter(e=>(e.status||'published')==='published').length}</span><p>Événements publiés</p></div>
      <div class="admin-event-card"><span>${adminBookings.reduce((s,b)=>s+(parseInt(b.guests)||0),0)}</span><p>Places réservées</p></div>
      <div class="admin-event-card"><span>${eventRequests.filter(r=>(r.status||'nouvelle')==='nouvelle').length}</span><p>Nouvelles demandes privées</p></div>
    </div>
    <div class="admin-form-card admin-event-builder">
      <div class="admin-form-head"><div><h3 id="evFormTitle">Publier un événement</h3><p>Créez un atelier public avec date, prix, places et statut de publication.</p></div><button class="btn btn-ghost btn-sm" onclick="resetEvForm()">Nouveau</button></div>
      <input type="hidden" id="editEvId">
      <div class="form-row"><div class="form-group"><label>Titre</label><input type="text" id="aEvTitle" placeholder="Ex: Soirée peinture fleurs séchées"></div><div class="form-group"><label>Type</label><select id="aEvType"><option value="Atelier public">Atelier public</option><option value="Famille">Famille</option><option value="Couple">Couple</option><option value="Enfants">Enfants</option><option value="Privé">Privé</option></select></div></div>
      <div class="form-group"><label>Description</label><textarea id="aEvDesc" placeholder="Expliquez l’expérience, l’ambiance et ce qui est inclus."></textarea></div>
      <div class="form-row"><div class="form-group"><label>Date</label><input type="date" id="aEvDate"></div><div class="form-group"><label>Heure</label><input type="time" id="aEvTime" value="18:00"></div><div class="form-group"><label>Durée</label><input type="text" id="aEvDur" placeholder="2 heures"></div></div>
      <div class="form-row"><div class="form-group"><label>Prix / personne ($)</label><input type="number" id="aEvPrice" step="0.01"></div><div class="form-group"><label>Places max</label><input type="number" id="aEvSpots" min="1"></div><div class="form-group"><label>Statut</label><select id="aEvStatus"><option value="published">Publié</option><option value="draft">Brouillon</option><option value="cancelled">Annulé</option></select></div></div>
      <div class="form-row"><div class="form-group"><label>Lieu</label><input type="text" id="aEvLoc" placeholder="Nom du lieu, adresse, ville, province, code postal"></div><div class="form-group"><label>Image URL</label><input type="text" id="aEvImg" placeholder="/images/evenement.jpg ou URL"></div></div>
      <div class="form-group"><label>Inclus</label><input type="text" id="aEvIncludes" placeholder="Toile, peintures, pinceaux, tutoriel, collation"></div>
      <div class="form-group"><label>Note importante</label><input type="text" id="aEvHostNote" placeholder="Ex: Arrivez 10 minutes avant le début."></div>
      <div class="admin-event-visibility-options"><small>La capacité est interne. Le site affiche uniquement une alerte lorsqu’il reste 5 billets ou moins.</small></div><label class="catalog-check" style="margin-bottom:16px"><input type="checkbox" id="aEvFeatured"> Mettre en avant</label>
      <div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn btn-orange" onclick="saveEv()">Sauvegarder l’événement</button><button class="btn btn-ghost" onclick="resetEvForm()" style="display:none" id="cancelEv">Annuler</button></div>
    </div>
    <div class="admin-section-title"><h3>Événements publiables</h3><p>Un événement avec statut “Publié” sera visible aux clients et disponible à la réservation.</p></div>
    <div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Événement</th><th>Date</th><th>Statut</th><th>Prix</th><th>Places</th><th>Actions</th></tr></thead><tbody>${eventRows||I18n.html('<tr><td colspan="6">Aucun événement.</td></tr>')}</tbody></table></div>
    <div class="admin-section-title"><h3>Réservations récentes</h3><p>Les 25 dernières réservations de places.</p></div>
    <div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Client</th><th>Événement</th><th>Places</th><th>Date</th><th>Statut</th></tr></thead><tbody>${bookingRows||I18n.html('<tr><td colspan="5">Aucune réservation.</td></tr>')}</tbody></table></div>
    <div class="admin-section-title"><h3>Demandes d’événements privés</h3><p>Mariages, anniversaires, fêtes, groupes privés et demandes sur mesure.</p></div>
    <div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Client</th><th>Projet</th><th>Lieu</th><th>Statut</th><th>Actions</th></tr></thead><tbody>${requestRows||I18n.html('<tr><td colspan="5">Aucune demande privée.</td></tr>')}</tbody></table></div>`;
}
async function saveEv(){
  const eid=document.getElementById('editEvId').value;
  const p={title:document.getElementById('aEvTitle').value,date:document.getElementById('aEvDate').value,description:document.getElementById('aEvDesc').value,time:document.getElementById('aEvTime').value,duration:document.getElementById('aEvDur').value,price:document.getElementById('aEvPrice').value,maxSpots:document.getElementById('aEvSpots').value,location:document.getElementById('aEvLoc').value,image:document.getElementById('aEvImg').value,eventType:document.getElementById('aEvType').value,status:document.getElementById('aEvStatus').value,includes:document.getElementById('aEvIncludes').value,hostNote:document.getElementById('aEvHostNote').value,showMaxCapacity:false,featured:document.getElementById('aEvFeatured').checked};
  if(!p.title||!p.date)return showToast(I18n.t('Titre et date requis'),'error');
  const types=window.ARTYTicketPricingUI?.collectAdminOptions?.() ?? [];
  if(types === null)return;
  p.ticketOptions=types;
  const r=await artyFetch(eid?`/api/admin/events/${eid}`:'/api/admin/events',{method:eid?'PUT':'POST',headers:authH(),body:JSON.stringify(p)});
  const d=await r.json().catch(()=>({}));
  if(!r.ok)return showToast(d.error||I18n.t('Erreur'),'error');
  showToast(eid?I18n.t('Événement modifié!'):I18n.t('Événement publié!'),'success');
  window.ARTYAdminPublicEvents?.saved(d.event?.id||eid);
  await loadEvents();
  await loadAdminData();
  if(p.ticketOptions?.length){
    const saved=(adminEvents||[]).find(item=>String(item.id)===String(d.event?.id||eid));
    if(saved && (!Array.isArray(saved.ticketOptions)||saved.ticketOptions.length!==p.ticketOptions.length)){
      showToast('Les tarifs des billets ne semblent pas avoir été enregistrés. Rechargez la page et réessayez.','error');
    }
  }
}
function editEv(id){
  const e=adminEvents.find(x=>String(x.id)===String(id));if(!e)return;
  document.getElementById('editEvId').value=e.id;
  document.getElementById('aEvTitle').value=e.title||'';
  document.getElementById('aEvType').value=e.eventType||'Atelier public';
  document.getElementById('aEvStatus').value=e.status||'published';
  document.getElementById('aEvDate').value=e.date||'';
  document.getElementById('aEvDesc').value=e.description||'';
  document.getElementById('aEvTime').value=e.time||'18:00';
  document.getElementById('aEvDur').value=e.duration||'';
  document.getElementById('aEvPrice').value=e.price||'';
  document.getElementById('aEvSpots').value=e.maxSpots||'';
  document.getElementById('aEvLoc').value=e.location||'';
  document.getElementById('aEvImg').value=e.image||'';
  document.getElementById('aEvIncludes').value=eventIncludes(e).join(', ');
  document.getElementById('aEvHostNote').value=e.hostNote||'';
  const showCapacity=document.getElementById('aEvShowCapacity');if(showCapacity)showCapacity.checked=!!e.showMaxCapacity;
  document.getElementById('aEvFeatured').checked=!!e.featured;
  document.getElementById('evFormTitle').textContent=I18n.t('Modifier l’événement');
  document.getElementById('cancelEv').style.display='inline-flex';
  document.querySelector('.admin-event-builder')?.scrollIntoView({behavior:'smooth',block:'start'});
}
function resetEvForm(){['editEvId','aEvTitle','aEvDate','aEvDesc','aEvDur','aEvPrice','aEvSpots','aEvLoc','aEvImg','aEvIncludes','aEvHostNote'].forEach(id=>{const el=document.getElementById(id);if(el)el.value=''});const t=document.getElementById('aEvTime');if(t)t.value='18:00';const type=document.getElementById('aEvType');if(type)type.value='Atelier public';const status=document.getElementById('aEvStatus');if(status)status.value='published';const cap=document.getElementById('aEvShowCapacity');if(cap)cap.checked=false;const feat=document.getElementById('aEvFeatured');if(feat)feat.checked=false;document.getElementById('evFormTitle').textContent=I18n.t('Publier un événement');document.getElementById('cancelEv').style.display='none'}
async function deleteEv(id){if(!confirm(I18n.t('Supprimer cet événement?')))return;try{const r=await artyFetch(`/api/admin/events/${id}`,{method:'DELETE',headers:authH()});if(!r.ok){const d=await r.json().catch(()=>({}));throw Error(d.error||I18n.t('Erreur'))}showToast(I18n.t('Supprimé'),'success');await loadEvents();await loadAdminData()}catch(error){showToast(error.message||I18n.t('Erreur'),'error')}}
async function updateEventRequestStatus(id,status){await artyFetch(`/api/admin/event-requests/${id}`,{method:'PATCH',headers:authH(),body:JSON.stringify({status})});showToast(I18n.t('Demande mise à jour'),'success');await loadAdminData()}
async function deleteEventRequest(id){if(!confirm(I18n.t('Supprimer cette demande?')))return;await artyFetch(`/api/admin/event-requests/${id}`,{method:'DELETE',headers:authH()});showToast(I18n.t('Demande supprimée'),'success');await loadAdminData()}

// ===== UTILS =====
let toastTimer=null;
function showToast(m,t='success'){
  const el=document.getElementById('toast');
  if(!el)return;
  clearTimeout(toastTimer);
  el.textContent=m||'';
  el.className=`toast ${t} show`;
  toastTimer=setTimeout(()=>{
    el.classList.remove('show');
    setTimeout(()=>{ if(!el.classList.contains('show')){ el.textContent=''; el.className='toast'; } },320);
  },3200);
}
document.querySelectorAll('.modal-overlay').forEach(o=>o.addEventListener('click',e=>{if(e.target===o){o.classList.remove('active');document.body.style.overflow=''}}));

/* =========================================================
   ADMIN PRO UPGRADE — analytics, inventory, discounts, refunds
   ========================================================= */
let adminAnalyticsPro=null,adminDiscounts=[],adminRefunds=[],adminBundleDealRules=[],adminProductTemplates=[];

function getKitDisplayPrice(k){return Number(k?.effectivePrice ?? k?.salePrice ?? k?.price ?? 0)}
function kitPriceHTML(k,cls='kit-card-price'){
  const original=Number(k?.originalPrice ?? k?.price ?? 0);
  const sale=k?.salePrice!==null&&k?.salePrice!==undefined?Number(k.salePrice):null;
  const label=k?.discountLabel||'';
  if(sale!==null&&sale<original){return `<span class="${cls} price-sale"><span>${I18n.currency(toMoney(sale))}</span><small>${I18n.currency(toMoney(original))}</small></span>${label?`<span class="discount-pill">${safeText(label)}</span>`:''}`}
  return `<span class="${cls}">${I18n.currency(toMoney(original))}</span>${label?`<span class="discount-pill">${safeText(label)}</span>`:''}`;
}
function stockBadgeHTML(k){
  if(k?.inStock===false)return I18n.html('<span class="kit-stock-badge">Épuisé</span>');
  return '';
}
function stockTagText(k){
  if(k?.inStock===false)return I18n.t('Épuisé');
  return I18n.t('En stock');
}

async function loadAdminAnalytics(){try{adminAnalyticsPro=await(await artyFetch('/api/admin/analytics',{headers:authH()})).json()}catch{adminAnalyticsPro=null}}
async function loadAdminDiscounts(strict=false){try{const r=await artyFetch('/api/admin/discounts',{headers:authH(),cache:'no-store'});if(!r.ok)throw Error('Promotions unavailable');const rows=await r.json();if(!Array.isArray(rows))throw Error('Invalid promotions');adminDiscounts=rows}catch(error){if(strict)throw error;adminDiscounts=[]}}
async function loadAdminBundleDeals(strict=false){try{const r=await artyFetch('/api/admin/bundle-deals',{headers:authH(),cache:'no-store'});if(!r.ok)throw Error('Bundle deals unavailable');const rows=await r.json();if(!Array.isArray(rows))throw Error('Invalid bundle deals');adminBundleDealRules=rows;bundleDealRules=rows}catch(error){if(strict)throw error;adminBundleDealRules=[]}}
async function loadAdminRefunds(){try{adminRefunds=await(await artyFetch('/api/admin/refunds',{headers:authH()})).json()}catch{adminRefunds=[]}}
async function loadAdminAnnouncement(strict=false){try{const r=await artyFetch('/api/admin/announcement',{headers:authH(),cache:'no-store'});if(!r.ok)throw Error('Announcement unavailable');const data=await r.json();if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Invalid announcement');siteAnnouncement=data;renderSiteAnnouncement()}catch(error){if(strict)throw error;siteAnnouncement={enabled:false,message:''}}}
async function loadAdminKits(strict=false){try{const r=await artyFetch('/api/admin/kits',{headers:authH(),cache:'no-store'});if(!r.ok)throw new Error('Catalog unavailable');const rows=await r.json();if(!Array.isArray(rows))throw new Error('Invalid catalog');allKits=rows}catch(error){if(strict)throw error;await loadKits()}}
async function loadAdminProductTemplates(strict=false){try{const r=await artyFetch('/api/admin/product-templates',{headers:authH(),cache:'no-store'});if(!r.ok)throw new Error('Templates unavailable');const rows=await r.json();if(!Array.isArray(rows))throw new Error('Invalid templates');adminProductTemplates=rows}catch(error){if(strict)throw error;adminProductTemplates=[]}}

async function loadAdminData(){
  try{
    await Promise.all([loadAdminEvents(),loadAdminBookings(),loadEventRequests(),loadAdminOrders(),loadAdminAnalytics(),loadAdminDiscounts(),loadAdminRefunds(),loadAdminAnnouncement(),loadAdminKits(),loadAdminProductTemplates(),loadCategories()]);
    document.getElementById('statRevenue').textContent=`${I18n.currency(toMoney(adminAnalyticsPro?.revenue||0))}`;
    document.getElementById('statOrders').textContent=adminAnalyticsPro?.salesCount??(adminOrders||[]).length;
    document.getElementById('statKits').textContent=allKits.length;
    document.getElementById('statLowInventory').textContent=adminAnalyticsPro?.lowInventoryCount??0;
  }catch(e){console.warn(e)}
  renderAdminDashboard();renderAdminKits();renderAdminInventory();renderAdminDiscounts();renderAdminOrders();renderAdminCategories();renderAdminEvents();renderAdminAnnouncement();
}
function switchAdminTab(t,btn){
  document.querySelectorAll('.admin-tab').forEach(b=>b.classList.remove('active'));
  if(btn)btn.classList.add('active');
  const ids=['Dashboard','Kits','Inventory','Discounts','Orders','Events','Categories','Announcement'];
  ids.forEach(name=>{const el=document.getElementById(`admin${name}Panel`);if(el)el.style.display='none'});
  const map={dashboard:'Dashboard',kits:'Kits',inventory:'Inventory',discounts:'Discounts',orders:'Orders',events:'Events',categories:'Categories',announcement:'Announcement'};
  const panel=document.getElementById(`admin${map[t]||'Dashboard'}Panel`);if(panel)panel.style.display='block';
}

function renderHomePopularKits(){
  const kits=getHomeFavoriteKits();
  const el=document.getElementById('homePopularKits');if(!el)return;
  if (!kits.length && el.querySelector('.kit-card')) return;
  el.innerHTML = kits.map(kit => renderKitCard(kit)).join('');
}
function renderKitCard(kit, catalogCard = false) {
  const cat = allCategories.find(category => String(category.id) === String(kit.categoryId));
  const name = I18n.field(kit, 'name');
  return I18n.html`<a class="kit-card${catalogCard?' catalog-kit-card':''}" href="${safeAttr(storefrontLink('product',kit))}">
    <div class="kit-card-img"><img src="${safeAttr(kit.image||'logoarty.png')}" alt="${safeAttr(I18n.field(kit,'imageAlt')||name)}" loading="lazy">
      ${kit.featured?I18n.html('<span class="kit-card-badge">Populaire</span>'):''}${stockBadgeHTML(kit)}
    </div>
    <div class="kit-card-body">
      <div class="kit-card-category">${safeText(cat?cat.name:catalogCard?I18n.t('Sans catégorie'):'')}</div>
      <h3 class="kit-card-title">${safeText(name)}</h3>
      <p class="kit-card-desc">${safeText(kit.shortDesc||kit.description||'')}</p>
      <div class="kit-card-footer"><div>${kitPriceHTML(kit)}</div></div>
    </div>
  </a>`;
}
function getFilteredKits(){return ArtyProducts.filterKits(allKits,catalogFilters,I18n.language(),(item,key)=>I18n.field(item,key))}
function renderKitsGrid(){
  const grid=document.getElementById('kitsGrid');if(!grid)return;
  if(!catalogDataLoaded && !allKits.length){
    document.getElementById('catalogResultText').textContent=I18n.t('Impossible de charger les kits.');
    grid.innerHTML='<button class="btn btn-ghost" type="button" onclick="retryCatalog()">'+safeText(I18n.t('Réessayer'))+'</button>';
    return;
  }
  const filtered=getFilteredKits(),options=shopOptions();renderActiveFilters(filtered);
  const categories=new Map(allCategories.map(cat=>[String(cat.id),options.field(cat,'name')]));
  const next=filtered.map((kit,index)=>ArtyProducts.card(kit,{...options,href:storefrontLink('product',kit),category:categories.get(String(kit.categoryId)),priority:index<5,lead:index===0})).join('') || ArtyProducts.emptyResults(options.t);
  // The server has already rendered these cards on a direct catalog visit.
  if(grid.dataset.initialLanguage!==I18n.language())grid.innerHTML=next;
  delete grid.dataset.initialLanguage;
}
async function retryCatalog(){await Promise.all([loadKits(),loadCategories()]);renderPaintingsPage()}
function productImageList(kit){const images=ArtyProducts.imageList(kit||{});return images.length?images:['/logoarty.png']}
function readProductSelection(kit){
  const sizes=ArtyProducts.variants(kit),addOns=ArtyProducts.options(kit.addOns,'addon');
  const sizeId=document.querySelector('input[name="productSize"]:checked')?.value||'';
  const size=sizes.find(option=>option.id===sizeId)||null;
  const selectedIds=new Set(Array.from(document.querySelectorAll('.product-addon-input:checked'),input=>input.value));
  const selectedAddOns=addOns.filter(option=>selectedIds.has(option.id));
  const tracingHost=document.getElementById('productCanvasTracing');
  const rawTracing=tracingHost?.dataset.format===ArtyProducts.canvasFormat(size)?tracingHost.querySelector('input:checked')?.value:'';
  const canvasTracing=ArtyProducts.selectedTracing(kit,size,rawTracing);
  return {size,canvasTracing,addOns:selectedAddOns,extraPrice:ArtyProducts.currencyValue((size?.priceDelta||0)+selectedAddOns.reduce((sum,option)=>sum+option.priceDelta,0))};
}
function updateProductPrice(kitId){
  const kit=allKits.find(item=>String(item.id)===String(kitId));if(!kit)return;
  const selection=readProductSelection(kit),options=shopOptions();
  const tracingHost=document.getElementById('productCanvasTracing'),format=ArtyProducts.canvasFormat(selection.size);
  if(tracingHost && format!==tracingHost.dataset.format){
    tracingHost.dataset.format=format;
    tracingHost.innerHTML=ArtyProducts.canvasControls(kit,selection.size,I18n.language(),selection.canvasTracing);
  }
  const price=ArtyProducts.unitPrice(kit,selection.size,selection.addOns),regular=ArtyProducts.unitPrice(kit,selection.size,selection.addOns,true);
  const priceEl=document.getElementById('productConfiguredPrice');if(priceEl)priceEl.textContent=options.currency(price);
  const compare=document.getElementById('productConfiguredCompare');if(compare){compare.textContent=options.currency(regular);compare.hidden=regular<=price}
  const summary=document.getElementById('productSelectionSummary');
  if(summary){
    summary.textContent=[selection.size?ArtyProducts.optionLabel(selection.size,options.field):'',ArtyProducts.canvasLabel(selection.canvasTracing,I18n.language()),selection.addOns.length?options.t('Options sélectionnées · {0}',[selection.addOns.map(option=>options.field(option,'label')).join(', ')]):''].filter(Boolean).join(' · ');
    summary.hidden=!summary.textContent;
  }
  const qtyInput=document.getElementById('pQty'),qty=Number(qtyInput?.value)||1;
  const controls=qtyInput?.closest('.qty-ctrl')?.querySelectorAll('button');
  if(controls?.length===2){controls[0].disabled=qty<=1;controls[1].disabled=qty>=10}
  const subtotal=document.getElementById('productSubtotalRow');
  if(subtotal){subtotal.hidden=qty<=1;document.getElementById('productSubtotal').textContent=options.currency(ArtyProducts.currencyValue(qty*price));}
}

function selectProductImage(index){
  const thumbs=Array.from(document.querySelectorAll('.product-thumb'));
  if(!thumbs.length)return;
  const bounded=(Number(index)+thumbs.length)%thumbs.length;
  switchProductImage(thumbs[bounded]);
}
function switchProductImage(button){
  const main=document.getElementById('pMainImg'),thumbs=Array.from(document.querySelectorAll('.product-thumb'));
  const index=Math.max(0,thumbs.indexOf(button));
  if(main){
    const source=button.dataset.image||main.getAttribute('src');
    const srcset=ArtyProducts.artworkSourceSet(source,true);
    if(srcset)main.srcset=srcset;else main.removeAttribute('srcset');
    main.src=source;main.hidden=false;main.alt=button.dataset.alt||main.alt;main.dataset.index=String(index);
  }
  thumbs.forEach(thumb=>{const active=thumb===button;thumb.classList.toggle('active',active);thumb.setAttribute('aria-pressed',String(active))});
  const counter=document.getElementById('productPhotoCount');
  if(counter)counter.textContent=`${I18n.t('Photo')} ${index+1} / ${thumbs.length}`;
}
function stepProductImage(direction){
  const main=document.getElementById('pMainImg'),current=Number(main?.dataset.index||0);
  selectProductImage(current+Number(direction||0));
}
let productLightboxOpener;
function openProductLightbox(opener){
  const main=document.getElementById('pMainImg');if(!main||main.hidden)return;
  let dialog=document.getElementById('productImageLightbox');
  if(!dialog){
    dialog=document.createElement('dialog');
    dialog.id='productImageLightbox';dialog.className='product-image-lightbox';
    dialog.innerHTML='<button class="product-lightbox-close" type="button" autofocus>×</button><button class="product-lightbox-nav prev" type="button">‹</button><img alt=""><button class="product-lightbox-nav next" type="button">›</button>';
    document.body.appendChild(dialog);
    dialog.addEventListener('click',event=>{if(event.target===dialog)closeProductLightbox()});
    dialog.addEventListener('cancel',event=>{event.preventDefault();closeProductLightbox()});
    dialog.addEventListener('close',()=>{
      document.body.classList.remove('product-lightbox-open');
      if(productLightboxOpener?.isConnected)productLightboxOpener.focus({preventScroll:true});
      productLightboxOpener=null;
    });
    dialog.addEventListener('keydown',event=>{
      if(event.key==='Tab')mobileFocusTrap(event,dialog);
      if(event.key==='ArrowLeft' || event.key==='ArrowRight'){
        event.preventDefault();stepProductImage(event.key==='ArrowLeft'?-1:1);syncProductLightbox();
      }
    });
    dialog.querySelector('.product-lightbox-close').onclick=closeProductLightbox;
    dialog.querySelector('.product-lightbox-nav.prev').onclick=()=>{stepProductImage(-1);syncProductLightbox()};
    dialog.querySelector('.product-lightbox-nav.next').onclick=()=>{stepProductImage(1);syncProductLightbox()};
  }
  if(dialog.open)return;
  productLightboxOpener=opener||document.activeElement;
  dialog.setAttribute('aria-label',I18n.t('Agrandir l’image'));
  dialog.querySelector('.product-lightbox-close').setAttribute('aria-label',I18n.t('Fermer'));
  dialog.querySelector('.product-lightbox-nav.prev').setAttribute('aria-label',I18n.t('Image précédente'));
  dialog.querySelector('.product-lightbox-nav.next').setAttribute('aria-label',I18n.t('Image suivante'));
  syncProductLightbox();
  dialog.showModal();
  document.body.classList.add('product-lightbox-open');
  dialog.querySelector('.product-lightbox-close').focus({preventScroll:true});
}
function syncProductLightbox(){
  const dialog=document.getElementById('productImageLightbox'),main=document.getElementById('pMainImg'),img=dialog?.querySelector('img');
  if(img&&main){img.src=main.src;img.alt=main.alt}
  const multiple=document.querySelectorAll('.product-thumb').length>1;
  dialog?.querySelectorAll('.product-lightbox-nav').forEach(button=>button.hidden=!multiple);
}
function closeProductLightbox(){
  const dialog=document.getElementById('productImageLightbox');
  if(dialog?.open)dialog.close();
}
function productServiceIcon(type){
  const paths={
    delivery:'<path d="M3 7h10v8H3z"></path><path d="M13 10h4l3 3v2h-7z"></path><circle cx="7" cy="17" r="2"></circle><circle cx="17" cy="17" r="2"></circle>',
    secure:'<rect x="5" y="10" width="14" height="10" rx="2"></rect><path d="M8 10V7a4 4 0 0 1 8 0v3"></path>',
    guide:'<path d="M4 5.5A3.5 3.5 0 0 1 7.5 2H20v16H7.5A3.5 3.5 0 0 0 4 21.5z"></path><path d="M4 5.5v16M9 7h7M9 11h7"></path>'
  };
  return `<span class="product-service-icon" aria-hidden="true"><svg viewBox="0 0 24 24">${paths[type]||paths.guide}</svg></span>`;
}
function productPageCopy(){
  const en=I18n.language?.()==='en';
  return en
    ?{loading:'Loading this creation…',loadingSub:'We are preparing the product details.',errorTitle:'This product could not be loaded.',errorText:'Please try again. Your cart and selections are safe.',retry:'Try again',back:'Back to all kits'}
    :{loading:'Chargement de cette création…',loadingSub:'Nous préparons les détails du produit.',errorTitle:'Impossible de charger ce produit.',errorText:'Veuillez réessayer. Votre panier et vos sélections sont conservés.',retry:'Réessayer',back:'Retour à tous les kits'};
}
function productLoadingHTML(){
  const copy=productPageCopy();
  return `<div class="product-load-state" role="status" aria-live="polite"><div class="product-load-spinner" aria-hidden="true"></div><h2>${safeText(copy.loading)}</h2><p>${safeText(copy.loadingSub)}</p><div class="product-load-skeleton"><span></span><span></span><span></span></div></div>`;
}
function productLoadErrorHTML(id){
  const copy=productPageCopy();
  return `<div class="product-load-state product-load-error" role="alert"><div class="product-load-error-icon" aria-hidden="true">!</div><h2>${safeText(copy.errorTitle)}</h2><p>${safeText(copy.errorText)}</p><div class="product-load-actions"><button class="btn btn-orange" onclick="retryProductPage(${Number(id)||0})">${safeText(copy.retry)}</button><button class="btn btn-ghost" onclick="navigate('#/paintings')">${safeText(copy.back)}</button></div></div>`;
}
async function fetchProductById(id){
  const existing=allKits.find(k=>String(k.id)===String(id) && k.visible!==false);
  if(existing)return existing;
  for(let attempt=0;attempt<3;attempt++){
    try{
      const response=await artyFetch(`/api/kits/${encodeURIComponent(id)}?lang=fr`,{cache:'no-store'});
      if(response.ok){
        const product=await response.json();
        if(product&&String(product.id)===String(id)){
          const index=allKits.findIndex(item=>String(item.id)===String(id));
          if(index>=0)allKits[index]=product;else allKits.push(product);
          return product;
        }
      }
      if(response.status===404)break;
    }catch{}
    if(attempt<2)await new Promise(resolve=>setTimeout(resolve,180*(attempt+1)));
  }
  await loadKits();
  return allKits.find(k=>String(k.id)===String(id))||null;
}
async function retryProductPage(id){
  const c=document.getElementById('productPageContent');
  if(c)c.innerHTML=productLoadingHTML();
  await renderProductPage(id,{force:true});
}
async function renderProductPage(id,{force=false}={}){
  const host=document.getElementById('productPageContent');if(!host)return;
  const landing=window.__ARTY_MARKETING_LANDING__;
  const initial=landing?.kind==='product' && String(landing.id)===String(id)?landing.shop:null;
  const preview=!location.hash && !force ? host.querySelector('[data-storefront-product]') : null;
  if(preview && !host.dataset.language){
    host.dataset.language=I18n.language();
    host.querySelectorAll('[data-catalog-return]').forEach(link=>link.href=productCatalogReturn());
    host.insertAdjacentHTML('beforeend',window.ArtyLegalLinks?.links(['shipping','returns'])||'');
    return;
  }
  const same=host.dataset.productId===String(id) || Boolean(preview);
  const current=allKits.find(item=>String(item.id)===String(id));
  const prior=same && current?readProductSelection(current):null;
  const selection=prior?{sizeId:prior.size?.id,canvasTracing:prior.canvasTracing,addOnIds:prior.addOns.map(option=>option.id),qty:Number(document.getElementById('pQty')?.value),image:Number(document.getElementById('pMainImg')?.dataset.index)}:{};
  if(!same && !current)host.innerHTML=productLoadingHTML();
  try{
    if(force)allKits=allKits.filter(item=>String(item.id)!==String(id));
    const kit=force || !current?await fetchProductById(id):current;
    if(!kit){host.innerHTML=productLoadErrorHTML(id);return}
    const options=shopOptions(),category=allCategories.find(item=>String(item.id)===String(kit.categoryId));
    const config=initial?.config || storefrontCommerce;
    host.innerHTML=ArtyProducts.productView(kit,{...options,category:category?options.field(category,'name'):'',config,related:initial?.related || ArtyProducts.relatedKits(kit,allKits),back:productCatalogReturn(),selection});
    host.insertAdjacentHTML('beforeend',window.ArtyLegalLinks?.links(['shipping','returns'])||'');
    host.dataset.productId=String(id);host.dataset.language=I18n.language();

  }catch(error){console.error('ARTY product page render failed',error,{productId:id});if(!preview?.isConnected)host.innerHTML=productLoadErrorHTML(id)}
}
function addToCart(kitId){
  const kit=allKits.find(k=>String(k.id)===String(kitId));if(!kit)return false;if(kit.inStock===false || kit.visible===false){showToast(I18n.t('Ce produit est épuisé'),'error');return false}
  const qty=parseInt(document.getElementById('pQty')?.value||1),selection=readProductSelection(kit),sizes=ArtyProducts.variants(kit);
  if(sizes.length&&!selection.size){showToast(I18n.t('Choisissez un format'),'error');return false}
  const optionIds=[selection.canvasTracing,selection.size?.id||'standard',...selection.addOns.map(option=>option.id)].filter(Boolean);
  const hasConfiguration=Boolean(sizes.length||(Array.isArray(kit.addOns)&&kit.addOns.length));
  const key=optionIds.join('-').replace(/[^a-z0-9_-]/gi,'-').slice(0,160);
  const id=hasConfiguration?`kit-${kit.id}-${key}`:normalizeCartId(kit.id);
  const ex=cart.find(item=>String(item.id)===String(id)),price=ArtyProducts.unitPrice(kit,selection.size,selection.addOns),images=productImageList(kit);
  const sizeLabel=selection.size?.label||'',addOnLabels=selection.addOns.map(option=>option.label);
  const labelEn=option=>option?.translations?.en?.label || I18n.t(option?.label||'',[],'en');
  const customData=hasConfiguration?{
    kind:'configured-kit',kitId:kit.id,canvasTracing:selection.canvasTracing||undefined,
    sizeId:selection.size?.id||'',sizeLabel,addOnIds:selection.addOns.map(option=>option.id),addOnLabels,
    translations:{en:{sizeLabel:labelEn(selection.size),addOnLabels:selection.addOns.map(labelEn)}}
  }:null;
  if(ex)ex.qty+=qty;else cart.push({id,name:I18n.field(kit,'name'),price,image:images[0],qty,type:'kit',customData,discountLabel:kit.discountLabel||'',originalPrice:(Number(kit.originalPrice||kit.price)||0)+selection.extraPrice});
  saveCart();updateCartUI();showToast(I18n.t('{0} ajouté au panier!',[I18n.field(kit,'name')]),'success');return true;
}
function configuredKitDetailsHTML(item,className=''){
  const data=item?.customData;
  if(data?.kind==='event-ticket'){
    const date=data.eventDate?new Date(`${data.eventDate}T00:00:00`).toLocaleDateString(I18n.locale(),{day:'numeric',month:'long',year:'numeric'}):I18n.t('Date à confirmer');
    const admissions=Number(item.qty)||1;
    return I18n.html`<div class="configured-kit-details event-ticket-details ${safeAttr(className)}"><span>${safeText(date)} · ${safeText(data.eventTime||I18n.t('Heure à confirmer'))}</span><span>Accès pour ${admissions} personne${admissions>1?'s':''}</span></div>`;
  }
  if(data?.kind==='design-studio')return `<div class="configured-kit-details ${safeAttr(className)}"><span>${safeText(data.productLabel||I18n.t('Création Studio ARTY'))}</span><span>${safeText(data.orientation||'')}</span></div>`;
  if(data?.kind!=='configured-kit')return '';
  const translated=I18n.language()==='en' ? data.translations?.en : null;
  const addOnLabels=translated?.addOnLabels ?? data.addOnLabels;
  const parts=[translated?.sizeLabel||data.sizeLabel,ArtyProducts.canvasLabel(data.canvasTracing,I18n.language()),...(Array.isArray(addOnLabels)?addOnLabels:[])].filter(Boolean);
  return parts.length?`<div class="configured-kit-details ${safeAttr(className)}">${parts.map(part=>`<span>${safeText(part)}</span>`).join('')}</div>`:'';
}
function renderCartItems(){
  const c=document.getElementById('cartItems'),f=document.getElementById('cartFooter');if(!c||!f)return;
  if(!cart.length){c.innerHTML=I18n.html('<div class="cart-empty"><div class="cart-empty-icon">Panier</div><p>Panier vide</p></div>');f.style.display='none';return}
  f.style.display='block';
  c.innerHTML=cart.map(i=>I18n.html`<div class="cart-item ${i.type==='event-ticket'?'cart-event-ticket':''}"><img src="${safeAttr(i.image)}" class="cart-item-img" alt="${safeAttr(i.name)}"><div class="cart-item-info"><div class="cart-item-name">${safeText(i.name)}</div>${configuredKitDetailsHTML(i,'cart-config-details')}<div class="cart-item-price">${I18n.currency(toMoney(i.price))}${i.discountLabel?` <small>${safeText(i.discountLabel)}</small>`:''}</div>${i.type==='event-ticket'?I18n.html`<div class="cart-ticket-quantity">Accès pour ${i.qty} personne${i.qty>1?'s':''}</div>`:`<div class="cart-qty-control"><button onclick="changeCartQty('${safeAttr(i.id)}',-1)">−</button><span>${i.qty}</span><button onclick="changeCartQty('${safeAttr(i.id)}',1)">+</button></div>`}</div><button class="cart-item-remove" onclick="removeFromCart('${safeAttr(i.id)}')" aria-label="Retirer">×</button></div>`).join('');
  document.getElementById('cartTotal').textContent=`${I18n.currency(toMoney(getTotal()))}`;
}

function renderAdminDashboard(){
  if(window.ARTYWebsiteAdmin){window.ARTYWebsiteAdmin.renderOverview();return;}
  const panel=document.getElementById('adminDashboardPanel');if(!panel)return;const a=adminAnalyticsPro||{};
  const max=Math.max(1,...(a.dailySales||[]).map(d=>Number(d.revenue)||0));
  const bars=(a.dailySales||[]).map(d=>`<div class="admin-sales-bar"><span style="height:${Math.max(5,(Number(d.revenue)||0)/max*100)}%"></span><small>${safeText(d.date)}</small></div>`).join('');
  const top=(a.topProducts||[]).map(p=>`<tr><td><strong>${safeText(p.name)}</strong></td><td>${p.qty}</td><td>${I18n.currency(toMoney(p.revenue))}</td></tr>`).join('');
  const low=(a.lowInventory||[]).slice(0,6).map(k=>`<div class="admin-alert-line"><strong>${safeText(I18n.field(k,'name'))}</strong><span>${safeText(I18n.t(k.stockLabel))}</span></div>`).join('')||I18n.html('<p class="admin-muted">Aucune alerte stock.</p>');
  const latest=(a.latestOrders||[]).map(o=>`<div class="admin-order-mini"><strong>${safeText(o.id)}</strong><span>${I18n.currency(toMoney(o.total))} · ${safeText(I18n.status(o.status||''))}</span></div>`).join('')||I18n.html('<p class="admin-muted">Aucune commande.</p>');
  const last14Revenue=(a.dailySales||[]).reduce((sum,day)=>sum+(Number(day.revenue)||0),0);
  panel.innerHTML=I18n.html`<div class="admin-dashboard-grid"><div class="admin-pro-card big"><div class="admin-card-head"><h3>Ventes des 14 derniers jours</h3><span>${I18n.currency(toMoney(last14Revenue))} · 14 jours</span></div><div class="admin-sales-chart">${bars}</div></div><div class="admin-pro-card"><h3>Résumé</h3><div class="admin-kpi-list"><div><span>Aujourd’hui</span><strong>${I18n.currency(toMoney(a.todayRevenue||0))}</strong></div><div><span>Ce mois</span><strong>${I18n.currency(toMoney(a.monthRevenue||0))}</strong></div><div><span>Ventes confirmées</span><strong>${Number(a.salesCount)||0}</strong></div><div><span>Revenus en ligne</span><strong>${I18n.currency(toMoney(a.onlineRevenue||0))}</strong></div><div><span>Virements Interac confirmés</span><strong>${I18n.currency(toMoney(a.manualRevenue||0))}</strong></div><div><span>Places vendues via Interac</span><strong>${Number(a.manualAdmissions)||0}</strong></div><div><span>Panier moyen</span><strong>${I18n.currency(toMoney(a.averageOrder||0))}</strong></div><div><span>Rabais donnés</span><strong>${I18n.currency(toMoney(a.discountTotal||0))}</strong></div><div><span>Remboursements</span><strong>${I18n.currency(toMoney(a.refundTotal||0))}</strong></div><div><span>Rabais actifs</span><strong>${a.activeDiscounts||0}</strong></div></div></div><div class="admin-pro-card"><h3>Alertes inventaire</h3>${low}</div><div class="admin-pro-card"><h3>Commandes récentes</h3>${latest}</div><div class="admin-pro-card big"><h3>Meilleurs produits</h3><div class="admin-table-wrap compact"><table class="admin-table"><thead><tr><th>Produit</th><th>Qté</th><th>Ventes</th></tr></thead><tbody>${top||I18n.html('<tr><td colspan="3" class="admin-muted">Aucune vente.</td></tr>')}</tbody></table></div></div></div>`;
}

let adminProductChoiceCounter=0;
function newAdminProductChoiceId(prefix){adminProductChoiceCounter+=1;return `${prefix}-${Date.now()}-${adminProductChoiceCounter}`}
function adminProductRowHTML(kind,item={}){
  if(kind==='images'){const url=item.url||item.value||'';return I18n.html`<div class="admin-repeat-row admin-image-row" data-kind="images"><div class="admin-image-row-preview">${url?I18n.html`<img src="${safeAttr(url)}" alt="Aperçu">`:'<span>Photo</span>'}</div><input class="aKitImageUrl" type="text" value="${safeAttr(url)}" placeholder="Adresse de l’image" oninput="refreshAdminImagePreview(this)"><button type="button" onclick="removeAdminProductRow(this)">Retirer</button></div>`}
  if(kind==='includes'){const id=item.id||newAdminProductChoiceId('included');return I18n.html`<div class="admin-repeat-row admin-repeat-simple" data-kind="includes" data-included-id="${safeAttr(id)}"><label>Français<input data-include-fr type="text" lang="fr" maxlength="240" value="${safeAttr(item.fr||'')}"></label><label>Anglais<input data-include-en type="text" lang="en" maxlength="240" value="${safeAttr(item.en||'')}"></label><button type="button" onclick="removeAdminProductRow(this)">Retirer</button></div>`}
  const id=item.id||newAdminProductChoiceId(kind==='sizes'?'size':'addon');
  const size=kind==='sizes';
  const prefix=size?'aKitSize':'aKitAddon';
  return I18n.html`<div class="admin-repeat-row ${size?'admin-repeat-choice':'admin-repeat-addon'} pm-existing-choice" data-kind="${kind}" data-choice-id="${safeAttr(id)}" data-active="${item.active!==false}">
    <label>Français<input class="${prefix}Label" lang="fr" maxlength="80" type="text" value="${safeAttr(item.label||'')}"></label>
    <label>Anglais<input class="pm-choice-en" lang="en" maxlength="80" type="text" value="${safeAttr(item.translations?.en?.label||'')}"></label>
    ${size?'':I18n.html`<label>Description<input class="aKitAddonDesc" type="text" value="${safeAttr(item.description||'')}"></label>`}
    <label>Supplément (CAD)<input class="${prefix}Price" type="number" min="0" step="0.01" value="${Number(item.priceDelta)||0}"></label>
    <label class="pm-inline"><input class="pm-choice-active" type="checkbox" ${item.active!==false?'checked':''}> Actif</label>
    <button type="button" onclick="removeAdminProductRow(this)">Retirer</button></div>`;
}
function adminProductListId(kind){return {images:'aKitImagesList',includes:'aKitIncludesList',sizes:'aKitSizesList',addons:'aKitAddonsList'}[kind]}
function addAdminProductRow(kind,item={}){const list=document.getElementById(adminProductListId(kind));if(list)list.insertAdjacentHTML('beforeend',adminProductRowHTML(kind,item))}
function setAdminProductRows(kind,items=[]){const list=document.getElementById(adminProductListId(kind));if(!list)return;const values=items.length?items:[{}];list.innerHTML=values.map(item=>adminProductRowHTML(kind,kind==='images'?{url:item}:item)).join('')}
function removeAdminProductRow(button){const row=button.closest('.admin-repeat-row'),list=row?.parentElement,kind=row?.dataset.kind;if(!row||!list)return;row.remove();if(!list.children.length)addAdminProductRow(kind);if(kind==='sizes')renderAdminSizeDefault()}
function collectAdminProductRows(){
  const images=Array.from(document.querySelectorAll('.aKitImageUrl')).map(input=>input.value.trim()).filter(Boolean);
  const includedItems=Array.from(document.querySelectorAll('#aKitIncludesList [data-included-id]'),row=>({id:row.dataset.includedId,fr:row.querySelector('[data-include-fr]').value.trim(),en:row.querySelector('[data-include-en]').value.trim()})).filter(row=>row.fr||row.en);
  const choices = (kind,prefix) => Array.from(document.querySelectorAll('#'+adminProductListId(kind)+' [data-choice-id]'), row => ({
    id:row.dataset.choiceId,
    label:row.querySelector('.'+prefix+'Label').value.trim(),
    description:row.querySelector('.aKitAddonDesc')?.value.trim()||'',
    translations:{en:{label:row.querySelector('.pm-choice-en').value.trim()}},
    active:row.querySelector('.pm-choice-active').checked,
    priceDelta:Number(row.querySelector('.'+prefix+'Price').value)
  })).filter(option=>option.label);
  const sizeOptions=choices('sizes','aKitSize');
  const addOns=choices('addons','aKitAddon');
  return {images,includedItems,sizeOptions,addOns};
}
function renderAdminSizeDefault(selected){
  const field=document.getElementById('aKitDefaultSize');if(!field)return;
  const value=selected??field.value;
  field.innerHTML='<option value="">'+safeText(I18n.t('Le format le moins cher'))+'</option>'+collectAdminProductRows().sizeOptions.map(option=>'<option value="'+safeAttr(option.id)+'">'+safeText(option.label)+'</option>').join('');
  if(Array.from(field.options).some(option=>option.value===value))field.value=value;
}
document.addEventListener('input',event=>{if(event.target.matches?.('.aKitSizeLabel'))renderAdminSizeDefault()});
function setAdminProductContent(kit={}){
  const host=document.getElementById('aKitIncludeReview');if(!host)return;
  const checked=ArtyProducts.reviewIncludes(kit);
  const legacy=checked.originals.fr.length || checked.originals.en.length;
  const alerts=checked.unresolved.length?'<p>'+safeText(I18n.t('Des éléments d’origine sont incomplets ou demandent une vérification. Vous pouvez sauvegarder les autres champs.'))+'</p>':'';
  host.innerHTML=alerts+(legacy?'<details><summary>'+safeText(I18n.t('Voir le contenu d’origine (FR et EN)'))+ '</summary>'+['fr','en'].map(language=>'<div><strong>'+language.toUpperCase()+'</strong><ul>'+checked.originals[language].map(item=>'<li lang="'+language+'">'+safeText(typeof item==='string'?item:item?.label||item?.name||JSON.stringify(item))+'</li>').join('')+'</ul></div>').join('')+'</details>':'')+(kit.id?'<label class="catalog-check"><input id="aKitConfirmIncludes" type="checkbox"> '+safeText(I18n.t('J’ai vérifié le contenu d’origine et je confirme les remplacements ou retraits.'))+'</label>':'');
  const facts=kit.productFacts||{};
  for(const [id,value] of Object.entries({aKitType:facts.type,aKitDifficulty:facts.difficulty,aKitMinutes:facts.minutes,aKitSuppliesFr:facts.supplies?.fr,aKitSuppliesEn:facts.supplies?.en})){
    const field=document.getElementById(id);if(field)field.value=value??'';
  }
  for(const lang of ['fr','en']){const field=document.getElementById(lang==='fr'?'aKitTutorialFr':'aKitTutorialEn');if(field)field.checked=facts.tutorialLanguages?.includes(lang)||false}
  renderAdminSizeDefault(kit.defaultSizeId||'');
}
function collectProductFacts(){
  const value=id=>document.getElementById(id)?.value||'';
  return {type:value('aKitType'),difficulty:value('aKitDifficulty'),minutes:value('aKitMinutes'),
    tutorialLanguages:['fr','en'].filter(lang=>document.getElementById(lang==='fr'?'aKitTutorialFr':'aKitTutorialEn')?.checked),
    supplies:{fr:value('aKitSuppliesFr'),en:value('aKitSuppliesEn')}};
}
function refreshAdminImagePreview(input){
  const preview=input.closest('.admin-image-row')?.querySelector('.admin-image-row-preview');if(!preview)return;
  const url=input.value.trim();preview.innerHTML=url?I18n.html`<img src="${safeAttr(url)}" alt="Aperçu">`:'<span>Photo</span>';
}
function readAdminImageFile(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error(I18n.t('Lecture impossible')));reader.readAsDataURL(file)})}
async function uploadAdminProductImage(file){
  const dataUrl=await readAdminImageFile(file);
  const response=await artyFetch('/api/admin/product-images',{method:'POST',headers:authH(),body:JSON.stringify({fileName:file.name,dataUrl})});
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.error||I18n.t('Téléversement impossible'));
  return result;
}
async function uploadAdminProductImages(input){
  const files=Array.from(input.files||[]),status=document.getElementById('aKitUploadStatus');if(!files.length)return;
  const editor=input.closest('.admin-product-editor');
  const editId=document.getElementById('editKitId')?.value;
  const active=()=>input.isConnected&&editor&&!editor.hidden&&document.getElementById('editKitId')?.value===editId;

  if(files.some(file=>file.size>10*1024*1024)){showToast(I18n.t('Chaque image doit faire moins de 10 Mo'),'error');input.value='';return}
  input.disabled=true;if(status)status.textContent=I18n.msg`Téléversement de ${files.length} image${files.length>1?'s':''}...`;
  try{
    for(const file of files){
      const d=await uploadAdminProductImage(file);
      if(!active())return;
      window.ARTYAdminCatalog?.markDirty();
      const empty=Array.from(document.querySelectorAll('.aKitImageUrl')).find(field=>!field.value.trim());
      if(empty){empty.value=d.url;refreshAdminImagePreview(empty)}else addAdminProductRow('images',{url:d.url});
    }
    if(status)status.textContent=I18n.t('Images ajoutées à la galerie.');showToast(I18n.t('Images téléversées'),'success');
  }catch(err){if(status)status.textContent='';showToast(err.message||I18n.t('Erreur de téléversement'),'error')}
  finally{input.disabled=false;input.value=''}
}
function updateHomeFavoriteSelection(changed){
  const boxes=Array.from(document.querySelectorAll('#adminHomeFavoritesPicker [data-home-favorite-id]'));
  let selected=boxes.filter(box=>box.checked);
  if(selected.length>5){
    changed.checked=false;
    selected=boxes.filter(box=>box.checked);
    showToast(I18n.t('Vous pouvez sélectionner un maximum de 5 kits favoris.'),'error');
  }
  boxes.forEach(box=>box.closest('.admin-home-favorite-card')?.classList.toggle('selected',box.checked));
  const count=document.getElementById('adminHomeFavoriteCount');
  if(count)count.textContent=`${selected.length}/5`;
}
async function saveHomeFavorites(){
  const kitIds=Array.from(document.querySelectorAll('#adminHomeFavoritesPicker [data-home-favorite-id]:checked')).map(box=>Number(box.dataset.homeFavoriteId)).filter(Number.isFinite);
  if(kitIds.length>5)return showToast(I18n.t('Vous pouvez sélectionner un maximum de 5 kits favoris.'),'error');
  try{
    const r=await artyFetch('/api/admin/home-favorite-kits',{method:'PUT',headers:authH(),body:JSON.stringify({kitIds})});
    const d=await r.json().catch(()=>({}));
    if(!r.ok)return showToast(d.error||I18n.t('Erreur'),'error');
    try{sessionStorage.removeItem('arty_home_random_favorite_ids_v1')}catch{}
    showToast(kitIds.length?I18n.t('Kits favoris de la page d’accueil enregistrés.'):I18n.t('Sélection retirée. La page d’accueil affichera 5 kits au hasard.'),'success');
    window.ARTYAdminContent?.markSaved('featured');
    if(window.ARTYWebsiteAdmin?.activeKey()==='featured')await loadAdminFeatured();else await loadAdminData();
    await loadKits();renderHomePopularKits();
  }catch{showToast(I18n.t('Erreur'),'error')}
}
let adminFeaturedKits=[];
async function loadAdminFeatured(){
  const response=await artyFetch('/api/admin/home-favorite-kits',{headers:authH(),cache:'no-store'});
  if(!response.ok)throw Error('Featured products unavailable');
  const rows=await response.json();if(!Array.isArray(rows))throw Error('Invalid featured products');adminFeaturedKits=rows;renderAdminFeatured();
}
function renderAdminFeatured(){
  const panel=document.getElementById('adminFeaturedPanel');if(!panel)return;
  const homeFavoriteCount=adminFeaturedKits.filter(k=>k.homeFavorite===true).length;
  const homeFavoriteCards=adminFeaturedKits.map(k=>`<label class="admin-home-favorite-card ${k.homeFavorite===true?'selected':''}"><input type="checkbox" data-home-favorite-id="${safeAttr(k.id)}" ${k.homeFavorite===true?'checked':''} onchange="updateHomeFavoriteSelection(this)"><img src="${safeAttr(productImageList(k)[0])}" alt=""><span><strong>${safeText(I18n.field(k,'name'))}</strong><small>${k.inStock!==false?I18n.t('En stock'):I18n.t('Épuisé')}</small></span></label>`).join('');

  panel.innerHTML=I18n.html`
    <div class="admin-form-card admin-home-favorites-panel">
      <div class="admin-form-head"><div><h3>Nos kits favoris — page d’accueil</h3><p>Sélectionnez jusqu’à 5 produits à afficher dans la section « Nos kits favoris ». Si aucun produit n’est sélectionné, ARTY en choisira automatiquement 5 au hasard.</p></div><strong class="admin-home-favorite-count" id="adminHomeFavoriteCount">${homeFavoriteCount}/5</strong></div>
      <div class="admin-home-favorites-grid" id="adminHomeFavoritesPicker">${homeFavoriteCards||I18n.html('<p class="admin-muted">Aucun produit disponible.</p>')}</div>
      <div class="admin-home-favorites-actions"><button type="button" class="btn btn-orange" onclick="saveHomeFavorites()">Enregistrer les favoris de l’accueil</button></div>
    </div>
`;
  window.ARTYAdminContent?.enhanceFeatured(panel);
}
function renderAdminKits(){
  const panel=document.getElementById('adminKitsPanel');if(!panel)return;
  const canInventory=currentUser?.role==='admin'||(Array.isArray(currentUser?.permissions)&&currentUser.permissions.includes('inventory'));
  panel.innerHTML=I18n.html`
    <div data-product-workspace class="pm-workspace"></div>
    <div class="admin-form-card admin-product-editor" hidden>
      <div class="admin-form-head"><h3 id="kitFormTitle">Ajouter un produit</h3><button type="button" class="pm-button" onclick="ArtyProductAdmin.hideEditor()">Fermer</button></div>
      <input type="hidden" id="editKitId">
      ${ArtyProductAdmin.editorHTML()}
      <section class="admin-product-section"><div class="admin-product-section-title"><span>1</span><div><h4>Informations principales</h4><p>Nom, prix et présentation du produit.</p></div></div><div class="form-row"><div class="form-group"><label>Nom</label><input type="text" id="aKitName" placeholder="Nom du kit"></div><div class="form-group"><label>Prix régulier ($)</label><input type="number" id="aKitPrice" step="0.01" placeholder="29.99"></div><div class="form-group"><label>Prix barré optionnel ($)</label><input type="number" id="aKitCompare" step="0.01" placeholder="39.99"></div></div><div class="form-group"><label>Description complète</label><textarea id="aKitDesc" placeholder="Présentez l’expérience, le résultat et ce qui rend ce kit spécial"></textarea></div><div class="form-group"><label>Courte description</label><input type="text" id="aKitShortDesc" placeholder="Petit résumé pour les cartes produit"></div><div class="form-group"><label>Catégorie</label><select id="aKitCat">${allCategories.map(c=>`<option value="${c.id}">${safeText(I18n.field(c,'name'))}</option>`).join('')}</select></div></section>
      <section class="admin-product-section"><div class="admin-product-section-title"><span>2</span><div><h4>Galerie de photos</h4><p>Téléversez directement vos images. La première devient l’image principale.</p></div></div><label class="admin-image-upload"><input type="file" id="aKitImageUpload" accept="image/jpeg,image/png,image/webp,image/avif" multiple onchange="uploadAdminProductImages(this)"><span>Téléverser des images depuis l’ordinateur</span><small>JPG, PNG, WEBP ou AVIF · maximum 10 Mo par image</small></label><div class="admin-upload-status" id="aKitUploadStatus" aria-live="polite"></div><div class="admin-repeat-list admin-image-list" id="aKitImagesList"></div><button type="button" class="admin-add-row" onclick="addAdminProductRow('images')">Ajouter une image par lien</button></section>
      <section class="admin-product-section"><div class="admin-product-section-title"><span>3</span><div><h4>Inclus dans ce kit</h4><p>Indiquez le matériel de base dans les deux langues. Placez les accessoires payants dans les options.</p></div></div><div id="aKitIncludeReview"></div><div class="admin-repeat-list" id="aKitIncludesList"></div><button type="button" class="admin-add-row" onclick="addAdminProductRow('includes')">+ Ajouter un élément</button></section>
      <fieldset id="pmSizeFields" class="admin-product-section pm-editor-options"><legend>Formats disponibles</legend><div class="admin-repeat-list" id="aKitSizesList"></div><button type="button" class="admin-add-row" onclick="addAdminProductRow('sizes')">Ajouter un format</button></fieldset>
      <fieldset id="pmAddonFields" class="admin-product-section pm-editor-options"><legend>Options facultatives</legend><div class="admin-repeat-list" id="aKitAddonsList"></div><button type="button" class="admin-add-row" onclick="addAdminProductRow('addons')">Ajouter une option</button></fieldset>
      <section class="admin-product-section"><div class="admin-product-section-title"><span>6</span><div><h4>${canInventory?I18n.t('Inventaire et visibilité'):I18n.t('Visibilité')}</h4><p>${canInventory?I18n.t('Contrôlez la disponibilité dans la boutique.'):I18n.t('Choisissez si ce produit est mis en avant.')}</p></div></div>${canInventory?`<div class="form-row"><div class="form-group"><label>${I18n.t('Inventaire actuel')}</label><input type="number" id="aKitStockQty" min="0" placeholder="${I18n.t('ex: 12')}"></div><div class="form-group"><label>${I18n.t('Seuil stock bas')}</label><input type="number" id="aKitLowStock" min="0" value="3"></div></div><div class="admin-check-row"><label><input type="checkbox" id="aKitStock" checked> ${I18n.t('Visible / vendable')}</label></div>`:''}<div class="admin-check-row"><label><input type="checkbox" id="aKitFeatured"> ${I18n.t('Produit populaire')}</label></div></section>
      <section class="admin-product-section shop-product-admin-facts"><h4>Informations confirmées sur le kit</h4><div class="form-row">
        <label>Type de kit<select id="aKitType"><option value="">Non précisé</option><option value="trace">À tracer et à peindre</option><option value="pretraced">Toile déjà tracée</option></select></label>
        <label>Difficulté<select id="aKitDifficulty"><option value="">Non précisée</option><option value="beginner">Débutant</option><option value="intermediate">Intermédiaire</option><option value="advanced">Avancé</option></select></label>
        <label>Temps de peinture estimé<input type="number" min="1" max="1440" id="aKitMinutes"></label></div>
        <div class="form-row"><label>À prévoir à la maison (FR)<input id="aKitSuppliesFr" lang="fr" maxlength="300"></label><label>À prévoir à la maison (EN)<input id="aKitSuppliesEn" lang="en" maxlength="300"></label></div>
        <fieldset><legend>Langues du tutoriel</legend><label><input id="aKitTutorialFr" type="checkbox"> Français</label><label><input id="aKitTutorialEn" type="checkbox"> Anglais</label></fieldset>
        <label>Format par défaut<select id="aKitDefaultSize"><option value="">Le format le moins cher</option></select></label></section>
      <div class="pm-editor-footer"><button type="button" class="pm-button" id="deleteKitEditor" hidden>Supprimer</button><button type="button" class="pm-button" onclick="ArtyProductAdmin.hideEditor()" id="cancelKit">Annuler</button><button type="button" class="pm-button pm-primary" onclick="saveKit()">Sauvegarder le produit</button></div>
    </div>
    </div>`;
  setAdminProductRows('images');setAdminProductRows('includes');setAdminProductRows('sizes');setAdminProductRows('addons');
  setAdminProductContent();
  ArtyProductAdmin.mount(panel);
  ArtyProductAdmin.updateEditor();
}
let adminProductSaving=false;
async function saveKit(){
  if(adminProductSaving)return;
  const editor=document.querySelector('#adminKitsPanel .admin-product-editor');
  if(editor?.querySelector('#aKitImageUpload:disabled'))return showToast(I18n.t('Téléversement en cours...'),'error');
  const eid=document.getElementById('editKitId').value,details=collectAdminProductRows();
  const canInventory=currentUser?.role==='admin'||(Array.isArray(currentUser?.permissions)&&currentUser.permissions.includes('inventory'));
  const p={name:document.getElementById('aKitName').value.trim(),price:document.getElementById('aKitPrice').value,compareAtPrice:document.getElementById('aKitCompare').value,description:document.getElementById('aKitDesc').value,shortDesc:document.getElementById('aKitShortDesc').value,categoryId:parseInt(document.getElementById('aKitCat').value),images:details.images,includedItems:details.includedItems,sizeOptions:details.sizeOptions,addOns:details.addOns,featured:document.getElementById('aKitFeatured').checked};
  const previous=allKits.find(kit=>String(kit.id)===String(eid));
  if(previous && JSON.stringify(details.includedItems)===JSON.stringify(ArtyProducts.inclusions(previous)))delete p.includedItems;
  p.confirmIncludedChanges=document.getElementById('aKitConfirmIncludes')?.checked===true;
  p.productFacts=collectProductFacts();
  Object.assign(p,ArtyProductAdmin.editorPayload());
  p.defaultSizeId=document.getElementById('aKitDefaultSize')?.value||'';
  if(canInventory)Object.assign(p,{stockQty:document.getElementById('aKitStockQty')?.value??'',lowStockThreshold:document.getElementById('aKitLowStock')?.value??'',inStock:document.getElementById('aKitStock')?.checked!==false});
  if(!p.name||!p.price)return showToast(I18n.t('Nom et prix requis'),'error');
  adminProductSaving=true;
  const controls=[...editor.querySelectorAll('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled)')];
  controls.forEach(node=>node.disabled=true);
  try{const r=await artyFetch(eid?`/api/admin/kits/${eid}`:'/api/admin/kits',{method:eid?'PUT':'POST',headers:authH(),body:JSON.stringify(p)});const d=await r.json().catch(()=>({}));if(!r.ok)return showToast(d.error||I18n.t('Erreur'),'error');window.ARTYAdminCatalog?.markSaved();showToast(eid?I18n.t('Produit modifié!'):I18n.t('Produit ajouté!'),'success');await loadAdminData()}catch{showToast(I18n.t('Erreur'),'error')}finally{adminProductSaving=false;controls.forEach(node=>node.disabled=false)}
}
function editKit(id){
  const k=allKits.find(x=>String(x.id)===String(id));if(!k)return;
  document.getElementById('editKitId').value=k.id;document.getElementById('aKitName').value=k.name||'';document.getElementById('aKitPrice').value=k.originalPrice??k.price??'';document.getElementById('aKitCompare').value=k.compareAtPrice||'';document.getElementById('aKitDesc').value=k.description||'';document.getElementById('aKitShortDesc').value=k.shortDesc||'';document.getElementById('aKitCat').value=k.categoryId||'';const stockQty=document.getElementById('aKitStockQty');if(stockQty)stockQty.value=k.stockQty??'';const lowStock=document.getElementById('aKitLowStock');if(lowStock)lowStock.value=k.lowStockThreshold??3;const stock=document.getElementById('aKitStock');if(stock)stock.checked=(k.manualInStock ?? k.inStock)!==false;document.getElementById('aKitFeatured').checked=!!k.featured;
  setAdminProductRows('images',productImageList(k));setAdminProductRows('includes',ArtyProducts.inclusions(k));setAdminProductRows('sizes',Array.isArray(k.sizeOptions)?k.sizeOptions:[]);setAdminProductRows('addons',Array.isArray(k.addOns)?k.addOns:[]);
  setAdminProductContent(k);
  ArtyProductAdmin.updateEditor(k);
  const remove=document.getElementById('deleteKitEditor');
  remove.hidden=false;
  remove.onclick=()=>deleteKit(k.id);
  document.getElementById('kitFormTitle').textContent=I18n.t('Modifier le produit');
  ArtyProductAdmin.showEditor();
}
function resetKitForm(){
  ['editKitId','aKitName','aKitPrice','aKitCompare','aKitDesc','aKitShortDesc','aKitStockQty'].forEach(id=>{const el=document.getElementById(id);if(el)el.value=''});const low=document.getElementById('aKitLowStock');if(low)low.value=3;const st=document.getElementById('aKitStock');if(st)st.checked=true;const feat=document.getElementById('aKitFeatured');if(feat)feat.checked=false;setAdminProductRows('images');setAdminProductRows('includes');setAdminProductRows('sizes');setAdminProductRows('addons');const uploadStatus=document.getElementById('aKitUploadStatus');if(uploadStatus)uploadStatus.textContent='';const title=document.getElementById('kitFormTitle');if(title)title.textContent=I18n.t('Ajouter un produit');const cancel=document.getElementById('cancelKit');if(cancel)cancel.style.display='';setAdminProductContent();
  document.getElementById('deleteKitEditor').hidden=true;
  ArtyProductAdmin.updateEditor();
}

function renderAdminInventory(){
  const panel=document.getElementById('adminInventoryPanel');if(!panel)return;
  const rows=allKits.map(k=>I18n.html`<tr><td><strong>${safeText(I18n.field(k,'name'))}</strong><br><span class="admin-muted">${safeText(I18n.t(k.stockLabel||''))}</span></td><td><span class="inventory-num ${k.inStock===false?'out':k.isLowStock?'low':''}">${k.stockQty??'—'}</span></td><td>${k.lowStockThreshold??3}</td><td><span class="admin-status ${k.inStock!==false?'ok':'out'}">${safeText(stockTagText(k))}</span></td><td><div class="inventory-adjust"><input type="number" id="invQty${k.id}" value="1"><button onclick="adjustInventory(${k.id},'adjust',-1)">−</button><button onclick="adjustInventory(${k.id},'adjust',1)">+</button><button onclick="adjustInventory(${k.id},'set')">Fixer</button></div></td></tr>`).join('');
  panel.innerHTML=I18n.html`<div class="admin-form-card"><h3>Inventaire</h3><p class="admin-help">Les quantités exactes restent privées dans l’administration. Le public voit seulement lorsqu’un produit est épuisé.</p></div><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Produit</th><th>Stock</th><th>Seuil bas</th><th>Statut client</th><th>Ajustement rapide</th></tr></thead><tbody>${rows||I18n.html('<tr><td colspan="5">Aucun produit.</td></tr>')}</tbody></table></div>`;
}
async function adjustInventory(id,mode,sign=1){const input=document.getElementById(`invQty${id}`);const raw=parseInt(input?.value||0);if(!Number.isFinite(raw))return showToast(I18n.t('Quantité invalide'),'error');const quantity=mode==='set'?raw:raw*sign;try{const r=await artyFetch(`/api/admin/kits/${id}/inventory`,{method:'POST',headers:authH(),body:JSON.stringify({mode,quantity,reason:I18n.t('Ajustement admin')})});const d=await r.json().catch(()=>({}));if(!r.ok)return showToast(d.error||I18n.t('Erreur'),'error');showToast(I18n.t('Inventaire mis à jour'),'success');await loadAdminData()}catch{showToast(I18n.t('Erreur'),'error')}}

function renderAdminDiscounts(){
  const panel=document.getElementById('adminDiscountsPanel');if(!panel)return;
  const kitOptions=allKits.map(k=>`<option value="${k.id}">${safeText(I18n.field(k,'name'))}</option>`).join('');const catOptions=allCategories.map(c=>`<option value="${c.id}">${safeText(I18n.field(c,'name'))}</option>`).join('');
  const rows=adminDiscounts.map(d=>I18n.html`<tr><td><strong>${safeText(I18n.field(d,'title'))}</strong><br><span class="admin-muted">${d.code?`Code: ${safeText(d.code)}`:I18n.t('Automatique')}</span></td><td>${safeText(I18n.t({percent:'Pourcentage',fixed:'Montant fixe',bogo:'Achetez-en un, obtenez-en un gratuit'}[d.type]||d.type))}</td><td>${d.type==='percent'?`${toMoney(d.value)}%`:d.type==='fixed'?`${I18n.currency(toMoney(d.value))}`:I18n.msg`Achetez ${d.buyQty||1}, obtenez ${d.freeQty||1}`}</td><td>${safeText(I18n.t({all:'Tout le catalogue',kits:'Produits sélectionnés',categories:'Catégories'}[d.scope||'all']||d.scope))}</td><td><span class="admin-status ${d.active!==false?'ok':'out'}">${d.active!==false?I18n.t('Actif'):I18n.t('Inactif')}</span></td><td><div class="admin-actions"><button class="admin-btn admin-btn-edit" onclick="editDiscount(${d.id})">Modifier</button><button class="admin-btn admin-btn-delete" onclick="deleteDiscount(${d.id})">Supprimer</button></div></td></tr>`).join('');
  panel.innerHTML=I18n.html`<div class="admin-form-card"><div class="admin-form-head"><div><h3 id="discountFormTitle">Créer un rabais</h3><p>Rabais automatique, code promo, pourcentage, montant fixe ou buy one get one free.</p></div><button class="btn btn-ghost btn-sm" onclick="resetDiscountForm()">Nouveau</button></div><input type="hidden" id="editDiscountId"><div class="form-row"><div class="form-group"><label>Nom du rabais</label><input id="aDisTitle" placeholder="Ex: Promo printemps 15%"></div><div class="form-group"><label>Code promo optionnel</label><input id="aDisCode" placeholder="PRINTEMPS15"></div></div><div class="form-row"><div class="form-group"><label>Type</label><select id="aDisType" onchange="toggleDiscountTypeFields()"><option value="percent">Pourcentage</option><option value="fixed">Montant fixe</option><option value="bogo">Buy one get one free</option></select></div><div class="form-group discount-value-field"><label>Valeur</label><input type="number" id="aDisValue" step="0.01" placeholder="15"></div><div class="form-group bogo-field" style="display:none"><label>Achetez</label><input type="number" id="aDisBuy" value="1" min="1"></div><div class="form-group bogo-field" style="display:none"><label>Obtenez gratuit</label><input type="number" id="aDisFree" value="1" min="1"></div></div><div class="form-row"><div class="form-group"><label>Appliquer à</label><select id="aDisScope"><option value="all">Tout le catalogue</option><option value="kits">Produits sélectionnés</option><option value="categories">Catégories</option></select></div><div class="form-group"><label>Étiquette client</label><input id="aDisLabel" placeholder="Ex: 15% de rabais"></div></div><div class="form-row"><div class="form-group"><label>Produits</label><select id="aDisKits" multiple>${kitOptions}</select></div><div class="form-group"><label>Catégories</label><select id="aDisCats" multiple>${catOptions}</select></div></div><div class="form-row"><div class="form-group"><label>Début</label><input type="date" id="aDisStart"></div><div class="form-group"><label>Fin</label><input type="date" id="aDisEnd"></div><div class="form-group"><label>Quantité minimum</label><input type="number" id="aDisMinQty" value="1" min="1"></div></div><label class="catalog-check" style="margin-bottom:16px"><input type="checkbox" id="aDisActive" checked> Rabais actif</label><div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn btn-orange" onclick="saveDiscount()">Sauvegarder le rabais</button><button class="btn btn-ghost" onclick="resetDiscountForm()" style="display:none" id="cancelDiscount">Annuler</button></div></div><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Rabais</th><th>Type</th><th>Valeur</th><th>Portée</th><th>Statut</th><th>Actions</th></tr></thead><tbody>${rows||I18n.html('<tr><td colspan="6">Aucun rabais.</td></tr>')}</tbody></table></div>`;
}
function toggleDiscountTypeFields(){const type=document.getElementById('aDisType')?.value;document.querySelectorAll('.bogo-field').forEach(el=>el.style.display=type==='bogo'?'block':'none');document.querySelectorAll('.discount-value-field').forEach(el=>el.style.display=type==='bogo'?'none':'block')}
async function saveDiscount(){const id=document.getElementById('editDiscountId').value;const kits=Array.from(document.getElementById('aDisKits').selectedOptions).map(o=>parseInt(o.value));const cats=Array.from(document.getElementById('aDisCats').selectedOptions).map(o=>parseInt(o.value));const p={title:document.getElementById('aDisTitle').value,code:document.getElementById('aDisCode').value,type:document.getElementById('aDisType').value,value:document.getElementById('aDisValue').value,buyQty:document.getElementById('aDisBuy').value,freeQty:document.getElementById('aDisFree').value,scope:document.getElementById('aDisScope').value,kitIds:kits,categoryIds:cats,customerLabel:document.getElementById('aDisLabel').value,startsAt:document.getElementById('aDisStart').value,endsAt:document.getElementById('aDisEnd').value,minQty:document.getElementById('aDisMinQty').value,active:document.getElementById('aDisActive').checked};if(!p.title)return showToast(I18n.t('Nom du rabais requis'),'error');try{const r=await artyFetch(id?`/api/admin/discounts/${id}`:'/api/admin/discounts',{method:id?'PUT':'POST',headers:authH(),body:JSON.stringify(p)});const d=await r.json().catch(()=>({}));if(!r.ok)return showToast(d.error||I18n.t('Erreur'),'error');showToast(I18n.t('Rabais sauvegardé'),'success');await loadAdminData()}catch{showToast(I18n.t('Erreur'),'error')}}
function editDiscount(id){const d=adminDiscounts.find(x=>String(x.id)===String(id));if(!d)return;document.getElementById('editDiscountId').value=d.id;document.getElementById('aDisTitle').value=d.title||'';document.getElementById('aDisCode').value=d.code||'';document.getElementById('aDisType').value=d.type||'percent';document.getElementById('aDisValue').value=d.value||'';document.getElementById('aDisBuy').value=d.buyQty||1;document.getElementById('aDisFree').value=d.freeQty||1;document.getElementById('aDisScope').value=['all','kits','categories'].includes(d.scope)?d.scope:'all';document.getElementById('aDisLabel').value=d.customerLabel||'';document.getElementById('aDisStart').value=d.startsAt||'';document.getElementById('aDisEnd').value=d.endsAt||'';document.getElementById('aDisMinQty').value=d.minQty||1;document.getElementById('aDisActive').checked=d.active!==false;Array.from(document.getElementById('aDisKits').options).forEach(o=>o.selected=(d.kitIds||[]).map(String).includes(String(o.value)));Array.from(document.getElementById('aDisCats').options).forEach(o=>o.selected=(d.categoryIds||[]).map(String).includes(String(o.value)));document.getElementById('discountFormTitle').textContent=I18n.t('Modifier le rabais');document.getElementById('cancelDiscount').style.display='inline-flex';toggleDiscountTypeFields();document.querySelector('#adminDiscountsPanel .admin-form-card')?.scrollIntoView({behavior:'smooth',block:'start'})}
function resetDiscountForm(){['editDiscountId','aDisTitle','aDisCode','aDisValue','aDisLabel','aDisStart','aDisEnd'].forEach(id=>{const el=document.getElementById(id);if(el)el.value=''});const type=document.getElementById('aDisType');if(type)type.value='percent';const scope=document.getElementById('aDisScope');if(scope)scope.value='all';const buy=document.getElementById('aDisBuy');if(buy)buy.value=1;const free=document.getElementById('aDisFree');if(free)free.value=1;const min=document.getElementById('aDisMinQty');if(min)min.value=1;const act=document.getElementById('aDisActive');if(act)act.checked=true;['aDisKits','aDisCats'].forEach(id=>{const el=document.getElementById(id);if(el)Array.from(el.options).forEach(o=>o.selected=false)});const title=document.getElementById('discountFormTitle');if(title)title.textContent=I18n.t('Créer un rabais');const cancel=document.getElementById('cancelDiscount');if(cancel)cancel.style.display='none';toggleDiscountTypeFields()}
async function deleteDiscount(id){if(!confirm(I18n.t('Supprimer ce rabais?')))return;await artyFetch(`/api/admin/discounts/${id}`,{method:'DELETE',headers:authH()});showToast(I18n.t('Rabais supprimé'),'success');await loadAdminData()}

function renderAdminAnnouncement(){
  const panel=document.getElementById('adminAnnouncementCard');if(!panel)return;
  panel.innerHTML=I18n.html`<div class="admin-form-card announcement-admin-card"><div class="admin-form-head"><div><h3>Annonce du site</h3><p>Affichez un court message promotionnel en haut du site, ou désactivez-le quand vous n’en avez pas besoin.</p></div></div><div class="form-group"><label>Message</label><input type="text" id="aAnnouncementMessage" maxlength="180" value="${safeAttr(siteAnnouncement?.message||'')}" placeholder="Ex: Découvrez les nouveaux kits de peinture"></div><label class="catalog-check announcement-toggle"><input type="checkbox" id="aAnnouncementEnabled" ${siteAnnouncement?.enabled===true?'checked':''}> Afficher cette annonce sur le site</label><div class="announcement-admin-preview">${productServiceIcon('delivery')}<span id="announcementPreviewText">${safeText(I18n.field(siteAnnouncement,'message')||I18n.t('Votre annonce apparaîtra ici'))}</span></div><button class="btn btn-orange" onclick="saveAnnouncement()">Sauvegarder l’annonce</button></div>`;
  const input=document.getElementById('aAnnouncementMessage');
  if(input)input.addEventListener('input',()=>{const preview=document.getElementById('announcementPreviewText');if(preview)preview.textContent=(I18n.language()==='en'?document.getElementById('english-announcement-message')?.value.trim():input.value.trim())||I18n.t('Votre annonce apparaîtra ici')});
}
async function saveAnnouncement(){
  const message=document.getElementById('aAnnouncementMessage')?.value.trim()||'';
  const enabled=document.getElementById('aAnnouncementEnabled')?.checked===true;
  if(enabled&&!message)return showToast(I18n.t('Écrivez un message avant de l’afficher'),'error');
  try{
    const r=await artyFetch('/api/admin/announcement',{method:'PUT',headers:authH(),body:JSON.stringify({message,enabled})});
    const d=await r.json().catch(()=>({}));
    if(!r.ok)return showToast(d.error||I18n.t('Erreur'),'error');
    siteAnnouncement=d.announcement||{message,enabled};
    window.ARTYAdminContent?.markSaved('announcement');renderAdminAnnouncement();
    siteAnnouncement=await (await artyFetch('/api/announcement')).json();
    renderSiteAnnouncement();showToast(I18n.t('Annonce mise à jour'),'success');
  }catch{showToast(I18n.t('Erreur'),'error')}
}

function renderAdminOrders(){
  const panel=document.getElementById('adminOrdersPanel');if(!panel)return;
  const rows=(adminOrders||[]).map(o=>{const cust=o.customer||{};const itemText=(o.items||[]).map(i=>`${safeText(i.name)} ×${i.qty}${i.discountAmount?` <span class="admin-muted">(-${I18n.currency(toMoney(i.discountAmount))})</span>`:''}`).join('<br>');return I18n.html`<tr><td><strong>${safeText(o.id)}</strong><br><span class="admin-muted">${new Date(o.createdAt).toLocaleDateString(I18n.locale())}</span></td><td>${safeText(cust.name||'')}<br><span class="admin-muted">${safeText(cust.email||o.guestEmail||'')}</span></td><td>${itemText}</td><td><strong>${I18n.currency(toMoney(o.total))}</strong><br>${o.discountTotal?I18n.html`<span class="admin-muted">Rabais: ${I18n.currency(toMoney(o.discountTotal))}</span>`:''}${o.refundedTotal?I18n.html`<span class="admin-muted">Remb.: ${I18n.currency(toMoney(o.refundedTotal))}</span>`:''}</td><td><span class="admin-status ${o.paymentStatus==='paid'?'ok':o.paymentStatus==='cancelled'?'out':'pending'}">${safeText(I18n.status(o.paymentStatus||'pending'))}</span></td><td><select class="admin-status-select" onchange="updateOrderStatus('${safeAttr(o.id)}',this.value)"><option value="en attente de paiement" ${o.status==='en attente de paiement'?'selected':''}>En attente paiement</option><option value="payée" ${o.status==='payée'?'selected':''}>Payée</option><option value="préparation" ${o.status==='préparation'?'selected':''}>Préparation</option><option value="expédiée" ${o.status==='expédiée'?'selected':''}>Expédiée</option><option value="annulée" ${o.status==='annulée'?'selected':''}>Annulée</option><option value="remboursée" ${o.status==='remboursée'?'selected':''}>Remboursée</option></select><div class="admin-actions" style="margin-top:8px"><button class="admin-btn admin-btn-edit" onclick="createRefund('${safeAttr(o.id)}')">Rembourser</button></div></td></tr>`}).join('');
  const refundRows=(adminRefunds||[]).map(r=>`<tr><td><strong>${safeText(r.id)}</strong><br><span class="admin-muted">${new Date(r.createdAt).toLocaleDateString(I18n.locale())}</span></td><td>${safeText(r.orderId)}</td><td>${I18n.currency(toMoney(r.amount))}</td><td>${safeText(r.reason||'')}</td><td><span class="admin-status ${r.status==='manual_refund_logged'?'pending':'ok'}">${safeText(I18n.status(r.status))}</span></td></tr>`).join('');
  panel.innerHTML=I18n.html`<div class="admin-form-card"><h3>Commandes & remboursements</h3><p class="admin-help">Les commandes réduisent l’inventaire automatiquement. Si vous annulez ou remboursez avec retour stock, l’inventaire est remis.</p></div><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Commande</th><th>Client</th><th>Articles</th><th>Total</th><th>Paiement</th><th>Statut / action</th></tr></thead><tbody>${rows||I18n.html('<tr><td colspan="6" class="admin-muted">Aucune commande pour le moment.</td></tr>')}</tbody></table></div><div class="admin-section-title"><h3>Historique des remboursements</h3><p>Pour l’instant c’est un registre interne. Quand Stripe/Square/Moneris sera branché, l’action pourra déclencher le vrai remboursement.</p></div><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Remboursement</th><th>Commande</th><th>Montant</th><th>Raison</th><th>Statut</th></tr></thead><tbody>${refundRows||I18n.html('<tr><td colspan="5" class="admin-muted">Aucun remboursement.</td></tr>')}</tbody></table></div>`;
}
async function updateOrderStatus(id,status){try{const r=await artyFetch(`/api/admin/orders/${encodeURIComponent(id)}/status`,{method:'PUT',headers:authH(),body:JSON.stringify({status})});const d=await r.json().catch(()=>({}));if(!r.ok)return showToast(d.error||I18n.t('Erreur'),'error');showToast(I18n.t('Statut mis à jour'),'success');await loadAdminData()}catch{showToast(I18n.t('Erreur'),'error')}}
const activeRefundActions=new Set();
function refundStorageName(kind,id){
  return 'arty_refund_action:'+String(currentUser?.id)+':'+kind+':'+String(id);
}
function readRefundAction(kind,id){
  const raw=localStorage.getItem(refundStorageName(kind,id));
  if(raw===null)return null;
  const action=JSON.parse(raw);
  if(!action || typeof action.key!=='string' || !action.body)throw Error('Invalid saved refund action');
  return action;
}
function hasSavedRefundAction(kind,id){
  try{return !!readRefundAction(kind,id)}catch{return false}
}
function refundActionLabel(kind,id){
  return I18n.t(hasSavedRefundAction(kind,id)?'Réessayer le remboursement':'Effectuer un remboursement');
}
function promptRefundInputs(remaining,allowRestock){
  if(remaining<=0){showToast(I18n.t('Aucun montant remboursable'),'error');return null;}
  const raw=prompt(I18n.msg`Montant à rembourser (max ${I18n.currency(toMoney(remaining))})`,toMoney(remaining));
  if(raw===null)return null;
  const amount=Number(raw);
  if(!Number.isFinite(amount)||amount<=0||amount>remaining){showToast(I18n.t('Montant de remboursement invalide'),'error');return null;}
  const reason=prompt(I18n.t('Raison du remboursement'),I18n.t('Demande client'));
  if(reason===null)return null;
  const restock=allowRestock && Math.abs(amount-remaining)<0.01 && confirm(I18n.t('Remettre les produits physiques en inventaire après confirmation du remboursement Stripe?'));
  if(!confirm(I18n.msg`Confirmer le remboursement de ${I18n.currency(toMoney(amount))}? ARTY enverra le remboursement directement à Stripe et au mode de paiement original du client.`))return null;
  return {amount,reason:reason || I18n.t('Demande client'),...(allowRestock?{restock}:{})};
}
async function submitRefundAction(kind,id,prepare,refresh){
  const storageName=refundStorageName(kind,id);
  if(!authToken || currentUser?.id==null || activeRefundActions.has(storageName))return;
  activeRefundActions.add(storageName);
  try{
    let action;
    try{
      action=readRefundAction(kind,id);
      if(action){
        if(!confirm(I18n.t('Vérifier ou réessayer la demande de remboursement précédente?')))return;
      }else{
        const body=prepare();
        if(!body)return;
        action={key:crypto.randomUUID(),body};
        localStorage.setItem(storageName,JSON.stringify(action));
      }
    }catch{
      showToast(I18n.t('Impossible de conserver cette demande de remboursement sur cet appareil.'),'error');
      return;
    }
    const collection=kind==='order'?'orders':'event-requests';
    let response,data;
    try{
      response=await artyFetch('/api/admin/'+collection+'/'+encodeURIComponent(id)+'/refund',{
        method:'POST',headers:{...authH(),'Idempotency-Key':action.key},body:JSON.stringify(action.body)
      });
      data=await response.json();
    }catch{
      showToast(I18n.t('Résultat incertain. Réessayez la demande de remboursement précédente.'),'error');
      return;
    }
    const status=String(data.stripeStatus||'');
    if(['succeeded','failed','canceled'].includes(status) || ['failed','rejected'].includes(data.operationStatus)){
      // Another tab may already have resolved this operation and begun a new one.
      if(readRefundAction(kind,id)?.key===action.key)localStorage.removeItem(storageName);
    }
    if(!response.ok){
      showToast(data.error||I18n.t('Remboursement impossible'),'error');
      return;
    }
    if(['pending','requires_action'].includes(status)){
      showToast(I18n.t('Remboursement accepté par Stripe et en traitement'),'success');
    }else if(status==='succeeded'){
      showToast(I18n.t(data.replayed?'Ce remboursement avait déjà été effectué.':'Remboursement effectué dans Stripe'),'success');
    }else{
      showToast(I18n.t('Résultat incertain. Réessayez la demande de remboursement précédente.'),'error');
      return;
    }
    await refresh();
  }catch{showToast(I18n.t('Erreur de connexion'),'error')}
  finally{activeRefundActions.delete(storageName)}
}
async function createRefund(orderId){
  const order=adminOrders.find(item=>String(item.id)===String(orderId));
  if(!order)return;
  return submitRefundAction('order',orderId,()=>{
    if(order.isTest||order.paymentProvider!=='stripe'||!order.paymentReference||!['paid','refund_needed'].includes(order.paymentStatus)||Number(order.refundPendingTotal||0)>0){
      showToast(I18n.t('Aucun paiement Stripe confirmé à rembourser pour cette commande'),'error');
      return null;
    }
    return promptRefundInputs(Math.max(0,Number(order.total||0)-Number(order.refundedTotal||0)-Number(order.refundPendingTotal||0)),true);
  },loadAdminData);
}

// ===== CUSTOM PRODUCTS =====
let customPhotoState={image:'',size:'moyen',notes:''};
let customBagState={items:[],selectedId:null,notes:'',basePrice:34.99,extraImagePrice:6};
const customPhotoSizes={petit:{get label(){return I18n.t('Petit 11 x 14')},price:49.99},moyen:{get label(){return I18n.t('Moyen 16 x 20')},price:69.99},grand:{get label(){return I18n.t('Grand 18 x 24')},price:89.99}};

function renderCustomPhotoPage(){
  const c=document.getElementById('customPhotoPageContent'); if(!c) return;
  const sizeCards=Object.entries(customPhotoSizes).map(([key,val])=>`<button class="custom-option-card ${customPhotoState.size===key?'active':''}" onclick="selectCustomPhotoSize('${key}')"><strong>${safeText(val.label)}</strong><span>${I18n.currency(toMoney(val.price))}</span></button>`).join('');
  c.innerHTML=I18n.html`<div class="custom-hero text-center fade-up"><div class="section-tag">Produit personnalisé</div><h2 class="section-heading">Peinture de ta <span class="accent">propre photo</span></h2><p class="section-sub">Téléversez votre photo, choisissez le format de toile et voyez un aperçu avant d’ajouter au panier.</p></div>
    <div class="custom-layout fade-up">
      <section class="custom-builder-card">
        <div class="custom-block">
          <label class="custom-label">1. Téléverser une photo</label>
          <input type="file" id="customPhotoInput" accept="image/*" onchange="handleCustomPhotoUpload(event)">
          <p class="custom-helper">Formats acceptés: JPG, PNG, WEBP. Une photo claire donne le meilleur résultat.</p>
        </div>
        <div class="custom-block">
          <label class="custom-label">2. Choisir le format</label>
          <div class="custom-option-grid">${sizeCards}</div>
        </div>
        <div class="custom-block">
          <label class="custom-label">3. Notes</label>
          <textarea id="customPhotoNotes" placeholder="Ex: mettre le fond plus clair, garder le cadrage portrait..." oninput="customPhotoState.notes=this.value">${safeText(customPhotoState.notes||'')}</textarea>
        </div>
        <div class="custom-price-box"><span>Prix</span><strong>${I18n.currency(toMoney(getCustomPhotoPrice()))}</strong></div>
        <div class="custom-actions-row"><button class="btn btn-orange" onclick="addCustomPhotoToCart()">Ajouter au panier →</button><button class="btn btn-ghost" onclick="buyCustomPhotoNow()">Acheter maintenant</button></div>
      </section>
      <aside class="custom-preview-card">
        <div class="custom-preview-head"><h3>Aperçu</h3><span>${safeText(customPhotoSizes[customPhotoState.size].label)}</span></div>
        <div class="canvas-mockup ${customPhotoState.image?'has-image':''}">${customPhotoState.image?I18n.html`<img src="${safeAttr(customPhotoState.image)}" alt="Aperçu">`:I18n.html('<div class="canvas-placeholder"><strong>Ajoutez une photo</strong><span>Le rendu s’affichera ici.</span></div>')}</div>
        <div class="custom-summary-box"><div><span>Produit</span><strong>Tableau personnalisé</strong></div><div><span>Format</span><strong>${safeText(customPhotoSizes[customPhotoState.size].label)}</strong></div><div><span>Prix</span><strong>${I18n.currency(toMoney(getCustomPhotoPrice()))}</strong></div></div>
      </aside>
    </div>`;
  initScrollEffects();
}
function selectCustomPhotoSize(size){customPhotoState.size=size;renderCustomPhotoPage()}
function getCustomPhotoPrice(){return customPhotoSizes[customPhotoState.size]?.price||0}
function handleCustomPhotoUpload(event){
  const file=event.target.files?.[0]; if(!file) return;
  const reader=new FileReader();
  reader.onload=()=>{customPhotoState.image=String(reader.result||''); renderCustomPhotoPage();};
  reader.readAsDataURL(file);
}
function buildCanvasPreviewSvg(photoData,sizeLabel){
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200" viewBox="0 0 900 1200"><rect width="100%" height="100%" fill="#f8f4ee"/><rect x="120" y="80" width="660" height="930" rx="28" fill="#845a34" opacity="0.18"/><rect x="150" y="110" width="600" height="870" rx="22" fill="#ffffff" stroke="#d9c7b3" stroke-width="28"/><image href="${photoData}" x="180" y="140" width="540" height="810" preserveAspectRatio="xMidYMid slice"/><rect x="150" y="110" width="600" height="870" rx="22" fill="none" stroke="#ffffff" stroke-width="8"/><text x="450" y="1070" font-family="Outfit, Arial" font-size="42" text-anchor="middle" fill="#5C4F3D">${sizeLabel}</text></svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}
function addCustomPhotoToCart(goCheckout=false){
  if(!customPhotoState.image) return showToast(I18n.t('Ajoutez une photo avant de continuer'),'error');
  const sizeInfo=customPhotoSizes[customPhotoState.size];
  const id=`custom-photo-${Date.now()}`;
  const preview=buildCanvasPreviewSvg(customPhotoState.image,sizeInfo.label);
  cart.push({id,name:I18n.msg`Tableau personnalisé (${sizeInfo.label})`,price:sizeInfo.price,image:preview,qty:1,type:'custom-photo',customData:{kind:'photo-canvas',size:customPhotoState.size,sizeLabel:sizeInfo.label,notes:customPhotoState.notes||'',sourceImage:customPhotoState.image}});
  saveCart(); updateCartUI(); showToast(I18n.t('Tableau personnalisé ajouté au panier'),'success');
  if(goCheckout) setTimeout(()=>goToCheckout(),200);
}
function buyCustomPhotoNow(){addCustomPhotoToCart(true)}

function renderCustomBagPage(){
  const c=document.getElementById('customBagPageContent'); if(!c) return;
  const selected=getSelectedBagItem();
  c.innerHTML=I18n.html`<div class="custom-hero text-center fade-up"><div class="section-tag">Produit personnalisé</div><h2 class="section-heading">Créez votre <span class="accent">sac personnalisé</span></h2><p class="section-sub">Ajoutez vos images sur le gabarit du sac, placez-les, redimensionnez-les et voyez le prix final avant de commander.</p></div>
    <div class="custom-layout fade-up custom-layout-bag">
      <section class="custom-builder-card">
        <div class="custom-block">
          <label class="custom-label">1. Ajouter des images</label>
          <input type="file" id="customBagInput" accept="image/*" multiple onchange="handleCustomBagUpload(event)">
          <p class="custom-helper">Prix de base: ${I18n.currency(toMoney(customBagState.basePrice))}. Chaque image ajoutée après la première: +${I18n.currency(toMoney(customBagState.extraImagePrice))}.</p>
        </div>
        <div class="custom-block">
          <label class="custom-label">2. Contrôles</label>
          <div class="custom-controls-panel">
            <div class="custom-control-row"><span>Image sélectionnée</span><strong>${selected?safeText(selected.name||'Image'): I18n.t('Aucune')}</strong></div>
            <div class="custom-control-row"><label>Taille</label><input type="range" min="40" max="220" value="${selected?selected.size:90}" ${selected?'':'disabled'} oninput="updateBagSelectedSize(this.value)"></div>
            <div class="custom-control-row"><label>Déplacer</label><small>Glissez directement l’image sur le sac.</small></div>
            <div class="custom-control-row"><button class="btn btn-ghost btn-sm" onclick="removeSelectedBagItem()" ${selected?'':'disabled'}>Supprimer l’image</button></div>
          </div>
        </div>
        <div class="custom-block">
          <label class="custom-label">3. Notes</label>
          <textarea id="customBagNotes" placeholder="Ex: centrer le logo, ajouter les deux photos en bas..." oninput="customBagState.notes=this.value">${safeText(customBagState.notes||'')}</textarea>
        </div>
        <div class="custom-price-box"><span>Prix du sac</span><strong>${I18n.currency(toMoney(getCustomBagPrice()))}</strong></div>
        <div class="custom-actions-row"><button class="btn btn-orange" onclick="addCustomBagToCart()">Ajouter au panier →</button><button class="btn btn-ghost" onclick="buyCustomBagNow()">Acheter maintenant</button></div>
      </section>
      <aside class="custom-preview-card bag-preview-card">
        <div class="custom-preview-head"><h3>Rendu du sac</h3><span>${customBagState.items.length} image${customBagState.items.length>1?'s':''}</span></div>
        <div class="bag-stage" id="bagStage">
          <div class="bag-handle left"></div><div class="bag-handle right"></div>
          <div class="bag-body">
            <div class="bag-print-area" id="bagPrintArea">${renderBagLayersHTML()}</div>
          </div>
        </div>
        <div class="custom-summary-box"><div><span>Produit</span><strong>Sac personnalisé</strong></div><div><span>Images</span><strong>${customBagState.items.length}</strong></div><div><span>Prix</span><strong>${I18n.currency(toMoney(getCustomBagPrice()))}</strong></div></div>
      </aside>
    </div>`;
  initScrollEffects();
}
function renderBagLayersHTML(){
  return customBagState.items.map(item=>`<div class="bag-layer ${customBagState.selectedId===item.id?'selected':''}" data-bag-id="${safeAttr(item.id)}" onmousedown="startBagDrag(event,'${safeAttr(item.id)}')" onclick="selectBagItem('${safeAttr(item.id)}')" style="left:${item.x}%;top:${item.y}%;width:${item.size}px;height:${item.size}px;"><img src="${safeAttr(item.src)}" alt="${safeAttr(item.name||I18n.t('Image personnalisée'))}"></div>`).join('') || I18n.html('<div class="bag-placeholder"><strong>Ajoutez vos images</strong><span>Vous pourrez les déplacer et les agrandir sur le sac.</span></div>');
}
function getSelectedBagItem(){return customBagState.items.find(i=>i.id===customBagState.selectedId)||null}
function getCustomBagPrice(){const extras=Math.max(0,customBagState.items.length-1); return customBagState.basePrice + extras*customBagState.extraImagePrice}
function handleCustomBagUpload(event){
  const files=Array.from(event.target.files||[]); if(!files.length) return;
  files.forEach(file=>{const reader=new FileReader(); reader.onload=()=>{customBagState.items.push({id:`bag-${Date.now()}-${Math.floor(Math.random()*9999)}`,name:file.name,src:String(reader.result||''),x:30 + (customBagState.items.length*8)%28,y:20 + (customBagState.items.length*7)%40,size:90}); customBagState.selectedId=customBagState.items[customBagState.items.length-1].id; renderCustomBagPage();}; reader.readAsDataURL(file);});
  event.target.value='';
}
function selectBagItem(id){customBagState.selectedId=id; renderCustomBagPage()}
function updateBagSelectedSize(value){const item=getSelectedBagItem(); if(!item) return; item.size=Math.max(40,Math.min(220,parseInt(value)||90)); renderCustomBagPage()}
function removeSelectedBagItem(){ if(!customBagState.selectedId) return; customBagState.items=customBagState.items.filter(i=>i.id!==customBagState.selectedId); customBagState.selectedId=customBagState.items[0]?.id||null; renderCustomBagPage(); }
let bagDragState=null;
function startBagDrag(event,id){
  event.preventDefault(); event.stopPropagation();
  const item=customBagState.items.find(i=>i.id===id); const area=document.getElementById('bagPrintArea');
  if(!item||!area) return; customBagState.selectedId=id;
  const rect=area.getBoundingClientRect();
  bagDragState={id,startX:event.clientX,startY:event.clientY,originX:item.x,originY:item.y,rect};
  document.addEventListener('mousemove',onBagDragMove); document.addEventListener('mouseup',stopBagDrag);
}
function onBagDragMove(event){
  if(!bagDragState) return; const item=customBagState.items.find(i=>i.id===bagDragState.id); if(!item) return;
  const dx=((event.clientX-bagDragState.startX)/bagDragState.rect.width)*100;
  const dy=((event.clientY-bagDragState.startY)/bagDragState.rect.height)*100;
  item.x=Math.max(0,Math.min(100-(item.size/bagDragState.rect.width*100), bagDragState.originX+dx));
  item.y=Math.max(0,Math.min(100-(item.size/bagDragState.rect.height*100), bagDragState.originY+dy));
  const el=document.querySelector(`[data-bag-id="${CSS.escape(item.id)}"]`);
  if(el){el.style.left=item.x+'%'; el.style.top=item.y+'%';}
}
function stopBagDrag(){document.removeEventListener('mousemove',onBagDragMove); document.removeEventListener('mouseup',stopBagDrag); bagDragState=null; if((window.location.hash||'')==='#/custom-bag') renderCustomBagPage();}
function buildBagPreviewSvg(){
  const images=customBagState.items.map(item=>`<image href="${item.src}" x="${120 + item.x*4.1}" y="${260 + item.y*3.2}" width="${item.size*2.8}" height="${item.size*2.8}" preserveAspectRatio="xMidYMid meet"/>`).join('');
  const svg=I18n.html`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1100" viewBox="0 0 900 1100"><rect width="100%" height="100%" fill="#f8f4ee"/><path d="M250 220c0-90 60-150 200-150s200 60 200 150" fill="none" stroke="#d8b38a" stroke-width="28" stroke-linecap="round"/><path d="M310 220c0-55 38-98 140-98s140 43 140 98" fill="none" stroke="#efdfc9" stroke-width="18" stroke-linecap="round"/><rect x="160" y="220" width="580" height="680" rx="44" fill="#efe3d0" stroke="#d8b38a" stroke-width="8"/><rect x="240" y="320" width="420" height="420" rx="22" fill="#fffdfb" stroke="#eadfce" stroke-dasharray="10 10"/>${images}<text x="450" y="1010" font-family="Outfit, Arial" font-size="40" text-anchor="middle" fill="#5C4F3D">Sac personnalisé Arty</text></svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}
function addCustomBagToCart(goCheckout=false){
  if(!customBagState.items.length) return showToast(I18n.t('Ajoutez au moins une image sur le sac'),'error');
  const id=`custom-bag-${Date.now()}`;
  const preview=buildBagPreviewSvg();
  cart.push({id,name:I18n.t('Sac personnalisé'),price:getCustomBagPrice(),image:preview,qty:1,type:'custom-bag',customData:{kind:'bag-design',notes:customBagState.notes||'',imageCount:customBagState.items.length,placements:customBagState.items.map(({name,src,x,y,size})=>({name,src,x,y,size}))}});
  saveCart(); updateCartUI(); showToast(I18n.t('Sac personnalisé ajouté au panier'),'success');
  if(goCheckout) setTimeout(()=>goToCheckout(),200);
}
function buyCustomBagNow(){addCustomBagToCart(true)}

// Override admin orders to show custom summaries
function renderAdminOrders(){
  const panel=document.getElementById('adminOrdersPanel');if(!panel)return;
  const rows=(adminOrders||[]).map(o=>{
    const cust=o.customer||{};
    const itemText=(o.items||[]).map(i=>{
      const custom=i.customData?.kind==='photo-canvas' ? `<div class="admin-muted">Format: ${safeText(i.customData.sizeLabel||'')}</div>` : i.customData?.kind==='bag-design' ? `<div class="admin-muted">Images: ${safeText(i.customData.imageCount||0)}</div>` : '';
      return `${safeText(i.name)} ×${i.qty}${custom}${i.discountAmount?` <span class="admin-muted">(-${I18n.currency(toMoney(i.discountAmount))})</span>`:''}`
    }).join('<br>');
    return I18n.html`<tr><td><strong>${safeText(o.id)}</strong><br><span class="admin-muted">${new Date(o.createdAt).toLocaleDateString(I18n.locale())}</span></td><td>${safeText(cust.name||'')}<br><span class="admin-muted">${safeText(cust.email||o.guestEmail||'')}</span></td><td>${itemText}</td><td><strong>${I18n.currency(toMoney(o.total))}</strong><br>${o.discountTotal?I18n.html`<span class="admin-muted">Rabais: ${I18n.currency(toMoney(o.discountTotal))}</span>`:''}${o.refundedTotal?I18n.html`<span class="admin-muted">Remb.: ${I18n.currency(toMoney(o.refundedTotal))}</span>`:''}</td><td><span class="admin-status ${o.paymentStatus==='paid'?'ok':o.paymentStatus==='cancelled'?'out':'pending'}">${safeText(I18n.status(o.paymentStatus||'pending'))}</span></td><td><select class="admin-status-select" onchange="updateOrderStatus('${safeAttr(o.id)}',this.value)"><option value="en attente de paiement" ${o.status==='en attente de paiement'?'selected':''}>En attente paiement</option><option value="payée" ${o.status==='payée'?'selected':''}>Payée</option><option value="préparation" ${o.status==='préparation'?'selected':''}>Préparation</option><option value="expédiée" ${o.status==='expédiée'?'selected':''}>Expédiée</option><option value="annulée" ${o.status==='annulée'?'selected':''}>Annulée</option><option value="remboursée" ${o.status==='remboursée'?'selected':''}>Remboursée</option></select><div class="admin-actions" style="margin-top:8px"><button class="admin-btn admin-btn-edit" onclick="createRefund('${safeAttr(o.id)}')">Rembourser</button></div></td></tr>`
  }).join('');
  panel.innerHTML=I18n.html`<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Commande</th><th>Client</th><th>Articles</th><th>Total</th><th>Paiement</th><th>Gestion</th></tr></thead><tbody>${rows||I18n.html('<tr><td colspan="6" class="admin-muted">Aucune commande.</td></tr>')}</tbody></table></div>`;
}

/* ===== CUSTOM PRODUCTS PRO V2 — traced line art + real canvas editor ===== */
const traceProOptions = {
  photoThreshold: 48,
  photoDetail: 1.08,
  bagThreshold: 44,
  bagDetail: 1.05
};
let customPhotoTraceData = '';
let customPhotoSourceData = '';
let bagCanvasEditor = { canvas:null, ctx:null, dragging:false, resizing:false, selectedId:null, startX:0, startY:0, startItem:null, dpr:1 };

function renderCustomPhotoPage(){
  const c=document.getElementById('customPhotoPageContent'); if(!c) return;
  const currentSize = customPhotoSizes[customPhotoState.size] || customPhotoSizes.moyen;
  const sizeCards=Object.entries(customPhotoSizes).map(([key,val])=>`<button type="button" class="custom-option-card ${customPhotoState.size===key?'active':''}" onclick="selectCustomPhotoSizePro('${key}')"><strong>${safeText(val.label)}</strong><span>${I18n.currency(toMoney(val.price))}</span></button>`).join('');
  c.innerHTML=I18n.html`<div class="custom-hero text-center fade-up"><div class="section-tag">Produit personnalisé</div><h2 class="section-heading">Peinture de ta <span class="accent">propre photo</span></h2><p class="section-sub">La photo est transformée en tracé noir et blanc, sans couleur, pour que le client puisse peindre par-dessus.</p></div>
    <div class="custom-layout fade-up">
      <section class="custom-builder-card pro-custom-panel">
        <div class="custom-step-banner"><strong>1</strong><div><h3>Ajouter la photo</h3><p>Le rendu final sera seulement en lignes noires sur fond blanc.</p></div></div>
        <div class="custom-block">
          <label class="custom-file-drop" for="customPhotoInputPro">
            <span>📷</span><strong>Choisir une photo</strong><small>JPG, PNG ou WEBP</small>
          </label>
          <input class="visually-hidden-file" type="file" id="customPhotoInputPro" accept="image/*" onchange="handleCustomPhotoUploadPro(event)">
        </div>
        <div class="custom-block">
          <label class="custom-label">2. Format de toile</label>
          <div class="custom-option-grid">${sizeCards}</div>
        </div>
        <div class="custom-block">
          <label class="custom-label">3. Qualité du tracé</label>
          <div class="trace-slider-grid">
            <label>Contraste <input type="range" min="20" max="90" value="${traceProOptions.photoThreshold}" oninput="updatePhotoTraceSetting('photoThreshold',this.value)"></label>
            <label>Détail <input type="range" min="70" max="145" value="${Math.round(traceProOptions.photoDetail*100)}" oninput="updatePhotoTraceSetting('photoDetail',this.value/100)"></label>
          </div>
          <p class="custom-helper">Plus le contraste est haut, moins il y a de lignes. Plus le détail est haut, plus le dessin est précis.</p>
        </div>
        <div class="custom-block">
          <label class="custom-label">Notes de production</label>
          <textarea id="customPhotoNotes" placeholder="Ex: garder le visage plus clair, enlever le fond, format portrait..." oninput="customPhotoState.notes=this.value">${safeText(customPhotoState.notes||'')}</textarea>
        </div>
        <div class="custom-price-box"><span>Prix final</span><strong id="customPhotoPrice">${I18n.currency(toMoney(currentSize.price))}</strong></div>
        <div class="custom-actions-row"><button class="btn btn-orange" onclick="addCustomPhotoToCartPro()">Ajouter au panier →</button><button class="btn btn-ghost" onclick="buyCustomPhotoNowPro()">Acheter maintenant</button></div>
      </section>
      <aside class="custom-preview-card custom-preview-pro">
        <div class="custom-preview-head"><h3>Rendu tracé</h3><span id="customPhotoSizeLabel">${safeText(currentSize.label)}</span></div>
        <div class="trace-preview-frame">
          <canvas id="customPhotoTraceCanvas" width="700" height="900" aria-label="Aperçu du tracé"></canvas>
          <div class="trace-empty ${customPhotoTraceData?'hidden':''}" id="customPhotoEmpty"><strong>Ajoutez une photo</strong><span>Le tracé noir et blanc s’affichera ici.</span></div>
        </div>
        <div class="custom-summary-box"><div><span>Produit</span><strong>Tableau photo à peinturer</strong></div><div><span>Rendu</span><strong>Tracé noir et blanc</strong></div><div><span>Prix</span><strong>${I18n.currency(toMoney(currentSize.price))}</strong></div></div>
      </aside>
    </div>`;
  initCustomPhotoCanvas();
  initScrollEffects();
}
function selectCustomPhotoSizePro(size){customPhotoState.size=size; const el=document.getElementById('customPhotoSizeLabel'); if(el)el.textContent=(customPhotoSizes[size]||customPhotoSizes.moyen).label; document.querySelectorAll('#customPhotoPageContent .custom-option-card').forEach(b=>b.classList.remove('active')); event?.currentTarget?.classList.add('active'); const p=document.getElementById('customPhotoPrice'); if(p)p.textContent='$'+toMoney(getCustomPhotoPrice());}
function updatePhotoTraceSetting(key,val){traceProOptions[key]=Number(val); if(customPhotoSourceData) makePhotoTracePreview(customPhotoSourceData);}
function handleCustomPhotoUploadPro(event){
  const file=event.target.files?.[0]; if(!file)return;
  const reader=new FileReader();
  reader.onload=()=>{customPhotoSourceData=String(reader.result||''); customPhotoState.image=customPhotoSourceData; makePhotoTracePreview(customPhotoSourceData);};
  reader.readAsDataURL(file);
}
function initCustomPhotoCanvas(){
  const canvas=document.getElementById('customPhotoTraceCanvas'); if(!canvas)return;
  const ctx=canvas.getContext('2d');
  ctx.clearRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle='#fffdf9'; ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.strokeStyle='#eadfce'; ctx.lineWidth=18; ctx.strokeRect(26,26,canvas.width-52,canvas.height-52);
  if(customPhotoTraceData){
    const img=new Image();
    img.onload=()=>ctx.drawImage(img,0,0,canvas.width,canvas.height);
    img.src=customPhotoTraceData;
    document.getElementById('customPhotoEmpty')?.classList.add('hidden');
  }
}
function makePhotoTracePreview(dataUrl){
  traceImageToLineArt(dataUrl,700,900,{threshold:traceProOptions.photoThreshold,detail:traceProOptions.photoDetail,transparent:false}).then(url=>{
    customPhotoTraceData=url;
    initCustomPhotoCanvas();
  }).catch(()=>showToast(I18n.t('Impossible de lire cette image'),'error'));
}
function addCustomPhotoToCartPro(goCheckout=false){
  if(!customPhotoTraceData)return showToast(I18n.t('Ajoutez une photo avant de continuer'),'error');
  const sizeInfo=customPhotoSizes[customPhotoState.size]||customPhotoSizes.moyen;
  const id=`custom-photo-${Date.now()}`;
  cart.push({id,name:I18n.msg`Tableau personnalisé à peindre (${sizeInfo.label})`,price:sizeInfo.price,image:customPhotoTraceData,qty:1,type:'custom-photo',customData:{kind:'photo-canvas-trace',size:customPhotoState.size,sizeLabel:sizeInfo.label,notes:customPhotoState.notes||'',traceImage:customPhotoTraceData,sourceImage:customPhotoSourceData||customPhotoState.image||''}});
  saveCart(); updateCartUI(); showToast(I18n.t('Tableau personnalisé ajouté au panier'),'success');
  if(goCheckout)setTimeout(()=>goToCheckout(),200);
}
function buyCustomPhotoNowPro(){addCustomPhotoToCartPro(true)}

function renderCustomBagPage(){
  const c=document.getElementById('customBagPageContent'); if(!c) return;
  c.innerHTML=I18n.html`<div class="custom-hero text-center fade-up"><div class="section-tag">Produit personnalisé</div><h2 class="section-heading">Designer un <span class="accent">sac à peinturer</span></h2><p class="section-sub">Les images sont converties en tracés seulement. Le client reçoit un sac avec lignes à peindre, pas une impression couleur.</p></div>
    <div class="custom-layout fade-up custom-layout-bag">
      <section class="custom-builder-card pro-custom-panel">
        <div class="custom-step-banner"><strong>1</strong><div><h3>Ajouter les images</h3><p>Chaque image devient un tracé noir et blanc.</p></div></div>
        <div class="custom-block">
          <label class="custom-file-drop" for="customBagInputPro"><span>👜</span><strong>Ajouter des images au sac</strong><small>Vous pouvez en ajouter plusieurs.</small></label>
          <input class="visually-hidden-file" type="file" id="customBagInputPro" accept="image/*" multiple onchange="handleCustomBagUploadPro(event)">
        </div>
        <div class="custom-block">
          <label class="custom-label">Modifier l’image sélectionnée</label>
          <div class="custom-controls-panel">
            <div class="custom-control-row"><span>Image</span><strong id="bagSelectedLabel">Aucune</strong></div>
            <div class="custom-control-row"><label>Taille</label><input id="bagSizeSlider" type="range" min="45" max="240" value="120" oninput="updateBagSelectedSizePro(this.value)" disabled></div>
            <div class="custom-control-row"><label>Rotation</label><input id="bagRotateSlider" type="range" min="-30" max="30" value="0" oninput="updateBagSelectedRotationPro(this.value)" disabled></div>
            <div class="custom-control-row custom-btn-row"><button class="btn btn-ghost btn-sm" onclick="removeSelectedBagItemPro()">Supprimer</button><button class="btn btn-ghost btn-sm" onclick="sendBagSelectedForward()">Mettre devant</button></div>
          </div>
          <p class="custom-helper">Cliquez sur une image, puis glissez-la directement sur le sac. Les poignées ne causent plus de reload.</p>
        </div>
        <div class="custom-block">
          <label class="custom-label">Qualité du tracé</label>
          <div class="trace-slider-grid"><label>Contraste <input type="range" min="20" max="90" value="${traceProOptions.bagThreshold}" oninput="updateBagTraceSetting('bagThreshold',this.value)"></label><label>Détail <input type="range" min="70" max="145" value="${Math.round(traceProOptions.bagDetail*100)}" oninput="updateBagTraceSetting('bagDetail',this.value/100)"></label></div>
        </div>
        <div class="custom-block">
          <label class="custom-label">Notes de production</label>
          <textarea id="customBagNotes" placeholder="Ex: logo au centre, deux photos plus petites en bas..." oninput="customBagState.notes=this.value">${safeText(customBagState.notes||'')}</textarea>
        </div>
        <div class="custom-price-box"><span>Prix final</span><strong id="customBagPrice">${I18n.currency(toMoney(getCustomBagPrice()))}</strong></div>
        <div class="custom-actions-row"><button class="btn btn-orange" onclick="addCustomBagToCartPro()">Ajouter au panier →</button><button class="btn btn-ghost" onclick="buyCustomBagNowPro()">Acheter maintenant</button></div>
      </section>
      <aside class="custom-preview-card bag-preview-card custom-preview-pro">
        <div class="custom-preview-head"><h3>Rendu sac</h3><span>Tracé à peinturer</span></div>
        <div class="bag-editor-shell">
          <canvas id="bagEditorCanvas" width="720" height="900" aria-label="Éditeur de sac personnalisé"></canvas>
        </div>
        <div class="custom-summary-box"><div><span>Produit</span><strong>Sac personnalisé à peindre</strong></div><div><span>Images</span><strong id="bagImageCount">${customBagState.items.length}</strong></div><div><span>Prix</span><strong id="bagSummaryPrice">${I18n.currency(toMoney(getCustomBagPrice()))}</strong></div></div>
      </aside>
    </div>`;
  initBagCanvasEditor();
  initScrollEffects();
}

function initBagCanvasEditor(){
  const canvas=document.getElementById('bagEditorCanvas'); if(!canvas)return;
  bagCanvasEditor.canvas=canvas; bagCanvasEditor.ctx=canvas.getContext('2d'); bagCanvasEditor.selectedId=customBagState.selectedId||customBagState.items[0]?.id||null;
  customBagState.selectedId=bagCanvasEditor.selectedId;
  canvas.onpointerdown=bagPointerDown;
  canvas.onpointermove=bagPointerMove;
  canvas.onpointerup=bagPointerUp;
  canvas.onpointerleave=bagPointerUp;
  drawBagEditor();
  syncBagControls();
}
function getCanvasPoint(e){
  const rect=bagCanvasEditor.canvas.getBoundingClientRect();
  return {x:(e.clientX-rect.left)*(bagCanvasEditor.canvas.width/rect.width),y:(e.clientY-rect.top)*(bagCanvasEditor.canvas.height/rect.height)};
}
function drawRoundedRect(ctx,x,y,w,h,r){
  ctx.beginPath();
  ctx.moveTo(x+r,y);ctx.arcTo(x+w,y,x+w,y+h,r);ctx.arcTo(x+w,y+h,x,y+h,r);ctx.arcTo(x,y+h,x,y,r);ctx.arcTo(x,y,x+w,y,r);ctx.closePath();
}
function drawBagEditor(){
  const canvas=bagCanvasEditor.canvas,ctx=bagCanvasEditor.ctx; if(!canvas||!ctx)return;
  ctx.clearRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle='#f8f4ee';ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.lineCap='round';
  ctx.strokeStyle='#d8b38a';ctx.lineWidth=24;ctx.beginPath();ctx.arc(360,220,125,Math.PI,0);ctx.stroke();
  ctx.strokeStyle='#efdfc9';ctx.lineWidth=14;ctx.beginPath();ctx.arc(360,220,82,Math.PI,0);ctx.stroke();
  ctx.fillStyle='#efe3d0';ctx.strokeStyle='#d8b38a';ctx.lineWidth=6;drawRoundedRect(ctx,150,210,420,590,34);ctx.fill();ctx.stroke();
  ctx.fillStyle='#fffdfb';ctx.strokeStyle='#e5d6c4';ctx.setLineDash([10,10]);drawRoundedRect(ctx,225,310,270,330,18);ctx.fill();ctx.stroke();ctx.setLineDash([]);
  ctx.font='700 18px Outfit, Arial';ctx.fillStyle='#b5a997';ctx.textAlign='center';ctx.fillText(I18n.t('ZONE À PEINDRE'),360,295);
  for(const item of customBagState.items){
    const img=item._img;
    ctx.save();
    ctx.translate(item.x,item.y);
    ctx.rotate((Number(item.rotation)||0)*Math.PI/180);
    if(img&&img.complete)ctx.drawImage(img,-item.w/2,-item.h/2,item.w,item.h);
    if(item.id===customBagState.selectedId){
      ctx.strokeStyle='#1B9AAA';ctx.lineWidth=3;ctx.setLineDash([7,5]);ctx.strokeRect(-item.w/2,-item.h/2,item.w,item.h);ctx.setLineDash([]);
      ctx.fillStyle='#1B9AAA';ctx.beginPath();ctx.arc(item.w/2,item.h/2,8,0,Math.PI*2);ctx.fill();
    }
    ctx.restore();
  }
}
function hitBagItem(pt){
  for(let i=customBagState.items.length-1;i>=0;i--){
    const item=customBagState.items[i];
    const dx=pt.x-item.x,dy=pt.y-item.y;
    if(Math.abs(dx)<=item.w/2+12 && Math.abs(dy)<=item.h/2+12)return item;
  }
  return null;
}
function bagPointerDown(e){
  if(!bagCanvasEditor.canvas)return;
  bagCanvasEditor.canvas.setPointerCapture?.(e.pointerId);
  const pt=getCanvasPoint(e),item=hitBagItem(pt);
  if(!item){customBagState.selectedId=null;syncBagControls();drawBagEditor();return}
  customBagState.selectedId=item.id;
  const cornerDist=Math.hypot(pt.x-(item.x+item.w/2),pt.y-(item.y+item.h/2));
  bagCanvasEditor.resizing=cornerDist<28;
  bagCanvasEditor.dragging=!bagCanvasEditor.resizing;
  bagCanvasEditor.startX=pt.x;bagCanvasEditor.startY=pt.y;bagCanvasEditor.startItem={...item};
  syncBagControls();drawBagEditor();
}
function bagPointerMove(e){
  if(!bagCanvasEditor.dragging&&!bagCanvasEditor.resizing)return;
  e.preventDefault();
  const item=customBagState.items.find(i=>i.id===customBagState.selectedId); if(!item)return;
  const pt=getCanvasPoint(e),dx=pt.x-bagCanvasEditor.startX,dy=pt.y-bagCanvasEditor.startY;
  if(bagCanvasEditor.resizing){
    const s=Math.max(50,Math.min(260,bagCanvasEditor.startItem.w+Math.max(dx,dy)));
    item.w=s; item.h=s;
  }else{
    item.x=Math.max(210,Math.min(510,bagCanvasEditor.startItem.x+dx));
    item.y=Math.max(300,Math.min(650,bagCanvasEditor.startItem.y+dy));
  }
  drawBagEditor();syncBagControls(false);
}
function bagPointerUp(){bagCanvasEditor.dragging=false;bagCanvasEditor.resizing=false}
function syncBagControls(updateSlider=true){
  const item=customBagState.items.find(i=>i.id===customBagState.selectedId);
  const label=document.getElementById('bagSelectedLabel'),slider=document.getElementById('bagSizeSlider'),rot=document.getElementById('bagRotateSlider');
  if(label)label.textContent=item?(item.name||'Image'):I18n.t('Aucune');
  if(slider){slider.disabled=!item;if(item&&updateSlider)slider.value=Math.round(item.w);}
  if(rot){rot.disabled=!item;if(item&&updateSlider)rot.value=Math.round(item.rotation||0);}
  const cnt=document.getElementById('bagImageCount'); if(cnt)cnt.textContent=customBagState.items.length;
  const price='$'+toMoney(getCustomBagPrice());
  const priceEl=document.getElementById('customBagPrice');if(priceEl)priceEl.textContent=price;
  const sumEl=document.getElementById('bagSummaryPrice');if(sumEl)sumEl.textContent=price;
}
function updateBagSelectedSizePro(value){const item=customBagState.items.find(i=>i.id===customBagState.selectedId); if(!item)return; const s=Math.max(50,Math.min(260,parseInt(value)||120)); item.w=s;item.h=s;drawBagEditor();syncBagControls(false)}
function updateBagSelectedRotationPro(value){const item=customBagState.items.find(i=>i.id===customBagState.selectedId); if(!item)return; item.rotation=parseInt(value)||0;drawBagEditor();syncBagControls(false)}
function removeSelectedBagItemPro(){if(!customBagState.selectedId)return; customBagState.items=customBagState.items.filter(i=>i.id!==customBagState.selectedId);customBagState.selectedId=customBagState.items[0]?.id||null;drawBagEditor();syncBagControls();}
function sendBagSelectedForward(){const idx=customBagState.items.findIndex(i=>i.id===customBagState.selectedId);if(idx<0)return;const [item]=customBagState.items.splice(idx,1);customBagState.items.push(item);drawBagEditor();}
function updateBagTraceSetting(key,val){traceProOptions[key]=Number(val); showToast(I18n.t('Le nouveau réglage sera appliqué aux prochaines images'),'success')}
function handleCustomBagUploadPro(event){
  const files=Array.from(event.target.files||[]); if(!files.length)return;
  files.forEach((file,index)=>{
    const reader=new FileReader();
    reader.onload=async()=>{
      try{
        const traced=await traceImageToLineArt(String(reader.result||''),420,420,{threshold:traceProOptions.bagThreshold,detail:traceProOptions.bagDetail,transparent:true});
        const img=new Image();
        img.onload=()=>{drawBagEditor();};
        img.src=traced;
        const item={id:`bag-${Date.now()}-${Math.floor(Math.random()*99999)}`,name:file.name,src:traced,source:String(reader.result||''),x:320+(customBagState.items.length%3)*35,y:390+(customBagState.items.length%2)*55,w:125,h:125,rotation:0,_img:img};
        customBagState.items.push(item);customBagState.selectedId=item.id;
        drawBagEditor();syncBagControls();
      }catch{showToast(I18n.t('Impossible de convertir une image'),'error')}
    };
    reader.readAsDataURL(file);
  });
  event.target.value='';
}
function ensureBagImagesLoaded(){
  customBagState.items.forEach(item=>{
    if(!item._img&&item.src){const img=new Image();img.onload=drawBagEditor;img.src=item.src;item._img=img;}
  });
}
function getCustomBagPrice(){const extras=Math.max(0,(customBagState.items||[]).length-1); return Number(customBagState.basePrice||34.99)+extras*Number(customBagState.extraImagePrice||6)}
function addCustomBagToCartPro(goCheckout=false){
  if(!customBagState.items.length)return showToast(I18n.t('Ajoutez au moins une image sur le sac'),'error');
  ensureBagImagesLoaded();
  drawBagEditor();
  const preview=bagCanvasEditor.canvas?.toDataURL('image/png')||'';
  cart.push({id:`custom-bag-${Date.now()}`,name:I18n.t('Sac personnalisé à peindre'),price:getCustomBagPrice(),image:preview,qty:1,type:'custom-bag',customData:{kind:'bag-trace-design',notes:customBagState.notes||'',imageCount:customBagState.items.length,preview,placements:customBagState.items.map(({id,name,src,source,x,y,w,h,rotation})=>({id,name,traceImage:src,sourceImage:source,x,y,w,h,rotation}))}});
  saveCart();updateCartUI();showToast(I18n.t('Sac personnalisé ajouté au panier'),'success');
  if(goCheckout)setTimeout(()=>goToCheckout(),200);
}
function buyCustomBagNowPro(){addCustomBagToCartPro(true)}

function traceImageToLineArt(dataUrl,targetW,targetH,opts={}){
  return new Promise((resolve,reject)=>{
    const img=new Image();
    img.onload=()=>{
      const src=document.createElement('canvas');src.width=targetW;src.height=targetH;
      const sctx=src.getContext('2d',{willReadFrequently:true});
      sctx.fillStyle='#fff';sctx.fillRect(0,0,targetW,targetH);
      const scale=Math.max(targetW/img.width,targetH/img.height);
      const w=img.width*scale,h=img.height*scale,x=(targetW-w)/2,y=(targetH-h)/2;
      sctx.drawImage(img,x,y,w,h);
      const data=sctx.getImageData(0,0,targetW,targetH);
      const pix=data.data,len=targetW*targetH;
      const gray=new Uint8ClampedArray(len);
      for(let i=0,j=0;i<pix.length;i+=4,j++)gray[j]=(pix[i]*.299+pix[i+1]*.587+pix[i+2]*.114)|0;
      const out=sctx.createImageData(targetW,targetH);
      const od=out.data, threshold=Number(opts.threshold)||48, detail=Number(opts.detail)||1, thresholdSquared=threshold*threshold, detailSquared=detail*detail;
      for(let yy=1;yy<targetH-1;yy++){
        for(let xx=1;xx<targetW-1;xx++){
          const idx=yy*targetW+xx;
          const gx=-gray[idx-targetW-1]-2*gray[idx-1]-gray[idx+targetW-1]+gray[idx-targetW+1]+2*gray[idx+1]+gray[idx+targetW+1];
          const gy=-gray[idx-targetW-1]-2*gray[idx-targetW]-gray[idx-targetW+1]+gray[idx+targetW-1]+2*gray[idx+targetW]+gray[idx+targetW+1];
          const magnitudeSquared=(gx*gx+gy*gy)*detailSquared;
          const oi=idx*4, edge=magnitudeSquared>thresholdSquared;
          if(opts.transparent){
            od[oi]=0;od[oi+1]=0;od[oi+2]=0;od[oi+3]=edge?245:0;
          }else{
            const v=edge?20:255;od[oi]=v;od[oi+1]=v;od[oi+2]=v;od[oi+3]=255;
          }
        }
      }
      if(!opts.transparent){
        for(let i=0;i<targetW*4;i+=4){od[i]=255;od[i+1]=255;od[i+2]=255;od[i+3]=255}
      }
      const outCanvas=document.createElement('canvas');outCanvas.width=targetW;outCanvas.height=targetH;
      const octx=outCanvas.getContext('2d');
      if(!opts.transparent){octx.fillStyle='#fffdf9';octx.fillRect(0,0,targetW,targetH);}
      octx.putImageData(out,0,0);
      if(!opts.transparent){
        octx.strokeStyle='#e8dccf';octx.lineWidth=Math.max(14,Math.round(targetW*.025));octx.strokeRect(octx.lineWidth/2,octx.lineWidth/2,targetW-octx.lineWidth,targetH-octx.lineWidth);
      }
      resolve(outCanvas.toDataURL('image/png'));
    };
    img.onerror=reject;
    img.src=dataUrl;
  });
}


// ===== CLIENT-CREATED BUNDLES & EVENT BUILDER =====
function startBundleWithKit(kitId){bundleBuilderState.selected[String(kitId)]=(bundleBuilderState.selected[String(kitId)]||0)+1;navigate('#/bundle-builder')}
function activeBundleRules(){return (bundleDealRules||[]).filter(r=>r.active!==false).sort((a,b)=>(Number(b.minQty)||0)-(Number(a.minQty)||0))}
function bestBundleRule(totalQty,purpose='group'){
  return activeBundleRules().find(r=>totalQty >= (Number(r.minQty)||1) && ((r.appliesTo||'all')==='all' || (r.appliesTo||'all')===purpose)) || null;
}
function selectedBuilderItems(state){return Object.entries(state.selected||{}).map(([id,qty])=>{const k=allKits.find(x=>String(x.id)===String(id));return k?{kit:k,qty:Number(qty)||0}:null}).filter(x=>x&&x.qty>0)}
function builderTotals(state,purpose){
  const items=selectedBuilderItems(state);const subtotal=items.reduce((s,i)=>s+(getKitDisplayPrice?getKitDisplayPrice(i.kit):Number(i.kit.effectivePrice||i.kit.price||0))*i.qty,0);const qty=items.reduce((s,i)=>s+i.qty,0);const rule=bestBundleRule(qty,purpose||state.purpose||'group');const percent=rule?Math.max(0,Number(rule.percent)||0):0;const customTextFee=(state.customText||'').trim()?Math.max(0,Number(rule?.customTextFee ?? 12)):0;const discount=subtotal*percent/100;return{items,qty,subtotal,rule,percent,customTextFee,total:Math.max(0,subtotal-discount+customTextFee),discount};
}
function kitPickerHTML(state,context){
  return `<div class="builder-kit-grid">${allKits.filter(k=>k.inStock!==false).map(k=>{const qty=state.selected[String(k.id)]||0;return `<article class="builder-kit-card ${qty?'selected':''}"><img src="${safeAttr(k.image||'logoarty.png')}" alt="${safeAttr(k.name)}"><div><strong>${safeText(I18n.field(k,'name'))}</strong><span>${I18n.currency(toMoney(getKitDisplayPrice?getKitDisplayPrice(k):k.price))}</span></div><div class="builder-qty"><button type="button" onclick="changeBuilderQty('${context}',${k.id},-1)">−</button><b>${qty}</b><button type="button" onclick="changeBuilderQty('${context}',${k.id},1)">+</button></div></article>`}).join('')}</div>`
}
function changeBuilderQty(context,kitId,delta){const s=context==='event'?eventBuilderState:bundleBuilderState;const key=String(kitId);s.selected[key]=Math.max(0,(Number(s.selected[key])||0)+delta);if(!s.selected[key])delete s.selected[key];context==='event'?renderEventBuilderPage():renderBundleBuilderPage()}
function setBundlePurpose(v){bundleBuilderState.purpose=v;renderBundleBuilderPage()}
function renderBundleBuilderPage(){
  const c=document.getElementById('bundleBuilderPageContent');if(!c)return;const t=builderTotals(bundleBuilderState,bundleBuilderState.purpose);const selected=t.items.map(i=>`<div class="builder-summary-line"><span>${safeText(i.kit.name)} ×${i.qty}</span><strong>${I18n.currency(toMoney((getKitDisplayPrice?getKitDisplayPrice(i.kit):i.kit.price)*i.qty))}</strong></div>`).join('')||I18n.html('<p class="builder-muted">Sélectionnez au moins un produit.</p>');
  c.innerHTML=I18n.html`<div class="builder-hero"><div><div class="section-tag">Forfait sur mesure</div><h2 class="section-heading">Créez votre <span class="accent">forfait Arty</span></h2></div><button class="btn btn-ghost" onclick="navigate('#/paintings')">Voir tous les produits</button></div><div class="client-builder-layout"><section class="builder-main-card"><div class="builder-purpose-row"><button class="builder-purpose ${bundleBuilderState.purpose==='group'?'active':''}" onclick="setBundlePurpose('group')">Groupe / amis</button><button class="builder-purpose ${bundleBuilderState.purpose==='event'?'active':''}" onclick="setBundlePurpose('event')">Événement</button><button class="builder-purpose ${bundleBuilderState.purpose==='wedding'?'active':''}" onclick="setBundlePurpose('wedding')">Mariage</button></div><div class="builder-form-row"><label>Nombre de personnes prévu</label><input type="number" min="1" value="${bundleBuilderState.people}" oninput="bundleBuilderState.people=Math.max(1,parseInt(this.value)||1)"></div><div class="builder-section-title"><h3>Choisir les produits</h3><span>${t.qty} kit${t.qty>1?'s':''} sélectionné${t.qty>1?'s':''}</span></div>${kitPickerHTML(bundleBuilderState,'bundle')}<div class="builder-form-row"><label>Texte personnalisé</label><input type="text" maxlength="90" value="${safeAttr(bundleBuilderState.customText||'')}" placeholder="Ex: Mariage Anna & David · 12 juillet 2026" oninput="bundleBuilderState.customText=this.value;renderBundleBuilderPage()"><small>Optionnel. Parfait pour mariages, anniversaires et événements corporatifs.</small></div></section><aside class="builder-summary-card"><div class="summary-art-badge">Arty</div><h3>Résumé du forfait</h3>${selected}<hr><div class="builder-summary-line"><span>Sous-total</span><strong>${I18n.currency(toMoney(t.subtotal))}</strong></div><div class="builder-summary-line discount"><span>${t.rule?safeText(t.rule.label||(I18n.t('Rabais ')+t.percent+'%')):I18n.t('Rabais quantité')}</span><strong>${t.rule?'- $'+toMoney(t.discount):I18n.t('Aucun')}</strong></div>${t.customTextFee?I18n.html`<div class="builder-summary-line"><span>Inscription personnalisée</span><strong>${I18n.currency(toMoney(t.customTextFee))}</strong></div>`:''}<div class="builder-total"><span>Total estimé</span><strong>${I18n.currency(toMoney(t.total))}</strong></div><button class="btn btn-orange" onclick="addClientBundleToCart()" ${!t.qty?'disabled style="opacity:.5"':''}>Ajouter au panier →</button><p class="builder-footnote">Le stock et le paiement sont vérifiés au checkout Stripe.</p></aside></div>`;initScrollEffects();
}
function addClientBundleToCart(goCheckout=false){const t=builderTotals(bundleBuilderState,bundleBuilderState.purpose);if(!t.qty)return showToast(I18n.t('Sélectionnez au moins un produit'),'error');const title=t.qty>=10?I18n.t('Forfait groupe personnalisé'):I18n.t('Forfait personnalisé');const id=`client-bundle-${Date.now()}`;const img=t.items[0]?.kit?.image||'logoarty.png';cart.push({id,name:`${title} (${t.qty} kits)`,price:t.total,image:img,qty:1,type:'custom-bundle',customData:{kind:'client-bundle',purpose:bundleBuilderState.purpose,people:bundleBuilderState.people,customText:bundleBuilderState.customText||'',subtotal:t.subtotal,discount:t.discount,discountRule:t.rule||null,items:t.items.map(i=>({kitId:i.kit.id,name:i.kit.name,qty:i.qty,unitPrice:getKitDisplayPrice?getKitDisplayPrice(i.kit):Number(i.kit.price||0)}))}});saveCart();updateCartUI();showToast(I18n.t('Forfait ajouté au panier'),'success');if(goCheckout)setTimeout(()=>goToCheckout(),250)}
function setEventType(v){eventBuilderState.eventType=v;eventBuilderState.step=2;renderEventBuilderPage()}
function eventTypeLabel(t){return {wedding:I18n.t('Mariage'),birthday:I18n.t('Anniversaire'),corporate:I18n.t('Entreprise / équipe'),family:I18n.t('Famille'),friends:I18n.t('Soirée entre amis'),kids:I18n.t('Enfants / école')}[t]||I18n.t('Événement')}
function setEventStep(n){eventBuilderState.step=n;renderEventBuilderPage()}
function autoFillEventQty(){const ids=Object.keys(eventBuilderState.selected);if(!ids.length&&allKits[0])eventBuilderState.selected[String(allKits[0].id)]=Number(eventBuilderState.guests)||1;else ids.forEach(id=>eventBuilderState.selected[id]=Number(eventBuilderState.guests)||1);renderEventBuilderPage()}
function renderEventBuilderPage(){
 const c=document.getElementById('eventBuilderPageContent');if(!c)return;const t=builderTotals(eventBuilderState,eventBuilderState.eventType==='wedding'?'wedding':'event');const types=[['wedding',I18n.t('Mariage'),I18n.t('Une activité souvenir pour les invités')],['birthday',I18n.t('Anniversaire'),I18n.t('Une fête créative simple à organiser')],['corporate',I18n.t('Entreprise / équipe'),I18n.t('Team building moderne')],['family',I18n.t('Famille'),I18n.t('Moment chaleureux à la maison')],['friends',I18n.t('Entre amis'),I18n.t('Soirée peinture relax')],['kids',I18n.t('Enfants'),I18n.t('Activité facile et encadrée')]];
 const step1=I18n.html`<div class="event-builder-step"><h3>Choisissez le style d’événement</h3><div class="event-type-grid">${types.map(([id,title,sub])=>`<button class="event-type-card ${eventBuilderState.eventType===id?'active':''}" onclick="setEventType('${id}')"><span>${id==='wedding'?'💍':id==='birthday'?'🎂':id==='corporate'?'🏢':id==='family'?'🏡':id==='friends'?'🥂':'🎈'}</span><strong>${title}</strong><small>${sub}</small></button>`).join('')}</div></div>`;
 const step2=I18n.html`<div class="event-builder-step"><h3>Détails de l’événement</h3><div class="form-row"><div class="form-group"><label>Nom du contact</label><input value="${safeAttr(eventBuilderState.hostName||currentUser?.name||'')}" oninput="eventBuilderState.hostName=this.value" placeholder="Votre nom"></div><div class="form-group"><label>Nombre d’invités</label><input type="number" min="1" value="${eventBuilderState.guests}" oninput="eventBuilderState.guests=Math.max(1,parseInt(this.value)||1)"></div></div><div class="form-row"><div class="form-group"><label>Date souhaitée</label><input type="date" value="${safeAttr(eventBuilderState.date||'')}" onchange="eventBuilderState.date=this.value"></div><div class="form-group"><label>Lieu</label><input value="${safeAttr(eventBuilderState.location||'')}" oninput="eventBuilderState.location=this.value" placeholder="Adresse, ville ou à confirmer"></div></div><button class="btn btn-teal" onclick="autoFillEventQty()">Préparer ${eventBuilderState.guests} kits automatiquement</button></div>`;
 const step3=I18n.html`<div class="event-builder-step"><h3>Choisir les produits à peindre</h3><p class="builder-muted">Sélectionnez les kits que vous voulez recevoir pour l’événement. Vous pouvez mélanger plusieurs modèles.</p>${kitPickerHTML(eventBuilderState,'event')}<div class="builder-form-row"><label>Texte personnalisé</label><input type="text" maxlength="90" value="${safeAttr(eventBuilderState.customText||'')}" placeholder="Ex: Mariage Anna & David · 12 juillet 2026" oninput="eventBuilderState.customText=this.value;renderEventBuilderPage()"><small>On garde le texte dans la commande pour préparer le travail personnalisé.</small></div><div class="form-group"><label>Notes spéciales</label><textarea oninput="eventBuilderState.notes=this.value" placeholder="Ex: couleurs du mariage, livraison avant une date précise...">${safeText(eventBuilderState.notes||'')}</textarea></div></div>`;
 const stepHTML=eventBuilderState.step===1?step1:eventBuilderState.step===2?step2:step3;const selected=t.items.map(i=>`<div class="builder-summary-line"><span>${safeText(i.kit.name)} ×${i.qty}</span><strong>${I18n.currency(toMoney((getKitDisplayPrice?getKitDisplayPrice(i.kit):i.kit.price)*i.qty))}</strong></div>`).join('')||I18n.html('<p class="builder-muted">Aucun produit choisi.</p>');
 c.innerHTML=I18n.html`<div class="event-builder-hero"><div class="event-sparkle">✦</div><div><div class="section-tag">Expérience Arty</div><h2 class="section-heading">Créez votre <span class="accent">événement</span> en quelques clics</h2><p>Un parcours animé pour construire un mariage, anniversaire ou événement d’équipe avec prix instantané.</p></div></div><div class="event-builder-progress"><button class="${eventBuilderState.step===1?'active':''}" onclick="setEventStep(1)">1. Style</button><button class="${eventBuilderState.step===2?'active':''}" onclick="setEventStep(2)">2. Détails</button><button class="${eventBuilderState.step===3?'active':''}" onclick="setEventStep(3)">3. Produits</button></div><div class="client-builder-layout"><section class="builder-main-card animated-builder">${stepHTML}<div class="builder-nav-actions"><button class="btn btn-ghost" onclick="setEventStep(Math.max(1,eventBuilderState.step-1))">← Retour</button><button class="btn btn-teal" onclick="setEventStep(Math.min(3,eventBuilderState.step+1))">Continuer →</button></div></section><aside class="builder-summary-card event-summary-card"><div class="summary-art-badge">${eventBuilderState.eventType==='wedding'?'💍':'🎨'}</div><h3>${safeText(eventTypeLabel(eventBuilderState.eventType))}</h3><div class="builder-summary-line"><span>Invités</span><strong>${eventBuilderState.guests}</strong></div><div class="builder-summary-line"><span>Date</span><strong>${eventBuilderState.date?safeText(eventBuilderState.date):'Flexible'}</strong></div>${selected}<hr><div class="builder-summary-line"><span>Sous-total</span><strong>${I18n.currency(toMoney(t.subtotal))}</strong></div><div class="builder-summary-line discount"><span>${t.rule?safeText(t.rule.label||(I18n.t('Rabais événement ')+t.percent+'%')):I18n.t('Rabais événement')}</span><strong>${t.rule?'- $'+toMoney(t.discount):I18n.t('Aucun')}</strong></div>${t.customTextFee?I18n.html`<div class="builder-summary-line"><span>Texte souvenir</span><strong>${I18n.currency(toMoney(t.customTextFee))}</strong></div>`:''}<div class="builder-total"><span>Total instantané</span><strong>${I18n.currency(toMoney(t.total))}</strong></div><button class="btn btn-orange" onclick="addEventPackageToCart()" ${!t.qty?'disabled style="opacity:.5"':''}>Ajouter l’événement au panier →</button><button class="btn btn-ghost" onclick="submitBuiltEventRequest()">Envoyer une demande</button></aside></div>`;initScrollEffects();
}
function addEventPackageToCart(){const t=builderTotals(eventBuilderState,eventBuilderState.eventType==='wedding'?'wedding':'event');if(!t.qty)return showToast(I18n.t('Choisissez au moins un produit pour l’événement'),'error');cart.push({id:`event-package-${Date.now()}`,name:I18n.msg`Événement ${eventTypeLabel(eventBuilderState.eventType)} (${t.qty} kits)`,price:t.total,image:t.items[0]?.kit?.image||'photoacceuil.jpg',qty:1,type:'custom-event-package',customData:{kind:'event-package',eventType:eventBuilderState.eventType,eventLabel:eventTypeLabel(eventBuilderState.eventType),guests:eventBuilderState.guests,date:eventBuilderState.date,location:eventBuilderState.location,hostName:eventBuilderState.hostName||currentUser?.name||'',customText:eventBuilderState.customText||'',notes:eventBuilderState.notes||'',subtotal:t.subtotal,discount:t.discount,discountRule:t.rule||null,items:t.items.map(i=>({kitId:i.kit.id,name:i.kit.name,qty:i.qty,unitPrice:getKitDisplayPrice?getKitDisplayPrice(i.kit):Number(i.kit.price||0)}))}});saveCart();updateCartUI();showToast(I18n.t('Événement ajouté au panier'),'success');setTimeout(()=>goToCheckout(),250)}
async function submitBuiltEventRequest(){const t=builderTotals(eventBuilderState,eventBuilderState.eventType==='wedding'?'wedding':'event');const payload={name:eventBuilderState.hostName||currentUser?.name||I18n.t('Client'),email:currentUser?.email||'',phone:'',eventType:eventTypeLabel(eventBuilderState.eventType),preferredDate:eventBuilderState.date,guests:eventBuilderState.guests,location:eventBuilderState.location,message:`Événement créé par le builder. Produits: ${t.items.map(i=>i.kit.name+' x'+i.qty).join(', ')}. Texte souvenir: ${eventBuilderState.customText||'aucun'}. Prix estimé: ${I18n.currency(toMoney(t.total))}. Notes: ${eventBuilderState.notes||''}`};if(!payload.email)return showToast(I18n.t('Connectez-vous ou ajoutez votre courriel au checkout pour envoyer la demande'),'error');try{const r=await artyFetch('/api/event-requests',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});const d=await r.json();if(!r.ok)return showToast(d.error||I18n.t('Erreur'),'error');showToast(I18n.t('Demande envoyée à Arty'),'success')}catch{showToast(I18n.t('Erreur'),'error')}}

// Override admin tab system to include client bundle rules
const _oldSwitchAdminTab = typeof switchAdminTab==='function'?switchAdminTab:null;
function switchAdminTab(t,btn){
  document.querySelectorAll('.admin-tab').forEach(b=>b.classList.remove('active'));if(btn)btn.classList.add('active');
  ['adminDashboardPanel','adminKitsPanel','adminInventoryPanel','adminDiscountsPanel','adminOrdersPanel','adminEventsPanel','adminCategoriesPanel','adminAnnouncementPanel','adminBundleDealsPanel'].forEach(id=>{const el=document.getElementById(id);if(el)el.style.display='none'});
  const map={dashboard:'adminDashboardPanel',kits:'adminKitsPanel',inventory:'adminInventoryPanel',discounts:'adminDiscountsPanel',orders:'adminOrdersPanel',events:'adminEventsPanel',categories:'adminCategoriesPanel',announcement:'adminAnnouncementPanel',bundleDeals:'adminBundleDealsPanel'};
  const el=document.getElementById(map[t]);if(el)el.style.display='block';
  if(t==='bundleDeals')renderAdminBundleDeals();
  if(t==='announcement')renderAdminAnnouncement();
}
function renderAdminBundleDeals(){const panel=document.getElementById('adminBundleDealsPanel');if(!panel)return;const rows=(adminBundleDealRules||[]).map(r=>I18n.html`<tr><td><strong>${safeText(r.label||I18n.t('Rabais forfait'))}</strong><br><span class="admin-muted">${safeText(r.appliesTo||'all')}</span></td><td>${r.minQty||1}+ kits</td><td>${toMoney(r.percent||0)}%</td><td>${I18n.currency(toMoney(r.customTextFee??12))}</td><td><span class="admin-status ${r.active!==false?'ok':'out'}">${r.active!==false?I18n.t('Actif'):I18n.t('Inactif')}</span></td><td><div class="admin-actions"><button class="admin-btn admin-btn-edit" onclick="editBundleDeal(${r.id})">Modifier</button><button class="admin-btn admin-btn-delete" onclick="deleteBundleDeal(${r.id})">Supprimer</button></div></td></tr>`).join('');panel.innerHTML=I18n.html`<div class="admin-form-card"><h3 id="bundleDealFormTitle">Règles de forfait client</h3><p class="admin-help">Ces règles s’appliquent automatiquement quand un client crée un forfait ou un événement. Exemple: 10+ kits = 10%, 20+ kits mariage = 15%.</p><input type="hidden" id="editBundleDealId"><div class="form-row"><div class="form-group"><label>Nom visible</label><input id="bdLabel" placeholder="Ex: Rabais événement 10+"></div><div class="form-group"><label>S’applique à</label><select id="bdApplies"><option value="all">Tous</option><option value="group">Forfaits groupes</option><option value="event">Événements</option><option value="wedding">Mariages</option></select></div></div><div class="form-row"><div class="form-group"><label>Quantité minimum</label><input type="number" id="bdMinQty" min="1" value="10"></div><div class="form-group"><label>Rabais (%)</label><input type="number" id="bdPercent" step="0.1" value="10"></div></div><div class="form-row"><div class="form-group"><label>Frais texte personnalisé ($)</label><input type="number" id="bdTextFee" step="0.01" value="12"></div><div class="form-group"><label>Actif</label><select id="bdActive"><option value="true">Actif</option><option value="false">Inactif</option></select></div></div><div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn btn-orange" onclick="saveBundleDeal()">Sauvegarder</button><button class="btn btn-ghost" onclick="resetBundleDealForm()">Réinitialiser</button></div></div><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Règle</th><th>Minimum</th><th>Rabais</th><th>Texte</th><th>Statut</th><th>Actions</th></tr></thead><tbody>${rows||I18n.html('<tr><td colspan="6" class="admin-muted">Aucune règle. Les forfaits fonctionneront sans rabais.</td></tr>')}</tbody></table></div>`}
function editBundleDeal(id){const r=(adminBundleDealRules||[]).find(x=>String(x.id)===String(id));if(!r)return;document.getElementById('editBundleDealId').value=r.id;document.getElementById('bdLabel').value=r.label||'';document.getElementById('bdApplies').value=r.appliesTo||'all';document.getElementById('bdMinQty').value=r.minQty||1;document.getElementById('bdPercent').value=r.percent||0;document.getElementById('bdTextFee').value=r.customTextFee??12;document.getElementById('bdActive').value=String(r.active!==false)}
function resetBundleDealForm(){['editBundleDealId','bdLabel'].forEach(id=>{const el=document.getElementById(id);if(el)el.value=''});if(document.getElementById('bdApplies'))document.getElementById('bdApplies').value='all';if(document.getElementById('bdMinQty'))document.getElementById('bdMinQty').value=10;if(document.getElementById('bdPercent'))document.getElementById('bdPercent').value=10;if(document.getElementById('bdTextFee'))document.getElementById('bdTextFee').value=12;if(document.getElementById('bdActive'))document.getElementById('bdActive').value='true'}
async function saveBundleDeal(){const id=document.getElementById('editBundleDealId')?.value;const payload={label:document.getElementById('bdLabel')?.value,appliesTo:document.getElementById('bdApplies')?.value,minQty:document.getElementById('bdMinQty')?.value,percent:document.getElementById('bdPercent')?.value,customTextFee:document.getElementById('bdTextFee')?.value,active:document.getElementById('bdActive')?.value==='true'};if(!payload.label)return showToast(I18n.t('Nom de règle requis'),'error');try{const r=await artyFetch(id?`/api/admin/bundle-deals/${id}`:'/api/admin/bundle-deals',{method:id?'PUT':'POST',headers:authH(),body:JSON.stringify(payload)});const d=await r.json().catch(()=>({}));if(!r.ok)return showToast(d.error||I18n.t('Erreur'),'error');showToast(I18n.t('Règle sauvegardée'),'success');window.ARTYAdminContent?.markSaved('bundleDeals');await loadAdminBundleDeals(true);renderAdminBundleDeals()}catch{showToast(I18n.t('Erreur'),'error')}}
async function deleteBundleDeal(id){if(!confirm(I18n.t('Supprimer cette règle?')))return;try{const r=await artyFetch(`/api/admin/bundle-deals/${id}`,{method:'DELETE',headers:authH()});const data=await r.json().catch(()=>({}));if(!r.ok)throw Error(data.error||I18n.t('Erreur'));await loadAdminBundleDeals(true);renderAdminBundleDeals();showToast(I18n.t('Règle supprimée'),'success')}catch(error){showToast(error.message||I18n.t('Erreur'),'error')}}

// Improve admin order item display for client-created bundles/events
function renderAdminOrders(){
  const panel=document.getElementById('adminOrdersPanel');if(!panel)return;const refundRows=(adminRefunds||[]).map(r=>`<tr><td>${safeText(r.id)}</td><td>${safeText(r.orderId)}</td><td>${I18n.currency(toMoney(r.amount))}</td><td>${safeText(r.reason||'')}</td><td>${safeText(I18n.status(r.status||'noté'))}</td></tr>`).join('');
  const rows=(adminOrders||[]).map(o=>{const cust=o.customer||{};const itemText=(o.items||[]).map(i=>{let details='';if(i.customData?.kind==='configured-kit')details=`<div class="admin-muted">${[i.customData.sizeLabel,...(i.customData.addOnLabels||[])].filter(Boolean).map(safeText).join(' · ')}</div>`;if(i.customData?.kind==='client-bundle')details=I18n.html`<div class="admin-muted">Forfait client · ${(i.customData.items||[]).map(x=>safeText(x.name)+' x'+x.qty).join(', ')}${i.customData.customText?I18n.html('<br>Texte: ')+safeText(i.customData.customText):''}</div>`;if(i.customData?.kind==='event-package')details=I18n.html`<div class="admin-muted">${safeText(i.customData.eventLabel||I18n.t('Événement'))} · ${safeText(i.customData.guests||'')} invités · ${safeText(i.customData.date||I18n.t('date flexible'))}<br>${(i.customData.items||[]).map(x=>safeText(x.name)+' x'+x.qty).join(', ')}${i.customData.customText?I18n.html('<br>Texte souvenir: ')+safeText(i.customData.customText):''}</div>`;if(i.customData?.kind==='photo-canvas-trace')details=`<div class="admin-muted">Format: ${safeText(i.customData.sizeLabel||'')}</div>`;if(i.customData?.kind==='bag-trace-design')details=`<div class="admin-muted">Images: ${safeText(i.customData.imageCount||0)}</div>`;return `${safeText(i.name)} ×${i.qty}${details}${i.discountAmount?` <span class="admin-muted">(-${I18n.currency(toMoney(i.discountAmount))})</span>`:''}`}).join('<br>');return I18n.html`<tr><td><strong>${safeText(o.id)}</strong><br><span class="admin-muted">${new Date(o.createdAt).toLocaleDateString(I18n.locale())}</span></td><td>${safeText(cust.name||'')}<br><span class="admin-muted">${safeText(cust.email||o.guestEmail||'')}</span></td><td>${itemText}</td><td><strong>${I18n.currency(toMoney(o.total))}</strong><br>${o.discountTotal?I18n.html`<span class="admin-muted">Rabais: ${I18n.currency(toMoney(o.discountTotal))}</span>`:''}${o.refundedTotal?I18n.html`<span class="admin-muted">Remb.: ${I18n.currency(toMoney(o.refundedTotal))}</span>`:''}</td><td><span class="admin-status ${o.paymentStatus==='paid'?'ok':o.paymentStatus==='cancelled'?'out':'pending'}">${safeText(I18n.status(o.paymentStatus||'pending'))}</span></td><td><select class="admin-status-select" onchange="updateOrderStatus('${safeAttr(o.id)}',this.value)"><option value="en attente de paiement" ${o.status==='en attente de paiement'?'selected':''}>En attente paiement</option><option value="payée" ${o.status==='payée'?'selected':''}>Payée</option><option value="préparation" ${o.status==='préparation'?'selected':''}>Préparation</option><option value="expédiée" ${o.status==='expédiée'?'selected':''}>Expédiée</option><option value="annulée" ${o.status==='annulée'?'selected':''}>Annulée</option><option value="remboursée" ${o.status==='remboursée'?'selected':''}>Remboursée</option></select><div class="admin-actions" style="margin-top:8px"><button class="admin-btn admin-btn-edit" onclick="createRefund('${safeAttr(o.id)}')">Rembourser</button></div></td></tr>`}).join('');panel.innerHTML=I18n.html`<div class="admin-form-card"><h3>Commandes & remboursements</h3><p class="admin-help">Les forfaits et événements personnalisés apparaissent ici avec les quantités, textes et détails.</p></div><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Commande</th><th>Client</th><th>Articles</th><th>Total</th><th>Paiement</th><th>Statut / action</th></tr></thead><tbody>${rows||I18n.html('<tr><td colspan="6" class="admin-muted">Aucune commande pour le moment.</td></tr>')}</tbody></table></div><div class="admin-section-title"><h3>Historique des remboursements</h3></div><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Remboursement</th><th>Commande</th><th>Montant</th><th>Raison</th><th>Statut</th></tr></thead><tbody>${refundRows||I18n.html('<tr><td colspan="5" class="admin-muted">Aucun remboursement.</td></tr>')}</tbody></table></div>`;
}


/* ===== BUILDER UX POLISH OVERRIDES ===== */
function startBundleWithKit(kitId){
  const key=String(kitId);
  bundleBuilderState.selected[key]=(Number(bundleBuilderState.selected[key])||0)+1;
  navigate('#/bundle-builder');
}
function setBundlePurpose(v){
  bundleBuilderState.purpose=v;
  document.querySelectorAll('[data-bundle-purpose]').forEach(b=>b.classList.toggle('active',b.dataset.bundlePurpose===v));
  updateBuilderLive('bundle');
}
function setBundlePeople(v){
  bundleBuilderState.people=Math.max(1,parseInt(v)||1);
  const el=document.getElementById('bundlePeopleValue');if(el)el.value=bundleBuilderState.people;
  updateBuilderLive('bundle');
}
function adjustBundlePeople(delta){setBundlePeople((Number(bundleBuilderState.people)||1)+delta)}
function setBundleCustomText(v){
  bundleBuilderState.customText=String(v||'').slice(0,90);
  const p=document.getElementById('bundleCustomTextPreview');
  if(p)p.textContent=bundleBuilderState.customText||I18n.t('Votre texte apparaîtra ici');
  updateBuilderLive('bundle');
}
function setEventGuests(v){
  eventBuilderState.guests=Math.max(1,parseInt(v)||1);
  const el=document.getElementById('eventGuestsValue');if(el)el.value=eventBuilderState.guests;
  updateBuilderLive('event');
}
function adjustEventGuests(delta){setEventGuests((Number(eventBuilderState.guests)||1)+delta)}
function setEventCustomText(v){
  eventBuilderState.customText=String(v||'').slice(0,90);
  const p=document.getElementById('eventCustomTextPreview');
  if(p)p.textContent=eventBuilderState.customText||I18n.t('Ex: Mariage Anna & David · 12 juillet 2026');
  updateBuilderLive('event');
}
function setEventHostName(v){eventBuilderState.hostName=String(v||'')}
function setEventLocation(v){eventBuilderState.location=String(v||'');updateBuilderLive('event')}
function setEventDate(v){eventBuilderState.date=String(v||'');updateBuilderLive('event')}
function setEventNotes(v){eventBuilderState.notes=String(v||'')}
function kitPickerHTMLPro(state,context){
  const kits=allKits.filter(k=>k.inStock!==false);
  if(!kits.length)return I18n.html('<div class="builder-empty-modern">Aucun kit disponible pour le moment.</div>');
  return `<div class="builder-kit-grid builder-kit-grid-pro">${kits.map(k=>{
    const qty=Number(state.selected[String(k.id)]||0);
    return I18n.html`<article class="builder-kit-card builder-kit-card-pro ${qty?'selected':''}" data-builder-card="${context}-${k.id}">
      <button type="button" class="builder-kit-click" onclick="changeBuilderQty('${context}',${k.id},1)" aria-label="Ajouter ${safeAttr(k.name)}"></button>
      <img src="${safeAttr(k.image||'logoarty.png')}" alt="${safeAttr(k.name)}">
      <div class="builder-kit-info"><strong>${safeText(I18n.field(k,'name'))}</strong><span>${kitPriceHTML ? kitPriceHTML(k) : ('$'+toMoney(k.price))}</span></div>
      <div class="builder-qty builder-qty-modern">
        <button type="button" onclick="event.stopPropagation();changeBuilderQty('${context}',${k.id},-1)">−</button>
        <b data-builder-qty="${context}-${k.id}">${qty}</b>
        <button type="button" onclick="event.stopPropagation();changeBuilderQty('${context}',${k.id},1)">+</button>
      </div>
    </article>`}).join('')}</div>`;
}
function changeBuilderQty(context,kitId,delta){
  const s=context==='event'?eventBuilderState:bundleBuilderState;
  const key=String(kitId);
  s.selected[key]=Math.max(0,(Number(s.selected[key])||0)+delta);
  if(!s.selected[key])delete s.selected[key];
  const qty=s.selected[key]||0;
  const qtyEl=document.querySelector(`[data-builder-qty="${context}-${kitId}"]`);
  if(qtyEl)qtyEl.textContent=qty;
  const card=document.querySelector(`[data-builder-card="${context}-${kitId}"]`);
  if(card)card.classList.toggle('selected',qty>0);
  updateBuilderLive(context);
}
function builderSummaryHTML(t,context){
  const selected=t.items.map(i=>`<div class="builder-summary-line"><span>${safeText(i.kit.name)} ×${i.qty}</span><strong>${I18n.currency(toMoney((getKitDisplayPrice?getKitDisplayPrice(i.kit):i.kit.price)*i.qty))}</strong></div>`).join('')||I18n.html('<p class="builder-muted">Aucun produit sélectionné.</p>');
  const label=context==='event'?I18n.t('Rabais événement'):I18n.t('Rabais quantité');
  return I18n.html`${selected}<hr><div class="builder-summary-line"><span>Sous-total</span><strong>${I18n.currency(toMoney(t.subtotal))}</strong></div><div class="builder-summary-line discount"><span>${t.rule?safeText(t.rule.label||label):label}</span><strong>${t.rule?'- $'+toMoney(t.discount):I18n.t('Aucun')}</strong></div>${t.customTextFee?I18n.html`<div class="builder-summary-line"><span>Texte personnalisé</span><strong>${I18n.currency(toMoney(t.customTextFee))}</strong></div>`:''}<div class="builder-total"><span>Total instantané</span><strong>${I18n.currency(toMoney(t.total))}</strong></div>`;
}
function updateBuilderLive(context){
  const state=context==='event'?eventBuilderState:bundleBuilderState;
  const purpose=context==='event'?(eventBuilderState.eventType==='wedding'?'wedding':'event'):(bundleBuilderState.purpose||'group');
  const t=builderTotals(state,purpose);
  const summary=document.getElementById(context==='event'?'eventBuilderSummaryLines':'bundleBuilderSummaryLines');
  if(summary)summary.innerHTML=builderSummaryHTML(t,context);
  const count=document.getElementById(context==='event'?'eventSelectedCount':'bundleSelectedCount');
  if(count)count.textContent=`${t.qty} kit${t.qty>1?'s':''}`;
  const action=document.getElementById(context==='event'?'eventFinalActionBtn':'bundleAddBtn');
  if(action){action.disabled=!t.qty;action.style.opacity=t.qty?'1':'.55'}
}
function renderBundleBuilderPage(){
  const c=document.getElementById('bundleBuilderPageContent');if(!c)return;
  const t=builderTotals(bundleBuilderState,bundleBuilderState.purpose);
  c.innerHTML=I18n.html`<div class="builder-hero builder-hero-polished"><div><div class="section-tag">Forfait sur mesure</div><h2 class="section-heading">Créez votre <span class="accent">forfait Arty</span></h2></div><button type="button" class="btn btn-ghost" onclick="navigate('#/paintings')">Voir les produits</button></div>
  <div class="client-builder-layout"><section class="builder-main-card builder-main-modern">
    <div class="builder-purpose-row builder-purpose-row-modern"><button type="button" data-bundle-purpose="group" class="builder-purpose ${bundleBuilderState.purpose==='group'?'active':''}" onclick="setBundlePurpose('group')">Groupe / amis</button><button type="button" data-bundle-purpose="event" class="builder-purpose ${bundleBuilderState.purpose==='event'?'active':''}" onclick="setBundlePurpose('event')">Événement</button><button type="button" data-bundle-purpose="wedding" class="builder-purpose ${bundleBuilderState.purpose==='wedding'?'active':''}" onclick="setBundlePurpose('wedding')">Mariage</button></div>
    <div class="modern-field-grid"><div class="modern-field-card"><label>Nombre de personnes</label><div class="modern-number-stepper"><button type="button" onclick="adjustBundlePeople(-1)">−</button><input id="bundlePeopleValue" type="number" min="1" value="${bundleBuilderState.people}" oninput="setBundlePeople(this.value)"><button type="button" onclick="adjustBundlePeople(1)">+</button></div><small>Utilisé pour suggérer la bonne quantité.</small></div><div class="modern-field-card modern-text-card"><label>Texte personnalisé</label><input type="text" maxlength="90" value="${safeAttr(bundleBuilderState.customText||'')}" placeholder="Ex: Soirée peinture famille · 2026" oninput="setBundleCustomText(this.value)"><div class="souvenir-preview"><span>Aperçu</span><strong id="bundleCustomTextPreview">${safeText(bundleBuilderState.customText||I18n.t('Votre texte apparaîtra ici'))}</strong></div></div></div>
    <div class="builder-section-title"><h3>Choisir les produits</h3><span id="bundleSelectedCount">${t.qty} kit${t.qty>1?'s':''}</span></div>${kitPickerHTMLPro(bundleBuilderState,'bundle')}
  </section><aside class="builder-summary-card builder-summary-modern"><div class="summary-art-badge">Arty</div><h3>Résumé du forfait</h3><div id="bundleBuilderSummaryLines">${builderSummaryHTML(t,'bundle')}</div><button type="button" id="bundleAddBtn" class="btn btn-orange" onclick="addClientBundleToCart()" ${!t.qty?'disabled style="opacity:.55"':''}>Ajouter au panier →</button><button type="button" class="btn btn-ghost" onclick="addClientBundleToCart(true)" ${!t.qty?'disabled style="opacity:.55"':''}>Acheter maintenant</button><p class="builder-footnote">Le stock et le paiement sont vérifiés au checkout Stripe.</p></aside></div>`;
  initScrollEffects();
}
function setEventType(v){eventBuilderState.eventType=v;eventBuilderState.step=2;renderEventBuilderPage()}
function setEventStep(n){eventBuilderState.step=Math.max(1,Math.min(3,Number(n)||1));renderEventBuilderPage()}
function autoFillEventQty(){
  const target=Math.max(1,Number(eventBuilderState.guests)||1);
  const ids=Object.keys(eventBuilderState.selected);
  if(!ids.length&&allKits[0])eventBuilderState.selected[String(allKits[0].id)]=target;
  else ids.forEach(id=>eventBuilderState.selected[id]=target);
  eventBuilderState.step=3;
  renderEventBuilderPage();
}
function eventNextAction(){
  if(eventBuilderState.step<3)return setEventStep(eventBuilderState.step+1);
  return addEventPackageToCart();
}
function renderEventBuilderPage(){
  const c=document.getElementById('eventBuilderPageContent');if(!c)return;
  const t=builderTotals(eventBuilderState,eventBuilderState.eventType==='wedding'?'wedding':'event');
  const types=[['wedding',I18n.t('Mariage'),I18n.t('Une activité souvenir pour les invités')],['birthday',I18n.t('Anniversaire'),I18n.t('Une fête créative simple à organiser')],['corporate',I18n.t('Entreprise / équipe'),I18n.t('Team building moderne')],['family',I18n.t('Famille'),I18n.t('Moment chaleureux à la maison')],['friends',I18n.t('Entre amis'),I18n.t('Soirée peinture relax')],['kids',I18n.t('Enfants'),I18n.t('Activité facile et encadrée')]];
  const step1=I18n.html`<div class="event-builder-step"><h3>Choisissez le style d’événement</h3><div class="event-type-grid">${types.map(([id,title,sub])=>`<button type="button" class="event-type-card ${eventBuilderState.eventType===id?'active':''}" onclick="setEventType('${id}')"><span>${id==='wedding'?'💍':id==='birthday'?'🎂':id==='corporate'?'🏢':id==='family'?'🏡':id==='friends'?'🥂':'🎈'}</span><strong>${title}</strong><small>${sub}</small></button>`).join('')}</div></div>`;
  const step2=I18n.html`<div class="event-builder-step"><h3>Détails de l’événement</h3><div class="modern-field-grid"><div class="modern-field-card"><label>Nom du contact</label><input value="${safeAttr(eventBuilderState.hostName||currentUser?.name||'')}" oninput="setEventHostName(this.value)" placeholder="Votre nom"></div><div class="modern-field-card"><label>Nombre d’invités</label><div class="modern-number-stepper"><button type="button" onclick="adjustEventGuests(-1)">−</button><input id="eventGuestsValue" type="number" min="1" value="${eventBuilderState.guests}" oninput="setEventGuests(this.value)"><button type="button" onclick="adjustEventGuests(1)">+</button></div></div><div class="modern-field-card"><label>Date souhaitée</label><input type="date" value="${safeAttr(eventBuilderState.date||'')}" onchange="setEventDate(this.value)"></div><div class="modern-field-card"><label>Lieu</label><input value="${safeAttr(eventBuilderState.location||'')}" oninput="setEventLocation(this.value)" placeholder="Adresse, ville ou à confirmer"></div></div><button type="button" class="btn btn-teal" onclick="autoFillEventQty()">Préparer ${eventBuilderState.guests} kits automatiquement</button></div>`;
  const step3=I18n.html`<div class="event-builder-step"><h3>Produits et personnalisation</h3><p class="builder-muted">Sélectionnez les produits souhaités pour votre activité.</p>${kitPickerHTMLPro(eventBuilderState,'event')}<div class="modern-field-grid"><div class="modern-field-card modern-text-card"><label>Texte personnalisé</label><input type="text" maxlength="90" value="${safeAttr(eventBuilderState.customText||'')}" placeholder="Ex: Mariage Anna & David · 12 juillet 2026" oninput="setEventCustomText(this.value)"><div class="souvenir-preview"><span>Aperçu</span><strong id="eventCustomTextPreview">${safeText(eventBuilderState.customText||I18n.t('Ex: Mariage Anna & David · 12 juillet 2026'))}</strong></div></div><div class="modern-field-card"><label>Notes spéciales</label><textarea oninput="setEventNotes(this.value)" placeholder="Ex: couleurs du mariage, livraison avant une date précise...">${safeText(eventBuilderState.notes||'')}</textarea></div></div></div>`;
  const stepHTML=eventBuilderState.step===1?step1:eventBuilderState.step===2?step2:step3;
  const actionText=eventBuilderState.step<3?I18n.t('Continuer →'):I18n.t('Ajouter au panier →');
  c.innerHTML=I18n.html`<div class="event-builder-hero event-builder-hero-polished"><div class="event-sparkle">✦</div><div><div class="section-tag">Expérience Arty</div><h2 class="section-heading">Créez votre <span class="accent">événement</span> en quelques clics</h2></div></div><div class="event-builder-progress"><button type="button" class="${eventBuilderState.step===1?'active':''}" onclick="setEventStep(1)">1. Style</button><button type="button" class="${eventBuilderState.step===2?'active':''}" onclick="setEventStep(2)">2. Détails</button><button type="button" class="${eventBuilderState.step===3?'active':''}" onclick="setEventStep(3)">3. Produits</button></div><div class="client-builder-layout"><section class="builder-main-card animated-builder builder-main-modern">${stepHTML}<div class="builder-nav-actions"><button type="button" class="btn btn-ghost" onclick="setEventStep(eventBuilderState.step-1)" ${eventBuilderState.step===1?'disabled style="opacity:.45"':''}>← Retour</button><button type="button" id="eventFinalActionBtn" class="btn ${eventBuilderState.step<3?'btn-teal':'btn-orange'}" onclick="eventNextAction()" ${eventBuilderState.step===3&&!t.qty?'disabled style="opacity:.55"':''}>${actionText}</button></div></section><aside class="builder-summary-card event-summary-card builder-summary-modern"><div class="summary-art-badge">${eventBuilderState.eventType==='wedding'?'💍':'🎨'}</div><h3>${safeText(eventTypeLabel(eventBuilderState.eventType))}</h3><div class="builder-summary-line"><span>Invités</span><strong>${eventBuilderState.guests}</strong></div><div class="builder-summary-line"><span>Date</span><strong>${eventBuilderState.date?safeText(eventBuilderState.date):'Flexible'}</strong></div><div id="eventBuilderSummaryLines">${builderSummaryHTML(t,'event')}</div><button type="button" class="btn btn-ghost" onclick="submitBuiltEventRequest()">Envoyer une demande</button></aside></div>`;
  initScrollEffects();
}


// ===== EVENT BUILDER CALCULATION + UX FIX =====
// Final override: remove automatic-kit preparation and keep event calculations explicit.
function roundMoneyArty(v){return Math.round((Number(v)||0)*100)/100}
function getBuilderUnitPrice(kit){
  if(!kit)return 0;
  if(typeof getKitDisplayPrice==='function')return roundMoneyArty(getKitDisplayPrice(kit));
  return roundMoneyArty(kit.effectivePrice ?? kit.salePrice ?? kit.price ?? 0);
}
function selectedBuilderItems(state){
  return Object.entries(state.selected||{}).map(([id,qty])=>{
    const k=allKits.find(x=>String(x.id)===String(id));
    const q=Math.max(0,parseInt(qty)||0);
    return k&&q>0?{kit:k,qty:q,unitPrice:getBuilderUnitPrice(k),lineTotal:roundMoneyArty(getBuilderUnitPrice(k)*q)}:null;
  }).filter(Boolean);
}
function builderTotals(state,purpose){
  const items=selectedBuilderItems(state);
  const qty=items.reduce((s,i)=>s+i.qty,0);
  const subtotal=roundMoneyArty(items.reduce((s,i)=>s+i.lineTotal,0));
  const rule=bestBundleRule(qty,purpose||state.purpose||'group');
  const percent=rule?Math.max(0,Math.min(90,Number(rule.percent)||0)):0;
  const discount=roundMoneyArty(subtotal*percent/100);
  const hasText=!!String(state.customText||'').trim();
  const customTextFee=hasText?roundMoneyArty(Number(rule?.customTextFee ?? 12)||0):0;
  const total=roundMoneyArty(Math.max(0,subtotal-discount+customTextFee));
  return{items,qty,subtotal,rule,percent,customTextFee,discount,total};
}
function builderSummaryHTML(t,context){
  const selected=t.items.map(i=>`<div class="builder-summary-line"><span>${safeText(i.kit.name)} ×${i.qty}</span><strong>${I18n.currency(toMoney(i.lineTotal))}</strong></div>`).join('')||I18n.html('<p class="builder-muted">Aucun produit sélectionné.</p>');
  const label=context==='event'?I18n.t('Rabais événement'):I18n.t('Rabais quantité');
  return I18n.html`${selected}<hr><div class="builder-summary-line"><span>Sous-total</span><strong>${I18n.currency(toMoney(t.subtotal))}</strong></div><div class="builder-summary-line discount"><span>${t.rule?safeText(t.rule.label||label):label}</span><strong>${t.rule?'- $'+toMoney(t.discount):I18n.t('Aucun')}</strong></div>${t.customTextFee?I18n.html`<div class="builder-summary-line"><span>Texte personnalisé</span><strong>${I18n.currency(toMoney(t.customTextFee))}</strong></div>`:''}<div class="builder-total"><span>Total instantané</span><strong>${I18n.currency(toMoney(t.total))}</strong></div>`;
}
function eventNextAction(){
  if(eventBuilderState.step<3)return setEventStep(eventBuilderState.step+1);
  return addEventPackageToCart();
}
function renderEventBuilderPage(){
  const c=document.getElementById('eventBuilderPageContent');if(!c)return;
  const purpose=eventBuilderState.eventType==='wedding'?'wedding':'event';
  const t=builderTotals(eventBuilderState,purpose);
  const types=[['wedding',I18n.t('Mariage'),I18n.t('Une activité souvenir pour les invités')],['birthday',I18n.t('Anniversaire'),I18n.t('Une fête créative simple à organiser')],['corporate',I18n.t('Entreprise / équipe'),I18n.t('Team building moderne')],['family',I18n.t('Famille'),I18n.t('Moment chaleureux à la maison')],['friends',I18n.t('Entre amis'),I18n.t('Soirée peinture relax')],['kids',I18n.t('Enfants'),I18n.t('Activité facile et encadrée')]];
  const step1=I18n.html`<div class="event-builder-step"><h3>Choisissez le style d’événement</h3><div class="event-type-grid">${types.map(([id,title,sub])=>`<button type="button" class="event-type-card ${eventBuilderState.eventType===id?'active':''}" onclick="setEventType('${id}')"><span>${id==='wedding'?'💍':id==='birthday'?'🎂':id==='corporate'?'🏢':id==='family'?'🏡':id==='friends'?'🥂':'🎈'}</span><strong>${title}</strong><small>${sub}</small></button>`).join('')}</div></div>`;
  const step2=I18n.html`<div class="event-builder-step"><h3>Détails de l’événement</h3><p class="builder-muted">Entrez les informations de base. Le choix des kits se fait à l’étape suivante.</p><div class="modern-field-grid"><div class="modern-field-card"><label>Nom du contact</label><input value="${safeAttr(eventBuilderState.hostName||currentUser?.name||'')}" oninput="setEventHostName(this.value)" placeholder="Votre nom"></div><div class="modern-field-card"><label>Nombre d’invités</label><div class="modern-number-stepper"><button type="button" onclick="adjustEventGuests(-1)">−</button><input id="eventGuestsValue" type="number" min="1" value="${eventBuilderState.guests}" oninput="setEventGuests(this.value)"><button type="button" onclick="adjustEventGuests(1)">+</button></div></div><div class="modern-field-card"><label>Date souhaitée</label><input type="date" value="${safeAttr(eventBuilderState.date||'')}" onchange="setEventDate(this.value)"></div><div class="modern-field-card"><label>Lieu</label><input value="${safeAttr(eventBuilderState.location||'')}" oninput="setEventLocation(this.value)" placeholder="Adresse, ville ou à confirmer"></div></div></div>`;
  const step3=I18n.html`<div class="event-builder-step"><h3>Produits et personnalisation</h3><p class="builder-muted">Sélectionnez les produits et les quantités souhaités pour votre activité.</p><div class="builder-section-title"><h3>Choisir les produits</h3><span id="eventSelectedCount">${t.qty} kit${t.qty>1?'s':''}</span></div>${kitPickerHTMLPro(eventBuilderState,'event')}<div class="modern-field-grid"><div class="modern-field-card modern-text-card"><label>Texte personnalisé</label><input type="text" maxlength="90" value="${safeAttr(eventBuilderState.customText||'')}" placeholder="Ex: Mariage Anna & David · 12 juillet 2026" oninput="setEventCustomText(this.value)"><div class="souvenir-preview"><span>Aperçu</span><strong id="eventCustomTextPreview">${safeText(eventBuilderState.customText||I18n.t('Ex: Mariage Anna & David · 12 juillet 2026'))}</strong></div></div><div class="modern-field-card"><label>Notes spéciales</label><textarea oninput="setEventNotes(this.value)" placeholder="Ex: couleurs du mariage, livraison avant une date précise...">${safeText(eventBuilderState.notes||'')}</textarea></div></div></div>`;
  const stepHTML=eventBuilderState.step===1?step1:eventBuilderState.step===2?step2:step3;
  const actionText=eventBuilderState.step<3?I18n.t('Continuer →'):I18n.t('Ajouter au panier →');
  c.innerHTML=I18n.html`<div class="event-builder-hero event-builder-hero-polished"><div class="event-sparkle">✦</div><div><div class="section-tag">Expérience Arty</div><h2 class="section-heading">Créez votre <span class="accent">événement</span> en quelques clics</h2></div></div><div class="event-builder-progress"><button type="button" class="${eventBuilderState.step===1?'active':''}" onclick="setEventStep(1)">1. Style</button><button type="button" class="${eventBuilderState.step===2?'active':''}" onclick="setEventStep(2)">2. Détails</button><button type="button" class="${eventBuilderState.step===3?'active':''}" onclick="setEventStep(3)">3. Produits</button></div><div class="client-builder-layout"><section class="builder-main-card animated-builder builder-main-modern">${stepHTML}<div class="builder-nav-actions"><button type="button" class="btn btn-ghost" onclick="setEventStep(eventBuilderState.step-1)" ${eventBuilderState.step===1?'disabled style="opacity:.45"':''}>← Retour</button><button type="button" id="eventFinalActionBtn" class="btn ${eventBuilderState.step<3?'btn-teal':'btn-orange'}" onclick="eventNextAction()" ${eventBuilderState.step===3&&!t.qty?'disabled style="opacity:.55"':''}>${actionText}</button></div></section><aside class="builder-summary-card event-summary-card builder-summary-modern"><div class="summary-art-badge">${eventBuilderState.eventType==='wedding'?'💍':'🎨'}</div><h3>${safeText(eventTypeLabel(eventBuilderState.eventType))}</h3><div class="builder-summary-line"><span>Invités</span><strong>${eventBuilderState.guests}</strong></div><div class="builder-summary-line"><span>Date</span><strong>${eventBuilderState.date?safeText(eventBuilderState.date):'Flexible'}</strong></div><div id="eventBuilderSummaryLines">${builderSummaryHTML(t,'event')}</div><button type="button" class="btn btn-ghost" onclick="submitBuiltEventRequest()">Envoyer une demande</button></aside></div>`;
  initScrollEffects();
}
function addEventPackageToCart(){
  const purpose=eventBuilderState.eventType==='wedding'?'wedding':'event';
  const t=builderTotals(eventBuilderState,purpose);
  if(!t.qty)return showToast(I18n.t('Choisissez au moins un produit pour l’événement'),'error');
  cart.push({id:`event-package-${Date.now()}`,name:I18n.msg`Événement ${eventTypeLabel(eventBuilderState.eventType)} (${t.qty} kits)`,price:t.total,image:t.items[0]?.kit?.image||'photoacceuil.jpg',qty:1,type:'custom-event-package',customData:{kind:'event-package',eventType:eventBuilderState.eventType,eventLabel:eventTypeLabel(eventBuilderState.eventType),guests:eventBuilderState.guests,date:eventBuilderState.date,location:eventBuilderState.location,hostName:eventBuilderState.hostName||currentUser?.name||'',customText:eventBuilderState.customText||'',notes:eventBuilderState.notes||'',subtotal:t.subtotal,discount:t.discount,customTextFee:t.customTextFee,discountRule:t.rule||null,items:t.items.map(i=>({kitId:i.kit.id,name:i.kit.name,qty:i.qty,unitPrice:i.unitPrice,lineTotal:i.lineTotal}))}});
  saveCart();updateCartUI();showToast(I18n.t('Événement ajouté au panier'),'success');setTimeout(()=>goToCheckout(),250);
}


// ===== COMPLETE CUSTOMER ACCOUNT EXPERIENCE =====
let profileOrders=[],profilePrivateEvents=[],profileBookings=[],profileSupportRequests=[],profileActiveTab='orders',adminSupportRequests=[];

function profileIcon(type){
  const paths={
    orders:'<path d="M5 7.5 12 4l7 3.5v9L12 20l-7-3.5z"></path><path d="m5 7.5 7 3.5 7-3.5M12 11v9"></path>',
    calendar:'<rect x="3" y="5" width="18" height="16" rx="3"></rect><path d="M8 3v4M16 3v4M3 10h18"></path>',
    support:'<path d="M4 14v-2a8 8 0 0 1 16 0v2"></path><path d="M4 14h3v6H5a2 2 0 0 1-2-2v-2a2 2 0 0 1 1-2ZM20 14h-3v6h2a2 2 0 0 0 2-2v-2a2 2 0 0 0-1-2ZM17 20c-1 1-2.5 1.5-5 1.5"></path>',
    settings:'<circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.6v-.2h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z"></path>',
    truck:'<path d="M3 6h11v10H3zM14 10h4l3 3v3h-7z"></path><circle cx="7" cy="18" r="2"></circle><circle cx="18" cy="18" r="2"></circle>',
    lock:'<rect x="4" y="10" width="16" height="11" rx="3"></rect><path d="M8 10V7a4 4 0 0 1 8 0v3"></path>',
    user:'<circle cx="12" cy="8" r="4"></circle><path d="M4 21a8 8 0 0 1 16 0"></path>',
    location:'<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"></path><circle cx="12" cy="10" r="2.5"></circle>',
    receipt:'<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"></path><path d="M9 8h6M9 12h6"></path>',
    logout:'<path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5M14 8l4 4-4 4M18 12H8"></path>'
  };
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[type]||paths.user}</svg>`;
}
function profileDate(value,withTime=false){
  if(!value)return '—';
  const date=new Date(value);if(Number.isNaN(date.getTime()))return safeText(value);
  return date.toLocaleDateString(I18n.locale(),withTime?{day:'numeric',month:'long',year:'numeric',hour:'2-digit',minute:'2-digit'}:{day:'numeric',month:'long',year:'numeric'});
}
function profileStatusMeta(status){
  const key=String(status||'').toLowerCase();
  const map={
    'en attente de paiement':{label:I18n.t('En attente de paiement'),className:'pending',step:0},
    'payée':{label:I18n.t('Paiement confirmé'),className:'paid',step:1},
    'préparation':{label:I18n.t('En préparation'),className:'preparing',step:2},
    'expédiée':{label:I18n.t('Expédiée'),className:'shipped',step:3},
    'livrée':{label:I18n.t('Livrée'),className:'delivered',step:4},
    'annulée':{label:I18n.t('Annulée'),className:'cancelled',step:0},
    'remboursée':{label:I18n.t('Remboursée'),className:'refunded',step:0}
  };
  return map[key]||{label:status||I18n.t('Commande reçue'),className:'pending',step:0};
}
function profileOrderProgress(order,compact=false){
  const meta=profileStatusMeta(order.status);
  if(['cancelled','refunded'].includes(meta.className))return `<div class="account-order-alert ${meta.className}">${meta.label}</div>`;
  const steps=[I18n.t('Commande reçue'),I18n.t('Paiement'),I18n.t('Préparation'),I18n.t('Expédition'),I18n.t('Livraison')];
  return `<div class="account-order-progress ${compact?'compact':''}">${steps.map((label,index)=>`<div class="account-progress-step ${index<meta.step?'complete':index===meta.step?'current':''}"><span></span>${compact?'':`<small>${label}</small>`}</div>`).join('')}</div>`;
}
async function loadProfileAccount(){
  const r=await artyFetch('/api/users/me',{headers:authH()});if(!r.ok)throw new Error(I18n.t('Compte indisponible'));
  currentUser=await r.json();localStorage.setItem('arty_user',JSON.stringify(currentUser));updateAuthUI();
}
async function loadProfileOrders(){try{const r=await artyFetch('/api/orders/mine',{headers:authH()});if(!r.ok)throw new Error();profileOrders=await r.json()}catch{profileOrders=[]}}
async function loadProfilePrivateEvents(){try{const r=await artyFetch('/api/event-requests/mine',{headers:authH()});if(!r.ok)throw new Error();profilePrivateEvents=await r.json()}catch{profilePrivateEvents=[]}}
async function loadProfileBookings(){try{const r=await artyFetch('/api/bookings/mine',{headers:authH()});if(!r.ok)throw new Error();profileBookings=await r.json()}catch{profileBookings=[]}}
async function loadProfileSupport(){try{const r=await artyFetch('/api/support-requests/mine',{headers:authH()});if(!r.ok)throw new Error();profileSupportRequests=await r.json()}catch{profileSupportRequests=[]}}

async function renderProfilePage(){
  const c=document.getElementById('profilePageContent');if(!c||!currentUser)return;
  try{await loadProfileAccount()}catch{}
  const av=currentUser.picture?`<img src="${safeAttr(currentUser.picture)}" alt="">`:safeText(String(currentUser.name||'A').charAt(0).toUpperCase());
  const provider=currentUser.provider==='google'?'Google':I18n.t('Courriel et mot de passe');
  const memberSince=currentUser.createdAt?profileDate(currentUser.createdAt):'';
  const address=currentUser.defaultAddress||{};
  c.innerHTML=I18n.html`
    <div class="account-heading"><div><span class="account-kicker">Mon compte ARTY</span><h1>Bonjour, ${safeText(String(currentUser.name||'').split(' ')[0])}</h1><p>Gérez vos commandes, vos réservations et vos informations personnelles.</p></div><button type="button" class="account-logout" onclick="logout()">${profileIcon('logout')}<span>Déconnexion</span></button></div>
    <div class="account-layout">
      <aside class="account-sidebar">
        <div class="account-identity"><div class="account-avatar">${av}</div><strong>${safeText(currentUser.name)}</strong><span>${safeText(currentUser.email)}</span>${memberSince?I18n.html`<small>Membre depuis ${memberSince}</small>`:''}</div>
        <nav class="account-nav" aria-label="Navigation du compte">
          <button type="button" class="account-nav-button" data-profile-tab="orders" onclick="switchProfileTab('orders')">${profileIcon('orders')}<span>Mes commandes</span><b id="profileOrderCount">0</b></button>
          <button type="button" class="account-nav-button" data-profile-tab="bookings" onclick="switchProfileTab('bookings')">${profileIcon('calendar')}<span>Mes réservations</span></button>
          <button type="button" class="account-nav-button" data-profile-tab="support" onclick="switchProfileTab('support')">${profileIcon('support')}<span>Service à la clientèle</span><b id="profileSupportCount">0</b></button>
          <button type="button" class="account-nav-button" data-profile-tab="settings" onclick="switchProfileTab('settings')">${profileIcon('settings')}<span>Paramètres</span></button>
        </nav>
        <div class="account-connection">${profileIcon('lock')}<div><small>Connexion</small><strong>${safeText(provider)}</strong></div></div>
      </aside>
      <main class="account-main">
        <section class="account-panel" id="panel-orders" data-account-panel="orders"><div class="account-panel-head"><div><span>Commandes</span><h2>Suivi de vos achats</h2><p>Consultez vos commandes, événements privés, paiements et détails de livraison.</p></div><button type="button" class="btn btn-orange btn-sm" onclick="navigate('#/paintings')">Magasiner</button></div><div class="account-summary-grid" id="profileOrderSummary"></div><div id="ordersWrap" class="account-order-list"><div class="account-loading"></div><div class="account-loading"></div></div><section id="profileSalesQuotes" class="account-private-event-section" hidden></section><div class="account-private-event-section"><div class="account-card-title">${profileIcon('calendar')}<div><h3>Événements privés & devis</h3><p>Retrouvez vos demandes, créations, devis et paiements d’événements privés.</p></div></div><div id="privateEventPurchasesWrap" class="account-private-event-list"><div class="account-loading"></div></div></div></section>
        <section class="account-panel" id="panel-bookings" data-account-panel="bookings"><div class="account-panel-head"><div><span>Réservations</span><h2>Vos activités ARTY</h2><p>Retrouvez les événements et le nombre de places réservées.</p></div><button type="button" class="btn btn-orange btn-sm" onclick="navigate('#/party')">Voir les événements</button></div><div id="bookingsWrap" class="account-booking-list"><div class="account-loading"></div></div></section>
        <section class="account-panel" id="panel-support" data-account-panel="support"><div class="account-panel-head"><div><span>Service à la clientèle</span><h2>Comment pouvons-nous vous aider?</h2><p>Envoyez une demande et suivez la réponse directement dans votre compte.</p></div></div><div class="account-support-layout"><form class="account-form-card" onsubmit="submitProfileSupport(event)"><div class="account-card-title">${profileIcon('support')}<div><h3>Nouvelle demande</h3><p>Donnez-nous les informations nécessaires pour vous aider.</p></div></div><div class="account-form-grid"><div class="form-group"><label>Sujet</label><select id="supportTopic"><option value="commande">Commande</option><option value="livraison">Livraison</option><option value="produit">Produit</option><option value="paiement">Paiement</option><option value="événement">Événement</option><option value="autre">Autre</option></select></div><div class="form-group"><label>Commande concernée</label><select id="supportOrderId"><option value="">Aucune commande</option></select></div></div><div class="form-group"><label>Objet de la demande</label><input id="supportSubject" maxlength="120" placeholder="Ex: Question concernant la livraison"></div><div class="form-group"><label>Message</label><textarea id="supportMessage" maxlength="2400" placeholder="Expliquez-nous votre demande"></textarea></div><button class="btn btn-orange" id="supportSubmitButton" type="submit">Envoyer la demande</button></form><div class="account-support-history"><div class="account-card-title">${profileIcon('receipt')}<div><h3>Vos demandes</h3><p>Consultez leur statut et les réponses reçues.</p></div></div><div id="supportRequestsWrap"><div class="account-loading"></div></div></div></div></section>
        <section class="account-panel" id="panel-settings" data-account-panel="settings"><div class="account-panel-head"><div><span>Paramètres</span><h2>Informations du compte</h2><p>Gardez vos coordonnées et votre adresse de livraison à jour.</p></div></div><div class="account-settings-grid"><form class="account-form-card account-settings-primary" onsubmit="updateProfile(event)"><div class="account-card-title">${profileIcon('user')}<div><h3>Profil et livraison</h3><p>Ces renseignements simplifient vos prochaines commandes.</p></div></div><div class="account-form-grid"><div class="form-group"><label>Nom complet</label><input id="profileName" value="${safeAttr(currentUser.name||'')}" autocomplete="name"></div><div class="form-group"><label>Téléphone</label><input id="profilePhone" value="${safeAttr(currentUser.phone||'')}" autocomplete="tel" placeholder="Numéro de téléphone"></div></div><div class="form-group"><label>Courriel</label><input value="${safeAttr(currentUser.email||'')}" disabled></div><div class="form-group"><label>Adresse</label><input id="profileAddress" value="${safeAttr(address.line1||'')}" autocomplete="street-address" placeholder="Numéro, rue, appartement"></div><div class="account-form-grid"><div class="form-group"><label>Ville</label><input id="profileCity" value="${safeAttr(address.city||'')}" autocomplete="address-level2"></div><div class="form-group"><label>Province</label><input id="profileProvince" value="${safeAttr(address.province||'QC')}" autocomplete="address-level1"></div><div class="form-group"><label>Code postal</label><input id="profilePostal" value="${safeAttr(address.postal||'')}" autocomplete="postal-code"></div><div class="form-group"><label>Pays</label><input id="profileCountry" value="${safeAttr(address.country||'Canada')}" autocomplete="country-name"></div></div><button class="btn btn-orange" id="profileSaveButton" type="submit">Enregistrer les modifications</button>${window.ArtyLegalLinks?.links(['privacy','privacy-request'])||''}</form><div class="account-settings-stack"><section class="account-form-card"><div class="account-card-title">${profileIcon('lock')}<div><h3>Sécurité et connexion</h3><p>Votre compte est connecté avec ${safeText(provider)}.</p></div></div>${(currentUser.provider==='local'||currentUser.linkedProviders?.includes('local'))?I18n.html`<div class="form-group"><label>Mot de passe actuel</label><div class="account-password-field"><input type="password" id="pCurPw" autocomplete="current-password"><button type="button" onclick="togglePasswordField('pCurPw',this)">Voir</button></div></div><div class="form-group"><label>Nouveau mot de passe</label><div class="account-password-field"><input type="password" id="pNewPw" autocomplete="new-password"><button type="button" onclick="togglePasswordField('pNewPw',this)">Voir</button></div></div><div class="form-group"><label>Confirmer le nouveau mot de passe</label><input type="password" id="pNewPwConfirm" autocomplete="new-password"></div><p class="account-security-note">Laissez les champs vides pour conserver votre mot de passe actuel.</p>`:currentUser.googleLinked?I18n.html`<div class="account-provider-card"><div class="account-provider-mark">G</div><div><strong>Compte Google connecté</strong><span>La sécurité du mot de passe est gérée par Google.</span></div></div>`:''}${renderProfileGoogleLink()}</section><section class="account-form-card account-session-card"><div class="account-card-title">${profileIcon('logout')}<div><h3>Session active</h3><p>Vous êtes actuellement connecté sur cet appareil.</p></div></div><button type="button" class="btn btn-ghost" onclick="logout()">Se déconnecter</button></section></div></div></section>
      </main>
    </div>
    <div class="account-order-modal" id="profileOrderModal" hidden><button type="button" class="account-modal-backdrop" onclick="closeProfileOrder()" aria-label="Fermer"></button><section class="account-order-sheet" role="dialog" aria-modal="true" aria-labelledby="profileOrderTitle"><button type="button" class="account-sheet-close" onclick="closeProfileOrder()" aria-label="Fermer">×</button><div id="profileOrderDetail"></div></section></div>`;
  await Promise.all([loadProfileOrders(),loadProfilePrivateEvents(),loadProfileBookings(),loadProfileSupport()]);
  renderProfileOrders();renderProfileBookings();renderProfileSupport();switchProfileTab(profileActiveTab);
}
function switchProfileTab(tab){
  profileActiveTab=['orders','bookings','support','settings'].includes(tab)?tab:'orders';
  document.querySelectorAll('[data-profile-tab]').forEach(button=>button.classList.toggle('active',button.dataset.profileTab===profileActiveTab));
  document.querySelectorAll('[data-account-panel]').forEach(panel=>panel.classList.toggle('active',panel.dataset.accountPanel===profileActiveTab));
  if(profileActiveTab==='settings')initProfileGoogleLink();
}
function switchPTab(tab){switchProfileTab(tab)}
function profilePrivateEventPathLabel(path){return {proposal:I18n.language()==='en'?'Updated proposal':'Proposition mise à jour',inventory:I18n.t('Kits du catalogue'),custom:I18n.t('Création Studio personnalisée'),expert:I18n.t('Accompagnement expert')}[path]||I18n.t('Événement privé')}
function profilePrivateQuoteMeta(request){
  if(request.quoteRefundStatus==='refunded'||request.quoteRefundStatus==='partial_refund'||request.quoteRefundStatus==='refund_pending'||request.paymentStatus==='refunded'||request.paymentStatus==='refund_pending')return privateEventPaymentMeta(request);
  const en=I18n.language()==='en';
  if(request.confirmedAt&&request.paymentStatus==='paid')return {label:en?'Event confirmed':'Événement confirmé',className:'paid'};
  if(request.paymentStatus==='paid')return privateEventPaymentMeta(request);
  const stages={sent:['À accepter','Awaiting acceptance'],viewed:['À accepter','Awaiting acceptance'],modification_requested:['Modification demandée','Changes requested'],accepted:['Contrat accepté','Agreement accepted'],payment_pending:['Paiement en attente','Payment pending'],declined:['Devis refusé','Proposal declined'],cancelled:['Devis annulé','Proposal cancelled']};
  if(request.paymentStatus==='processing')return {label:en?'Payment processing':'Paiement en cours',className:'pending'};
  if(request.quoteExpiresAt&&Date.parse(request.quoteExpiresAt)<=Date.now()&&!['declined','cancelled'].includes(request.agreementStage))return {label:en?'Quote expired':'Devis expiré',className:'pending'};
  const stage=stages[request.agreementStage];return stage?{label:stage[en?1:0],className:'pending'}:privateEventPaymentMeta(request);
}
function profilePrivateQuoteActions(request){
  const en=I18n.language()==='en',id=safeAttr(request.id);
  return (request.quoteLinkAvailable?'<button type="button" data-profile-quote-open="'+id+'">'+(request.acceptedAt&&!['paid','refund_pending','refunded'].includes(request.paymentStatus)?(en?'View payment':'Voir le paiement'):(en?'View proposal':'Voir le devis'))+'</button>':'')+
    (request.quoteDocumentAvailable?'<button type="button" data-profile-quote-pdf="'+id+'">'+(request.acceptedAt?(en?'Download agreement':'Télécharger le contrat'):(en?'Download proposal':'Télécharger le devis'))+'</button>':'');
}
function bindProfilePrivateQuoteActions(root){
  root.querySelectorAll('[data-profile-quote-open]').forEach(button=>button.addEventListener('click',async()=>{
    button.disabled=true;
    try{
      const response=await artyFetch('/api/event-requests/'+encodeURIComponent(button.dataset.profileQuoteOpen)+'/quote-link',{headers:authH()});
      if(!response.ok)throw new Error();
      const data=await response.json();
      if(!/^#\/event-quote\/[a-zA-Z0-9_-]{16,160}$/.test(data.path||''))throw new Error();
      closeProfileOrder();navigate(data.path);
    }catch{showToast(I18n.language()==='en'?'This quote is no longer available. Contact Arty for assistance.':'Ce devis n’est plus disponible. Contactez Arty.','error');}
    finally{button.disabled=false;}
  }));
  root.querySelectorAll('[data-profile-quote-pdf]').forEach(button=>button.addEventListener('click',async()=>{
    button.disabled=true;
    try{
      const response=await artyFetch('/api/event-requests/'+encodeURIComponent(button.dataset.profileQuotePdf)+'/agreement.pdf?lang='+I18n.language(),{headers:authH()});
      if(!response.ok)throw new Error();
      window.ArtyAgreements.saveBlob(await response.blob(),'arty-event-agreement.pdf');
    }catch{showToast(I18n.language()==='en'?'The agreement is unavailable.':'Le contrat est indisponible.','error');}
    finally{button.disabled=false;}
  }));
}
function renderProfilePrivateEvents(){
  const wrap=document.getElementById('privateEventPurchasesWrap');if(!wrap)return;
  if(!profilePrivateEvents.length){wrap.innerHTML=I18n.html`<div class="account-empty compact">${profileIcon('calendar')}<h3>Aucun événement privé</h3><p>Vos demandes et devis privés apparaîtront ici.</p></div>`;return}
  wrap.innerHTML=profilePrivateEvents.map(request=>{
    const paymentMeta=profilePrivateQuoteMeta(request),preview=request.customKit?.paintedPreview||(request.inventoryItems||[])[0]?.image||'logoarty.png';
    return I18n.html`<article class="account-order-card account-private-event-row"><div class="account-order-card-main"><img src="${safeAttr(preview)}" alt=""><div class="account-order-copy"><div class="account-order-topline"><span>${safeText(request.reference||I18n.t('Événement privé'))}</span><span class="account-status ${paymentMeta.className}">${safeText(paymentMeta.label)}</span></div><h3>${safeText(request.eventType||I18n.t('Événement privé'))}</h3><p>${safeText(request.preferredDate||I18n.t('Date à confirmer'))} · ${Number(request.guests)||1} personne${Number(request.guests)>1?'s':''} · ${safeText(profilePrivateEventPathLabel(request.servicePath))}</p></div><div class="account-order-actions">${Number(request.quoteAmount)>0?`<strong>${I18n.currency(toMoney(Number(request.quoteRefundedTotal)>0?request.quoteNetPaid:request.quoteAmount))}</strong>${Number(request.quoteRefundedTotal)>0?`<small class="account-refund-summary">${I18n.t('Remboursé')}: ${I18n.currency(toMoney(request.quoteRefundedTotal))}</small>`:''}`:''}<button type="button" onclick="viewProfilePrivateEvent('${safeAttr(request.id)}')">${safeText(I18n.t('Voir les détails'))}</button>${profilePrivateQuoteActions(request)}</div></div></article>`;
  }).join('');
  bindProfilePrivateQuoteActions(wrap);
}
function viewProfilePrivateEvent(eventId){
  const request=profilePrivateEvents.find(item=>String(item.id)===String(eventId)),modal=document.getElementById('profileOrderModal'),detail=document.getElementById('profileOrderDetail');if(!request||!modal||!detail)return;
  const paymentMeta=profilePrivateQuoteMeta(request),paid=['paid','refund_pending','refunded'].includes(String(request.paymentStatus||'')),address=request.address||{};
  const items=(request.inventoryItems||[]).map(item=>I18n.html`<div class="account-detail-item"><img src="${safeAttr(item.image||'logoarty.png')}" alt=""><div><strong>${safeText(item.name)}</strong><span>Quantité : ${Number(item.quantity)||1}</span></div></div>`).join('');
  const custom=request.customKit?I18n.html`<div class="account-detail-item">${request.customKit.paintedPreview?`<img src="${safeAttr(request.customKit.paintedPreview)}" alt="">`:`<img src="logoarty.png" alt="">`}<div><strong>${safeText(request.customKit.productLabel||I18n.t('Création personnalisée'))}</strong><small>${safeText([request.customKit.sizeLabel,request.customKit.orientation].filter(Boolean).join(' · '))}</small><span>Quantité : ${Number(request.customKit.quantity)||1}</span></div></div>`:'';
  const taxLines=(request.quoteTaxLines||[]).map(line=>I18n.html`<div><span>${safeText(line.label)} ${Number(line.rate)||0}%</span><strong>${I18n.currency(toMoney(line.amount))}</strong></div>`).join('');
  detail.innerHTML=I18n.html`<div class="account-detail-head"><span>${safeText(request.reference||I18n.t('Événement privé'))}</span><h2 id="profileOrderTitle">${safeText(request.eventType||I18n.t('Événement privé'))}</h2><div><small>Demande créée le ${profileDate(request.createdAt)}</small><b class="account-status ${paymentMeta.className}">${safeText(paymentMeta.label)}</b></div></div>
    <div class="account-private-event-facts account-private-event-modal-facts"><div><small>Date</small><strong>${safeText([request.preferredDate,request.eventTime].filter(Boolean).join(' · ')||I18n.t('À confirmer'))}</strong></div><div><small>Participants</small><strong>${Number(request.guests)||1}</strong></div><div><small>Solution</small><strong>${safeText(profilePrivateEventPathLabel(request.servicePath))}</strong></div></div>
    <div class="account-detail-grid"><section><h3>${I18n.t('Détails de l’événement')}</h3><div class="account-detail-items">${items}${custom}${!items&&!custom&&request.expertBrief?`<div class="account-private-event-brief">${safeText(request.expertBrief)}</div>`:''}</div>
    ${request.quoteDescription?`<div class="account-private-event-brief"><strong>${I18n.t('Détails du devis')}</strong><p>${safeText(request.quoteDescription)}</p></div>`:''}
    ${Number(request.quoteAmount)>0?`<div class="account-detail-totals"><div><span>${I18n.t('Sous-total')}</span><strong>${I18n.currency(toMoney(request.quoteSubtotal))}</strong></div><div><span>${I18n.t('Livraison / déplacement')}</span><strong>${I18n.currency(toMoney(request.quoteShipping))}</strong></div>${Number(request.quoteDiscount)>0?`<div><span>${I18n.t('Rabais')}</span><strong>− ${I18n.currency(toMoney(request.quoteDiscount))}</strong></div>`:''}${taxLines}<div class="total"><span>${I18n.t(['paid','refund_pending','refunded'].includes(request.paymentStatus)?'Total payé':'Total à payer')}</span><strong>${I18n.currency(toMoney(request.quoteAmount))}</strong></div>${Number(request.quoteRefundedTotal)>0?`<div class="discount"><span>${I18n.t('Remboursé')}</span><strong>− ${I18n.currency(toMoney(request.quoteRefundedTotal))}</strong></div>`:''}${Number(request.quoteRefundPendingTotal)>0?`<div><span>${I18n.t('Remboursement en cours')}</span><strong>${I18n.currency(toMoney(request.quoteRefundPendingTotal))}</strong></div>`:''}${Number(request.quoteRefundedTotal)>0?`<div class="total"><span>${I18n.t('Montant net')}</span><strong>${I18n.currency(toMoney(request.quoteNetPaid))}</strong></div>`:''}</div>${(request.refunds||[]).length?`<div class="account-private-event-refunds"><strong>${I18n.t('Historique des remboursements')}</strong>${request.refunds.map(refund=>`<div><span>${profileDate(refund.completedAt||refund.createdAt,true)} · ${safeText(refund.reason||I18n.t('Remboursement'))}</span><strong>− ${I18n.currency(toMoney(refund.amount))}</strong></div>`).join('')}</div>`:''}`:''}</section>
    <aside><div class="account-detail-address">${profileIcon('location')}<div><span>${I18n.t('Lieu de l’événement')}</span><strong>${safeText(address.line1||request.location||I18n.t('À confirmer'))}</strong><p>${safeText([address.city,address.province,address.postal].filter(Boolean).join(', '))}<br>${safeText(address.country||'')}</p></div></div>${paid&&request.paidAt?`<div class="account-detail-help"><h3>${safeText(paymentMeta.label)}</h3><p>${I18n.t('Payé le')} ${profileDate(request.paidAt,true)}${Number(request.quoteRefundedTotal)>0?` · ${I18n.t('Remboursé')}: ${I18n.currency(toMoney(request.quoteRefundedTotal))}`:''}</p></div>`:''}<div class="profile-quote-documents">${profilePrivateQuoteActions(request)}</div></aside></div>`;
  bindProfilePrivateQuoteActions(detail);
  modal.hidden=false;document.body.style.overflow='hidden';
}
async function downloadProfileQuote(path,filename){
  try{
    const response=await artyFetch(path,{headers:authH()});
    if(!response.ok)throw new Error();
    window.ArtyAgreements.saveBlob(await response.blob(),filename);
  }catch{showToast(I18n.language()==='en'?'Could not download this document.':'Impossible de télécharger ce document.','error');}
}
async function renderProfileSalesQuotes(wrap){
  const userId=currentUser?.id;
  if(!userId||!wrap)return;
  try{
    const response=await artyFetch('/api/users/quotes',{headers:authH()});
    if(!response.ok)return;
    const rows=await response.json();
    if(!Array.isArray(rows)||currentUser?.id!==userId||!wrap.isConnected)return;
    const en=I18n.language()==='en';
    const T=(english,french)=>en?english:french;
    const labels={
      issued:T('Awaiting your decision','En attente de votre décision'),accepted:T('Accepted','Accepté'),
      declined:T('Declined','Refusé'),expired:T('Expired','Expiré'),paid:T('Payment received','Paiement reçu'),
      pending:T('Payment pending','Paiement en attente'),refunded:T('Refunded','Remboursé'),
      cancelled:T('Checkout expired','Paiement expiré'),awaiting_payment:T('Shipping after payment','Livraison après le paiement'),
      awaiting_shipment:T('Awaiting shipment','En attente d’expédition'),preparing:T('Preparing shipment','Préparation de l’expédition'),
      shipped:T('Shipped','Expédiée'),delivered:T('Delivered','Livrée'),
    };
    wrap.replaceChildren();
    wrap.hidden=!rows.length;
    if(!rows.length)return;
    const title=document.createElement('h3');
    title.textContent=T('Sales quotes','Devis commerciaux');
    wrap.append(title);
    const list=document.createElement('div');
    list.className='account-order-list';
    wrap.append(list);
    for(const row of rows){
      if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.id))continue;
      const card=document.createElement('article');
      card.className='account-order-card account-sales-quote';
      const content=document.createElement('div');
      content.className='account-order-copy';
      const name=document.createElement('h3');
      name.textContent=row.title;
      const status=document.createElement('p');
      const payment=row.payment?.state;
      const partial=payment==='paid'&&Number(row.payment?.refundedCents)>0;
      const delivery=row.order?.state==='cancelled'?T('Shipment cancelled','Expédition annulée'):
        row.order?.state==='refunded'?'':labels[row.order?.state];
      const quoteStatus=row.status==='issued'&&row.changeRequested?T('Changes requested','Modifications demandées'):labels[row.status];
      const paymentDue=row.status==='accepted'&&row.pipeline==='product'&&payment==='none';
      status.textContent=[quoteStatus,partial?T('Partially refunded','Partiellement remboursé'):labels[payment],
        paymentDue?(row.expired?T('Payment window expired','Délai de paiement expiré'):labels.pending):'',delivery].filter(Boolean).join(' · ');
      content.append(name,status);
      if(row.status==='issued'){
        const expiry=document.createElement('p');
        expiry.textContent=T('Valid through ','Valide jusqu’au ')+profileDate(row.expiresOn);
        content.append(expiry);
      }
      const actions=document.createElement('div');
      actions.className='account-order-actions';
      const amount=document.createElement('strong');
      amount.textContent=I18n.currency(toMoney(row.totalCents/100));
      const detail=document.createElement('a');
      detail.className='btn btn-ghost btn-sm';
      detail.href='/sales-quote.html?accountQuote='+row.id;
      detail.textContent=T('Open quote','Ouvrir le devis');
      const pdf=document.createElement('button');
      pdf.type='button';
      pdf.textContent=row.status==='accepted'?T('Download agreement','Télécharger le contrat'):T('Download quote','Télécharger le devis');
      pdf.onclick=()=>downloadProfileQuote('/api/users/quotes/'+row.id+'/pdf','Arty-'+row.id+'.pdf');
      actions.append(amount,detail,pdf);
      if(row.order&&profileOrders.some(order=>String(order.id)===row.order.id)){
        const tracking=document.createElement('button');
        tracking.type='button';
        tracking.textContent=row.order.state?T('View order and tracking','Voir la commande et le suivi'):
          T('View order','Voir la commande');
        tracking.onclick=()=>viewProfileOrder(row.order.id);
        actions.append(tracking);
      }
      card.append(content,actions);
      list.append(card);
    }
  }catch{}
}
function renderProfileOrders(){
  const wrap=document.getElementById('ordersWrap'),summary=document.getElementById('profileOrderSummary');if(!wrap||!summary)return;
  const active=profileOrders.filter(order=>!['livrée','annulée','remboursée'].includes(String(order.status||'').toLowerCase())).length;
  const paidPrivate=profilePrivateEvents.filter(request=>['paid','refund_pending','refunded'].includes(String(request.paymentStatus||''))||Number(request.quoteRefundedTotal)>0);
  const total=profileOrders.reduce((sum,order)=>sum+Math.max(0,Number(order.total||0)-Number(order.refundedTotal||0)),0)+paidPrivate.reduce((sum,request)=>sum+Number(request.quoteNetPaid??request.quoteAmount??0),0);
  const purchaseCount=profileOrders.length+paidPrivate.length;
  summary.innerHTML=I18n.html`<div class="account-summary-card">${profileIcon('orders')}<div><span>Achats</span><strong>${purchaseCount}</strong></div></div><div class="account-summary-card">${profileIcon('truck')}<div><span>Commandes en cours</span><strong>${active}</strong></div></div><div class="account-summary-card">${profileIcon('receipt')}<div><span>Total des achats</span><strong>${I18n.currency(toMoney(total))}</strong></div></div>`;
  const count=document.getElementById('profileOrderCount');if(count)count.textContent=purchaseCount;
  if(!profileOrders.length){wrap.innerHTML=I18n.html`<div class="account-empty compact">${profileIcon('orders')}<h3>Aucune commande de boutique</h3><p>Vos commandes de kits apparaîtront ici.</p></div>`}
  else wrap.innerHTML=profileOrders.map(order=>{const meta=profileStatusMeta(order.status),items=Array.isArray(order.items)?order.items:[],first=items[0]||{},more=Math.max(0,items.length-1);return I18n.html`<article class="account-order-card"><div class="account-order-card-main"><img src="${safeAttr(first.image||'logoarty.png')}" alt=""><div class="account-order-copy"><div class="account-order-topline"><span>Commande ${safeText(order.id)}</span><span class="account-status ${meta.className}">${safeText(meta.label)}</span></div><h3>${safeText(first.name||I18n.t('Commande ARTY'))}${more?I18n.html` <small>+ ${more} autre${more>1?'s':''}</small>`:''}</h3><p>${profileDate(order.createdAt)} · ${items.reduce((sum,item)=>sum+(Number(item.qty)||1),0)} article${items.length>1?'s':''}</p>${profileOrderProgress(order,true)}</div><div class="account-order-actions"><strong>${I18n.currency(toMoney(order.total))}</strong><button type="button" onclick="viewProfileOrder('${safeAttr(order.id)}')">Voir la commande</button></div></div></article>`}).join('');
  void renderProfileSalesQuotes(document.getElementById('profileSalesQuotes'));
  renderProfilePrivateEvents();
}
function renderProfileBookings(){
  const wrap=document.getElementById('bookingsWrap');if(!wrap)return;
  if(!profileBookings.length){wrap.innerHTML=I18n.html`<div class="account-empty">${profileIcon('calendar')}<h3>Aucune réservation</h3><p>Réservez une activité ARTY et retrouvez-la ensuite dans votre compte.</p><button class="btn btn-orange" onclick="navigate('#/party')">Voir les événements</button></div>`;return}
  wrap.innerHTML=profileBookings.map(booking=>{const event=booking.event||{};return I18n.html`<article class="account-booking-card"><div class="account-booking-date"><strong>${event.date?new Date(event.date+'T00:00:00').toLocaleDateString(I18n.locale(),{day:'2-digit'}):'—'}</strong><span>${event.date?new Date(event.date+'T00:00:00').toLocaleDateString(I18n.locale(),{month:'short'}):''}</span></div><div><span class="account-booking-label">Réservation ${safeText(I18n.status(booking.status||'confirmée'))}</span><h3>${safeText(event.title||I18n.t('Événement ARTY'))}</h3><p>${safeText(event.time||I18n.t('Heure à confirmer'))} · ${Number(booking.guests)||1} personne${Number(booking.guests)>1?'s':''}</p></div><button type="button" onclick="navigate('#/party')">Voir les événements</button></article>`}).join('');
}
function supportStatusMeta(status){const map={nouvelle:[I18n.t('Nouvelle'),'new'],'en cours':[I18n.t('En cours'),'progress'],'répondue':[I18n.t('Répondue'),'answered'],'fermée':[I18n.t('Fermée'),'closed']};const value=map[String(status||'').toLowerCase()]||[status||I18n.t('Nouvelle'),'new'];return{label:value[0],className:value[1]}}
function renderProfileSupport(){
  const orderSelect=document.getElementById('supportOrderId'),wrap=document.getElementById('supportRequestsWrap');if(!orderSelect||!wrap)return;
  orderSelect.innerHTML=I18n.html`<option value="">Aucune commande</option>${profileOrders.map(order=>`<option value="${safeAttr(order.id)}">${safeText(order.id)} · ${profileDate(order.createdAt)}</option>`).join('')}`;
  const openCount=profileSupportRequests.filter(request=>request.status!=='fermée').length,count=document.getElementById('profileSupportCount');if(count)count.textContent=openCount;
  if(!profileSupportRequests.length){wrap.innerHTML=I18n.html('<div class="account-support-empty"><p>Aucune demande envoyée.</p></div>');return}
  wrap.innerHTML=profileSupportRequests.map(request=>{
    const meta=supportStatusMeta(request.status),messages=Array.isArray(request.messages)&&request.messages.length?request.messages:[{role:'customer',body:request.message,at:request.createdAt},{role:'staff',body:request.adminReply,at:request.repliedAt||request.updatedAt}].filter(x=>x.body);
    const thread=messages.map(message=>`<div class="account-support-thread-message ${message.role==='staff'?'staff':'customer'}"><div><strong>${message.role==='staff'?safeText(I18n.t('Équipe ARTY')):safeText(I18n.t('Vous'))}</strong><small>${profileDate(message.at,true)}</small></div><p>${safeText(message.body)}</p></div>`).join('');
    return `<article class="account-ticket account-ticket-thread"><div class="account-ticket-head"><div><span>${safeText(request.id)}</span><small>${profileDate(request.createdAt)}</small></div><b class="account-ticket-status ${meta.className}">${safeText(meta.label)}</b></div><h4>${safeText(request.subject)}</h4>${request.orderId?I18n.html`<span class="account-ticket-order">Commande ${safeText(request.orderId)}</span>`:''}<div class="account-support-thread">${thread}</div>${request.status!=='fermée'?`<div class="account-support-customer-reply"><textarea id="supportCustomerReply-${safeAttr(request.id)}" rows="3" maxlength="2400" placeholder="${safeAttr(I18n.t('Ajouter une réponse…'))}"></textarea><button type="button" class="btn btn-ghost btn-sm" onclick="replyProfileSupport('${safeAttr(request.id)}')">${safeText(I18n.t('Répondre'))}</button></div>`:`<div class="account-support-closed-note">${safeText(I18n.t('Cette demande est fermée.'))}</div>`}</article>`;
  }).join('');
}
async function replyProfileSupport(id){
  const field=document.getElementById(`supportCustomerReply-${id}`),message=field?.value.trim()||'';if(message.length<2)return showToast(I18n.t('Ajoutez un message'),'error');
  try{
    const r=await artyFetch(`/api/support-requests/${encodeURIComponent(id)}/reply`,{method:'POST',headers:authH(),body:JSON.stringify({message})}),d=await r.json().catch(()=>({}));
    if(!r.ok)return showToast(d.error||I18n.t('Réponse impossible'),'error');
    await loadProfileSupport();renderProfileSupport();showToast(I18n.t('Votre réponse a été envoyée'),'success');
  }catch{showToast(I18n.t('Erreur de connexion'),'error')}
}
async function submitProfileSupport(event){
  event?.preventDefault();const topic=document.getElementById('supportTopic')?.value,orderId=document.getElementById('supportOrderId')?.value,subject=document.getElementById('supportSubject')?.value.trim(),message=document.getElementById('supportMessage')?.value.trim(),button=document.getElementById('supportSubmitButton');
  if(!subject||subject.length<4)return showToast(I18n.t('Ajoutez un objet clair'),'error');if(!message||message.length<10)return showToast(I18n.t('Ajoutez quelques détails'),'error');
  if(button){button.disabled=true;button.textContent=I18n.t('Envoi en cours...')}
  try{const r=await artyFetch('/api/support-requests',{method:'POST',headers:authH(),body:JSON.stringify({topic,orderId,subject,message})});const d=await r.json().catch(()=>({}));if(!r.ok)return showToast(d.error||I18n.t('Demande impossible'),'error');document.getElementById('supportSubject').value='';document.getElementById('supportMessage').value='';await loadProfileSupport();renderProfileSupport();showToast(I18n.t('Votre demande a été envoyée'),'success')}catch{showToast(I18n.t('Erreur de connexion'),'error')}finally{if(button){button.disabled=false;button.textContent=I18n.t('Envoyer la demande')}}
}
function openSupportForOrder(orderId){closeProfileOrder();switchProfileTab('support');const select=document.getElementById('supportOrderId');if(select)select.value=orderId;const topic=document.getElementById('supportTopic');if(topic)topic.value='commande';const subject=document.getElementById('supportSubject');if(subject&&!subject.value)subject.value=I18n.msg`Question concernant la commande ${orderId}`;document.getElementById('panel-support')?.scrollIntoView({behavior:'smooth',block:'start'})}
function profileSafeTrackingUrl(url){const value=String(url||'').trim();return /^https?:\/\//i.test(value)?value:''}
function viewProfileOrder(orderId){
  const order=profileOrders.find(item=>String(item.id)===String(orderId)),modal=document.getElementById('profileOrderModal'),detail=document.getElementById('profileOrderDetail');if(!order||!modal||!detail)return;
  const meta=profileStatusMeta(order.status),items=Array.isArray(order.items)?order.items:[],tracking=order.tracking||{},trackingUrl=profileSafeTrackingUrl(tracking.url),address=order.address||{};
  const itemRows=items.map(item=>I18n.html`<div class="account-detail-item"><img src="${safeAttr(item.image||'logoarty.png')}" alt=""><div><strong>${safeText(item.name)}</strong>${item.customData?.selectionLabel?`<small>${safeText(item.customData.selectionLabel)}</small>`:''}<span>Quantité : ${Number(item.qty)||1}</span></div><b>${I18n.currency(toMoney(item.lineTotal??((Number(item.price)||0)*(Number(item.qty)||1))))}</b></div>`).join('');
  detail.innerHTML=I18n.html`<div class="account-detail-head"><span>Commande ${safeText(order.id)}</span><h2 id="profileOrderTitle">Détails et suivi</h2><div><small>Passée le ${profileDate(order.createdAt)}</small><b class="account-status ${meta.className}">${safeText(meta.label)}</b></div></div><div class="account-detail-progress">${profileOrderProgress(order)}</div>${tracking.number||tracking.carrier||tracking.estimatedDelivery?I18n.html`<section class="account-tracking-card">${profileIcon('truck')}<div><span>Informations de livraison</span><h3>${safeText(tracking.carrier||I18n.t('Transporteur à confirmer'))}</h3>${tracking.number?I18n.html`<p>Numéro de suivi : <strong>${safeText(tracking.number)}</strong></p>`:''}${tracking.estimatedDelivery?I18n.html`<p>Livraison estimée : <strong>${profileDate(tracking.estimatedDelivery)}</strong></p>`:''}</div>${trackingUrl?I18n.html`<a href="${safeAttr(trackingUrl)}" target="_blank" rel="noopener">Suivre le colis</a>`:''}</section>`:''}<div class="account-detail-grid"><section><h3>Articles</h3><div class="account-detail-items">${itemRows}</div><div class="account-detail-totals"><div><span>Sous-total</span><strong>${I18n.currency(toMoney(order.subtotal??order.total))}</strong></div>${Number(order.discountTotal)>0?I18n.html`<div class="discount"><span>Rabais</span><strong>− ${I18n.currency(toMoney(order.discountTotal))}</strong></div>`:''}<div class="total"><span>Total</span><strong>${I18n.currency(toMoney(order.total))}</strong></div></div></section><aside><div class="account-detail-address">${profileIcon('location')}<div><span>Adresse de livraison</span><strong>${safeText(address.line1||I18n.t('Adresse non disponible'))}</strong><p>${safeText([address.city,address.province,address.postal].filter(Boolean).join(', '))}<br>${safeText(address.country||'')}</p></div></div><div class="account-detail-help"><h3>Besoin d’aide?</h3><p>Communiquez avec notre équipe en indiquant cette commande.</p><button type="button" class="btn btn-ghost" onclick="openSupportForOrder('${safeAttr(order.id)}')">Contacter le service à la clientèle</button>${order.agreement?'<button type="button" class="btn btn-ghost" data-profile-agreement>'+ (I18n.language()==='en'?'Download agreement':'Télécharger le contrat')+'</button>':''}</div></aside></div>`;
  detail.querySelector('[data-profile-agreement]')?.addEventListener('click',async event=>{
    const button=event.currentTarget;
    button.disabled=true;
    try{
      const file=await artyFetch('/api/orders/'+encodeURIComponent(order.id)+'/agreement.pdf',{headers:authH()});
      if(!file.ok)throw new Error();
      window.ArtyAgreements.saveBlob(await file.blob(),'arty-order-agreement.pdf');
    }catch{showToast(I18n.language()==='en'?'The agreement is unavailable.':'Le contrat est indisponible.','error');}
    finally{button.disabled=false;}
  });
  modal.hidden=false;document.body.style.overflow='hidden';
}
function closeProfileOrder(){const modal=document.getElementById('profileOrderModal');if(modal)modal.hidden=true;document.body.style.overflow=''}
async function updateProfile(event){
  event?.preventDefault();const name=document.getElementById('profileName')?.value.trim(),phone=document.getElementById('profilePhone')?.value.trim(),currentPassword=document.getElementById('pCurPw')?.value||'',newPassword=document.getElementById('pNewPw')?.value||'',confirmPassword=document.getElementById('pNewPwConfirm')?.value||'',button=document.getElementById('profileSaveButton');
  if(!name||name.length<2)return showToast(I18n.t('Entrez votre nom'),'error');if(newPassword&&newPassword!==confirmPassword)return showToast(I18n.t('Les nouveaux mots de passe ne correspondent pas'),'error');if(newPassword&&newPassword.length<6)return showToast(I18n.t('Le mot de passe doit contenir au moins 6 caractères'),'error');
  const body={name,phone,defaultAddress:{line1:document.getElementById('profileAddress')?.value.trim()||'',city:document.getElementById('profileCity')?.value.trim()||'',province:document.getElementById('profileProvince')?.value.trim()||'',postal:document.getElementById('profilePostal')?.value.trim()||'',country:document.getElementById('profileCountry')?.value.trim()||'Canada'}};if(newPassword){body.currentPassword=currentPassword;body.newPassword=newPassword}
  if(button){button.disabled=true;button.textContent=I18n.t('Enregistrement...')}
  try{const r=await artyFetch('/api/users/me',{method:'PUT',headers:authH(),body:JSON.stringify(body)});const d=await r.json().catch(()=>({}));if(!r.ok)return showToast(d.error||I18n.t('Modification impossible'),'error');currentUser=d.user;localStorage.setItem('arty_user',JSON.stringify(currentUser));updateAuthUI();profileActiveTab='settings';await renderProfilePage();showToast(I18n.t('Vos informations ont été enregistrées'),'success')}catch{showToast(I18n.t('Erreur de connexion'),'error')}finally{if(button){button.disabled=false;button.textContent=I18n.t('Enregistrer les modifications')}}
}

// Customer support and shipment tools in the administration area.
async function loadAdminSupportRequests(){try{const r=await artyFetch('/api/admin/support-requests',{headers:authH()});if(!r.ok)throw new Error();adminSupportRequests=await r.json()}catch{adminSupportRequests=[]}}
// Load the selected section rather than retrieving every operational record.
async function loadWebsiteAdminSection(tab){
  const can=permission=>currentUser?.role==='admin'||currentUser?.role==='staff'&&(currentUser.permissions||[]).includes(permission);
  const requirePermission=permission=>{if(!can(permission))throw new Error(I18n.t('Accès admin requis'));};
  switch(tab){
    case 'dashboard':{
      requirePermission('dashboard');
      const response=await artyFetch('/api/admin/website-overview',{headers:authH(),cache:'no-store'});
      if(!response.ok)throw Error('Website overview unavailable');
      window.ARTYWebsiteAdmin.setOverview(await response.json());
      break;
    }
    case 'kits':
      requirePermission('products');
      await Promise.all([loadAdminKits(true),loadAdminProductTemplates(true),window.ARTYAdminCatalog.loadCategories()]);
      renderAdminKits();break;
    case 'inventory':
      requirePermission('inventory');
      await window.ARTYAdminCatalog.loadInventory();break;
    case 'categories':
      requirePermission('categories');
      await window.ARTYAdminCatalog.loadCategories();renderAdminCategories();break;
    case 'discounts':
      requirePermission('promotions');
      await Promise.all([loadAdminDiscounts(true),loadAdminKits(true),window.ARTYAdminCatalog.loadCategories()]);renderAdminDiscounts();break;
    case 'bundleDeals':
      requirePermission('promotions');
      await loadAdminBundleDeals(true);renderAdminBundleDeals();break;
    case 'events':
      if(!can('public_events')&&!can('events'))throw Error(I18n.t('Accès admin requis'));
      await Promise.all([loadAdminEvents(true),loadAdminBookings(true)]);
      eventRequests=[];
      renderAdminEvents();break;
    case 'announcement':
      requirePermission('settings');
      await loadAdminAnnouncement(true);renderAdminAnnouncement();break;
    case 'featured':
      if(!can('settings')&&!can('products'))throw Error('Forbidden');await loadAdminFeatured();break;
    case 'marketing':case 'campaignLinks':case 'seo':case 'tracking':
      requirePermission('marketing');await window.ARTYAdminContent.loadMarketing(tab);break;
    case 'gallery':case 'emailCampaigns':if(currentUser?.role!=='admin')throw Error('Forbidden');break;
    case 'commerce':{
      requirePermission('settings');
      if(!window.ARTYCommerceAdmin)throw Error('Store settings editor unavailable');
      await window.ARTYCommerceAdmin.load();break;
    }
    case 'orders':
      requirePermission('orders');
      await Promise.all([loadAdminOrders(),loadAdminRefunds(),...(can('dashboard')?[loadAdminAnalytics()]:[])]);
      if(!Array.isArray(adminOrders))adminOrders=[];
      if(!Array.isArray(adminRefunds))adminRefunds=[];
      renderAdminOrders();break;
    // Specialized editors retain their existing permission-checked activation loaders.
    case 'studio':
      requirePermission('products');
      if(!window.ARTYStudioAdmin)throw Error('Studio editor unavailable');
      await window.ARTYStudioAdmin.load();break;
    case 'support':case 'tutorials':case 'legal':case 'reviews':case 'access':case 'crm':break;
  }
}
async function loadAdminData(){
  if(window.ARTYWebsiteAdmin)return window.ARTYWebsiteAdmin.refresh();
  try{await Promise.all([loadAdminEvents(),loadAdminBookings(),loadEventRequests(),loadAdminOrders(),loadAdminAnalytics(),loadAdminDiscounts(),loadAdminRefunds(),loadAdminAnnouncement(),loadAdminKits(),loadAdminProductTemplates(),loadCategories()]);document.getElementById('statRevenue').textContent=`${I18n.currency(toMoney(adminAnalyticsPro?.revenue||0))}`;document.getElementById('statOrders').textContent=adminAnalyticsPro?.salesCount??(adminOrders||[]).length;document.getElementById('statKits').textContent=allKits.length;document.getElementById('statLowInventory').textContent=adminAnalyticsPro?.lowInventoryCount??0}catch(e){console.warn(e)}
  renderAdminDashboard();renderAdminKits();renderAdminInventory();renderAdminDiscounts();renderAdminOrders();renderAdminCategories();renderAdminEvents();renderAdminAnnouncement();
}
function switchAdminTab(tab,button){
  if(tab==='legal'&&currentUser?.role!=='admin')return;
  closeAdminOrderDetail();
  document.querySelectorAll('.admin-tab').forEach(item=>item.classList.remove('active'));if(button)button.classList.add('active');
  ['adminDashboardPanel','adminKitsPanel','adminInventoryPanel','adminDiscountsPanel','adminOrdersPanel','adminEventsPanel','adminCategoriesPanel','adminAnnouncementPanel','adminBundleDealsPanel','adminSupportPanel','adminTutorialsPanel','adminReviewsPanel','adminLegalPanel','adminCommercePanel'].forEach(id=>{const panel=document.getElementById(id);if(panel)panel.style.display='none'});
  const map={dashboard:'adminDashboardPanel',kits:'adminKitsPanel',inventory:'adminInventoryPanel',discounts:'adminDiscountsPanel',orders:'adminOrdersPanel',events:'adminEventsPanel',categories:'adminCategoriesPanel',announcement:'adminAnnouncementPanel',bundleDeals:'adminBundleDealsPanel',support:'adminSupportPanel',tutorials:'adminTutorialsPanel',reviews:'adminReviewsPanel',legal:'adminLegalPanel',commerce:'adminCommercePanel'};const panel=document.getElementById(map[tab]||map.dashboard);if(panel)panel.style.display='block';if(tab==='support')renderAdminSupportRequests();if(tab==='announcement')renderAdminAnnouncement();if(tab==='bundleDeals')renderAdminBundleDeals();if(tab==='tutorials'&&currentUser?.role==='admin')window.ArtyTutorialAdmin?.open();
  if(tab!=='tutorials')window.ArtyTutorialAdmin?.stopPreview();
  if(tab==='reviews' && currentUser?.role==='admin') window.ArtyPostEventAdmin?.open();
  if(tab==='legal')window.ArtyLegalAdmin?.open();else window.ArtyLegalAdmin?.clear();
}
function renderAdminSupportRequests(){
  const panel=document.getElementById('adminSupportPanel');if(!panel)return;
  const cards=(adminSupportRequests||[]).map(request=>{const meta=supportStatusMeta(request.status);return I18n.html`<article class="admin-support-card"><div class="admin-support-head"><div><span>${safeText(request.id)}</span><h3>${safeText(request.subject)}</h3><p>${safeText(request.customer?.name||'')} · ${safeText(request.customer?.email||'')}${request.orderId?I18n.msg` · Commande ${safeText(request.orderId)}`:''}</p></div><b class="account-ticket-status ${meta.className}">${safeText(meta.label)}</b></div><div class="admin-support-message"><span>${safeText(I18n.t(request.topic||'autre'))}</span><p>${safeText(request.message)}</p></div><div class="admin-support-response"><div class="form-group"><label>Statut</label><select id="supportStatus-${safeAttr(request.id)}"><option value="nouvelle" ${request.status==='nouvelle'?'selected':''}>Nouvelle</option><option value="en cours" ${request.status==='en cours'?'selected':''}>En cours</option><option value="répondue" ${request.status==='répondue'?'selected':''}>Répondue</option><option value="fermée" ${request.status==='fermée'?'selected':''}>Fermée</option></select></div><div class="form-group"><label>Réponse au client</label><textarea id="supportReply-${safeAttr(request.id)}" placeholder="Écrivez la réponse visible dans le compte client">${safeText(request.adminReply||'')}</textarea></div><button class="btn btn-teal btn-sm" onclick="saveAdminSupportRequest('${safeAttr(request.id)}')">Enregistrer la réponse</button></div></article>`}).join('');
  panel.innerHTML=I18n.html`<div class="admin-form-card"><h3>Service à la clientèle</h3><p class="admin-help">Gérez les demandes envoyées depuis les comptes clients et publiez vos réponses.</p></div><div class="admin-support-list">${cards||I18n.html('<div class="admin-form-card"><p class="admin-muted">Aucune demande pour le moment.</p></div>')}</div>`;
}
async function saveAdminSupportRequest(id){const status=document.getElementById(`supportStatus-${id}`)?.value,adminReply=document.getElementById(`supportReply-${id}`)?.value.trim()||'';try{const r=await artyFetch(`/api/admin/support-requests/${encodeURIComponent(id)}`,{method:'PATCH',headers:authH(),body:JSON.stringify({status,adminReply})});const d=await r.json().catch(()=>({}));if(!r.ok)return showToast(d.error||I18n.t('Erreur'),'error');await loadAdminSupportRequests();renderAdminSupportRequests();showToast(I18n.t('Demande mise à jour'),'success')}catch{showToast(I18n.t('Erreur'),'error')}}
function adminOrderDomId(id){return String(id||'').replace(/[^a-z0-9_-]/gi,'-')}
function adminOrderStatusOptions(current){return [['en attente de paiement',I18n.t('En attente de paiement')],['payée',I18n.t('Payée')],['préparation',I18n.t('En préparation')],['expédiée',I18n.t('Expédiée')],['livrée',I18n.t('Livrée')],['annulée',I18n.t('Annulée')],['remboursée',I18n.t('Remboursée')]].map(([value,label])=>`<option value="${value}" ${current===value?'selected':''}>${label}</option>`).join('')}

function adminCancellationMeta(order){
  if(String(order?.status||'')!=='annulée')return null;
  const info=order.cancellationInfo||order.cancellation||{},key=info.reason||'unknown',en=I18n.language?.()==='en',ix=en?1:0;
  const names={
    reservation_expired:['Réservation expirée','Reservation expired'],
    payment_setup_failed:['Initialisation du paiement impossible','Payment setup failed'],
    stripe_cancelled:['Paiement Stripe annulé','Stripe payment cancelled'],
    admin_cancelled:['Annulation manuelle','Cancelled by admin'],
    unknown:['Motif non enregistré','Reason not recorded']
  };
  const explanations={
    reservation_expired:['La réservation temporaire des places a expiré sans paiement confirmé. Les places ont été libérées.','The temporary ticket reservation expired without confirmed payment. The seats were released.'],
    payment_setup_failed:['Stripe n’a pas pu initialiser le paiement, donc la commande a été annulée.','Stripe could not initialize the payment, so the order was cancelled.'],
    stripe_cancelled:['Stripe a confirmé l’annulation de la tentative de paiement. Il ne s’agit pas d’une preuve de remboursement.','Stripe confirmed the payment attempt was cancelled. This does not mean a refund was issued.'],
    admin_cancelled:['Un membre de l’équipe a annulé manuellement la commande.','A staff member manually cancelled the order.'],
    unknown:['Le motif précis n’a pas été enregistré sur cette ancienne commande. Vérifiez Stripe au besoin.','The exact reason was not recorded for this older order. Check Stripe if needed.']
  };
  const reason=names[key]?key:'unknown';
  return {label:names[reason][ix],description:explanations[reason][ix],at:info.at||'',by:info.by||'',note:info.note||'',legacy:info.legacy===true};
}
function toggleAdminOrderCancelNote(id){
  const wrap=document.getElementById('detailCancelNoteWrap-'+id),select=document.getElementById('detailStatus-'+id);
  if(wrap&&select)wrap.style.display=select.value==='annulée'?'':'none';
}
function adminCancellationDetailHtml(order){
  const info=adminCancellationMeta(order);
  if(!info)return '';
  const en=I18n.language?.()==='en';
  const warning=order.paymentStatus==='refund_needed'
    ?'<p class="admin-cancel-refund-warning">'+(en?'Payment was previously confirmed. A refund still needs to be processed.':'Un paiement avait été confirmé. Le remboursement reste à effectuer.')+'</p>'
    :'';
  return '<section class="admin-order-detail-card admin-cancellation-detail"><div class="admin-order-detail-title"><div>'+profileIcon('receipt')+
   '<h3>'+(en?'Cancellation details':'Détails de l’annulation')+'</h3></div></div>'+
   '<div class="admin-cancel-reason">'+safeText(info.label)+'</div>'+
   '<p>'+safeText(info.description)+'</p>'+
   (info.at?'<small>'+safeText(profileDate(info.at,true))+'</small>':'')+
   (info.by?'<small>'+safeText(info.by)+'</small>':'')+
   (info.note?'<p class="admin-cancel-note">'+safeText(info.note)+'</p>':'')+warning+'</section>';
}

function adminPaymentMeta(status,resolution){if(resolution?.required&&resolution.reason==='reservation_unavailable')return{label:I18n.t('Réservation à rétablir'),className:'pending'};if(resolution?.required)return{label:I18n.t(resolution.reason==='payment_setup_uncertain'?'Paiement Stripe à vérifier':'Payée — intervention requise'),className:'pending'};const key=String(status||'pending').toLowerCase(),map={paid:[I18n.t('Paiement confirmé'),'ok'],pending:[I18n.t('En attente'),'pending'],cancelled:[I18n.t('Annulé'),'out'],refund_needed:[I18n.t('Remboursement requis'),'pending'],refund_pending:[I18n.t('Remboursement en cours'),'pending'],refunded:[I18n.t('Remboursé'),'out'],provider_not_connected:[I18n.t('Paiement à confirmer'),'pending']};const value=map[key]||[status||I18n.t('À confirmer'),'pending'];return{label:value[0],className:value[1]}}
function adminOrderItemDetails(item){
  const custom=item.customData||{},details=[];
  if(custom.kind==='event-ticket'){
    if(custom.eventDate)details.push(I18n.msg`Date : ${custom.eventDate}${custom.eventTime?I18n.msg` à ${custom.eventTime}`:''}`);
    if(custom.eventLocation)details.push(I18n.msg`Lieu : ${custom.eventLocation}`);
    (custom.guestNames||[]).forEach((name,index)=>details.push(I18n.msg`Participant ${index+1} : ${name}`));
  }
  if(custom.kind==='configured-kit'){
    if(custom.sizeLabel)details.push(I18n.msg`Format : ${I18n.field(custom,'sizeLabel')}`);
    const tracing=ArtyProducts.canvasLabel(custom.canvasTracing,I18n.language());
    if(tracing)details.push(tracing);
    ((I18n.language()==='en' && custom.translations?.en?.addOnLabels) || custom.addOnLabels || []).forEach(label=>details.push(I18n.msg`Option : ${label}`));
  }else if(custom.selectionLabel)details.push(custom.selectionLabel);
  if(custom.kind!=='configured-kit' && custom.sizeLabel&&!details.includes(custom.sizeLabel))details.push(I18n.msg`Format : ${custom.sizeLabel}`);
  if(custom.kind!=='configured-kit') (custom.addOnLabels||[]).forEach(label=>details.push(I18n.msg`Option : ${label}`));
  const packageItemDetail=product=>[
    `${I18n.field(product,'name')||I18n.t('Produit')} × ${Number(product.qty)||1}`,
    product.sizeLabel,ArtyProducts.canvasLabel(product.canvasTracing,I18n.language())
  ].filter(Boolean).join(' · ');
  if(item.type==='bundle') (custom.items||[]).forEach(product=>details.push(packageItemDetail(product)));
  if(custom.kind==='client-bundle'){
    (custom.items||[]).forEach(product=>details.push(packageItemDetail(product)));
    if(custom.customText)details.push(I18n.msg`Texte personnalisé : ${custom.customText}`);
  }
  if(custom.kind==='event-package'){
    if(custom.eventLabel)details.push(custom.eventLabel);
    if(custom.guests)details.push(I18n.msg`${custom.guests} invités`);
    if(custom.date)details.push(I18n.msg`Date : ${custom.date}`);
    if(custom.location)details.push(I18n.msg`Lieu : ${custom.location}`);
    (custom.items||[]).forEach(product=>details.push(packageItemDetail(product)));
    if(custom.customText)details.push(I18n.msg`Texte personnalisé : ${custom.customText}`);
  }
  if(custom.kind==='bag-trace-design'&&custom.imageCount)details.push(I18n.msg`${custom.imageCount} image${Number(custom.imageCount)>1?'s':''} personnalisée${Number(custom.imageCount)>1?'s':''}`);
  if(custom.kind==='design-studio'){
    details.push(I18n.msg`Création Studio ARTY · ${custom.productLabel||I18n.t('Produit personnalisé')}`);
    if(custom.orientation)details.push(I18n.msg`Orientation : ${custom.orientation}`);
    if(custom.elementCount)details.push(I18n.msg`${custom.elementCount} élément${Number(custom.elementCount)>1?'s':''} · ${Number(custom.imageCount)||0} image${Number(custom.imageCount)>1?'s':''} · ${Number(custom.textCount)||0} texte${Number(custom.textCount)>1?'s':''}`);
  }
  if(custom.notes)details.push(I18n.msg`Note : ${custom.notes}`);
  if(item.discountLabel)details.push(I18n.msg`Rabais : ${item.discountLabel}`);
  return details;
}
function adminDesignStudioAssets(item){
  const custom=item?.customData||{};if(custom.kind!=='design-studio')return'';
  return `<div class="admin-order-design-previews">${custom.paintedPreview?I18n.html`<a href="${safeAttr(custom.paintedPreview)}" download="apercu-peint-arty.jpg"><img src="${safeAttr(custom.paintedPreview)}" alt="Aperçu peint"><span>Télécharger l’aperçu peint</span></a>`:''}${custom.productionTrace?I18n.html`<a href="${safeAttr(custom.productionTrace)}" download="trace-production-haute-resolution-arty.png"><img src="${safeAttr(custom.productionTrace)}" alt="Tracé de production haute résolution"><span>Télécharger le tracé haute résolution</span></a>`:custom.tracePreview?I18n.html`<a href="${safeAttr(custom.tracePreview)}" download="trace-production-arty.png"><img src="${safeAttr(custom.tracePreview)}" alt="Tracé de production"><span>Télécharger le tracé de production</span></a>`:''}${custom.colorArtwork?I18n.html`<a href="${safeAttr(custom.colorArtwork)}" download="reference-couleur-arty.jpg"><img src="${safeAttr(custom.colorArtwork)}" alt="Référence couleur"><span>Télécharger la référence couleur</span></a>`:''}</div>`;
}
function renderAdminOrders(){
  const panel=document.getElementById('adminOrdersPanel');if(!panel)return;
  const previousModal=document.getElementById('adminOrderDetailModal');if(previousModal&&!previousModal.hidden)document.body.style.overflow='';
  const refundRows=(adminRefunds||[]).map(refund=>{const status=String(refund.providerStatus||refund.status||'').toLowerCase(),cls=status==='succeeded'?'ok':status==='failed'||status==='canceled'||status==='legacy_not_sent'?'out':'pending',label=status==='succeeded'?I18n.t('Remboursement effectué'):status==='pending'||status==='requires_action'?I18n.t('En traitement Stripe'):status==='legacy_not_sent'?I18n.t('Ancien registre — non envoyé à Stripe'):status==='failed'?I18n.t('Échec du remboursement'):I18n.status(status||'noté');return `<tr><td>${safeText(refund.id)}</td><td>${safeText(refund.orderId)}</td><td>${I18n.currency(toMoney(refund.amount))}</td><td>${safeText(refund.reason||'')}</td><td><span class="admin-status ${cls}">${safeText(label)}</span>${refund.stripeRefundId?`<small class="admin-order-cell-note">${safeText(refund.stripeRefundId)}</small>`:''}</td></tr>`}).join('');
  const realOrders=(adminOrders||[]).filter(order=>!order.isTest),testOrders=(adminOrders||[]).filter(order=>!!order.isTest);
  const awaiting=realOrders.filter(order=>['payée','préparation'].includes(order.status)).length,shipping=realOrders.filter(order=>order.status==='expédiée').length;
  const rows=(adminOrders||[]).map(order=>{
    const customer=order.customer||{},address=order.address||{},items=Array.isArray(order.items)?order.items:[],ticketOnly=items.length>0&&items.every(item=>item.type==='event-ticket'),meta=profileStatusMeta(order.status),payment=adminPaymentMeta(order.paymentStatus,order.paymentResolution),cancellation=adminCancellationMeta(order),quantity=items.reduce((total,item)=>total+(Number(item.qty)||1),0);
    return I18n.html`<tr class="admin-order-row ${order.isTest?'is-test-order':''}"><td><button type="button" class="admin-order-number" onclick="openAdminOrderDetail('${safeAttr(order.id)}')"><span class="admin-order-id-line"><strong>${safeText(order.id)}</strong>${order.isTest?'<em class="admin-test-badge">TEST</em>':''}</span><span>${profileDate(order.createdAt)}</span></button></td><td><strong>${safeText(customer.name||I18n.t('Client non indiqué'))}</strong><span class="admin-order-cell-note">${safeText(customer.email||order.guestEmail||I18n.t('Courriel non indiqué'))}</span></td><td><strong>${safeText(ticketOnly?I18n.t('Billet électronique'):address.city||I18n.t('Adresse à consulter'))}</strong><span class="admin-order-cell-note">${safeText(ticketOnly?I18n.t('Envoi après paiement'):[address.province,address.postal].filter(Boolean).join(' · '))}</span></td><td><strong>${quantity} ${ticketOnly?`personne${quantity>1?'s':''}`:`article${quantity>1?'s':''}`}</strong><span class="admin-order-cell-note">${safeText(items[0]?.name||I18n.t('Aucun article'))}${items.length>1?` + ${items.length-1}`:''}</span></td><td><strong>${I18n.currency(toMoney(order.total))}</strong><span class="admin-status ${payment.className}">${safeText(payment.label)}</span></td><td><span class="account-status ${meta.className}">${safeText(meta.label)}</span>${cancellation?'<small class="admin-order-cancel-label" title="'+safeAttr(cancellation.description)+'">'+safeText(cancellation.label)+'</small>':''}</td><td><button type="button" class="admin-order-view" onclick="openAdminOrderDetail('${safeAttr(order.id)}')">Voir les détails</button></td></tr>`;
  }).join('');
  panel.innerHTML=I18n.html`<div class="admin-orders-heading"><div><span>Gestion des commandes</span><h3>Commandes et livraisons</h3><p>Les commandes marquées TEST restent visibles ici, mais elles sont exclues du chiffre d’affaires, du panier moyen, des meilleures ventes et des statistiques marketing. Les remboursements des paiements Stripe sont envoyés directement à Stripe depuis ARTY.</p><div class="admin-test-order-actions">${realOrders.length?`<button type="button" class="btn btn-ghost btn-sm" onclick="markAllCurrentOrdersAsTest()">Réinitialiser les statistiques de test</button>`:''}${testOrders.length?`<span>${testOrders.length} commande${testOrders.length>1?'s':''} test exclue${testOrders.length>1?'s':''} du tableau de bord</span>`:''}</div></div><div class="admin-orders-overview"><div><strong>${realOrders.length}</strong><span>Commandes réelles</span></div><div><strong>${testOrders.length}</strong><span>Tests</span></div><div><strong>${awaiting}</strong><span>À préparer</span></div><div><strong>${shipping}</strong><span>En livraison</span></div></div></div><div class="admin-table-wrap admin-orders-table"><table class="admin-table"><thead><tr><th>Commande</th><th>Client</th><th>Destination</th><th>Produits</th><th>Total</th><th>Statut</th><th></th></tr></thead><tbody>${rows||I18n.html('<tr><td colspan="7" class="admin-muted">Aucune commande pour le moment.</td></tr>')}</tbody></table></div><div class="admin-section-title"><h3>Historique des remboursements</h3></div><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Remboursement</th><th>Commande</th><th>Montant</th><th>Raison</th><th>Statut</th></tr></thead><tbody>${refundRows||I18n.html('<tr><td colspan="5" class="admin-muted">Aucun remboursement.</td></tr>')}</tbody></table></div><div class="admin-order-detail-modal" id="adminOrderDetailModal" hidden><button class="admin-order-detail-backdrop" type="button" onclick="closeAdminOrderDetail()" aria-label="Fermer les détails"></button><section class="admin-order-detail-sheet" role="dialog" aria-modal="true" aria-labelledby="adminOrderDetailTitle"><button class="admin-order-detail-close" type="button" onclick="closeAdminOrderDetail()" aria-label="Fermer">×</button><div id="adminOrderDetailContent"></div></section></div>`;
}
async function refreshAdminSalesAfterTestChange(){
  await Promise.all([loadAdminOrders(),loadAdminAnalytics()]);
  const revenue=document.getElementById('statRevenue'),orders=document.getElementById('statOrders');
  if(revenue)revenue.textContent=I18n.currency(toMoney(adminAnalyticsPro?.revenue||0));
  if(orders)orders.textContent=adminAnalyticsPro?.salesCount??0;
  renderAdminDashboard();renderAdminOrders();
}
async function setAdminOrderTestFlag(id,isTest){
  const order=(adminOrders||[]).find(item=>String(item.id)===String(id));if(!order)return;
  const message=isTest
    ? I18n.t('Marquer cette commande comme TEST? Elle restera enregistrée mais ne comptera plus dans les statistiques.')
    : I18n.t('Compter cette commande comme une vente réelle? Elle sera réintégrée aux statistiques.');
  if(!confirm(message))return;
  try{
    const response=await artyFetch(`/api/admin/orders/${encodeURIComponent(id)}/test`,{method:'PATCH',headers:authH(),body:JSON.stringify({isTest})});
    const data=await response.json().catch(()=>({}));if(!response.ok)return showToast(data.error||I18n.t('Modification impossible'),'error');
    closeAdminOrderDetail();await refreshAdminSalesAfterTestChange();showToast(isTest?I18n.t('Commande exclue des statistiques'):I18n.t('Commande réintégrée aux statistiques'),'success');
  }catch{showToast(I18n.t('Erreur de connexion'),'error')}
}
async function markAllCurrentOrdersAsTest(){
  const realCount=(adminOrders||[]).filter(order=>!order.isTest).length;if(!realCount)return;
  if(!confirm(I18n.msg`Marquer les ${realCount} commandes actuelles comme TEST et réinitialiser les statistiques de ventes? Utilisez cette option seulement si ces commandes sont vos essais.`))return;
  try{
    const response=await artyFetch('/api/admin/orders/mark-all-test',{method:'POST',headers:authH(),body:JSON.stringify({scope:'all'})});
    const data=await response.json().catch(()=>({}));if(!response.ok)return showToast(data.error||I18n.t('Modification impossible'),'error');
    await refreshAdminSalesAfterTestChange();showToast(I18n.msg`${data.count||realCount} commandes marquées comme TEST`,'success');
  }catch{showToast(I18n.t('Erreur de connexion'),'error')}
}
function openAdminOrderDetail(orderId){
  const order=(adminOrders||[]).find(item=>String(item.id)===String(orderId)),modal=document.getElementById('adminOrderDetailModal'),content=document.getElementById('adminOrderDetailContent');if(!order||!modal||!content)return;
  const customer=order.customer||{},address=order.address||{},items=Array.isArray(order.items)?order.items:[],ticketOnly=items.length>0&&items.every(item=>item.type==='event-ticket'),tracking=order.tracking||{},statusMeta=profileStatusMeta(order.status),payment=adminPaymentMeta(order.paymentStatus,order.paymentResolution),domId=adminOrderDomId(order.id),email=customer.email||order.guestEmail||'',phone=customer.phone||'',phoneHref=String(phone).replace(/[^\d+]/g,''),remaining=Math.max(0,Number(order.total||0)-Number(order.refundedTotal||0)-Number(order.refundPendingTotal||0));
  const itemRows=items.map(item=>{const qty=Number(item.qty)||1,details=adminOrderItemDetails(item),unit=Number(item.originalUnitPrice??item.price??0),line=Number(item.lineTotal??(unit*qty)),eventTicket=item.type==='event-ticket',studioItem=item.customData?.kind==='design-studio',typeLabel=eventTicket?I18n.t('Billet'):studioItem?I18n.t('Création personnalisée'):item.type==='bundle'?I18n.t('Forfait'):I18n.t('Produit');return `<article class="admin-order-detail-item ${studioItem?'admin-order-detail-studio-item':''}"><img src="${safeAttr(item.image||'logoarty.png')}" alt=""><div><span>${safeText(typeLabel)}</span><h4>${safeText(item.name||I18n.t('Produit ARTY'))}</h4><p>${eventTicket?`Accès pour ${qty} personne${qty>1?'s':''} · Prix par personne : ${I18n.currency(toMoney(unit))}`:`Quantité : ${qty} · Prix unitaire : ${I18n.currency(toMoney(unit))}`}</p>${details.length?`<ul>${details.map(detail=>`<li>${safeText(detail)}</li>`).join('')}</ul>`:''}${adminDesignStudioAssets(item)}</div><strong>${I18n.currency(toMoney(line))}</strong></article>`}).join('');
  const quantityLabel=ticketOnly?I18n.t('Personnes admises'):I18n.t('Nombre d’articles');
  const history=(order.statusHistory||[]).slice().reverse().map(entry=>{
    const reason=entry.cancellationReason?adminCancellationMeta({status:'annulée',cancellationInfo:{reason:entry.cancellationReason}})?.label:'';
    return '<div class="admin-order-history-entry"><span></span><div><strong>'+safeText(profileStatusMeta(entry.to).label)+'</strong><small>'+profileDate(entry.at,true)+'</small>'+(reason?'<small>'+safeText(reason)+'</small>':'')+'</div></div>';
  }).join('');
  const paymentProviderLabel=order.paymentProvider==='stripe'?'Stripe':order.paymentProvider&&order.paymentProvider!=='not_connected'?order.paymentProvider:I18n.t('À confirmer');
  content.innerHTML=I18n.html`<header class="admin-order-detail-head"><div><span>Commande ${safeText(order.id)}</span><h2 id="adminOrderDetailTitle">Détails de la commande</h2><p>Reçue le ${profileDate(order.createdAt,true)}</p></div><div>${order.isTest?'<b class="admin-test-badge admin-test-badge-large">TEST</b>':''}<b class="account-status ${statusMeta.className}">${safeText(statusMeta.label)}</b><b class="admin-status ${payment.className}">${safeText(payment.label)}</b></div></header><div class="admin-order-detail-summary"><div>${profileIcon('receipt')}<span>Total de la commande<strong>${I18n.currency(toMoney(order.total))}</strong></span></div><div>${profileIcon('orders')}<span>${quantityLabel}<strong>${items.reduce((total,item)=>total+(Number(item.qty)||1),0)}</strong></span></div><div>${profileIcon('user')}<span>Type de commande<strong>${order.checkoutMode==='account'?I18n.t('Compte client'):I18n.t('Commande invité')}</strong></span></div></div><div class="admin-order-detail-columns"><main><section class="admin-order-detail-card"><div class="admin-order-detail-title"><div>${profileIcon('user')}<h3>Informations du client</h3></div><span>Pour communiquer au besoin</span></div><div class="admin-customer-info"><div><span>Nom complet</span><strong>${safeText(customer.name||I18n.t('Non indiqué'))}</strong></div><div><span>Courriel</span><strong>${safeText(email||I18n.t('Non indiqué'))}</strong></div><div><span>Téléphone</span><strong>${safeText(phone||I18n.t('Non indiqué'))}</strong></div></div><div class="admin-contact-actions">${email?I18n.html`<a href="mailto:${safeAttr(email)}">Envoyer un courriel</a>`:''}${phoneHref?I18n.html`<a href="tel:${safeAttr(phoneHref)}">Appeler le client</a>`:''}</div></section><section class="admin-order-detail-card"><div class="admin-order-detail-title"><div>${profileIcon('location')}<h3>Adresse de livraison</h3></div><button type="button" onclick="copyAdminShippingAddress('${safeAttr(order.id)}')">Copier l’adresse</button></div><address><strong>${safeText(customer.name||'')}</strong><span>${safeText(address.line1||I18n.t('Adresse non indiquée'))}</span><span>${safeText([address.city,address.province,address.postal].filter(Boolean).join(', '))}</span><span>${safeText(address.country||'')}</span></address>${address.notes?I18n.html`<div class="admin-shipping-note"><strong>Instructions de livraison</strong><p>${safeText(address.notes)}</p></div>`:''}</section><section class="admin-order-detail-card"><div class="admin-order-detail-title"><div>${profileIcon('orders')}<h3>Produits commandés</h3></div><span>${items.length} produit${items.length>1?'s':''}</span></div><div class="admin-order-detail-items">${itemRows||I18n.html('<p class="admin-muted">Aucun produit enregistré.</p>')}</div><div class="admin-order-detail-totals"><div><span>Sous-total</span><strong>${I18n.currency(toMoney(order.subtotal??order.total))}</strong></div>${Number(order.discountTotal)>0?I18n.html`<div class="discount"><span>Rabais</span><strong>− ${I18n.currency(toMoney(order.discountTotal))}</strong></div>`:''}${Number(order.refundedTotal)>0?I18n.html`<div><span>Montant remboursé</span><strong>− ${I18n.currency(toMoney(order.refundedTotal))}</strong></div>`:''}${Number(order.refundPendingTotal)>0?I18n.html`<div><span>Remboursement en cours</span><strong>${I18n.currency(toMoney(order.refundPendingTotal))}</strong></div>`:''}<div class="total"><span>Total</span><strong>${I18n.currency(toMoney(order.total))}</strong></div></div></section></main><aside><section class="admin-order-detail-card admin-order-management"><div class="admin-order-detail-title"><div>${profileIcon('truck')}<h3>Statut et suivi</h3></div></div><div class="form-group"><label>Statut de la commande</label><select id="detailStatus-${domId}" onchange="toggleAdminOrderCancelNote('${safeAttr(domId)}')">${adminOrderStatusOptions(order.status)}</select></div><div class="form-group" id="detailCancelNoteWrap-${domId}" style="${order.status==='annulée'?'':'display:none'}"><label>${I18n.language?.()==='en'?'Additional cancellation note (optional)':'Note d’annulation complémentaire (facultative)'}</label><textarea id="detailCancelNote-${domId}" rows="2" maxlength="500" placeholder="${I18n.language?.()==='en'?'For example, customer requested cancellation':'Ex. : annulation demandée par le client'}">${safeText(order.cancellation?.note||'')}</textarea></div><div class="form-group"><label>Transporteur</label><input id="detailCarrier-${domId}" value="${safeAttr(tracking.carrier||'')}" placeholder="Ex: Postes Canada"></div><div class="form-group"><label>Numéro de suivi</label><input id="detailNumber-${domId}" value="${safeAttr(tracking.number||'')}" placeholder="Numéro de suivi"></div><div class="form-group"><label>Livraison estimée</label><input id="detailDate-${domId}" type="date" value="${safeAttr(tracking.estimatedDelivery||'')}"></div><div class="form-group"><label>Lien de suivi</label><input id="detailUrl-${domId}" value="${safeAttr(tracking.url||'')}" placeholder="https://..."></div><button class="btn btn-teal" type="button" id="detailSave-${domId}" onclick="saveAdminOrderDetail('${safeAttr(order.id)}','${safeAttr(domId)}')">Enregistrer les changements</button></section><section class="admin-order-detail-card"><div class="admin-order-detail-title"><div>${profileIcon('receipt')}<h3>Paiement</h3></div></div><div class="admin-payment-details"><div><span>Statut</span><strong>${safeText(payment.label)}</strong></div><div><span>Mode</span><strong>${safeText(paymentProviderLabel)}</strong></div><div><span>Environnement</span><strong>${safeText(order.isTest?I18n.t('Test / Sandbox'):I18n.t('Réel'))}</strong></div>${order.paymentReference?I18n.html`<div><span>Référence</span><strong>${safeText(order.paymentReference)}</strong></div>`:''}</div><div class="admin-test-order-control"><strong>${order.isTest?I18n.t('Commande de test'):I18n.t('Vente réelle')}</strong><p>${order.isTest?I18n.t('Cette commande est conservée pour référence, mais elle ne compte pas dans les statistiques.'):I18n.t('Cette commande compte dans le chiffre d’affaires et les statistiques du tableau de bord.')}</p><button type="button" class="btn btn-ghost btn-sm" onclick="setAdminOrderTestFlag('${safeAttr(order.id)}',${order.isTest?'false':'true'})">${order.isTest?I18n.t('Compter comme vente réelle'):I18n.t('Marquer comme commande TEST')}</button></div>${(hasSavedRefundAction('order',order.id)||(remaining>0&&!order.isTest&&order.paymentProvider==='stripe'&&!!order.paymentReference&&['paid','refund_needed'].includes(order.paymentStatus)&&Number(order.refundPendingTotal||0)<=0))?I18n.html`<button class="admin-refund-button" type="button" onclick="closeAdminOrderDetail();createRefund('${safeAttr(order.id)}')">${refundActionLabel('order',order.id)}</button>`:''}${order.paymentStatus==='pending'&&!order.paymentResolution?.required?I18n.html`<p class="admin-muted" style="margin-top:12px">Aucun paiement n’a encore été encaissé. Cette commande ne peut pas être remboursée. Annulez-la si le client a abandonné le paiement.</p>`:''}</section>${adminCancellationDetailHtml(order)}${history?I18n.html`<section class="admin-order-detail-card"><div class="admin-order-detail-title"><div>${profileIcon('receipt')}<h3>Historique</h3></div></div><div class="admin-order-history">${history}</div></section>`:''}</aside></div>`;
  modal.hidden=false;document.body.style.overflow='hidden';setTimeout(()=>modal.querySelector('.admin-order-detail-close')?.focus(),40);
}
function closeAdminOrderDetail(){const modal=document.getElementById('adminOrderDetailModal');if(modal)modal.hidden=true;document.body.style.overflow=''}
async function copyAdminShippingAddress(orderId){const order=(adminOrders||[]).find(item=>String(item.id)===String(orderId));if(!order)return;const customer=order.customer||{},address=order.address||{},value=[customer.name,address.line1,[address.city,address.province,address.postal].filter(Boolean).join(', '),address.country].filter(Boolean).join('\n');try{await navigator.clipboard.writeText(value);showToast(I18n.t('Adresse copiée'),'success')}catch{showToast(I18n.t('Impossible de copier l’adresse'),'error')}}
async function saveAdminOrderDetail(id,domId){const button=document.getElementById(`detailSave-${domId}`),status=document.getElementById(`detailStatus-${domId}`)?.value,tracking={carrier:document.getElementById(`detailCarrier-${domId}`)?.value.trim()||'',number:document.getElementById(`detailNumber-${domId}`)?.value.trim()||'',estimatedDelivery:document.getElementById(`detailDate-${domId}`)?.value||'',url:document.getElementById(`detailUrl-${domId}`)?.value.trim()||''};if(button){button.disabled=true;button.textContent=I18n.t('Enregistrement...')}try{const response=await artyFetch(`/api/admin/orders/${encodeURIComponent(id)}/status`,{method:'PUT',headers:authH(),body:JSON.stringify({status,tracking,...(status==='annulée'?{cancelNote:document.getElementById(`detailCancelNote-${domId}`)?.value.trim()||''}:{})})});const data=await response.json().catch(()=>({}));if(!response.ok)return showToast(data.error||I18n.t('Modification impossible'),'error');await loadAdminOrders();renderAdminOrders();openAdminOrderDetail(id);showToast(I18n.t('Commande mise à jour'),'success')}catch{showToast(I18n.t('Erreur de connexion'),'error')}finally{if(button){button.disabled=false;button.textContent=I18n.t('Enregistrer les changements')}}}
async function updateOrderStatus(id,status){try{const r=await artyFetch(`/api/admin/orders/${encodeURIComponent(id)}/status`,{method:'PUT',headers:authH(),body:JSON.stringify({status})});const d=await r.json().catch(()=>({}));if(!r.ok)return showToast(d.error||I18n.t('Erreur'),'error');showToast(I18n.t('Statut mis à jour'),'success');await loadAdminOrders();renderAdminOrders()}catch{showToast(I18n.t('Erreur'),'error')}}
async function saveOrderTracking(id,domId){const order=adminOrders.find(item=>String(item.id)===String(id));if(!order)return;const tracking={carrier:document.getElementById(`trackCarrier-${domId}`)?.value.trim()||'',number:document.getElementById(`trackNumber-${domId}`)?.value.trim()||'',estimatedDelivery:document.getElementById(`trackDate-${domId}`)?.value||'',url:document.getElementById(`trackUrl-${domId}`)?.value.trim()||''};try{const r=await artyFetch(`/api/admin/orders/${encodeURIComponent(id)}/status`,{method:'PUT',headers:authH(),body:JSON.stringify({status:order.status,tracking})});const d=await r.json().catch(()=>({}));if(!r.ok)return showToast(d.error||I18n.t('Erreur'),'error');showToast(I18n.t('Suivi enregistré'),'success');await loadAdminOrders();renderAdminOrders()}catch{showToast(I18n.t('Erreur'),'error')}}
document.addEventListener('keydown',event=>{const modal=document.getElementById('adminOrderDetailModal');if(event.key==='Escape'&&modal&&!modal.hidden)closeAdminOrderDetail()});

/* =========================================================
   EVENT TICKETS — customer tickets, guest list and check-in
   ========================================================= */
function ticketStatusMeta(status){
  const value=String(status||'valid');
  if(value==='cancelled')return {label:I18n.t('Billet annulé'),className:'cancelled'};
  return value==='checked_in'?{label:I18n.t('Entrée confirmée'),className:'checked'}:{label:I18n.t('Billet valide'),className:'valid'};
}

async function renderPublicTicket(code){
  const container=document.getElementById('ticketPageContent');if(!container)return;
  container.innerHTML=I18n.html('<div class="ticket-loading"><span></span><p>Chargement du billet...</p></div>');
  try{
    const response=await artyFetch(`/api/tickets/${encodeURIComponent(code)}`),data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||I18n.t('Billet non trouvé'));
    const ticket=data.ticket||{},event=data.event||{},booking=data.booking||{},admissions=Math.max(1,Number(ticket.admissions)||1),eventCancelled=event.status==='cancelled',ticketCancelled=ticket.status==='cancelled',meta=eventCancelled?{label:I18n.t('Événement annulé'),className:'cancelled'}:ticketStatusMeta(ticket.status);
    const eventDate=event.date?new Date(`${event.date}T00:00:00`).toLocaleDateString(I18n.locale(),{weekday:'long',day:'numeric',month:'long',year:'numeric'}):I18n.t('Date à confirmer');
    const emailNotice=lastTicketEmailStatus==='sent'
      ? I18n.html('<div class="ticket-delivery-note success"><strong>Billets envoyés par courriel</strong><span>Une copie a été envoyée à l’adresse utilisée pour la réservation.</span></div>')
      : lastTicketEmailStatus
        ? I18n.html('<div class="ticket-delivery-note warning"><strong>Votre billet est prêt</strong><span>Gardez cette page accessible. L’envoi par courriel n’a pas pu être complété.</span></div>')
        : '';
    container.innerHTML=I18n.html`<button type="button" class="product-back ticket-back" onclick="navigate('#/party')">← Retour aux événements</button>
      ${eventCancelled?I18n.html('<div class="ticket-delivery-note cancelled"><strong>Événement annulé</strong><span>Communiquez avec l’équipe ARTY pour les prochaines étapes.</span></div>'):ticketCancelled?I18n.html('<div class="ticket-delivery-note cancelled"><strong>Billet annulé</strong><span>Ce billet ne peut plus être utilisé à l’entrée.</span></div>'):emailNotice}
      <div class="public-ticket-layout">
        <section class="public-ticket-card ${meta.className}">
          <header class="public-ticket-brand"><div><span>ARTY</span><small>Billet d’entrée</small></div><b class="ticket-status ${meta.className}">${safeText(meta.label)}</b></header>
          <div class="public-ticket-event"><span>${safeText(eventDate)} · ${safeText(event.time||I18n.t('Heure à confirmer'))}</span><h1>${safeText(event.title||I18n.t('Événement ARTY'))}</h1><p>${safeText(event.location||I18n.t('Lieu à confirmer'))}</p></div>
          <div class="public-ticket-holder"><span>Acheteur</span><strong>${safeText(ticket.holderName||booking.name||I18n.t('Client ARTY'))}</strong><small>Accès pour ${admissions} personne${admissions>1?'s':''}</small></div>
          <div class="public-ticket-tear" aria-hidden="true"><span></span></div>
          <div class="public-ticket-code"><img src="/api/tickets/${encodeURIComponent(ticket.code)}/barcode.svg" alt="Code-barres du billet"><strong>${safeText(ticket.code)}</strong><span>Présentez ce code une fois à l’entrée pour votre groupe de ${admissions} personne${admissions>1?'s':''}.</span></div>
          ${ticket.checkedInAt?I18n.html`<footer class="public-ticket-checkin">Entrée confirmée le ${profileDate(ticket.checkedInAt,true)}</footer>`:''}
        </section>
        <aside class="public-ticket-info"><span>Votre arrivée</span><h2>Tout est prêt pour l’événement</h2><div><strong>Date et heure</strong><p>${safeText(eventDate)}<br>${safeText(event.time||I18n.t('Heure à confirmer'))}</p></div><div><strong>Lieu</strong><p>${safeText(event.location||I18n.t('Lieu à confirmer'))}</p></div>${event.hostNote?I18n.html`<div><strong>Information importante</strong><p>${safeText(event.hostNote)}</p></div>`:''}<p class="public-ticket-help">Vous pouvez aussi retrouver tous vos billets dans votre profil si vous avez réservé en étant connecté.</p><button class="btn btn-ghost" type="button" onclick="window.print()">Imprimer le billet</button></aside>
      </div>`;
    lastTicketEmailStatus='';
  }catch(error){
    container.innerHTML=I18n.html`<div class="ticket-not-found"><span>Billet</span><h1>Ce billet est introuvable</h1><p>${safeText(error.message||I18n.t('Vérifiez le lien reçu par courriel.'))}</p><button class="btn btn-orange" onclick="navigate('#/party')">Voir les événements</button></div>`;
  }
}

function renderProfileBookings(){
  const wrap=document.getElementById('bookingsWrap');if(!wrap)return;
  if(!profileBookings.length){wrap.innerHTML=I18n.html`<div class="account-empty">${profileIcon('calendar')}<h3>Aucune réservation</h3><p>Réservez une activité ARTY et retrouvez vos billets ici.</p><button class="btn btn-orange" onclick="navigate('#/party')">Voir les événements</button></div>`;return}
  wrap.innerHTML=profileBookings.map(booking=>{
    const event=booking.event||{},tickets=Array.isArray(booking.tickets)?booking.tickets:[],admissions=tickets.reduce((sum,ticket)=>sum+Math.max(1,Number(ticket.admissions)||1),0),checked=tickets.filter(ticket=>ticket.status==='checked_in').reduce((sum,ticket)=>sum+Math.max(1,Number(ticket.admissions)||1),0),emailSent=booking.emailDelivery?.status==='sent';
    const day=event.date?new Date(`${event.date}T00:00:00`).toLocaleDateString(I18n.locale(),{day:'2-digit'}):'—',month=event.date?new Date(`${event.date}T00:00:00`).toLocaleDateString(I18n.locale(),{month:'short'}):'';
    return I18n.html`<article class="account-booking-card account-ticket-booking"><div class="account-booking-date"><strong>${safeText(day)}</strong><span>${safeText(month)}</span></div><div class="account-booking-copy"><span class="account-booking-label">Accès pour ${admissions||Number(booking.guests)||1} personne${(admissions||Number(booking.guests)||1)>1?'s':''} · ${emailSent?I18n.t('Courriel envoyé'):I18n.t('Disponible dans votre compte')}</span><h3>${safeText(event.title||I18n.t('Événement ARTY'))}</h3><p>${safeText(event.time||I18n.t('Heure à confirmer'))} · ${safeText(event.location||I18n.t('Lieu à confirmer'))}</p><div class="account-ticket-progress"><span style="width:${admissions?Math.round((checked/admissions)*100):0}%"></span></div><small>${checked?I18n.msg`Entrée confirmée pour ${checked} personne${checked>1?'s':''}`:I18n.t('Billet prêt à être présenté')}</small></div><button type="button" onclick="openProfileTickets('${safeAttr(booking.id)}')">Voir le billet</button></article>`;
  }).join('');
}

function openProfileTickets(bookingId){
  const booking=profileBookings.find(item=>String(item.id)===String(bookingId));if(!booking)return;
  closeProfileTickets();
  const event=booking.event||{},modal=document.createElement('div');modal.id='profileTicketModal';modal.className='profile-ticket-modal';
  const tickets=(booking.tickets||[]).map((ticket,index)=>{const meta=ticketStatusMeta(ticket.status),admissions=Math.max(1,Number(ticket.admissions)||1),label=admissions>1?I18n.msg`Accès pour ${admissions} personnes`:I18n.msg`Billet ${index+1} sur ${booking.tickets.length}`;return I18n.html`<article class="profile-ticket-mini"><div><span>${safeText(label)}</span><b class="ticket-status ${meta.className}">${safeText(meta.label)}</b></div><h3>${safeText(ticket.holderName)}</h3><img src="/api/tickets/${encodeURIComponent(ticket.code)}/barcode.svg" alt="Code-barres du billet"><code>${safeText(ticket.code)}</code><button type="button" onclick="closeProfileTickets();navigate('#/ticket/${encodeURIComponent(ticket.code)}')">Ouvrir ce billet</button></article>`}).join('');
  modal.innerHTML=I18n.html`<button class="account-modal-backdrop" type="button" onclick="closeProfileTickets()" aria-label="Fermer"></button><section class="profile-ticket-sheet" role="dialog" aria-modal="true" aria-labelledby="profileTicketTitle"><button class="account-sheet-close" type="button" onclick="closeProfileTickets()" aria-label="Fermer">×</button><header><span>Réservation ${safeText(booking.id)}</span><h2 id="profileTicketTitle">${safeText(event.title||I18n.t('Vos billets ARTY'))}</h2><p>${event.date?safeText(formatEventDate(event,true)):I18n.t('Date à confirmer')} · ${safeText(event.time||I18n.t('Heure à confirmer'))} · ${safeText(event.location||I18n.t('Lieu à confirmer'))}</p></header><div class="profile-ticket-grid">${tickets}</div></section>`;
  document.body.appendChild(modal);document.body.style.overflow='hidden';setTimeout(()=>modal.classList.add('active'),20);
}
function closeProfileTickets(){const modal=document.getElementById('profileTicketModal');if(!modal)return;modal.remove();document.body.style.overflow=''}

function adminEventBookings(eventId){return (adminBookings||[]).filter(booking=>String(booking.eventId)===String(eventId))}
function adminEventTicketCounts(eventId){const tickets=adminEventBookings(eventId).filter(booking=>booking.status!=='annulée').flatMap(booking=>booking.tickets||[]).filter(ticket=>ticket.status!=='cancelled');return{total:tickets.reduce((sum,ticket)=>sum+Math.max(1,Number(ticket.admissions)||1),0),checked:tickets.filter(ticket=>ticket.status==='checked_in').reduce((sum,ticket)=>sum+Math.max(1,Number(ticket.admissions)||1),0)}}
function openAdminEventEditor(id){const editor=document.getElementById('adminEventEditor');if(editor)editor.open=true;setTimeout(()=>editEv(id),20)}
function selectAdminGuestEvent(id){adminGuestEventId=String(id||'');renderAdminEvents();setTimeout(()=>document.getElementById('adminGuestManager')?.scrollIntoView({behavior:'smooth',block:'start'}),30)}
function filterAdminGuestList(value){const needle=String(value||'').trim().toLowerCase();document.querySelectorAll('[data-guest-search]').forEach(row=>{row.hidden=needle&&!row.dataset.guestSearch.includes(needle)})}

async function checkInAdminTicket(ticketId,checkedIn){
  try{const response=await artyFetch(`/api/admin/tickets/${encodeURIComponent(ticketId)}`,{method:'PATCH',headers:authH(),body:JSON.stringify({checkedIn})}),data=await response.json().catch(()=>({}));if(!response.ok)return showToast(data.error||I18n.t('Validation impossible'),'error');await loadAdminBookings();renderAdminEvents();showToast(checkedIn?I18n.t('Entrée confirmée'):I18n.t('Validation annulée'),'success')}catch{showToast(I18n.t('Erreur de connexion'),'error')}
}
async function submitTicketScan(event){
  event?.preventDefault();const input=document.getElementById('adminTicketScan'),code=input?.value.trim();if(!code)return showToast(I18n.t('Scannez ou entrez un code de billet'),'error');
  try{const response=await artyFetch('/api/admin/tickets/check-in',{method:'POST',headers:authH(),body:JSON.stringify({code})}),data=await response.json().catch(()=>({}));if(!response.ok)return showToast(data.error||I18n.t('Billet invalide'),'error');adminGuestEventId=String(data.record?.event?.id||adminGuestEventId);await loadAdminBookings();renderAdminEvents();showToast(I18n.msg`${data.record?.ticket?.holderName||I18n.t('Billet')} : entrée confirmée`,'success');setTimeout(()=>document.getElementById('adminTicketScan')?.focus(),30)}catch{showToast(I18n.t('Erreur de connexion'),'error')}
}
async function resendAdminTickets(bookingId){
  const button=Array.from(document.querySelectorAll('[data-resend-booking]')).find(element=>element.dataset.resendBooking===String(bookingId));if(button){button.disabled=true;button.textContent=I18n.t('Envoi...')}
  try{const response=await artyFetch(`/api/admin/bookings/${encodeURIComponent(bookingId)}/resend-ticket`,{method:'POST',headers:authH()}),data=await response.json().catch(()=>({}));if(!response.ok)return showToast(data.error||I18n.t('Courriel non envoyé'),'error');await loadAdminBookings();renderAdminEvents();showToast(I18n.t('Billets renvoyés par courriel'),'success')}catch{showToast(I18n.t('Erreur de connexion'),'error')}finally{if(button){button.disabled=false;button.textContent=I18n.t('Renvoyer le courriel')}}
}

function renderAdminEvents(){
  const panel=document.getElementById('adminEventsPanel');if(!panel)return;
  if(!adminGuestEventId||!adminEvents.some(event=>String(event.id)===String(adminGuestEventId)))adminGuestEventId=adminEvents.length?String(adminEvents[0].id):'';
  const selectedEvent=adminEvents.find(event=>String(event.id)===String(adminGuestEventId)),selectedBookings=selectedEvent?adminEventBookings(selectedEvent.id):[];
  const totalTickets=(adminBookings||[]).filter(booking=>booking.status!=='annulée'&&adminEvents.some(event=>String(event.id)===String(booking.eventId))).flatMap(booking=>booking.tickets||[]).filter(ticket=>ticket.status!=='cancelled'),soldAdmissions=totalTickets.reduce((sum,ticket)=>sum+Math.max(1,Number(ticket.admissions)||1),0),checkedAdmissions=totalTickets.filter(ticket=>ticket.status==='checked_in').reduce((sum,ticket)=>sum+Math.max(1,Number(ticket.admissions)||1),0);
  const eventCards=(adminEvents||[]).map(event=>{const counts=adminEventTicketCounts(event.id),capacity=Number(event.maxSpots)||0,pct=capacity?Math.min(100,Math.round((counts.total/capacity)*100)):0;return I18n.html`<article data-public-event-id="${safeAttr(event.id)}" class="admin-managed-event ${String(event.id)===String(adminGuestEventId)?'selected':''}"><img src="${safeAttr(event.image||'photoacceuil.jpg')}" alt=""><div><span>${safeText(event.date?formatEventDate(event,true):I18n.t('Date à confirmer'))} · ${safeText(event.time||'')}</span><h4>${safeText(I18n.field(event,'title'))}</h4><p>${safeText(event.location||I18n.t('Lieu à confirmer'))}</p><div class="admin-event-capacity"><span style="width:${pct}%"></span></div><small>${counts.total} personne${counts.total>1?'s':''} · ${counts.checked} présence${counts.checked>1?'s':''} · ${safeText(I18n.status(event.status||'published'))}</small></div><div class="admin-managed-actions"><button type="button" onclick="selectAdminGuestEvent('${safeAttr(event.id)}')">Liste d’invités</button><button type="button" onclick="openAdminEventEditor(${Number(event.id)})">Modifier</button><button type="button" class="danger" onclick="deleteEv(${Number(event.id)})">Supprimer</button></div></article>`}).join('');
  const guestRows=selectedBookings.flatMap(booking=>(booking.tickets||[]).map(ticket=>{const checked=ticket.status==='checked_in',cancelled=ticket.status==='cancelled',admissions=Math.max(1,Number(ticket.admissions)||1),search=[ticket.holderName,booking.name,booking.email,booking.phone,ticket.code].join(' ').toLowerCase();return I18n.html`<tr data-guest-search="${safeAttr(search)}"><td><strong>${safeText(ticket.holderName)}</strong><span>${safeText(ticket.code)}</span><small>Accès pour ${admissions} personne${admissions>1?'s':''}</small></td><td><strong>${safeText(booking.name)}</strong><span>${safeText(booking.email)}${booking.phone?` · ${safeText(booking.phone)}`:''}</span></td><td><span class="admin-ticket-state ${cancelled?'cancelled':checked?'checked':'valid'}">${cancelled?I18n.t('Annulé'):checked?I18n.t('Présent'):I18n.t('À venir')}</span>${checked&&ticket.checkedInAt?`<small>${profileDate(ticket.checkedInAt,true)}</small>`:''}</td><td>${cancelled?I18n.html('<span class="admin-ticket-unavailable">Aucune entrée</span>'):`<button class="admin-checkin-button ${checked?'undo':''}" type="button" onclick="checkInAdminTicket('${safeAttr(ticket.id)}',${checked?'false':'true'})">${checked?I18n.msg`Annuler (${admissions})`:I18n.msg`Confirmer ${admissions} entrée${admissions>1?'s':''}`}</button>`}</td></tr>`})).join('');
  const selectedCounts=selectedEvent?adminEventTicketCounts(selectedEvent.id):{total:0,checked:0};
  const bookingContacts=selectedBookings.map(booking=>I18n.html`<article class="admin-booking-contact"><div><strong>${safeText(booking.name)}</strong><span>${safeText(booking.email)}${booking.phone?` · ${safeText(booking.phone)}`:''}</span><small>Accès pour ${booking.guests} personne${booking.guests>1?'s':''}</small></div><div><span class="admin-email-state ${booking.emailDelivery?.status==='sent'?'sent':'attention'}">${booking.emailDelivery?.status==='sent'?I18n.t('Courriel envoyé'):I18n.t('Courriel à vérifier')}</span><button type="button" data-resend-booking="${safeAttr(booking.id)}" onclick="resendAdminTickets('${safeAttr(booking.id)}')">Renvoyer le courriel</button></div></article>`).join('');
  panel.innerHTML=I18n.html`<div class="admin-events-heading"><div><span>${I18n.language()==='en'?'ARTY public events':'Événements publics ARTY'}</span><h3>${I18n.language()==='en'?'Public event management':'Gestion des événements publics'}</h3><p>${I18n.language()==='en'?'Publish workshops and manage tickets and attendance.':'Publiez vos ateliers et gérez les billets et les présences.'}</p></div><button class="btn btn-orange" type="button" onclick="window.ARTYAdminPublicEvents.create()">Créer un événement</button></div>
    ${!transactionalEmailConfigured?I18n.html('<div class="admin-ticket-config"><strong>Courriels automatiques à configurer</strong><p>Ajoutez RESEND_API_KEY, EMAIL_FROM et ARTY_PUBLIC_URL dans Render pour activer les courriels de compte, commandes, suivi et billets.</p></div>'):''}
    <div class="admin-event-dashboard admin-ticket-dashboard"><div class="admin-event-card"><span>${adminEvents.filter(event=>(event.status||'published')==='published').length}</span><p>Événements publiés</p></div><div class="admin-event-card"><span>${soldAdmissions}</span><p>Places vendues</p></div><div class="admin-event-card"><span>${checkedAdmissions}</span><p>Entrées confirmées</p></div><div class="admin-event-card"><span>${adminEvents.filter(event=>event.status==='draft').length}</span><p>${I18n.language()==='en'?'Draft events':'Brouillons'}</p></div></div>
    <section class="admin-event-list"><div class="admin-section-title"><h3>Événements</h3><p>Sélectionnez un événement pour ouvrir sa liste d’invités.</p></div><div class="admin-managed-events">${eventCards||I18n.html('<div class="admin-empty-panel">Aucun événement créé.</div>')}</div></section>
    <section class="admin-guest-manager" id="adminGuestManager"><div class="admin-guest-head"><div><span>Contrôle des entrées</span><h3>${safeText(I18n.field(selectedEvent,'title')||I18n.t('Liste d’invités'))}</h3><p>${selectedEvent?`${safeText(formatEventDate(selectedEvent,true))} · ${safeText(selectedEvent.time||'')} · ${safeText(selectedEvent.location||I18n.t('Lieu à confirmer'))}`:I18n.t('Créez un événement pour commencer.')}</p></div><div class="admin-guest-totals"><strong>${selectedCounts.checked}<small>/ ${selectedCounts.total}</small></strong><span>présences</span></div></div>
      <div class="admin-guest-tools"><select aria-label="Événement" onchange="selectAdminGuestEvent(this.value)">${adminEvents.map(event=>`<option value="${safeAttr(event.id)}" ${String(event.id)===String(adminGuestEventId)?'selected':''}>${safeText(I18n.field(event,'title'))} · ${safeText(event.date||'')}</option>`).join('')}</select><input type="search" placeholder="Rechercher un nom, courriel ou billet" oninput="filterAdminGuestList(this.value)"><form onsubmit="submitTicketScan(event)"><input id="adminTicketScan" autocomplete="off" placeholder="Scanner ou entrer le code"><button type="submit">Valider</button></form></div>
      <div class="admin-table-wrap admin-guest-table"><table class="admin-table"><thead><tr><th>Participant et billet</th><th>Acheteur</th><th>Présence</th><th>Action</th></tr></thead><tbody>${guestRows||I18n.html('<tr><td colspan="4" class="admin-muted">Aucun billet pour cet événement.</td></tr>')}</tbody></table></div>
      ${selectedBookings.length?I18n.html`<details class="admin-booking-contacts"><summary>Coordonnées et envoi des billets (${selectedBookings.length})</summary><div>${bookingContacts}</div></details>`:''}
    </section>
    <details class="admin-event-editor admin-event-builder" id="adminEventEditor"><summary><span><strong>Créer ou modifier un événement</strong><small>Date, capacité, prix et informations publiques</small></span></summary><div class="admin-event-editor-body"><div class="admin-form-head"><div><h3 id="evFormTitle">Publier un événement</h3><p>Renseignez toutes les informations affichées au client.</p></div><button class="btn btn-ghost btn-sm" type="button" onclick="resetEvForm()">Nouveau</button></div><input type="hidden" id="editEvId"><div class="form-row"><div class="form-group"><label>Titre</label><input type="text" id="aEvTitle"></div><div class="form-group"><label>Type</label><select id="aEvType"><option value="Atelier public">Atelier public</option><option value="Famille">Famille</option><option value="Couple">Couple</option><option value="Enfants">Enfants</option><option value="Privé" hidden>Privé</option></select></div></div><div class="form-group"><label>Description</label><textarea id="aEvDesc"></textarea></div><div class="form-row"><div class="form-group"><label>Date</label><input type="date" id="aEvDate"></div><div class="form-group"><label>Heure</label><input type="time" id="aEvTime" value="18:00"></div><div class="form-group"><label>Durée</label><input type="text" id="aEvDur" placeholder="2 heures"></div></div><div class="form-row"><div class="form-group"><label>Prix par personne ($)</label><input type="number" id="aEvPrice" min="0" step="0.01"></div><div class="form-group"><label>Capacité</label><input type="number" id="aEvSpots" min="1"></div><div class="form-group"><label>Statut</label><select id="aEvStatus"><option value="published">Publié</option><option value="draft">Brouillon</option><option value="cancelled">Annulé</option></select></div></div><div class="form-row"><div class="form-group"><label>Lieu</label><input type="text" id="aEvLoc" placeholder="Nom du lieu, adresse, ville, province, code postal"></div><div class="form-group"><label>Image</label><input type="text" id="aEvImg" placeholder="URL de l’image"></div></div><div class="form-group"><label>Ce qui est inclus</label><input type="text" id="aEvIncludes" placeholder="Toile, peinture, pinceaux"></div><div class="form-group"><label>Information importante</label><input type="text" id="aEvHostNote"></div><div class="admin-event-visibility-options"><small>La capacité est interne. Le site affiche uniquement une alerte lorsqu’il reste 5 billets ou moins.</small></div><label class="catalog-check"><input type="checkbox" id="aEvFeatured"> Mettre en avant</label><div class="admin-editor-actions"><button class="btn btn-orange" type="button" onclick="saveEv()">Enregistrer l’événement</button><button class="btn btn-ghost" type="button" onclick="resetEvForm()" style="display:none" id="cancelEv">Annuler</button></div></div></details>`;
}

document.addEventListener('keydown',event=>{if(event.key==='Escape')closeProfileTickets()});

/* ===== UNIFIED EVENT QUOTE EXPERIENCE ===== */
function eventExperienceIcon(type){
  const paths={
    inventory:'<rect x="4" y="6" width="16" height="14" rx="3"></rect><path d="M8 6V4h8v2M8 11h8M8 15h5"></path>',
    custom:'<rect x="3" y="4" width="18" height="16" rx="3"></rect><circle cx="9" cy="10" r="2"></circle><path d="m5 18 5-5 3 3 2-2 4 4"></path>',
    expert:'<path d="M4 14v-2a8 8 0 0 1 16 0v2"></path><path d="M4 14h3v6H5a2 2 0 0 1-2-2v-2a2 2 0 0 1 1-2ZM20 14h-3v6h2a2 2 0 0 0 2-2v-2a2 2 0 0 0-1-2ZM17 20c-1 1-2.5 1.5-5 1.5"></path>',
    calendar:'<rect x="3" y="5" width="18" height="16" rx="3"></rect><path d="M8 3v4M16 3v4M3 10h18"></path>',
    location:'<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"></path><circle cx="12" cy="10" r="2.5"></circle>',
    people:'<circle cx="9" cy="8" r="3"></circle><circle cx="17" cy="9" r="2"></circle><path d="M3 20a6 6 0 0 1 12 0M14 15a5 5 0 0 1 7 5"></path>',
    check:'<path d="m5 12 4 4L19 6"></path>'
  };
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[type]||paths.check}</svg>`;
}
function eventPathLabel(path){return {inventory:I18n.t('Choisir nos kits'),custom:I18n.t('Créer un kit personnalisé'),expert:I18n.t('Concevoir avec un expert')}[path]||I18n.t('À confirmer')}
function eventPathDescription(path){return {inventory:I18n.t('Sélectionnez les modèles et les quantités désirées dans le catalogue actuel.'),custom:I18n.t('Créez librement votre toile ou votre sac dans le Studio ARTY, puis joignez le design à votre demande.'),expert:I18n.t('Expliquez votre idée et notre équipe vous aidera à concevoir la bonne expérience.')}[path]||''}
function setEventBuilderField(key,value){eventBuilderState[key]=String(value||'')}
function setEventBuilderAddress(key,value){eventBuilderState.address=eventBuilderState.address||{};eventBuilderState.address[key]=String(value||'')}
function setEventGuests(value){eventBuilderState.guests=Math.max(1,Math.min(1000,parseInt(value)||1));if(eventBuilderState.customKit)eventBuilderState.customKit.quantity=eventBuilderState.guests;if(eventStudioDraftState)eventStudioDraftState.quantity=eventBuilderState.guests;if(designStudioContext==='event')designStudioState.quantity=eventBuilderState.guests;const input=document.getElementById('eventGuestsValue');if(input)input.value=eventBuilderState.guests;updateEventQuoteSummary()}
function adjustEventGuests(delta){setEventGuests((Number(eventBuilderState.guests)||1)+delta)}
function setEventServicePath(path){eventBuilderState.servicePath=['inventory','custom','expert'].includes(path)?path:'inventory';document.querySelectorAll('[data-event-path]').forEach(card=>card.classList.toggle('active',card.dataset.eventPath===eventBuilderState.servicePath));updateEventQuoteSummary()}
function setEventCustomSize(size,button){eventBuilderState.customKit=eventBuilderState.customKit||{};eventBuilderState.customKit.size=size;document.querySelectorAll('[data-event-custom-size]').forEach(card=>card.classList.toggle('active',card.dataset.eventCustomSize===size));if(button)button.classList.add('active');updateEventQuoteSummary()}
function setEventCustomQuantity(value){eventBuilderState.customKit=eventBuilderState.customKit||{};eventBuilderState.customKit.quantity=Math.max(1,Math.min(1000,parseInt(value)||1));if(eventStudioDraftState)eventStudioDraftState.quantity=eventBuilderState.customKit.quantity;if(designStudioContext==='event')designStudioState.quantity=eventBuilderState.customKit.quantity;const input=document.getElementById('eventCustomQuantity');if(input)input.value=eventBuilderState.customKit.quantity;updateEventQuoteSummary()}
function setEventCustomNotes(value){eventBuilderState.customKit=eventBuilderState.customKit||{};eventBuilderState.customKit.notes=String(value||'');if(eventStudioDraftState)eventStudioDraftState.notes=eventBuilderState.customKit.notes;if(designStudioContext==='event')designStudioState.notes=eventBuilderState.customKit.notes}
function changeEventCustomQuantity(delta){setEventCustomQuantity((Number(eventBuilderState.customKit?.quantity)||eventBuilderState.guests||1)+delta)}
function eventCustomSizeInfo(){return eventStudioDesign?.sizeLabel?{label:eventStudioDesign.sizeLabel}:customPhotoSizes[eventBuilderState.customKit?.size]||customPhotoSizes.moyen}
function eventQuoteSelectedItems(){return selectedBuilderItems(eventBuilderState)}
function eventQuoteSolutionSummary(){
  if(eventBuilderState.servicePath==='inventory'){
    const items=eventQuoteSelectedItems();
    return items.length?items.map(item=>`<div><span>${safeText(item.kit.name)}</span><strong>${item.qty}</strong></div>`).join(''):I18n.html('<p>Aucun kit sélectionné pour le moment.</p>');
  }
  if(eventBuilderState.servicePath==='custom')return I18n.html`<div><span>Produit</span><strong>${safeText(eventStudioDesign?.productLabel||I18n.t('À créer dans le Studio'))}</strong></div><div><span>Quantité</span><strong>${Number(eventBuilderState.customKit?.quantity)||eventBuilderState.guests}</strong></div><div><span>Design</span><strong>${eventStudioDesign?I18n.t('Joint à la demande'):eventStudioDraftState?.elements?.length?I18n.t('Brouillon en cours'):I18n.t('À créer')}</strong></div>`;
  return `<p>${eventBuilderState.expertBrief?safeText(eventBuilderState.expertBrief).slice(0,180):I18n.t('Décrivez votre concept pour guider notre expert.')}</p>`;
}
function eventQuoteSummaryHTML(){
  const address=eventBuilderState.address||{};
  return I18n.html`<div class="event-quote-summary-head"><span>Votre projet</span><h3>${safeText(eventBuilderState.eventName||I18n.t('Événement à créer'))}</h3></div><div class="event-quote-summary-facts"><div>${eventExperienceIcon('people')}<span>Invités<strong>${Number(eventBuilderState.guests)||1}</strong></span></div><div>${eventExperienceIcon('calendar')}<span>Date<strong>${eventBuilderState.date?safeText(eventBuilderState.date):I18n.t('À confirmer')}</strong></span></div><div>${eventExperienceIcon('location')}<span>Lieu<strong>${safeText(address.city||address.line1||I18n.t('À confirmer'))}</strong></span></div></div>${typeof selectedEventOfferingTitle==='function'&&selectedEventOfferingTitle()?I18n.html`<div class="event-quote-summary-choice"><span>Activité choisie</span><strong>${safeText(selectedEventOfferingTitle())}</strong></div>`:''}<div class="event-quote-summary-choice"><span>Solution choisie</span><strong>${safeText(eventPathLabel(eventBuilderState.servicePath))}</strong>${eventQuoteSolutionSummary()}</div><div class="event-quote-no-charge"><strong>Aucun paiement maintenant</strong><p>ARTY vérifiera votre demande, confirmera le prix avec vous et créera un lien de paiement seulement après votre accord.</p></div>`;
}
function updateEventQuoteSummary(){const summary=document.getElementById('eventQuoteBuilderSummary');if(summary)summary.innerHTML=eventQuoteSummaryHTML()}
function eventQuoteKitPickerHTML(){
  const kits=allKits.filter(kit=>kit.inStock!==false);
  if(!kits.length)return I18n.html('<div class="builder-empty-modern">Aucun kit disponible pour le moment.</div>');
  return `<div class="event-quote-kit-grid">${kits.map(kit=>{const qty=Number(eventBuilderState.selected[String(kit.id)]||0);return I18n.html`<article class="event-quote-kit ${qty?'selected':''}" data-builder-card="event-${kit.id}"><button type="button" class="event-quote-kit-select" onclick="changeBuilderQty('event',${kit.id},1)" aria-label="Ajouter ${safeAttr(kit.name)}"></button><img src="${safeAttr(kit.image||'logoarty.png')}" alt="${safeAttr(kit.name)}"><div><strong>${safeText(I18n.field(kit,'name'))}</strong><small>${safeText(kit.shortDesc||I18n.t('Kit ARTY'))}</small></div><div class="builder-qty builder-qty-modern"><button type="button" onclick="event.stopPropagation();changeBuilderQty('event',${kit.id},-1)">−</button><b data-builder-qty="event-${kit.id}">${qty}</b><button type="button" onclick="event.stopPropagation();changeBuilderQty('event',${kit.id},1)">+</button></div></article>`}).join('')}</div>`;
}
function updateBuilderLive(context){
  if(context==='event'){const count=eventQuoteSelectedItems().reduce((sum,item)=>sum+item.qty,0),label=document.getElementById('eventSelectedCount');if(label)label.textContent=`${count} kit${count>1?'s':''}`;updateEventQuoteSummary();return}
  const state=bundleBuilderState,t=builderTotals(state,bundleBuilderState.purpose||'group'),summary=document.getElementById('bundleBuilderSummaryLines'),count=document.getElementById('bundleSelectedCount'),action=document.getElementById('bundleAddBtn');if(summary)summary.innerHTML=builderSummaryHTML(t,'bundle');if(count)count.textContent=`${t.qty} kit${t.qty>1?'s':''}`;if(action){action.disabled=!t.qty;action.style.opacity=t.qty?'1':'.55'}
}
function validateEventQuoteStep(step){
  const address=eventBuilderState.address||{};
  if(step===1){
    if(!String(eventBuilderState.eventName||'').trim())return showToast(I18n.t('Décrivez le type d’événement souhaité'),'error'),false;
    if(!String(eventBuilderState.hostName||'').trim())return showToast(I18n.t('Entrez le nom du contact'),'error'),false;
    if(!validateEmail(eventBuilderState.email))return showToast(I18n.t('Entrez un courriel valide'),'error'),false;
    if(!String(address.line1||'').trim())return showToast(I18n.t('Entrez l’adresse ou le lieu de l’événement'),'error'),false;
  }
  if(step===3){
    if(eventBuilderState.servicePath==='inventory'&&!eventQuoteSelectedItems().length)return showToast(I18n.t('Choisissez au moins un kit'),'error'),false;
    if(eventBuilderState.servicePath==='custom'&&(!eventStudioDesign||!eventCustomTraceData))return showToast(I18n.t('Terminez votre création dans le Studio ARTY'),'error'),false;
    if(eventBuilderState.servicePath==='expert'&&String(eventBuilderState.expertBrief||'').trim().length<10)return showToast(I18n.t('Décrivez votre idée pour notre expert'),'error'),false;
  }
  return true;
}
function goEventQuoteStep(target){
  const next=Math.max(1,Math.min(3,Number(target)||1));
  if(next>eventBuilderState.step&&!validateEventQuoteStep(eventBuilderState.step))return;
  eventBuilderState.step=next;renderEventBuilderPage();
}
function eventNextAction(){
  if(eventBuilderState.step===2&&eventBuilderState.servicePath==='custom')return openEventDesignStudio();
  if(eventBuilderState.step<3)return goEventQuoteStep(eventBuilderState.step+1);
  if(validateEventQuoteStep(3))submitEventQuoteRequest();
}
function eventDetailsStepHTML(){
  const a=eventBuilderState.address||{};
  return I18n.html`<div class="event-builder-step event-quote-form"><div class="event-step-heading"><span>01</span><div><h3>Parlez-nous de votre événement</h3><p>Écrivez librement ce que vous organisez. Aucun choix de catégorie imposé.</p></div></div><div class="event-quote-field full"><label>Quel événement souhaitez-vous organiser? *</label><input value="${safeAttr(eventBuilderState.eventName||'')}" oninput="setEventBuilderField('eventName',this.value);updateEventQuoteSummary()" placeholder="Ex: mariage, fête d’école, anniversaire, activité d’entreprise"></div><div class="event-quote-fields"><div class="event-quote-field"><label>Nom du contact *</label><input value="${safeAttr(eventBuilderState.hostName||currentUser?.name||'')}" oninput="setEventBuilderField('hostName',this.value)" placeholder="Votre nom complet"></div><div class="event-quote-field"><label>Courriel *</label><input type="email" value="${safeAttr(eventBuilderState.email||currentUser?.email||'')}" oninput="setEventBuilderField('email',this.value)" placeholder="nom@exemple.com"></div><div class="event-quote-field"><label>Téléphone</label><input value="${safeAttr(eventBuilderState.phone||currentUser?.phone||'')}" oninput="setEventBuilderField('phone',this.value)" placeholder="(514) 000-0000"></div><div class="event-quote-field"><label>Nombre d’invités *</label><div class="modern-number-stepper"><button type="button" onclick="adjustEventGuests(-1)">−</button><input id="eventGuestsValue" type="number" min="1" max="1000" value="${eventBuilderState.guests}" oninput="setEventGuests(this.value)"><button type="button" onclick="adjustEventGuests(1)">+</button></div></div><div class="event-quote-field"><label>Date souhaitée</label><input type="date" value="${safeAttr(eventBuilderState.date||'')}" onchange="setEventBuilderField('date',this.value);updateEventQuoteSummary()"></div><div class="event-quote-field"><label>Heure souhaitée</label><input type="time" value="${safeAttr(eventBuilderState.eventTime||'')}" onchange="setEventBuilderField('eventTime',this.value)"></div></div><div class="event-step-subheading"><h4>Lieu de l’événement</h4><p>Ces informations nous permettent d’évaluer la livraison et l’organisation.</p></div><div class="event-quote-fields"><div class="event-quote-field full"><label>Adresse ou nom du lieu *</label><input value="${safeAttr(a.line1||'')}" oninput="setEventBuilderAddress('line1',this.value);updateEventQuoteSummary()" placeholder="Numéro, rue, salle ou établissement"></div><div class="event-quote-field"><label>Ville</label><input value="${safeAttr(a.city||'')}" oninput="setEventBuilderAddress('city',this.value);updateEventQuoteSummary()" placeholder="Ville"></div><div class="event-quote-field"><label>Province</label><input value="${safeAttr(a.province||'QC')}" oninput="setEventBuilderAddress('province',this.value)"></div><div class="event-quote-field"><label>Code postal</label><input value="${safeAttr(a.postal||'')}" oninput="setEventBuilderAddress('postal',this.value)" placeholder="A1A 1A1"></div><div class="event-quote-field"><label>Préférence de contact</label><select onchange="setEventBuilderField('contactPreference',this.value)"><option value="email" ${eventBuilderState.contactPreference!=='phone'?'selected':''}>Courriel</option><option value="phone" ${eventBuilderState.contactPreference==='phone'?'selected':''}>Téléphone</option></select></div></div><div class="event-quote-field full"><label>Informations supplémentaires</label><textarea oninput="setEventBuilderField('notes',this.value)" placeholder="Horaire, ambiance, couleurs, accès au lieu ou autre détail utile">${safeText(eventBuilderState.notes||'')}</textarea></div></div>`;
}
function eventSolutionStepHTML(){
  const paths=[['inventory',I18n.t('Kits du catalogue'),I18n.t('Choisissez parmi les modèles actuellement offerts et indiquez les quantités.')],['custom',I18n.t('Création personnalisée'),I18n.t('Ouvrez le Studio ARTY pour composer une toile ou un sac avec vos images, textes et couleurs.')],['expert',I18n.t('Accompagnement expert'),I18n.t('Travaillez avec notre équipe pour concevoir une proposition entièrement adaptée.')]];
  return I18n.html`<div class="event-builder-step"><div class="event-step-heading"><span>02</span><div><h3>Choisissez votre façon de créer</h3><p>Vous recevrez un devis personnalisé, peu importe l’option choisie.</p></div></div><div class="event-path-grid">${paths.map(([id,title,description])=>`<button type="button" data-event-path="${id}" class="event-path-card ${eventBuilderState.servicePath===id?'active':''}" onclick="setEventServicePath('${id}')"><span class="event-path-icon">${eventExperienceIcon(id)}</span><span class="event-path-copy"><strong>${title}</strong><small>${description}</small></span><span class="event-path-check">${eventExperienceIcon('check')}</span></button>`).join('')}</div></div>`;
}
function eventCustomStepHTML(){
  const draftCount=Number(eventStudioDraftState?.elements?.length)||0;
  if(!eventStudioDesign)return I18n.html`<div class="event-builder-step"><div class="event-step-heading"><span>03</span><div><h3>Créez le design de votre événement</h3><p>Le Studio ARTY vous permet de choisir une toile ou un sac, puis d’ajouter et positionner vos images, textes et formes.</p></div></div><div class="event-studio-launch"><span class="event-studio-launch-icon">${eventExperienceIcon('custom')}</span><div><span>Studio relié à votre demande</span><h4>${draftCount?I18n.t('Votre brouillon vous attend'):I18n.t('Commencez votre création personnalisée')}</h4><p>${draftCount?I18n.msg`${draftCount} élément${draftCount>1?'s':''} déjà ajouté${draftCount>1?'s':''}. Reprenez votre composition, puis confirmez-la pour revenir ici.`:I18n.t('Votre événement et vos coordonnées resteront enregistrés pendant la création. Aucun article ne sera ajouté au panier.')}</p><ul><li>Toile ou sac en toile</li><li>Images, textes et formes</li><li>Aperçu peint et tracé de production</li></ul></div><button type="button" class="btn btn-teal" onclick="openEventDesignStudio()">${draftCount?I18n.t('Continuer dans le Studio'):I18n.t('Ouvrir le Studio ARTY')}</button></div></div>`;
  return I18n.html`<div class="event-builder-step"><div class="event-step-heading"><span>03</span><div><h3>Vérifiez votre création</h3><p>Votre design est prêt à être joint à la demande de devis. Vous pouvez encore le modifier avant l’envoi.</p></div></div><div class="event-studio-review"><div class="event-studio-review-preview"><img src="${safeAttr(eventStudioDesign.paintedPreview)}" alt="Aperçu de la création pour l’événement"><span>Aperçu peint</span></div><div class="event-studio-review-details"><span>Création personnalisée</span><h4>${safeText(eventStudioDesign.productLabel)}</h4><dl><div><dt>Format</dt><dd>${safeText(eventStudioDesign.sizeLabel)}</dd></div><div><dt>Orientation</dt><dd>${safeText(eventStudioDesign.orientation)}</dd></div><div><dt>Composition</dt><dd>${eventStudioDesign.elementCount} élément${eventStudioDesign.elementCount>1?'s':''}</dd></div></dl><label>Nombre de kits identiques<div class="modern-number-stepper"><button type="button" onclick="changeEventCustomQuantity(-1)">−</button><input id="eventCustomQuantity" type="number" min="1" max="1000" value="${Number(eventBuilderState.customKit?.quantity)||eventBuilderState.guests}" oninput="setEventCustomQuantity(this.value)"><button type="button" onclick="changeEventCustomQuantity(1)">+</button></div></label><label>Instructions pour notre équipe<textarea maxlength="1800" oninput="setEventCustomNotes(this.value)" placeholder="Précisions pour la préparation ou la production...">${safeText(eventBuilderState.customKit?.notes||'')}</textarea></label><button type="button" class="btn btn-ghost" onclick="openEventDesignStudio()">Modifier dans le Studio</button></div></div></div>`;
}
function eventProjectStepHTML(){
  if(eventBuilderState.servicePath==='inventory')return I18n.html`<div class="event-builder-step"><div class="event-step-heading"><span>03</span><div><h3>Sélectionnez les kits souhaités</h3><p>Vous pouvez combiner plusieurs modèles et ajuster chaque quantité.</p></div></div><div class="builder-section-title"><h3>Catalogue disponible</h3><span id="eventSelectedCount">${eventQuoteSelectedItems().reduce((sum,item)=>sum+item.qty,0)} kit(s)</span></div>${eventQuoteKitPickerHTML()}</div>`;
  if(eventBuilderState.servicePath==='custom')return eventCustomStepHTML();
  return I18n.html`<div class="event-builder-step"><div class="event-step-heading"><span>03</span><div><h3>Concevez votre idée avec un expert</h3><p>Expliquez-nous le résultat souhaité. Un membre de l’équipe vous contactera pour bâtir la proposition avec vous.</p></div></div><div class="event-expert-card"><span class="event-path-icon">${eventExperienceIcon('expert')}</span><div><h4>Décrivez votre vision *</h4><p>Thème, couleurs, type de dessin, niveau des participants, matériel particulier ou toute autre demande.</p></div><textarea oninput="setEventBuilderField('expertBrief',this.value);updateEventQuoteSummary()" placeholder="Ex: Nous organisons un mariage champêtre et voulons créer un dessin floral avec nos initiales...">${safeText(eventBuilderState.expertBrief||'')}</textarea><div class="event-expert-promise"><strong>Notre équipe vous accompagne</strong><span>Nous confirmerons la faisabilité, les quantités, les délais et le prix avant tout paiement.</span></div></div></div>`;
}
renderEventBuilderPage=function(){
  const container=document.getElementById('eventBuilderPageContent');if(!container)return;
  if(!eventBuilderState.email&&currentUser?.email)eventBuilderState.email=currentUser.email;
  if(!eventBuilderState.hostName&&currentUser?.name)eventBuilderState.hostName=currentUser.name;
  if(!eventBuilderState.phone&&currentUser?.phone)eventBuilderState.phone=currentUser.phone;
  if(eventQuoteConfirmation){container.innerHTML=I18n.html`<div class="event-quote-success"><span>${eventExperienceIcon('check')}</span><div class="section-tag">Demande envoyée</div><h2>Votre projet est entre bonnes mains.</h2><p>La demande <strong>${safeText(eventQuoteConfirmation.reference)}</strong> a été transmise à l’équipe ARTY. Une confirmation a été envoyée à votre courriel.</p><div><strong>Prochaine étape</strong><span>Nous vérifierons les détails et communiquerons avec vous pour confirmer le devis. Aucun paiement ne sera demandé avant votre accord.</span></div><button class="btn btn-orange" type="button" onclick="location.hash==='#/event-builder'?resetEventQuoteBuilder():navigate('#/event-builder')">Créer une autre demande</button><button class="btn btn-ghost" type="button" onclick="navigate('#/party')">Retour aux événements</button></div>`;return}
  const stepHTML=eventBuilderState.step===1?eventDetailsStepHTML():eventBuilderState.step===2?eventSolutionStepHTML():eventProjectStepHTML();
  container.innerHTML=I18n.html`<div class="event-quote-hero"><div><div class="section-tag">Événement sur mesure</div><h1>Créons une expérience qui vous ressemble.</h1><p>Décrivez votre événement, choisissez votre façon de créer et recevez une proposition préparée par l’équipe ARTY.</p></div><div class="event-quote-hero-note"><strong>Demande de devis</strong><span>Aucun article ne sera ajouté au panier.</span></div></div><div class="event-builder-progress event-quote-progress"><button type="button" class="${eventBuilderState.step===1?'active':''}" onclick="goEventQuoteStep(1)"><span>1</span>Détails</button><button type="button" class="${eventBuilderState.step===2?'active':''}" onclick="goEventQuoteStep(2)"><span>2</span>Solution</button><button type="button" class="${eventBuilderState.step===3?'active':''}" onclick="goEventQuoteStep(3)"><span>3</span>Projet</button></div><div class="event-quote-builder-layout"><section class="builder-main-card event-quote-main">${stepHTML}${window.ArtyLegalLinks?.links(['private-events','privacy'])||''}<div class="builder-nav-actions"><button type="button" class="btn btn-ghost" onclick="goEventQuoteStep(eventBuilderState.step-1)" ${eventBuilderState.step===1?'disabled':''}>Retour</button><button type="button" id="eventFinalActionBtn" class="btn ${eventBuilderState.step===3?'btn-orange':'btn-teal'}" onclick="eventNextAction()">${eventBuilderState.step===3?I18n.t('Demander mon devis'):I18n.t('Continuer')}</button></div></section><aside class="builder-summary-card event-quote-summary" id="eventQuoteBuilderSummary">${eventQuoteSummaryHTML()}</aside></div>`;
  initScrollEffects();
}
function handleEventCustomPhotoUpload(uploadEvent){
  const file=uploadEvent.target.files?.[0];if(!file)return;
  if(!/^image\/(png|jpe?g|webp)$/i.test(file.type))return showToast(I18n.t('Choisissez une image JPG, PNG ou WEBP'),'error');
  if(file.size>8*1024*1024)return showToast(I18n.t('La photo doit faire moins de 8 Mo'),'error');
  const reader=new FileReader();reader.onload=()=>{eventCustomSourceData=String(reader.result||'');traceImageToLineArt(eventCustomSourceData,700,900,{threshold:traceProOptions.photoThreshold,detail:traceProOptions.photoDetail,transparent:false}).then(result=>{eventCustomTraceData=result;initEventCustomCanvas();updateEventQuoteSummary()}).catch(()=>showToast(I18n.t('Impossible de préparer cette photo'),'error'))};reader.readAsDataURL(file);
}
function initEventCustomCanvas(){
  const canvas=document.getElementById('eventCustomTraceCanvas');if(!canvas)return;const context=canvas.getContext('2d');context.fillStyle='#fffdf9';context.fillRect(0,0,canvas.width,canvas.height);context.strokeStyle='#eadfce';context.lineWidth=18;context.strokeRect(26,26,canvas.width-52,canvas.height-52);if(eventCustomTraceData){const image=new Image();image.onload=()=>context.drawImage(image,0,0,canvas.width,canvas.height);image.src=eventCustomTraceData;document.getElementById('eventCustomEmpty')?.classList.add('hidden')}
}
async function submitEventQuoteRequest(){
  const items=eventQuoteSelectedItems(),sizeInfo=eventCustomSizeInfo(),payload={name:eventBuilderState.hostName,email:eventBuilderState.email,phone:eventBuilderState.phone,eventName:eventBuilderState.eventName,offeringId:eventBuilderState.offeringId||'',preferredDate:eventBuilderState.date,eventTime:eventBuilderState.eventTime,guests:eventBuilderState.guests,address:eventBuilderState.address,servicePath:eventBuilderState.servicePath,contactPreference:eventBuilderState.contactPreference,notes:eventBuilderState.notes,inventoryItems:items.map(item=>({kitId:item.kit.id,quantity:item.qty})),customKit:eventBuilderState.servicePath==='custom'?{size:eventStudioDesign?.size||eventBuilderState.customKit?.size,sizeLabel:sizeInfo.label,quantity:Number(eventBuilderState.customKit?.quantity)||eventBuilderState.guests,notes:eventBuilderState.customKit?.notes||'',productType:eventStudioDesign?.productType||'',productLabel:eventStudioDesign?.productLabel||'',orientation:eventStudioDesign?.orientation||'',imageCount:eventStudioDesign?.imageCount||0,textCount:eventStudioDesign?.textCount||0,elementCount:eventStudioDesign?.elementCount||0,paintedPreview:eventStudioDesign?.paintedPreview||'',sourceImage:eventCustomSourceData,traceImage:eventCustomTraceData}:null,expertBrief:eventBuilderState.expertBrief};
  const button=document.getElementById('eventFinalActionBtn');if(button){button.disabled=true;button.textContent=I18n.t('Envoi en cours...')}
  try{const response=await artyFetch('/api/event-requests',{method:'POST',headers:{'Content-Type':'application/json',...(currentUser?authH():{})},body:JSON.stringify(payload)}),data=await response.json().catch(()=>({}));if(!response.ok)return showToast(data.error||I18n.t('Impossible d’envoyer la demande'),'error');if(window.ARTYMarketing?.openEventReceipt?.(data))return;
    eventQuoteConfirmation={reference:data.reference,emailStatus:data.emailStatus};renderEventBuilderPage();window.scrollTo({top:0,behavior:'smooth'})}catch(error){console.error(error);showToast(I18n.t('Erreur lors de l’envoi de la demande'),'error')}finally{if(button){button.disabled=false;button.textContent=I18n.t('Demander mon devis')}}
}
function submitBuiltEventRequest(){if(validateEventQuoteStep(3))submitEventQuoteRequest()}
function resetEventQuoteBuilder(){eventBuilderState={step:1,eventName:'',guests:10,date:'',eventTime:'',address:{line1:'',city:'',province:'QC',postal:'',country:'Canada'},hostName:currentUser?.name||'',email:currentUser?.email||'',phone:currentUser?.phone||'',notes:'',contactPreference:'email',servicePath:'inventory',selected:{},customKit:{size:'moyen',quantity:10,notes:''},expertBrief:''};eventCustomSourceData='';eventCustomTraceData='';eventStudioDesign=null;eventStudioDraftState=null;eventQuoteConfirmation=null;renderEventBuilderPage();window.scrollTo({top:0,behavior:'smooth'})}

/* ===== EVENT QUOTE PAYMENT PAGE ===== */
async function renderEventQuotePaymentPage(token){
  const container=document.getElementById('eventQuotePageContent');if(!container)return;currentEventQuoteToken=String(token||'');container.innerHTML=I18n.html('<div class="event-quote-loading"><span></span><p>Chargement de votre devis sécurisé...</p></div>');
  try{const response=await artyFetch(`/api/event-quotes/${encodeURIComponent(currentEventQuoteToken)}`),data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||I18n.t('Devis introuvable'));currentEventQuote=data;renderEventQuotePaymentContent()}catch(error){container.innerHTML=I18n.html`<div class="event-quote-error"><h2>Lien indisponible</h2><p>${safeText(error.message)}</p><a class="btn btn-orange" href="#/party">Voir les événements</a></div>`}
}
function eventQuotePriceBreakdownHTML(quote){
  const taxLines=(quote.quoteTaxLines||[]).map(line=>`<div><span>${safeText(line.label)} ${Number(line.rate)||0}%</span><strong>${I18n.currency(toMoney(line.amount))}</strong></div>`).join('');
  const refunded=Number(quote.quoteRefundedTotal||0),pending=Number(quote.quoteRefundPendingTotal||0),net=Number(quote.quoteNetPaid??Math.max(0,Number(quote.quoteAmount||0)-refunded));
  return `<div class="event-quote-price-breakdown"><div><span>${I18n.t('Sous-total')}</span><strong>${I18n.currency(toMoney(quote.quoteSubtotal??quote.quoteAmount))}</strong></div><div><span>${I18n.t('Livraison / déplacement')}</span><strong>${I18n.currency(toMoney(quote.quoteShipping||0))}</strong></div>${Number(quote.quoteDiscount)>0?`<div><span>${I18n.t('Rabais')}</span><strong>− ${I18n.currency(toMoney(quote.quoteDiscount))}</strong></div>`:''}${taxLines}<div class="total"><span>${I18n.t(['paid','refund_pending','refunded'].includes(quote.paymentStatus)?'Total payé':(['declined','cancelled'].includes(quote.agreementStage)?'Total':'Total à payer'))}</span><strong>${I18n.currency(toMoney(quote.quoteAmount))} CAD</strong></div>${refunded>0?`<div><span>${I18n.t('Remboursé')}</span><strong>− ${I18n.currency(toMoney(refunded))}</strong></div>`:''}${pending>0?`<div><span>${I18n.t('Remboursement en cours')}</span><strong>${I18n.currency(toMoney(pending))}</strong></div>`:''}${refunded>0?`<div class="total"><span>${I18n.t('Montant net')}</span><strong>${I18n.currency(toMoney(net))} CAD</strong></div>`:''}</div>`;
}
function renderEventQuotePaymentContent(){
  const container=document.getElementById('eventQuotePageContent'),quote=currentEventQuote;if(!container||!quote)return;
  if(['paid','refund_pending','refunded'].includes(String(quote.paymentStatus||''))){
    window.ArtyAgreements.renderPaidQuote(container,quote,currentEventQuoteToken,{totals:eventQuotePriceBreakdownHTML});
    return;
  }
  if(quote.proposal){
    window.ArtyAgreements.renderQuote(container,quote,currentEventQuoteToken,{
      update:data=>{currentEventQuote=data;renderEventQuotePaymentContent();},
      prepare:prepareEventQuotePayment,confirm:confirmEventQuotePayment,totals:eventQuotePriceBreakdownHTML
    });
    return;
  }
  const items=(quote.inventoryItems||[]).map(item=>I18n.html`<div class="event-payment-item">${item.image?`<img src="${safeAttr(item.image)}" alt="">`:''}<span><strong>${safeText(item.name)}</strong><small>Quantité ${Number(item.quantity)||1}</small></span></div>`).join('');
  const custom=quote.customKit?I18n.html`<div class="event-payment-item"><span><strong>${safeText(quote.customKit.productLabel||I18n.t('Kit personnalisé'))}</strong><small>${safeText([quote.customKit.sizeLabel,quote.customKit.orientation].filter(Boolean).join(' · ')||I18n.t('Format à confirmer'))} · ${Number(quote.customKit.quantity)||1} exemplaire(s)</small></span></div>`:'';
  container.innerHTML=I18n.html`<div class="event-payment-shell"><header><a href="#/" class="event-payment-brand"><img src="logoarty.png" alt="ARTY"></a><span>Paiement sécurisé</span></header><div class="event-payment-grid"><main><div class="section-tag">Devis ${safeText(quote.reference)}</div><h1>${safeText(quote.eventName)}</h1><p class="event-payment-intro">Vérifiez la proposition convenue avec l’équipe ARTY avant de procéder au paiement.</p><div class="event-payment-facts"><div><span>Invités</span><strong>${Number(quote.guests)||1}</strong></div><div><span>Date</span><strong>${safeText(quote.preferredDate||I18n.t('À confirmer'))}</strong></div><div><span>Lieu</span><strong>${safeText(quote.location||I18n.t('À confirmer'))}</strong></div></div><section><h3>Solution retenue</h3><p>${safeText(quote.servicePathLabel)}</p>${items}${custom}${quote.expertBrief?`<div class="event-payment-brief">${safeText(quote.expertBrief)}</div>`:''}</section>${quote.quoteDescription?I18n.html`<section><h3>Détails du devis</h3><div class="event-payment-brief">${safeText(quote.quoteDescription)}</div></section>`:''}</main><aside><span>Montant à payer</span>${eventQuotePriceBreakdownHTML(quote)}<p>Le paiement est traité par Stripe. ARTY ne reçoit pas votre numéro complet de carte.</p><label class="checkout-policy-check"><input type="checkbox" id="eventQuotePolicy"> J’accepte les <a href="#/policies">politiques d’achat</a> et la <a href="#/privacy">politique de confidentialité</a>.</label><button type="button" class="btn btn-orange" id="eventQuotePrepareButton" onclick="prepareEventQuotePayment()">Continuer au paiement</button><div class="event-quote-stripe" id="eventQuoteStripePanel" hidden><div id="event-quote-payment-element"></div><div id="eventQuotePaymentMessage"></div><button type="button" class="btn btn-orange" id="eventQuotePayButton" onclick="confirmEventQuotePayment()">Payer ${I18n.currency(toMoney(quote.quoteAmount))}</button></div></aside></div></div>`;
}
async function prepareEventQuotePayment(){
  if(!currentEventQuote?.acceptedAt&&!document.getElementById('eventQuotePolicy')?.checked)return showToast(I18n.t('Veuillez accepter les politiques avant de continuer'),'error');
  const button=document.getElementById('eventQuotePrepareButton');if(button){button.disabled=true;button.textContent=I18n.t('Préparation...')}
  try{const response=await artyFetch(`/api/event-quotes/${encodeURIComponent(currentEventQuoteToken)}/payment`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}),data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||I18n.t('Paiement indisponible'));if(data.paid||(data.processing&&currentEventQuote?.proposal)){currentEventQuote={...currentEventQuote,...data.quote};renderEventQuotePaymentContent();return}
  if(data.processing)throw new Error(I18n.language()==='en'?'Payment is processing. Check this link again shortly.':'Le paiement est en cours. Revenez à ce lien sous peu.');if(!window.Stripe||!data.publishableKey||!data.clientSecret)throw new Error(I18n.t('Le formulaire Stripe ne peut pas être chargé'));eventQuoteStripe=Stripe(data.publishableKey);eventQuoteElements=eventQuoteStripe.elements({clientSecret:data.clientSecret,appearance:{theme:'flat',variables:{colorPrimary:'#1695a7',colorText:'#332b22',borderRadius:'14px',fontFamily:'Outfit, sans-serif'}},locale:I18n.language()});eventQuotePaymentIntentId=data.paymentIntentId;eventQuoteElements.create('payment',{layout:{type:'accordion',defaultCollapsed:false,radios:'always'},business:{name:'ARTY Création'}}).mount('#event-quote-payment-element');const panel=document.getElementById('eventQuoteStripePanel');if(panel)panel.hidden=false;if(button)button.hidden=true}catch(error){showToast(error.message||I18n.t('Paiement indisponible'),'error');if(button){button.disabled=false;button.textContent=I18n.t('Continuer au paiement')}}
}
async function confirmEventQuotePayment(){
  if(!eventQuoteStripe||!eventQuoteElements)return showToast(I18n.t('Le formulaire de paiement n’est pas prêt'),'error');const button=document.getElementById('eventQuotePayButton'),message=document.getElementById('eventQuotePaymentMessage');if(button){button.disabled=true;button.textContent=I18n.t('Paiement en cours...')}
  try{const result=await eventQuoteStripe.confirmPayment({elements:eventQuoteElements,confirmParams:{return_url:`${window.location.origin}${window.location.pathname}#/event-quote/${encodeURIComponent(currentEventQuoteToken)}`},redirect:'if_required'});if(result.error)throw new Error(result.error.message||I18n.t('Paiement refusé'));const response=await artyFetch(`/api/event-quotes/${encodeURIComponent(currentEventQuoteToken)}/confirm`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({paymentIntentId:result.paymentIntent?.id||eventQuotePaymentIntentId})}),data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||I18n.t('Confirmation impossible'));currentEventQuote={...currentEventQuote,...data.quote};renderEventQuotePaymentContent()}catch(error){if(message)message.textContent=error.message||I18n.t('Le paiement n’a pas pu être traité');if(button){button.disabled=false;button.textContent=I18n.msg`Réessayer le paiement`}}
}

/* ===== ADMIN EVENT QUOTE MANAGEMENT ===== */
function adminEventPathLabel(path){return {inventory:I18n.t('Kits du catalogue'),custom:I18n.t('Kit personnalisé'),expert:I18n.t('Accompagnement expert')}[path]||I18n.t('Demande sur mesure')}
function eventQuoteProvinceOptions(selected='QC'){return [['AB','Alberta'],['BC','British Columbia'],['MB','Manitoba'],['NB','New Brunswick'],['NL','Newfoundland and Labrador'],['NS','Nova Scotia'],['NT','Northwest Territories'],['NU','Nunavut'],['ON','Ontario'],['PE','Prince Edward Island'],['QC','Quebec'],['SK','Saskatchewan'],['YT','Yukon']].map(([code,name])=>`<option value="${code}" ${String(selected||'').toUpperCase()===code?'selected':''}>${code} — ${name}</option>`).join('')}

function adminEventRequestStatusOptions(current){const rows=[['nouvelle',I18n.t('Nouvelle')],['en étude',I18n.t('En étude')],['contactée',I18n.t('Contactée')],['devis préparé',I18n.t('Devis préparé')],['paiement prêt',I18n.t('Paiement prêt')],['payée',I18n.t('Payée')],['fermée',I18n.t('Fermée')]];let html=rows.map(([value,label])=>`<option value="${value}" ${current===value?'selected':''}>${label}</option>`).join('');if(current==='remboursée')html+=`<option value="remboursée" selected disabled>${I18n.t('Remboursée')}</option>`;return html}
function eventRequestPaymentLabel(request){if(request.quoteRefundStatus==='refunded'||request.quotePaymentStatus==='refunded')return I18n.t('Remboursé');if(request.quoteRefundStatus==='partial_refund')return I18n.t('Partiellement remboursé');if(request.quoteRefundStatus==='refund_pending'||request.quotePaymentStatus==='refund_pending')return I18n.t('Remboursement en cours');return {not_created:I18n.t('Aucun lien'),ready:I18n.t('Lien prêt'),pending:I18n.t('Paiement commencé'),processing:I18n.t('En traitement'),paid:I18n.t('Payé'),failed:I18n.t('Échec'),cancelled:I18n.t('Annulé')}[request.quotePaymentStatus||'not_created']||I18n.t('À confirmer')}
function eventRefundSummaryHTML(request){
  if(!request.quotePaidAt)return'';
  const refunded=Number(request.quoteRefundedTotal||0),pending=Number(request.quoteRefundPendingTotal||0),paid=Number(request.paymentAmountReceived||request.quoteAmount||0),net=Math.max(0,Number(request.quoteNetPaid??(paid-refunded))),remaining=Math.max(0,paid-refunded-pending);
  const history=(request.quoteRefunds||[]).filter(refund=>refund.providerStatus!=='failed'||refund.stripeRefundId).slice().reverse().map(refund=>{const status=String(refund.providerStatus||refund.status||''),label=status==='succeeded'?I18n.t('Effectué'):status==='pending'||status==='requires_action'?I18n.t('En traitement'):I18n.t('Échec');return `<div class="admin-event-refund-row"><span><strong>${I18n.currency(toMoney(refund.amount))}</strong><small>${safeText(refund.reason||I18n.t('Remboursement'))} · ${profileDate(refund.completedAt||refund.createdAt,true)}</small></span><b class="admin-status ${status==='succeeded'?'ok':status==='failed'?'out':'pending'}">${safeText(label)}</b></div>`}).join('');
  return I18n.html`<section class="admin-order-detail-card admin-event-refund-card"><div class="admin-order-detail-title"><div>${profileIcon('receipt')}<h3>Remboursements</h3></div><span>Stripe</span></div><div class="admin-payment-details"><div><span>Montant payé</span><strong>${I18n.currency(toMoney(paid))}</strong></div>${refunded>0?`<div><span>Déjà remboursé</span><strong>− ${I18n.currency(toMoney(refunded))}</strong></div>`:''}${pending>0?`<div><span>En traitement</span><strong>${I18n.currency(toMoney(pending))}</strong></div>`:''}<div><span>Montant net</span><strong>${I18n.currency(toMoney(net))}</strong></div></div>${history?`<div class="admin-event-refund-history">${history}</div>`:''}${(hasSavedRefundAction('event',request.id)||(remaining>0&&pending<=0))?`<button class="admin-refund-button" type="button" onclick="refundPrivateEvent('${safeAttr(request.id)}')">${refundActionLabel('event',request.id)}</button>`:pending>0?`<p class="admin-quote-action-note">${I18n.t('Un remboursement Stripe est en cours. Attendez sa confirmation avant d’en créer un autre.')}</p>`:`<p class="admin-quote-action-note">${I18n.t('Ce paiement a été entièrement remboursé.')}</p>`}</section>`;
}
function privateEventPaymentMeta(request){if(request.quoteRefundStatus==='refunded'||request.paymentStatus==='refunded')return{label:I18n.t('Remboursé'),className:'refunded'};if(request.quoteRefundStatus==='partial_refund')return{label:I18n.t('Partiellement remboursé'),className:'pending'};if(request.quoteRefundStatus==='refund_pending'||request.paymentStatus==='refund_pending')return{label:I18n.t('Remboursement en cours'),className:'pending'};if(request.paymentStatus==='paid')return{label:I18n.t('Paiement confirmé'),className:'paid'};return{label:I18n.status(request.status||'nouvelle'),className:'pending'}}
function mountAdminEventQuoteWorkspace(panel){
  if(!panel)return;
  Array.from(panel.querySelectorAll('.admin-section-title')).forEach(title=>{if(title.querySelector('h3')?.textContent.includes(I18n.t('Demandes d’événements'))){const table=title.nextElementSibling;title.remove();if(table?.classList.contains('admin-table-wrap'))table.remove()}});
  const cards=(eventRequests||[]).map(request=>{const paymentMeta=privateEventPaymentMeta({...request,paymentStatus:request.quotePaymentStatus});return I18n.html`<article class="admin-event-quote-card" onclick="openAdminEventRequest(${Number(request.id)})"><div class="admin-event-quote-top"><span>${safeText(request.reference||`EVT-${request.id}`)}</span><b class="account-status ${paymentMeta.className}">${safeText(paymentMeta.label)}</b></div><h4>${safeText(request.eventType||I18n.t('Événement à préciser'))}</h4><p>${safeText(request.name||'')} · ${Number(request.guests)||'?'} personne(s)</p><div><span>${safeText(adminEventPathLabel(request.servicePath))}</span><strong>${request.quoteAmount?`${I18n.currency(toMoney(Number(request.quoteRefundedTotal)>0?request.quoteNetPaid:request.quoteAmount))}`:I18n.t('Prix à préparer')}</strong></div><button type="button">Ouvrir la demande</button></article>`}).join('');
  panel.insertAdjacentHTML('beforeend',I18n.html`<section class="admin-event-quotes"><div class="admin-section-title"><div><h3>Demandes de devis</h3><p>Consultez le projet, contactez le client et créez son lien de paiement après son accord.</p></div><span>${eventRequests.length} demande${eventRequests.length>1?'s':''}</span></div><div class="admin-event-quote-grid">${cards||I18n.html('<div class="admin-empty-panel">Aucune demande de devis pour le moment.</div>')}</div></section><div class="admin-order-detail-modal" id="adminEventRequestModal" hidden><button class="admin-order-detail-backdrop" type="button" onclick="closeAdminEventRequest()" aria-label="Fermer"></button><section class="admin-order-detail-sheet admin-event-request-sheet" role="dialog" aria-modal="true"><button class="admin-order-detail-close" type="button" onclick="closeAdminEventRequest()" aria-label="Fermer">×</button><div id="adminEventRequestContent"></div></section></div>`);
}
const renderAdminEventsWithTickets=renderAdminEvents;
renderAdminEvents=function(){renderAdminEventsWithTickets()}
function openAdminEventRequest(id){
  if(window.ARTYWebsiteAdmin){showToast(I18n.language()==='en'?'Manage private requests in CRM.':'Gérez les demandes privées dans le CRM.','error');return;}
  const request=(eventRequests||[]).find(item=>String(item.id)===String(id)),modal=document.getElementById('adminEventRequestModal'),content=document.getElementById('adminEventRequestContent');if(!request||!modal||!content)return;const financialLocked=Boolean(request.quotePaidAt)||['paid','refund_pending','refunded'].includes(String(request.quotePaymentStatus||'')),lockAttr=financialLocked?'disabled':'',address=request.address||{},items=(request.inventoryItems||[]).map(item=>I18n.html`<article class="admin-event-request-product">${item.image?`<img src="${safeAttr(item.image)}" alt="">`:''}<div><strong>${safeText(item.name)}</strong><span>Quantité ${Number(item.quantity)||1}</span></div></article>`).join('');const custom=request.customKit||{},phoneHref=String(request.phone||'').replace(/[^\d+]/g,'');
  const project=request.servicePath==='inventory'?`<div class="admin-event-request-products">${items||I18n.html('<p>Aucun kit enregistré.</p>')}</div>`:request.servicePath==='custom'?I18n.html`<div class="admin-event-custom-review">${custom.paintedPreview?I18n.html`<div><span>Aperçu peint</span><img src="${safeAttr(custom.paintedPreview)}" alt="Aperçu peint de la création"></div>`:''}<div><span>Fichier couleur</span>${custom.sourceImage?I18n.html`<img src="${safeAttr(custom.sourceImage)}" alt="Composition couleur du client">`:I18n.html('<p>Non disponible</p>')}</div><div><span>Tracé de production</span>${custom.traceImage?I18n.html`<img src="${safeAttr(custom.traceImage)}" alt="Aperçu du tracé">`:I18n.html('<p>Non disponible</p>')}</div></div><div class="admin-event-custom-meta"><strong>${safeText(custom.productLabel||custom.sizeLabel||I18n.t('Création personnalisée'))}</strong><span>${safeText([custom.sizeLabel,custom.orientation].filter(Boolean).join(' · '))}</span><span>${Number(custom.quantity)||request.guests||1} kit(s)</span><span>${Number(custom.elementCount)||1} élément(s)</span><p>${safeText(custom.notes||I18n.t('Aucune instruction supplémentaire.'))}</p></div>`:I18n.html`<div class="admin-event-expert-brief"><strong>Vision du client</strong><p>${safeText(request.expertBrief||request.message||I18n.t('Aucune description fournie.'))}</p></div>`;
  content.innerHTML=I18n.html`<header class="admin-order-detail-head"><div><span>${safeText(request.reference||`EVT-${request.id}`)}</span><h2>${safeText(request.eventType||I18n.t('Demande d’événement'))}</h2><p>Reçue le ${profileDate(request.createdAt,true)}</p></div><div><b class="admin-status-badge">${safeText(I18n.status(request.status||'nouvelle'))}</b><b class="admin-status ${request.quoteRefundStatus==='refunded'?'out':request.quoteRefundStatus==='refund_pending'?'pending':request.quotePaymentStatus==='paid'?'ok':'pending'}">${safeText(eventRequestPaymentLabel(request))}</b></div></header><div class="admin-event-request-overview"><div>${eventExperienceIcon('people')}<span>Participants<strong>${Number(request.guests)||I18n.t('À confirmer')}</strong></span></div><div>${eventExperienceIcon('calendar')}<span>Date et heure<strong>${safeText([request.preferredDate,request.eventTime].filter(Boolean).join(' · ')||I18n.t('À confirmer'))}</strong></span></div><div>${eventExperienceIcon('location')}<span>Lieu<strong>${safeText(request.location||I18n.t('À confirmer'))}</strong></span></div></div><div class="admin-order-detail-columns admin-event-request-columns"><main><section class="admin-order-detail-card"><div class="admin-order-detail-title"><div>${profileIcon('user')}<h3>Coordonnées du client</h3></div><span>Contact préféré : ${request.contactPreference==='phone'?I18n.t('téléphone'):'courriel'}</span></div><div class="admin-customer-info"><div><span>Nom</span><strong>${safeText(request.name||'')}</strong></div><div><span>Courriel</span><strong>${safeText(request.email||'')}</strong></div><div><span>Téléphone</span><strong>${safeText(request.phone||I18n.t('Non indiqué'))}</strong></div></div><div class="admin-contact-actions"><a href="mailto:${safeAttr(request.email||'')}">Envoyer un courriel</a>${phoneHref?I18n.html`<a href="tel:${safeAttr(phoneHref)}">Appeler le client</a>`:''}</div></section><section class="admin-order-detail-card"><div class="admin-order-detail-title"><div>${eventExperienceIcon(request.servicePath||'expert')}<h3>${safeText(adminEventPathLabel(request.servicePath))}</h3></div></div>${project}</section>${request.message?I18n.html`<section class="admin-order-detail-card"><div class="admin-order-detail-title"><div><h3>Informations supplémentaires</h3></div></div><p>${safeText(request.message)}</p></section>`:''}</main><aside><section class="admin-order-detail-card admin-order-management"><div class="admin-order-detail-title"><div>${profileIcon('receipt')}<h3>Préparer le devis</h3></div></div><div class="form-group"><label>Statut</label><select id="eventRequestStatus-${request.id}">${adminEventRequestStatusOptions(request.status)}</select></div><div class="form-group"><label>Prix avant taxes ($ CAD)</label><input id="eventRequestAmount-${request.id}" type="number" min="0.50" step="0.01" value="${Number(request.quoteSubtotal??request.quoteAmount)||''}" placeholder="Ex: 850.00" oninput="previewAdminEventQuote(${request.id})" ${lockAttr}></div><div class="form-group"><label>Livraison / déplacement ($ CAD)</label><input id="eventRequestShipping-${request.id}" type="number" min="0" step="0.01" value="${Number(request.quoteShipping||0)}" oninput="previewAdminEventQuote(${request.id})" ${lockAttr}></div><div class="form-group"><label>Adresse</label><input id="eventRequestAddress-${request.id}" value="${safeAttr(address.line1||'')}" oninput="previewAdminEventQuote(${request.id})" ${lockAttr}></div><div class="form-row"><div class="form-group"><label>Ville</label><input id="eventRequestCity-${request.id}" value="${safeAttr(address.city||'')}" oninput="previewAdminEventQuote(${request.id})" ${lockAttr}></div><div class="form-group"><label>Province</label><select id="eventRequestProvince-${request.id}" onchange="previewAdminEventQuote(${request.id})" ${lockAttr}>${eventQuoteProvinceOptions(address.province||'QC')}</select></div></div><div class="form-group"><label>Code postal</label><input id="eventRequestPostal-${request.id}" value="${safeAttr(address.postal||'')}" ${lockAttr}></div><div id="event-quote-admin-details-${request.id}"></div><div id="eventRequestQuoteTotal-${request.id}" class="admin-event-quote-total"><span>Calcul du total…</span></div><div class="form-group"><label>Détails visibles par le client</label><textarea id="eventRequestQuote-${request.id}" placeholder="Matériel, livraison, préparation, échéancier...">${safeText(request.quoteDescription||'')}</textarea></div><div class="form-group"><label>Note interne</label><textarea id="eventRequestNote-${request.id}" placeholder="Suivi téléphonique, préférences, décisions...">${safeText(request.adminNote||'')}</textarea></div><button type="button" class="btn btn-teal" onclick="saveAdminEventRequest(${request.id},false)">Enregistrer le suivi</button><button type="button" class="btn btn-orange" onclick="saveAdminEventRequest(${request.id},true)" ${financialLocked?'disabled':''}>${request.paymentLinkUrl?I18n.t('Créer un nouveau lien et l’envoyer'):I18n.t('Créer et envoyer le lien de paiement')}</button><p class="admin-quote-action-note">Utilisez le lien de paiement seulement après avoir confirmé le devis avec le client.</p></section>${request.paymentLinkUrl&&request.quoteRefundStatus!=='refunded'?I18n.html`<section class="admin-order-detail-card admin-payment-link-card"><span>Lien de paiement</span><strong>${safeText(eventRequestPaymentLabel(request))}</strong><a href="${safeAttr(request.paymentLinkUrl)}" target="_blank" rel="noopener">Ouvrir le lien</a><button type="button" onclick="copyEventQuotePaymentLink(${request.id})">Copier le lien</button>${request.quoteEmailDelivery?.status?I18n.html`<small>Courriel : ${safeText(I18n.status(request.quoteEmailDelivery.status))}</small>`:''}</section>`:''}${eventRefundSummaryHTML(request)}</aside></div>`;modal.hidden=false;document.body.style.overflow='hidden';
  window.ArtyQuoteAdmin?.mount(document.getElementById('event-quote-admin-details-'+request.id),request,async()=>{
    await loadEventRequests();renderAdminEvents();openAdminEventRequest(id);
  });
  previewAdminEventQuote(request.id);
}
function closeAdminEventRequest(){const modal=document.getElementById('adminEventRequestModal');if(modal)modal.hidden=true;document.body.style.overflow=''}
async function previewAdminEventQuote(id){
  const box=document.getElementById(`eventRequestQuoteTotal-${id}`);if(!box)return null;
  const payload={...window.ArtyQuoteAdmin?.payload(id),quoteSubtotal:Number(document.getElementById(`eventRequestAmount-${id}`)?.value)||0,quoteShipping:Number(document.getElementById(`eventRequestShipping-${id}`)?.value)||0,quoteAddress:{line1:document.getElementById(`eventRequestAddress-${id}`)?.value.trim()||'',city:document.getElementById(`eventRequestCity-${id}`)?.value.trim()||'',province:document.getElementById(`eventRequestProvince-${id}`)?.value||'QC',postal:document.getElementById(`eventRequestPostal-${id}`)?.value.trim()||'',country:'Canada'}};
  if(payload.quoteSubtotal<.5&&!payload.quoteLines?.length){box.innerHTML='<span>'+I18n.t('Entrez un prix avant taxes')+'</span>';return null}
  try{const response=await artyFetch(`/api/admin/event-requests/${id}/quote-preview`,{method:'POST',headers:authH(),body:JSON.stringify(payload)}),data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||I18n.t('Calcul impossible'));box.innerHTML=`<div><span>${I18n.t('Sous-total')}</span><strong>${I18n.currency(toMoney(data.quoteSubtotal))}</strong></div><div><span>${I18n.t('Livraison / déplacement')}</span><strong>${I18n.currency(toMoney(data.quoteShipping))}</strong></div>${(data.quoteTaxLines||[]).map(line=>`<div><span>${safeText(line.label)} ${Number(line.rate)}%</span><strong>${I18n.currency(toMoney(line.amount))}</strong></div>`).join('')}<div class="total"><span>${I18n.t('Total à payer')}</span><strong>${I18n.currency(toMoney(data.quoteAmount))}</strong></div>`;return data}catch(error){box.innerHTML=`<span class="error">${safeText(error.message)}</span>`;return null}
}
async function saveAdminEventRequest(id,createPaymentLink){
  const payload={...window.ArtyQuoteAdmin?.payload(id),status:document.getElementById(`eventRequestStatus-${id}`)?.value,quoteSubtotal:document.getElementById(`eventRequestAmount-${id}`)?.value,quoteShipping:document.getElementById(`eventRequestShipping-${id}`)?.value,quoteAddress:{line1:document.getElementById(`eventRequestAddress-${id}`)?.value.trim()||'',city:document.getElementById(`eventRequestCity-${id}`)?.value.trim()||'',province:document.getElementById(`eventRequestProvince-${id}`)?.value||'QC',postal:document.getElementById(`eventRequestPostal-${id}`)?.value.trim()||'',country:'Canada'},quoteDescription:document.getElementById(`eventRequestQuote-${id}`)?.value.trim()||'',adminNote:document.getElementById(`eventRequestNote-${id}`)?.value.trim()||''};
  try{const pricing=await previewAdminEventQuote(id);if(createPaymentLink&&!pricing)return;let response=await artyFetch(`/api/admin/event-requests/${id}`,{method:'PATCH',headers:authH(),body:JSON.stringify(payload)}),data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||I18n.t('Mise à jour impossible'));if(createPaymentLink){if(!confirm(I18n.msg`Envoyer ce devis de ${I18n.currency(toMoney(pricing.quoteAmount))} au client?`))return;response=await artyFetch(`/api/admin/event-requests/${id}/payment-link`,{method:'POST',headers:authH(),body:JSON.stringify(payload)});data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||I18n.t('Lien de paiement impossible'));showToast(data.emailStatus==='sent'?I18n.t('Lien créé et envoyé au client'):I18n.t('Lien créé; vérifiez la livraison du courriel'),'success')}else showToast(I18n.t('Demande mise à jour'),'success');await loadEventRequests();renderAdminEvents();openAdminEventRequest(id)}catch(error){showToast(error.message||I18n.t('Erreur'),'error')}
}
async function refundPrivateEvent(id){
  const request=(eventRequests||[]).find(item=>String(item.id)===String(id));
  if(!request)return;
  return submitRefundAction('event',id,()=>{
    const paid=Number(request.paymentAmountReceived||request.quoteAmount||0),pending=Number(request.quoteRefundPendingTotal||0);
    if(pending>0){showToast(I18n.t('Un remboursement Stripe est déjà en cours.'),'error');return null;}
    return promptRefundInputs(Math.max(0,paid-Number(request.quoteRefundedTotal||0)),false);
  },async ()=>{await loadEventRequests();renderAdminEvents();openAdminEventRequest(id)});
}
function copyEventQuotePaymentLink(id){const request=(eventRequests||[]).find(item=>String(item.id)===String(id));if(!request?.paymentLinkUrl)return;navigator.clipboard?.writeText(request.paymentLinkUrl).then(()=>showToast(I18n.t('Lien copié'),'success')).catch(()=>showToast(I18n.t('Impossible de copier le lien'),'error'))}
document.addEventListener('keydown',event=>{if(event.key==='Escape')closeAdminEventRequest()});

/* ===== ARTY DESIGN STUDIO — unified custom canvas and bag editor ===== */
const designStudioProducts={
  canvas:{get label(){return I18n.t('Toile rectangulaire')},get shortLabel(){return I18n.t('Toile')},get description(){return I18n.t('Un canevas personnalisé à tracer et à peindre.')}},
  bag:{get label(){return I18n.t('Sac en toile')},get shortLabel(){return I18n.t('Sac')},get description(){return I18n.t('Un sac réutilisable avec votre création à peindre.')}}
};
const designStudioSizes={
  petit:{label:'11 x 14',price:49.99},
  moyen:{label:'16 x 20',price:69.99},
  grand:{label:'18 x 24',price:89.99}
};
function designStudioInitialState(){return{product:'canvas',size:'moyen',orientation:'portrait',view:'edit',activePanel:'templates',elements:[],selectedId:null,quantity:1,notes:'',zoom:.72,zoomAuto:true,history:[],future:[]}}
let designStudioState=designStudioInitialState();
let designStudioRuntime={canvas:null,ctx:null,dragMode:'',resizeHandle:'',pointerId:null,startPoint:null,startElement:null,images:new Map(),busy:false};
let designStudioContext='shop';
const DESIGN_STUDIO_DRAFT_KEY='arty-design-studio-draft-v2';
let designStudioDraftRestored=false;

function cloneDesignStudioState(state){return{...state,elements:(state.elements||[]).map(item=>({...item})),history:[],future:[]}}
function scheduleDesignStudioDraftSave(){
  if(isEventDesignStudio()||typeof localStorage==='undefined')return;
  clearTimeout(designStudioRuntime.draftTimer);
  designStudioRuntime.draftTimer=setTimeout(()=>{
    const snapshot={product:designStudioState.product,size:designStudioState.size,orientation:designStudioState.orientation,studioOptions:Array.isArray(designStudioState.studioOptions)?[...designStudioState.studioOptions]:[],view:designStudioState.view,activePanel:designStudioState.activePanel,elements:designStudioState.elements.map(item=>({...item})),selectedId:designStudioState.selectedId,quantity:designStudioState.quantity,notes:designStudioState.notes,zoom:designStudioState.zoom,zoomAuto:designStudioState.zoomAuto,savedAt:Date.now()};
    try{localStorage.setItem(DESIGN_STUDIO_DRAFT_KEY,JSON.stringify(snapshot))}catch{
      try{localStorage.setItem(DESIGN_STUDIO_DRAFT_KEY,JSON.stringify({...snapshot,elements:snapshot.elements.map(item=>item.type==='image'?{...item,trace:''}:item)}))}catch{}
    }
  },220);
}
function restoreDesignStudioDraft(){
  designStudioDraftRestored=true;
  if(isEventDesignStudio()||typeof localStorage==='undefined')return false;
  try{
    const saved=JSON.parse(localStorage.getItem(DESIGN_STUDIO_DRAFT_KEY)||'null');
    if(!saved||Date.now()-Number(saved.savedAt||0)>30*24*60*60*1000||!Array.isArray(saved.elements))return false;
    designStudioState={...designStudioInitialState(),...saved,elements:saved.elements.map(item=>({...item})),history:[],future:[]};
    return designStudioState.elements.length>0;
  }catch{return false}
}
function clearDesignStudioDraft(){if(typeof localStorage!=='undefined')try{localStorage.removeItem(DESIGN_STUDIO_DRAFT_KEY)}catch{}designStudioDraftRestored=true}
function isEventDesignStudio(){return designStudioContext==='event'}
function prepareDesignStudioRoute(hash){
  const requested=new URLSearchParams(String(hash||'').split('?')[1]||'').get('mode')==='event'?'event':'shop';
  if(requested===designStudioContext){if(requested==='shop'&&!designStudioDraftRestored&&!designStudioState.elements.length)restoreDesignStudioDraft();return}
  if(requested==='event'){
    designStudioState=eventStudioDraftState?cloneDesignStudioState(eventStudioDraftState):designStudioInitialState();
    if(!eventStudioDraftState){designStudioState.quantity=Number(eventBuilderState.customKit?.quantity)||Number(eventBuilderState.guests)||1;designStudioState.notes=eventBuilderState.customKit?.notes||''}
  }else{designStudioState=designStudioInitialState();restoreDesignStudioDraft()}
  designStudioRuntime.images=new Map();designStudioContext=requested;
}
function openEventDesignStudio(){if(designStudioContext==='event'){designStudioState.quantity=Number(eventBuilderState.customKit?.quantity)||Number(eventBuilderState.guests)||1;designStudioState.notes=eventBuilderState.customKit?.notes||designStudioState.notes||''}eventBuilderState.step=3;navigate('#/studio?mode=event')}

function designStudioIcon(name){
  const paths={
    back:'<path d="m15 18-6-6 6-6"></path><path d="M9 12h10"></path>',
    template:'<rect x="4" y="4" width="16" height="16" rx="3"></rect><path d="M4 9h16M9 9v11"></path>',
    image:'<rect x="3" y="4" width="18" height="16" rx="3"></rect><circle cx="9" cy="10" r="2"></circle><path d="m5 18 5-5 3 3 2-2 4 4"></path>',
    text:'<path d="M5 6h14M12 6v13M8 19h8"></path>',
    shape:'<circle cx="9" cy="9" r="5"></circle><rect x="11" y="11" width="9" height="9" rx="2"></rect>',
    layers:'<path d="m12 3 9 5-9 5-9-5 9-5z"></path><path d="m3 12 9 5 9-5M3 16l9 5 9-5"></path>',
    undo:'<path d="M9 7 5 11l4 4"></path><path d="M5 11h8a6 6 0 0 1 6 6"></path>',
    redo:'<path d="m15 7 4 4-4 4"></path><path d="M19 11h-8a6 6 0 0 0-6 6"></path>',
    cart:'<circle cx="9" cy="20" r="1"></circle><circle cx="18" cy="20" r="1"></circle><path d="M3 4h2l2.4 11.2a2 2 0 0 0 2 1.6h7.8a2 2 0 0 0 2-1.6L21 8H7"></path>',
    upload:'<path d="M12 16V4M7 9l5-5 5 5"></path><path d="M5 15v4h14v-4"></path>',
    canvas:'<rect x="5" y="3" width="14" height="16" rx="2"></rect><path d="M9 22l3-3 3 3M12 19v3"></path>',
    bag:'<path d="M5 8h14l-1 13H6L5 8z"></path><path d="M9 8V6a3 3 0 0 1 6 0v2"></path>',
    plus:'<path d="M12 5v14M5 12h14"></path>',
    copy:'<rect x="8" y="8" width="11" height="11" rx="2"></rect><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"></path>',
    trash:'<path d="M4 7h16M9 7V4h6v3M7 7l1 14h8l1-14M10 11v6M14 11v6"></path>',
    forward:'<path d="m12 4 5 5h-3v6H7V9H4l5-5"></path>',
    backward:'<path d="m12 20-5-5h3V9h7v6h3l-5 5"></path>',
    center:'<path d="M4 7h16M7 12h10M4 17h16"></path>',
    check:'<path d="m5 12 4 4L19 6"></path>',
    zoom:'<circle cx="10" cy="10" r="6"></circle><path d="m15 15 5 5M8 10h4M10 8v4"></path>'
  };
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name]||paths.shape}</svg>`;
}
function designStudioPrice(){
  if(designStudioState.product==='canvas')return designStudioSizes[designStudioState.size]?.price||69.99;
  const images=designStudioState.elements.filter(item=>item.type==='image').length;
  return 34.99+Math.max(0,images-1)*6;
}
function designStudioProductLabel(){
  if(designStudioState.product==='bag')return designStudioProducts.bag.label;
  return `${designStudioProducts.canvas.label} ${designStudioSizes[designStudioState.size]?.label||''}`.trim();
}
function renderDesignStudioPage(){
  const container=document.getElementById('designStudioPageContent');if(!container)return;
  const eventMode=isEventDesignStudio(),primaryLabel=eventMode?I18n.t('Continuer mon événement'):I18n.t('Ajouter au panier');
  container.innerHTML=I18n.html`<div class="design-studio-app">
    ${mobileStudioChrome()}
    <header class="design-studio-topbar">
      <div class="design-studio-brand"><button type="button" class="design-studio-exit" onclick="exitDesignStudio()" aria-label="${eventMode?I18n.t('Retourner à la demande'):I18n.t('Quitter le studio')}">${designStudioIcon('back')}<span>${eventMode?I18n.t('Retour'):I18n.t('Quitter')}</span></button><i aria-hidden="true"></i><img src="logoarty.png" alt="ARTY"><span><strong>${eventMode?I18n.t('Studio pour votre événement'):I18n.t('Studio de création')}</strong><small>${eventMode?safeText(eventBuilderState.eventName||I18n.t('Création liée au devis')):I18n.t('Votre design, prêt à peindre')}</small></span></div>
      ${languageSwitchHTML()}<div class="design-studio-history"><button type="button" onclick="designStudioUndo()" data-studio-action="undo" aria-label="Annuler" ${designStudioState.history.length?'':'disabled'}>${designStudioIcon('undo')}</button><button type="button" onclick="designStudioRedo()" data-studio-action="redo" aria-label="Rétablir" ${designStudioState.future.length?'':'disabled'}>${designStudioIcon('redo')}</button></div>
      <div class="design-studio-view-tabs" role="tablist" aria-label="Type d’aperçu"><button type="button" data-studio-view="edit" class="${designStudioState.view==='edit'?'active':''}" onclick="setDesignStudioView('edit')">Création</button><button type="button" data-studio-view="trace" class="${designStudioState.view==='trace'?'active':''}" onclick="setDesignStudioView('trace')">Tracé du kit</button><button type="button" data-studio-view="painted" class="${designStudioState.view==='painted'?'active':''}" onclick="setDesignStudioView('painted')">Aperçu peint</button></div>
      <div class="design-studio-order"><span><small id="designStudioProductTop">${safeText(designStudioProductLabel())}</small><strong id="designStudioPriceTop">${eventMode?I18n.t('Devis personnalisé'):`${I18n.currency(toMoney(designStudioPrice()))}`}</strong></span><button type="button" id="designStudioCartButton" onclick="handleDesignStudioPrimaryAction()">${designStudioIcon(eventMode?'check':'cart')}<b>${primaryLabel}</b></button></div>
    </header>
    <div class="design-studio-body">
      <nav class="design-studio-tools" aria-label="Outils de création">
        ${designStudioToolButton('templates','template',I18n.t('Modèles'))}
        ${designStudioToolButton('images','image','Images')}
        ${designStudioToolButton('text','text',I18n.t('Texte'))}
        ${designStudioToolButton('shapes','shape',I18n.t('Formes'))}
        ${designStudioToolButton('layers','layers',I18n.t('Calques'))}
      </nav>
      <aside class="design-studio-library" id="designStudioLibrary"></aside>
      <main class="design-studio-workspace">
        <div class="design-studio-workspace-head"><span id="designStudioViewLabel">${designStudioViewLabel()}</span><small id="designStudioHint">${designStudioViewHint()}</small><button type="button" id="designStudioEditReturn" onclick="setDesignStudioView('edit')" ${designStudioState.view==='edit'?'hidden':''}>Modifier le design</button></div>
        <div class="design-studio-canvas-scroll" id="designStudioCanvasScroll"><canvas id="designStudioCanvas" width="1200" height="900" style="width:${Math.round(1200*designStudioState.zoom)}px" aria-label="Zone de création personnalisée"></canvas></div>
        ${mobileStudioWorkspaceControls()}
        <div class="design-studio-zoom">${designStudioIcon('zoom')}<input type="range" min="30" max="110" value="${Math.round(designStudioState.zoom*100)}" oninput="setDesignStudioZoom(this.value)"><span id="designStudioZoomValue">${Math.round(designStudioState.zoom*100)}%</span></div>
      </main>
      <aside class="design-studio-inspector" id="designStudioInspector"></aside>
    </div>
    <div class="design-studio-busy" id="designStudioBusy" hidden><span></span><strong id="designStudioBusyText">Préparation de votre image...</strong></div>
  </div>`;
  renderDesignStudioLibrary();renderDesignStudioInspector();initDesignStudioCanvas();syncMobileStudioUI();updateMobileViewport();requestAnimationFrame(()=>fitDesignStudioCanvas());
}
function exitDesignStudio(){if(isEventDesignStudio()){eventStudioDraftState=cloneDesignStudioState(designStudioState);eventBuilderState.step=3;navigate('#/event-builder');return}navigate('#/paintings')}
function designStudioToolButton(panel,icon,label){return `<button type="button" class="${designStudioState.activePanel===panel?'active':''}" data-studio-panel="${panel}" onclick="setDesignStudioPanel('${panel}')">${designStudioIcon(icon)}<span>${label}</span></button>`}
function designStudioViewLabel(){return{edit:I18n.t('Mode création'),trace:I18n.t('Tracé livré dans le kit'),painted:I18n.t('Simulation du résultat peint')}[designStudioState.view]||I18n.t('Mode création')}
function designStudioViewHint(){return{edit:I18n.t('Sélectionnez et déplacez les éléments directement sur le produit.'),trace:I18n.t('Aperçu des lignes qui serviront à tracer et à peindre.'),painted:I18n.t('Simulation colorée basée sur vos images et vos réglages.')}[designStudioState.view]||''}
function setDesignStudioPanel(panel){if(isMobileDesignStudio()){setMobileStudioSheet(panel);return}designStudioState.activePanel=panel;document.querySelectorAll('[data-studio-panel]').forEach(button=>button.classList.toggle('active',button.dataset.studioPanel===panel));renderDesignStudioLibrary()}
function renderDesignStudioLibrary(){
  const panel=document.getElementById('designStudioLibrary');if(!panel)return;
  const imageItems=designStudioState.elements.filter(item=>item.type==='image');
  if(designStudioState.activePanel==='templates')panel.innerHTML=I18n.html`<div class="studio-panel-head"><span>Produit</span><h2>Choisissez votre modèle</h2><p>Votre création s’adapte automatiquement à la zone imprimable.</p></div><div class="studio-template-list"><button type="button" class="studio-template-card ${designStudioState.product==='canvas'?'active':''}" onclick="selectDesignStudioProduct('canvas')"><span>${designStudioIcon('canvas')}</span><div><strong>Toile rectangulaire</strong><small>Kit avec tracé à peindre</small></div>${designStudioState.product==='canvas'?designStudioIcon('check'):''}</button><button type="button" class="studio-template-card ${designStudioState.product==='bag'?'active':''}" onclick="selectDesignStudioProduct('bag')"><span>${designStudioIcon('bag')}</span><div><strong>Sac en toile</strong><small>Création à peindre sur tissu</small></div>${designStudioState.product==='bag'?designStudioIcon('check'):''}</button></div>${designStudioState.product==='canvas'?I18n.html`<div class="studio-panel-section"><label>Format de la toile</label><div class="studio-size-list">${Object.entries(designStudioSizes).map(([key,value])=>`<button type="button" class="${designStudioState.size===key?'active':''}" onclick="setDesignStudioSize('${key}')"><strong>${value.label}</strong><span>${isEventDesignStudio()?I18n.t('Format'):`${I18n.currency(toMoney(value.price))}`}</span></button>`).join('')}</div></div><div class="studio-panel-section"><label>Orientation</label><div class="studio-segmented"><button type="button" class="${designStudioState.orientation==='portrait'?'active':''}" onclick="setDesignStudioOrientation('portrait')">Verticale</button><button type="button" class="${designStudioState.orientation==='landscape'?'active':''}" onclick="setDesignStudioOrientation('landscape')">Horizontale</button></div></div>`:I18n.html`<div class="studio-info-card"><strong>Sac en toile naturel</strong><p>${isEventDesignStudio()?I18n.t('La zone centrale recevra votre création personnalisée pour l’événement.'):I18n.t('La zone centrale recevra votre tracé personnalisé. Une image est comprise; chaque image additionnelle ajoute 6 $.')}</p></div>`}`;
  if(designStudioState.activePanel==='images')panel.innerHTML=I18n.html`<div class="studio-panel-head"><span>Images</span><h2>Ajoutez vos photos</h2><p>Ajoutez jusqu’à six images, puis placez-les librement.</p></div><label class="studio-upload-zone" id="designStudioDropZone" for="designStudioUploadInput">${designStudioIcon('upload')}<strong>Téléverser des images</strong><small>JPG, PNG ou WEBP · 10 Mo maximum</small></label><input type="file" id="designStudioUploadInput" class="visually-hidden-file" accept="image/png,image/jpeg,image/webp" multiple onchange="handleDesignStudioUpload(event)"><div class="studio-media-grid">${imageItems.map(item=>`<button type="button" class="${designStudioState.selectedId===item.id?'active':''}" onclick="selectDesignStudioElement('${safeAttr(item.id)}')"><img src="${safeAttr(item.source)}" alt=""><span>${safeText(item.name||'Image')}</span></button>`).join('')||I18n.html('<div class="studio-panel-empty">Vos images apparaîtront ici.</div>')}</div>`;
  if(designStudioState.activePanel==='text')panel.innerHTML=I18n.html`<div class="studio-panel-head"><span>Texte</span><h2>Ajoutez un message</h2><p>Écrivez un nom, une date ou une courte phrase.</p></div><div class="studio-add-text"><textarea id="designStudioNewText" maxlength="120" placeholder="Écrivez votre texte...">Votre texte</textarea><button type="button" onclick="addDesignStudioText()">${designStudioIcon('plus')}Ajouter le texte</button></div><div class="studio-panel-section"><label>Styles rapides</label><div class="studio-text-presets"><button type="button" onclick="addDesignStudioText(I18n.t('Notre journée'), 'title')"><strong>Grand titre</strong><span>Notre journée</span></button><button type="button" onclick="addDesignStudioText(I18n.t('12 juillet 2026'), 'script')"><strong>Écriture créative</strong><span>12 juillet 2026</span></button><button type="button" onclick="addDesignStudioText(I18n.t('Créé avec ARTY'), 'small')"><strong>Petit texte</strong><span>Créé avec ARTY</span></button></div></div>`;
  if(designStudioState.activePanel==='shapes')panel.innerHTML=I18n.html`<div class="studio-panel-head"><span>Formes</span><h2>Ajoutez une décoration</h2><p>Utilisez des formes simples pour compléter votre composition.</p></div><div class="studio-shape-grid"><button type="button" onclick="addDesignStudioShape('circle')"><span class="shape-circle"></span><strong>Cercle</strong></button><button type="button" onclick="addDesignStudioShape('rectangle')"><span class="shape-rectangle"></span><strong>Rectangle</strong></button><button type="button" onclick="addDesignStudioShape('star')"><span class="shape-star">☆</span><strong>Étoile</strong></button><button type="button" onclick="addDesignStudioShape('heart')"><span class="shape-heart">♡</span><strong>Cœur</strong></button></div>`;
  if(designStudioState.activePanel==='layers')panel.innerHTML=I18n.html`<div class="studio-panel-head"><span>Calques</span><h2>Organisez le design</h2><p>Les éléments du haut apparaissent devant les autres.</p></div><div class="studio-layer-list">${[...designStudioState.elements].reverse().map(item=>`<button type="button" class="${designStudioState.selectedId===item.id?'active':''}" onclick="selectDesignStudioElement('${safeAttr(item.id)}')"><span class="studio-layer-thumb">${item.type==='image'?`<img src="${safeAttr(item.source)}" alt="">`:item.type==='text'?designStudioIcon('text'):designStudioIcon('shape')}</span><span><strong>${safeText(designStudioElementName(item))}</strong><small>${item.type==='image'?'Image':item.type==='text'?I18n.t('Texte'):I18n.t('Forme')}</small></span></button>`).join('')||I18n.html('<div class="studio-panel-empty">Ajoutez une image, un texte ou une forme.</div>')}</div>`;
  panel.insertAdjacentHTML('beforeend',window.ArtyLegalLinks?.links(['studio','privacy'])||'');
  setupDesignStudioDropZone();syncMobileStudioUI();
}
function designStudioElementName(item){if(item.type==='text')return item.text||I18n.t('Texte');if(item.type==='shape')return{circle:I18n.t('Cercle'),rectangle:'Rectangle',star:I18n.t('Étoile'),heart:'Cœur'}[item.shape]||I18n.t('Forme');return item.name||'Image'}
function designStudioPrintSpec(){
  const bag=designStudioState.product==='bag';
  let width=16,height=20;
  if(!bag){const label=String(designStudioSizes[designStudioState.size]?.label||'').match(/(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)/);if(label){width=Number(label[1])||width;height=Number(label[2])||height}}
  else{width=12;height=12}
  if(!bag&&designStudioState.orientation==='landscape')[width,height]=[height,width];
  const dpi=150;
  return{width,height,dpi,pixelWidth:Math.round(width*dpi),pixelHeight:Math.round(height*dpi),label:`${width} × ${height} po · ${dpi} DPI`};
}
function designStudioQualitySummary(){
  const images=designStudioState.elements.filter(item=>item.type==='image');
  if(!images.length)return{status:'good',title:'Qualité d’impression',detail:'Votre composition utilise des éléments vectoriels, prêts pour le tracé.'};
  const spec=designStudioPrintSpec(),dpis=images.map(item=>{const sourceWidth=Number(item.sourceWidth)||0;if(!sourceWidth)return null;return sourceWidth/Math.max(.1,spec.width*Math.max(.08,Number(item.w)||.08))}).filter(value=>Number.isFinite(value));
  if(!dpis.length)return{status:'warn',title:'Vérifiez la qualité de vos images',detail:'La résolution de vos fichiers sera vérifiée avant la production.'};
  const minDpi=Math.round(Math.min(...dpis));
  return minDpi<150?{status:'warn',title:'Une image peut manquer de netteté',detail:`Résolution estimée : ${minDpi} DPI · agrandissez la source ou réduisez son cadrage.`}:{status:'good',title:'Qualité d’impression vérifiée',detail:`Résolution minimale estimée : ${minDpi} DPI · export ${spec.label}.`};
}
function designStudioQualityCard(){const summary=designStudioQualitySummary();return I18n.html`<div class="studio-print-quality ${summary.status}"><span>${summary.title}</span><strong>${summary.status==='good'?'Prêt pour la production':'À vérifier'}</strong><small>${summary.detail}</small></div>`}
function setDesignStudioNotes(value){designStudioState.notes=String(value||'').slice(0,400);scheduleDesignStudioDraftSave()}
function designStudioOrderCard(){const eventMode=isEventDesignStudio();return I18n.html`<div class="studio-order-card ${eventMode?'event-mode':''}"><div><span>${eventMode?I18n.t('Projet de l’événement'):I18n.t('Votre produit')}</span><strong>${safeText(designStudioProductLabel())}</strong></div><label>${eventMode?I18n.t('Nombre de kits identiques'):I18n.t('Quantité')}<input type="number" min="1" max="${eventMode?'1000':'50'}" value="${designStudioState.quantity}" onchange="setDesignStudioQuantity(this.value)"></label><label>Note pour la production<textarea maxlength="400" placeholder="Une précision pour notre équipe..." oninput="setDesignStudioNotes(this.value)">${safeText(designStudioState.notes||'')}</textarea></label>${eventMode?'':designStudioQualityCard()}<div class="studio-order-total"><span>${eventMode?I18n.t('Tarification'):I18n.t('Prix unitaire')}</span><strong>${eventMode?I18n.t('Incluse au devis'):`${I18n.currency(toMoney(designStudioPrice()))}`}</strong></div><button type="button" onclick="handleDesignStudioPrimaryAction()">${designStudioIcon(eventMode?'check':'cart')}${eventMode?I18n.t('Continuer mon événement'):I18n.t('Ajouter au panier')}</button></div>`}
function designStudioRange(label,key,value,min,max,step=1){return `<label class="studio-property-range"><span>${label}<output data-studio-value="${key}">${Math.round(Number(value)||0)}${key==='rotation'?'°':'%'}</output></span><input type="range" min="${min}" max="${max}" step="${step}" value="${Number(value)||0}" onpointerdown="designStudioPushHistory()" oninput="updateDesignStudioElement('${key}',this.value)"></label>`}
function renderDesignStudioInspector(){
  const panel=document.getElementById('designStudioInspector');if(!panel)return;
  const item=designStudioSelected();
  if(!item){panel.innerHTML=I18n.html`<div class="studio-inspector-head"><span>Propriétés</span><h2>Votre création</h2><p>Sélectionnez un élément sur le produit pour le modifier.</p></div><div class="studio-inspector-empty">${designStudioIcon('center')}<strong>Tout est prêt</strong><span>Ajoutez une image, un texte ou une forme depuis les outils à gauche.</span></div>${designStudioOrderCard()}`;syncMobileStudioUI();return}
  const imageControls=item.type==='image'?I18n.html`<div class="studio-property-group"><label>Remplissage</label><div class="studio-segmented"><button type="button" class="${item.fit==='contain'?'active':''}" onclick="updateDesignStudioElement('fit','contain',true)">Image entière</button><button type="button" class="${item.fit==='cover'?'active':''}" onclick="updateDesignStudioElement('fit','cover',true)">Remplir</button></div></div><div class="studio-property-group"><label>Réglages de l’image</label>${designStudioRange(I18n.t('Contraste'),'contrast',item.contrast,50,170)}${designStudioRange(I18n.t('Luminosité'),'brightness',item.brightness,50,150)}${designStudioRange(I18n.t('Couleurs'),'saturation',item.saturation,0,190)}${designStudioRange(I18n.t('Détail du tracé'),'traceDetail',item.traceDetail||48,20,90)}<div class="studio-preset-row"><button type="button" onclick="applyDesignStudioImagePreset('natural')">Naturel</button><button type="button" onclick="applyDesignStudioImagePreset('vivid')">Vif</button><button type="button" onclick="applyDesignStudioImagePreset('soft')">Doux</button></div></div>`:'';
  const textControls=item.type==='text'?I18n.html`<div class="studio-property-group"><label>Contenu du texte</label><textarea maxlength="120" onfocus="designStudioPushHistory()" oninput="updateDesignStudioElement('text',this.value)">${safeText(item.text||'')}</textarea></div><div class="studio-property-grid"><label>Police<select onchange="updateDesignStudioElement('fontFamily',this.value,true)"><option value="Outfit" ${item.fontFamily==='Outfit'?'selected':''}>Moderne</option><option value="Caveat" ${item.fontFamily==='Caveat'?'selected':''}>Créative</option><option value="Georgia" ${item.fontFamily==='Georgia'?'selected':''}>Classique</option></select></label><label>Couleur<input type="color" value="${safeAttr(item.color||'#1f6d78')}" onchange="updateDesignStudioElement('color',this.value,true)"></label></div>${designStudioRange(I18n.t('Taille du texte'),'fontSize',item.fontSize,4,24)}`:'';
  const shapeControls=item.type==='shape'?I18n.html`<div class="studio-property-grid"><label>Couleur<input type="color" value="${safeAttr(item.color||'#e8863a')}" onchange="updateDesignStudioElement('color',this.value,true)"></label><label>Style<select onchange="updateDesignStudioElement('filled',this.value==='true',true)"><option value="true" ${item.filled!==false?'selected':''}>Plein</option><option value="false" ${item.filled===false?'selected':''}>Contour</option></select></label></div>`:'';
  panel.innerHTML=I18n.html`<div class="studio-inspector-head"><span>Élément sélectionné</span><h2>${safeText(designStudioElementName(item))}</h2><p>${item.type==='image'?I18n.t('Ajustez le cadrage et le rendu de cette image.'):item.type==='text'?I18n.t('Personnalisez le texte et sa présentation.'):I18n.t('Modifiez cette forme décorative.')}</p></div>${imageControls}${textControls}${shapeControls}<div class="studio-property-group"><label>Position et taille</label><div class="studio-resize-tip">Faites glisser une poignée autour de l’élément pour le redimensionner.</div>${designStudioRange(I18n.t('Largeur'),'scale',Math.round(item.w*100),8,160)}${designStudioRange('Rotation','rotation',item.rotation||0,-180,180)}${designStudioRange(I18n.t('Opacité'),'opacity',item.opacity??100,10,100)}<div class="studio-align-row"><button type="button" onclick="alignDesignStudioElement('horizontal')">Centrer horizontalement</button><button type="button" onclick="alignDesignStudioElement('vertical')">Centrer verticalement</button></div></div><div class="studio-element-actions"><button type="button" onclick="moveDesignStudioElement(-1)">${designStudioIcon('backward')}Derrière</button><button type="button" onclick="moveDesignStudioElement(1)">${designStudioIcon('forward')}Devant</button><button type="button" onclick="duplicateDesignStudioElement()">${designStudioIcon('copy')}Dupliquer</button><button type="button" class="danger" onclick="removeDesignStudioElement()">${designStudioIcon('trash')}Supprimer</button></div>${designStudioOrderCard()}`;syncMobileStudioUI();
}
function designStudioGeometry(){
  if(designStudioState.product==='bag')return{product:{x:285,y:210,w:630,h:625},print:{x:345,y:288,w:510,h:505}};
  const product=designStudioState.orientation==='landscape'?{x:250,y:170,w:700,h:560}:{x:320,y:100,w:560,h:700};
  return{product,print:{x:product.x+18,y:product.y+18,w:product.w-36,h:product.h-36}};
}
function initDesignStudioCanvas(){
  const canvas=document.getElementById('designStudioCanvas');if(!canvas)return;
  designStudioRuntime.canvas=canvas;designStudioRuntime.ctx=canvas.getContext('2d');
  canvas.onpointerdown=designStudioPointerDown;canvas.onpointermove=designStudioPointerMove;canvas.onpointerup=designStudioPointerUp;canvas.onpointercancel=designStudioPointerUp;canvas.onlostpointercapture=designStudioPointerUp;
  designStudioState.elements.forEach(designStudioHydrateElement);drawDesignStudio();initMobileStudioCanvas(canvas);
}
function designStudioImageKey(item,variant){return `${item.id}:${variant}`}
function designStudioHydrateElement(item){
  if(item.type!=='image')return;
  [['source',item.source],['trace',item.trace]].forEach(([variant,src])=>{if(!src)return;const key=designStudioImageKey(item,variant),existing=designStudioRuntime.images.get(key);if(existing?.src===src)return;const image=new Image();image.onload=drawDesignStudio;image.src=src;designStudioRuntime.images.set(key,image)});
}
function drawDesignStudio(){const ctx=designStudioRuntime.ctx;if(!ctx)return;renderDesignStudioScene(ctx,designStudioState.view,true)}
function renderDesignStudioScene(ctx,view,showSelection=false){
  const canvas=ctx.canvas,geometry=designStudioGeometry(),product=geometry.product,print=geometry.print;
  ctx.save();ctx.clearRect(0,0,canvas.width,canvas.height);ctx.fillStyle=view==='edit'?'#eef0f2':'#f3f0eb';ctx.fillRect(0,0,canvas.width,canvas.height);
  if(view==='edit'){ctx.fillStyle='rgba(73,88,94,.12)';for(let x=24;x<canvas.width;x+=24)for(let y=24;y<canvas.height;y+=24){ctx.beginPath();ctx.arc(x,y,1.2,0,Math.PI*2);ctx.fill()}}
  ctx.shadowColor='rgba(38,34,28,.22)';ctx.shadowBlur=34;ctx.shadowOffsetY=20;
  if(designStudioState.product==='canvas'){
    ctx.fillStyle='#d7b68d';drawRoundedRect(ctx,product.x-13,product.y-13,product.w+26,product.h+26,12);ctx.fill();ctx.shadowColor='transparent';
    ctx.fillStyle='#fffdfa';drawRoundedRect(ctx,product.x,product.y,product.w,product.h,5);ctx.fill();
    ctx.strokeStyle='#e9e0d5';ctx.lineWidth=3;ctx.stroke();
  }else{
    const bagGradient=ctx.createLinearGradient(product.x,product.y,product.x+product.w,product.y+product.h);bagGradient.addColorStop(0,'#f4e5cf');bagGradient.addColorStop(.48,'#ead5b8');bagGradient.addColorStop(1,'#dfc29d');
    ctx.shadowColor='transparent';ctx.lineCap='round';ctx.lineJoin='round';
    ctx.strokeStyle='#b98b59';ctx.lineWidth=34;ctx.beginPath();ctx.moveTo(product.x+142,product.y+46);ctx.bezierCurveTo(product.x+150,product.y-170,product.x+480,product.y-170,product.x+488,product.y+46);ctx.stroke();
    ctx.strokeStyle='#ead2b1';ctx.lineWidth=22;ctx.beginPath();ctx.moveTo(product.x+142,product.y+46);ctx.bezierCurveTo(product.x+150,product.y-170,product.x+480,product.y-170,product.x+488,product.y+46);ctx.stroke();
    ctx.strokeStyle='#c69b6c';ctx.lineWidth=27;ctx.beginPath();ctx.moveTo(product.x+188,product.y+48);ctx.bezierCurveTo(product.x+198,product.y-125,product.x+432,product.y-125,product.x+442,product.y+48);ctx.stroke();
    ctx.strokeStyle='#f0dcc0';ctx.lineWidth=17;ctx.beginPath();ctx.moveTo(product.x+188,product.y+48);ctx.bezierCurveTo(product.x+198,product.y-125,product.x+432,product.y-125,product.x+442,product.y+48);ctx.stroke();
    ctx.shadowColor='rgba(38,34,28,.2)';ctx.shadowBlur=30;ctx.shadowOffsetY=20;ctx.fillStyle=bagGradient;ctx.beginPath();ctx.moveTo(product.x+55,product.y);ctx.quadraticCurveTo(product.x+8,product.y+18,product.x+18,product.y+88);ctx.lineTo(product.x+48,product.y+product.h-42);ctx.quadraticCurveTo(product.x+52,product.y+product.h,product.x+105,product.y+product.h);ctx.lineTo(product.x+product.w-105,product.y+product.h);ctx.quadraticCurveTo(product.x+product.w-52,product.y+product.h,product.x+product.w-48,product.y+product.h-42);ctx.lineTo(product.x+product.w-18,product.y+88);ctx.quadraticCurveTo(product.x+product.w-8,product.y+18,product.x+product.w-55,product.y);ctx.closePath();ctx.fill();
    ctx.shadowColor='transparent';ctx.strokeStyle='#c59a6b';ctx.lineWidth=5;ctx.stroke();
    ctx.strokeStyle='rgba(151,109,67,.35)';ctx.lineWidth=3;ctx.beginPath();ctx.moveTo(product.x+53,product.y+62);ctx.quadraticCurveTo(product.x+product.w/2,product.y+83,product.x+product.w-53,product.y+62);ctx.stroke();
    ctx.save();ctx.globalAlpha=.12;ctx.strokeStyle='#9c744e';ctx.lineWidth=1;for(let y=product.y+95;y<product.y+product.h-30;y+=12){ctx.beginPath();ctx.moveTo(product.x+48,y);ctx.lineTo(product.x+product.w-48,y+2);ctx.stroke()}ctx.restore();
  }
  ctx.save();drawRoundedRect(ctx,print.x,print.y,print.w,print.h,designStudioState.product==='bag'?12:2);ctx.clip();
  if(view!=='edit'){ctx.fillStyle=designStudioState.product==='bag'?'rgba(255,250,242,.3)':'#fffdf9';ctx.fillRect(print.x,print.y,print.w,print.h)}
  designStudioState.elements.forEach(item=>drawDesignStudioElement(ctx,item,print,view));
  if(view==='painted')drawDesignStudioPaintTexture(ctx,print);
  ctx.restore();
  if(designStudioState.product==='bag'){
    ctx.strokeStyle=view==='edit'?'rgba(20,137,151,.7)':'rgba(139,99,58,.3)';ctx.lineWidth=3;ctx.setLineDash(view==='edit'?[13,9]:[]);drawRoundedRect(ctx,print.x,print.y,print.w,print.h,14);ctx.stroke();ctx.setLineDash([]);
    ctx.strokeStyle='rgba(139,99,58,.25)';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(product.x+49,product.y+70);ctx.lineTo(product.x+77,product.y+product.h-38);ctx.moveTo(product.x+product.w-49,product.y+70);ctx.lineTo(product.x+product.w-77,product.y+product.h-38);ctx.stroke();
    if(view==='edit'){ctx.font='700 15px Outfit, sans-serif';ctx.textAlign='left';ctx.textBaseline='bottom';ctx.fillStyle='#137d8a';ctx.fillText(I18n.t('ZONE IMPRIMABLE'),print.x+4,print.y-11)}
  }
  if(showSelection&&view==='edit'){
    const selected=designStudioSelected();if(selected)drawDesignStudioSelection(ctx,selected,print);
  }
  ctx.restore();
}
function designStudioElementRect(item,print){return{cx:print.x+item.x*print.w,cy:print.y+item.y*print.h,w:item.w*print.w,h:item.h*print.h}}
function drawDesignStudioElement(ctx,item,print,view){
  const rect=designStudioElementRect(item,print),rotation=(Number(item.rotation)||0)*Math.PI/180;
  ctx.save();ctx.translate(rect.cx,rect.cy);ctx.rotate(rotation);ctx.globalAlpha=Math.max(.1,Math.min(1,Number(item.opacity??100)/100));
  if(item.type==='image'){
    const variant=view==='trace'?'trace':'source',image=designStudioRuntime.images.get(designStudioImageKey(item,variant));
    if(image?.complete){
      if(view!=='trace')ctx.filter=`brightness(${Number(item.brightness)||100}%) contrast(${Number(item.contrast)||100}%) saturate(${Number(item.saturation)||100}%)`;
      drawDesignStudioImageFit(ctx,image,-rect.w/2,-rect.h/2,rect.w,rect.h,item.fit||'contain');ctx.filter='none';
      if(view==='painted'){ctx.save();ctx.globalCompositeOperation='soft-light';ctx.fillStyle='rgba(255,244,222,.18)';ctx.fillRect(-rect.w/2,-rect.h/2,rect.w,rect.h);ctx.restore()}
    }else{ctx.fillStyle='rgba(27,154,170,.08)';ctx.fillRect(-rect.w/2,-rect.h/2,rect.w,rect.h)}
  }else if(item.type==='text')drawDesignStudioText(ctx,item,rect,view);
  else drawDesignStudioShape(ctx,item,rect,view);
  ctx.restore();
}
function drawDesignStudioImageFit(ctx,image,x,y,w,h,fit){
  const iw=image.naturalWidth||image.width,ih=image.naturalHeight||image.height;if(!iw||!ih)return;
  const scale=fit==='cover'?Math.max(w/iw,h/ih):Math.min(w/iw,h/ih),dw=iw*scale,dh=ih*scale;
  ctx.save();ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();ctx.drawImage(image,x+(w-dw)/2,y+(h-dh)/2,dw,dh);ctx.restore();
}
function designStudioTextLines(ctx,text,maxWidth){
  const paragraphs=String(text||'').split(/\n/),lines=[];paragraphs.forEach(paragraph=>{const words=paragraph.split(/\s+/).filter(Boolean);if(!words.length){lines.push('');return}let line='';words.forEach(word=>{const test=line?`${line} ${word}`:word;if(line&&ctx.measureText(test).width>maxWidth){lines.push(line);line=word}else line=test});if(line)lines.push(line)});return lines.slice(0,8);
}
function drawDesignStudioText(ctx,item,rect,view){
  const fontSize=Math.max(22,(Number(item.fontSize)||10)/100*designStudioGeometry().print.w),family=item.fontFamily||'Outfit';ctx.font=`${item.bold===false?500:700} ${fontSize}px ${family}, sans-serif`;ctx.textAlign='center';ctx.textBaseline='middle';
  const lines=designStudioTextLines(ctx,item.text,rect.w),lineHeight=fontSize*1.12,start=-(lines.length-1)*lineHeight/2;
  lines.forEach((line,index)=>{if(view==='trace'){ctx.lineWidth=Math.max(1.5,fontSize*.035);ctx.strokeStyle='#171717';ctx.fillStyle='#fff';ctx.strokeText(line,0,start+index*lineHeight);ctx.fillText(line,0,start+index*lineHeight)}else{ctx.fillStyle=item.color||'#1f6d78';ctx.fillText(line,0,start+index*lineHeight)}});
}
function designStudioShapePath(ctx,shape,w,h){
  ctx.beginPath();
  if(shape==='circle')ctx.ellipse(0,0,w/2,h/2,0,0,Math.PI*2);
  else if(shape==='rectangle')ctx.rect(-w/2,-h/2,w,h);
  else if(shape==='star'){for(let i=0;i<10;i++){const angle=-Math.PI/2+i*Math.PI/5,r=i%2===0?Math.min(w,h)/2:Math.min(w,h)/4.4,x=Math.cos(angle)*r,y=Math.sin(angle)*r;i?ctx.lineTo(x,y):ctx.moveTo(x,y)}ctx.closePath()}
  else{ctx.moveTo(0,h*.42);ctx.bezierCurveTo(-w*.56,h*.05,-w*.42,-h*.45,0,-h*.16);ctx.bezierCurveTo(w*.42,-h*.45,w*.56,h*.05,0,h*.42);ctx.closePath()}
}
function drawDesignStudioShape(ctx,item,rect,view){designStudioShapePath(ctx,item.shape,rect.w,rect.h);ctx.lineJoin='round';ctx.lineWidth=Math.max(3,Math.min(rect.w,rect.h)*.045);ctx.strokeStyle=view==='trace'?'#171717':item.color||'#e8863a';ctx.fillStyle=view==='trace'?'transparent':item.color||'#e8863a';if(view==='trace'||item.filled===false)ctx.stroke();else ctx.fill()}
function drawDesignStudioPaintTexture(ctx,print){
  ctx.save();ctx.globalCompositeOperation='soft-light';ctx.lineCap='round';for(let y=print.y+7;y<print.y+print.h;y+=12){ctx.strokeStyle=y%24<12?'rgba(255,255,255,.12)':'rgba(68,48,28,.045)';ctx.lineWidth=5;ctx.beginPath();ctx.moveTo(print.x-20,y);ctx.bezierCurveTo(print.x+print.w*.3,y-5,print.x+print.w*.7,y+5,print.x+print.w+20,y-2);ctx.stroke()}ctx.restore();
}
function drawDesignStudioSelection(ctx,item,print){
  const rect=designStudioElementRect(item,print);ctx.save();ctx.translate(rect.cx,rect.cy);ctx.rotate((Number(item.rotation)||0)*Math.PI/180);ctx.strokeStyle='#0d94a6';ctx.lineWidth=3;ctx.setLineDash([9,7]);ctx.strokeRect(-rect.w/2,-rect.h/2,rect.w,rect.h);ctx.setLineDash([]);designStudioHandleDefinitions().forEach(handle=>{const x=handle.hx*rect.w/2,y=handle.hy*rect.h/2;ctx.shadowColor='rgba(13,148,166,.2)';ctx.shadowBlur=7;ctx.fillStyle='#fff';ctx.strokeStyle='#0d94a6';ctx.lineWidth=3;ctx.beginPath();ctx.arc(x,y,isMobileDesignStudio()?Math.max(11,9/designStudioState.zoom):(handle.hx&&handle.hy?11:9),0,Math.PI*2);ctx.fill();ctx.stroke();ctx.shadowColor='transparent'});ctx.restore();
}
function designStudioSelected(){return designStudioState.elements.find(item=>item.id===designStudioState.selectedId)||null}
function designStudioCanvasPoint(event){const canvas=designStudioRuntime.canvas,rect=canvas.getBoundingClientRect();return{x:(event.clientX-rect.left)*canvas.width/rect.width,y:(event.clientY-rect.top)*canvas.height/rect.height}}
function designStudioHandleDefinitions(){const handles=[{key:'nw',hx:-1,hy:-1,cursor:'nwse-resize'},{key:'n',hx:0,hy:-1,cursor:'ns-resize'},{key:'ne',hx:1,hy:-1,cursor:'nesw-resize'},{key:'e',hx:1,hy:0,cursor:'ew-resize'},{key:'se',hx:1,hy:1,cursor:'nwse-resize'},{key:'s',hx:0,hy:1,cursor:'ns-resize'},{key:'sw',hx:-1,hy:1,cursor:'nesw-resize'},{key:'w',hx:-1,hy:0,cursor:'ew-resize'}];return isMobileDesignStudio()?handles.filter(handle=>handle.hx&&handle.hy):handles}
function designStudioRotatedLocalPoint(point,rect,rotation){const angle=-(Number(rotation)||0)*Math.PI/180,dx=point.x-rect.cx,dy=point.y-rect.cy;return{x:dx*Math.cos(angle)-dy*Math.sin(angle),y:dx*Math.sin(angle)+dy*Math.cos(angle)}}
function designStudioHitTest(point,pointerType='mouse'){
  const print=designStudioGeometry().print,selected=designStudioSelected(),touch=isMobileDesignStudio()&&pointerType==='touch';
  if(selected){
    const rect=designStudioElementRect(selected,print),local=designStudioRotatedLocalPoint(point,rect,selected.rotation),handles=designStudioHandleDefinitions();
    const distance=handle=>Math.hypot(local.x-handle.hx*rect.w/2,local.y-handle.hy*rect.h/2);
    // Keep the middle of a small selected item available for dragging.
    const inCenter=touch&&Math.abs(local.x)<rect.w*.25&&Math.abs(local.y)<rect.h*.25;
    const handle=inCenter?null:touch?handles.filter(handle=>distance(handle)<=22/designStudioState.zoom).sort((a,b)=>distance(a)-distance(b))[0]:handles.find(handle=>distance(handle)<=24);
    if(handle)return{item:selected,rect,lx:local.x,ly:local.y,handle};
  }
  for(let index=designStudioState.elements.length-1;index>=0;index--){const item=designStudioState.elements[index],rect=designStudioElementRect(item,print),local=designStudioRotatedLocalPoint(point,rect,item.rotation);if(Math.abs(local.x)<=rect.w/2+10&&Math.abs(local.y)<=rect.h/2+10)return{item,rect,lx:local.x,ly:local.y,handle:null}}
  return null;
}
function designStudioPointerDown(event){
  if(designStudioState.view!=='edit')return;event.preventDefault();const point=designStudioCanvasPoint(event),hit=designStudioHitTest(point,event.pointerType);
  if(!hit){designStudioState.selectedId=null;renderDesignStudioInspector();renderDesignStudioLibrary();drawDesignStudio();return}
  designStudioState.selectedId=hit.item.id;designStudioPushHistory();designStudioRuntime.pointerId=event.pointerId;designStudioRuntime.startPoint=point;designStudioRuntime.startElement={...hit.item};
  designStudioRuntime.dragMode=hit.handle?'resize':'move';designStudioRuntime.resizeHandle=hit.handle?.key||'';designStudioRuntime.canvas.style.cursor=hit.handle?.cursor||'grabbing';designStudioRuntime.canvas.setPointerCapture?.(event.pointerId);renderDesignStudioInspector();renderDesignStudioLibrary();drawDesignStudio();
}
function designStudioPointerMove(event){
  const point=designStudioCanvasPoint(event);if(!designStudioRuntime.dragMode){const hover=designStudioState.view==='edit'?designStudioHitTest(point):null;designStudioRuntime.canvas.style.cursor=hover?.handle?.cursor||(hover?'grab':'default');return}event.preventDefault();const item=designStudioSelected(),start=designStudioRuntime.startElement,print=designStudioGeometry().print;if(!item||!start)return;
  const dx=(point.x-designStudioRuntime.startPoint.x)/print.w,dy=(point.y-designStudioRuntime.startPoint.y)/print.h;
  if(designStudioRuntime.dragMode==='move'){item.x=Math.max(0,Math.min(1,start.x+dx));item.y=Math.max(0,Math.min(1,start.y+dy))}
  else{const handle=designStudioHandleDefinitions().find(candidate=>candidate.key===designStudioRuntime.resizeHandle);if(handle){const startRect=designStudioElementRect(start,print),local=designStudioRotatedLocalPoint(point,startRect,start.rotation),startW=start.w*print.w,startH=start.h*print.h,anchorX=-handle.hx*startW/2,anchorY=-handle.hy*startH/2;let nextW=startW,nextH=startH;if(handle.hx)nextW=Math.max(print.w*.08,Math.min(print.w*1.6,handle.hx*(local.x-anchorX)));if(handle.hy)nextH=Math.max(print.h*.06,Math.min(print.h*1.6,handle.hy*(local.y-anchorY)));if(handle.hx&&handle.hy){const factor=Math.max(nextW/startW,nextH/startH);nextW=Math.max(print.w*.08,Math.min(print.w*1.6,startW*factor));nextH=Math.max(print.h*.06,Math.min(print.h*1.6,startH*factor))}const centerLocalX=handle.hx?anchorX+handle.hx*nextW/2:0,centerLocalY=handle.hy?anchorY+handle.hy*nextH/2:0,angle=(Number(start.rotation)||0)*Math.PI/180,centerX=startRect.cx+centerLocalX*Math.cos(angle)-centerLocalY*Math.sin(angle),centerY=startRect.cy+centerLocalX*Math.sin(angle)+centerLocalY*Math.cos(angle);item.w=nextW/print.w;item.h=nextH/print.h;item.x=Math.max(0,Math.min(1,(centerX-print.x)/print.w));item.y=Math.max(0,Math.min(1,(centerY-print.y)/print.h))}}
  drawDesignStudio();
}
function designStudioPointerUp(){const changed=!!designStudioRuntime.dragMode;designStudioRuntime.dragMode='';designStudioRuntime.resizeHandle='';designStudioRuntime.pointerId=null;designStudioRuntime.startPoint=null;designStudioRuntime.startElement=null;if(designStudioRuntime.canvas)designStudioRuntime.canvas.style.cursor=designStudioState.selectedId?'grab':'default';if(changed){renderDesignStudioInspector();renderDesignStudioLibrary();drawDesignStudio();scheduleDesignStudioDraftSave()}}
function designStudioSnapshot(){return{product:designStudioState.product,size:designStudioState.size,orientation:designStudioState.orientation,elements:designStudioState.elements.map(item=>({...item})),selectedId:designStudioState.selectedId,quantity:designStudioState.quantity,notes:designStudioState.notes}}
function restoreDesignStudioSnapshot(snapshot){Object.assign(designStudioState,{product:snapshot.product,size:snapshot.size,orientation:snapshot.orientation,elements:snapshot.elements.map(item=>({...item})),selectedId:snapshot.selectedId,quantity:snapshot.quantity,notes:snapshot.notes});designStudioState.elements.forEach(designStudioHydrateElement);renderDesignStudioPage();scheduleDesignStudioDraftSave()}
function designStudioPushHistory(){designStudioState.history.push(designStudioSnapshot());if(designStudioState.history.length>20)designStudioState.history.shift();designStudioState.future=[];syncDesignStudioHistoryButtons()}
function syncDesignStudioHistoryButtons(){document.querySelectorAll('[data-studio-action="undo"]').forEach(button=>button.disabled=!designStudioState.history.length);document.querySelectorAll('[data-studio-action="redo"]').forEach(button=>button.disabled=!designStudioState.future.length)}
function designStudioUndo(){if(!designStudioState.history.length)return;designStudioState.future.push(designStudioSnapshot());restoreDesignStudioSnapshot(designStudioState.history.pop())}
function designStudioRedo(){if(!designStudioState.future.length)return;designStudioState.history.push(designStudioSnapshot());restoreDesignStudioSnapshot(designStudioState.future.pop())}
function setDesignStudioView(view){designStudioState.view=view;document.querySelectorAll('[data-studio-view]').forEach(button=>button.classList.toggle('active',button.dataset.studioView===view));const label=document.getElementById('designStudioViewLabel'),hint=document.getElementById('designStudioHint'),editReturn=document.getElementById('designStudioEditReturn');if(label)label.textContent=designStudioViewLabel();if(hint)hint.textContent=designStudioViewHint();if(editReturn)editReturn.hidden=view==='edit';drawDesignStudio();syncMobileStudioUI()}
function setDesignStudioZoom(value,automatic=false){designStudioState.zoom=Math.max(isMobileDesignStudio()?.08:.3,Math.min(isMobileDesignStudio()?2.5:1.1,(Number(value)||72)/100));if(!automatic)designStudioState.zoomAuto=false;const canvas=document.getElementById('designStudioCanvas'),label=document.getElementById('designStudioZoomValue'),input=document.querySelector('.design-studio-zoom input');if(canvas)canvas.style.width=`${Math.round(1200*designStudioState.zoom)}px`;if(label)label.textContent=`${Math.round(designStudioState.zoom*100)}%`;if(input&&automatic)input.value=Math.round(designStudioState.zoom*100);applyMobileStudioPan();if(isMobileDesignStudio())drawDesignStudio()}
function fitDesignStudioCanvas(force=false){if(fitMobileStudioCanvas(force))return;if(!force&&!designStudioState.zoomAuto)return;const scroll=document.getElementById('designStudioCanvasScroll');if(!scroll)return;const scale=Math.max(.3,Math.min(1.05,(scroll.clientWidth-52)/1200,(scroll.clientHeight-52)/900));setDesignStudioZoom(Math.round(scale*100),true)}
function refreshDesignStudioProductUI(){const product=document.getElementById('designStudioProductTop'),price=document.getElementById('designStudioPriceTop');if(product)product.textContent=designStudioProductLabel();if(price)price.textContent=isEventDesignStudio()?I18n.t('Devis personnalisé'):I18n.currency(designStudioPrice());renderDesignStudioLibrary();renderDesignStudioInspector();drawDesignStudio();scheduleDesignStudioDraftSave()}
function selectDesignStudioProduct(product){if(!designStudioProducts[product]||designStudioState.product===product)return;designStudioPushHistory();designStudioState.product=product;designStudioState.selectedId=null;refreshDesignStudioProductUI();if(isMobileDesignStudio())fitDesignStudioCanvas(true)}
function setDesignStudioSize(size){if(!designStudioSizes[size]||designStudioState.size===size)return;designStudioPushHistory();designStudioState.size=size;refreshDesignStudioProductUI()}
function setDesignStudioOrientation(orientation){if(!['portrait','landscape'].includes(orientation)||designStudioState.orientation===orientation)return;designStudioPushHistory();designStudioState.orientation=orientation;refreshDesignStudioProductUI();if(isMobileDesignStudio())fitDesignStudioCanvas(true)}
function setDesignStudioQuantity(value){designStudioState.quantity=Math.max(1,Math.min(isEventDesignStudio()?1000:50,parseInt(value)||1));if(isEventDesignStudio()){eventBuilderState.customKit=eventBuilderState.customKit||{};eventBuilderState.customKit.quantity=designStudioState.quantity}else scheduleDesignStudioDraftSave()}
function setupDesignStudioDropZone(){
  const zone=document.getElementById('designStudioDropZone');if(!zone)return;
  zone.ondragover=event=>{event.preventDefault();zone.classList.add('dragging')};zone.ondragleave=()=>zone.classList.remove('dragging');zone.ondrop=event=>{event.preventDefault();zone.classList.remove('dragging');processDesignStudioFiles(Array.from(event.dataTransfer?.files||[]))};
}
function handleDesignStudioUpload(event){processDesignStudioFiles(Array.from(event.target.files||[]));event.target.value=''}
function setDesignStudioBusy(busy,message=I18n.t('Préparation de votre image...')){designStudioRuntime.busy=busy;const overlay=document.getElementById('designStudioBusy'),label=document.getElementById('designStudioBusyText');if(overlay)overlay.hidden=!busy;if(label)label.textContent=message}
function compressDesignStudioImage(file){
  return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onerror=reject;reader.onload=()=>{const image=new Image();image.onerror=reject;image.onload=()=>{const max=2400,scale=Math.min(1,max/Math.max(image.width,image.height)),width=Math.max(1,Math.round(image.width*scale)),height=Math.max(1,Math.round(image.height*scale)),canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;const context=canvas.getContext('2d');context.fillStyle='#fff';context.fillRect(0,0,width,height);context.drawImage(image,0,0,width,height);resolve({data:canvas.toDataURL('image/jpeg',.88),ratio:width/height,width,height})};image.src=String(reader.result||'')};reader.readAsDataURL(file)});
}
function designStudioTraceDimensions(ratio,max=960){const safeRatio=Math.max(.2,Number(ratio)||1);return safeRatio>=1?{width:max,height:Math.max(160,Math.round(max/safeRatio))}:{width:Math.max(160,Math.round(max*safeRatio)),height:max}}
async function processDesignStudioFiles(files){
  const accepted=files.filter(file=>/^image\/(png|jpe?g|webp)$/i.test(file.type)&&file.size<=10*1024*1024),current=designStudioState.elements.filter(item=>item.type==='image').length,remaining=Math.max(0,6-current);
  if(!accepted.length)return showToast(I18n.t('Choisissez une image JPG, PNG ou WEBP de moins de 10 Mo'),'error');if(!remaining)return showToast(I18n.t('Vous pouvez utiliser un maximum de six images'),'error');
  const selected=accepted.slice(0,remaining);designStudioPushHistory();setDesignStudioBusy(true,selected.length>1?I18n.t('Préparation de vos images...'):I18n.t('Préparation de votre image...'));
  try{
    for(const file of selected){const compressed=await compressDesignStudioImage(file),trace=await traceImageToLineArt(compressed.data,...Object.values(designStudioTraceDimensions(compressed.ratio)),{threshold:48,detail:1.08,transparent:true}),print=designStudioGeometry().print,w=.64,h=Math.max(.16,Math.min(.78,w*(print.w/print.h)/Math.max(.2,compressed.ratio))),item={id:`studio-image-${Date.now()}-${Math.floor(Math.random()*999999)}`,type:'image',name:file.name.replace(/\.[^.]+$/,''),source:compressed.data,sourceRatio:compressed.ratio,sourceWidth:compressed.width,sourceHeight:compressed.height,trace,x:.5,y:.5,w,h,rotation:0,opacity:100,contrast:100,brightness:100,saturation:100,traceDetail:48,fit:'contain'};designStudioState.elements.push(item);designStudioState.selectedId=item.id;designStudioHydrateElement(item)}
    designStudioState.activePanel='images';renderDesignStudioLibrary();renderDesignStudioInspector();refreshDesignStudioProductUI();scheduleDesignStudioDraftSave();showToast(I18n.msg`${selected.length} image${selected.length>1?'s':''} ajoutée${selected.length>1?'s':''}`,'success');
    if(accepted.length>remaining)showToast(I18n.t('Le studio accepte un maximum de six images'),'error');
  }catch(error){console.error(error);showToast(I18n.t('Impossible de préparer cette image'),'error')}finally{setDesignStudioBusy(false)}
}
function addDesignStudioText(value='',preset='title'){
  const input=document.getElementById('designStudioNewText'),text=String(value||input?.value||I18n.t('Votre texte')).trim();if(!text)return showToast(I18n.t('Écrivez un texte à ajouter'),'error');
  designStudioPushHistory();const settings={title:{fontSize:13,fontFamily:'Outfit',w:.72,h:.18},script:{fontSize:15,fontFamily:'Caveat',w:.76,h:.2},small:{fontSize:7,fontFamily:'Outfit',w:.58,h:.12}}[preset]||{fontSize:12,fontFamily:'Outfit',w:.7,h:.18};
  const item={id:`studio-text-${Date.now()}-${Math.floor(Math.random()*99999)}`,type:'text',text:text.slice(0,120),x:.5,y:.5,w:settings.w,h:settings.h,rotation:0,opacity:100,fontSize:settings.fontSize,fontFamily:settings.fontFamily,bold:true,color:'#1f6d78'};designStudioState.elements.push(item);designStudioState.selectedId=item.id;renderDesignStudioLibrary();renderDesignStudioInspector();drawDesignStudio();scheduleDesignStudioDraftSave();
}
function addDesignStudioShape(shape){
  if(!['circle','rectangle','star','heart'].includes(shape))return;designStudioPushHistory();const item={id:`studio-shape-${Date.now()}-${Math.floor(Math.random()*99999)}`,type:'shape',shape,x:.5,y:.5,w:.28,h:shape==='rectangle'?.18:.28,rotation:0,opacity:100,color:'#e8863a',filled:true};designStudioState.elements.push(item);designStudioState.selectedId=item.id;renderDesignStudioLibrary();renderDesignStudioInspector();drawDesignStudio();scheduleDesignStudioDraftSave();
}
function selectDesignStudioElement(id){designStudioState.selectedId=id;designStudioState.view='edit';document.querySelectorAll('[data-studio-view]').forEach(button=>button.classList.toggle('active',button.dataset.studioView==='edit'));const label=document.getElementById('designStudioViewLabel'),hint=document.getElementById('designStudioHint'),editReturn=document.getElementById('designStudioEditReturn');if(label)label.textContent=designStudioViewLabel();if(hint)hint.textContent=designStudioViewHint();if(editReturn)editReturn.hidden=true;renderDesignStudioLibrary();renderDesignStudioInspector();drawDesignStudio()}
function updateDesignStudioElement(key,value,record=false){
  const item=designStudioSelected();if(!item)return;if(record)designStudioPushHistory();
  if(key==='scale'){const next=Math.max(.08,Math.min(1.6,Number(value)/100)),ratio=next/Math.max(.01,item.w);item.w=next;item.h=Math.max(.05,Math.min(1.6,item.h*ratio))}
  else if(['rotation','opacity','contrast','brightness','saturation','traceDetail','fontSize'].includes(key))item[key]=Number(value);
  else item[key]=value;
  document.querySelectorAll(`[data-studio-value="${key}"]`).forEach(output=>output.textContent=`${Math.round(Number(key==='scale'?item.w*100:item[key])||0)}${key==='rotation'?'°':'%'}`);
  if(key==='traceDetail')scheduleDesignStudioTrace(item);drawDesignStudio();scheduleDesignStudioDraftSave();
}
function scheduleDesignStudioTrace(item){
  if(item.type!=='image'||!item.source)return;designStudioRuntime.traceTimers=designStudioRuntime.traceTimers||new Map();clearTimeout(designStudioRuntime.traceTimers.get(item.id));designStudioRuntime.traceTimers.set(item.id,setTimeout(async()=>{try{const dimensions=designStudioTraceDimensions(item.sourceRatio,960);item.trace=await traceImageToLineArt(item.source,dimensions.width,dimensions.height,{threshold:Number(item.traceDetail)||48,detail:1.08,transparent:true});designStudioHydrateElement(item);drawDesignStudio();scheduleDesignStudioDraftSave()}catch{}},260));
}
function applyDesignStudioImagePreset(preset){const item=designStudioSelected();if(item?.type!=='image')return;designStudioPushHistory();const values={natural:[100,100,100],vivid:[122,103,145],soft:[88,108,82]}[preset]||[100,100,100];[item.contrast,item.brightness,item.saturation]=values;renderDesignStudioInspector();drawDesignStudio()}
function alignDesignStudioElement(axis){const item=designStudioSelected();if(!item)return;designStudioPushHistory();if(axis==='horizontal')item.x=.5;else item.y=.5;drawDesignStudio();scheduleDesignStudioDraftSave()}
function moveDesignStudioElement(direction){const index=designStudioState.elements.findIndex(item=>item.id===designStudioState.selectedId);if(index<0)return;const target=Math.max(0,Math.min(designStudioState.elements.length-1,index+(direction>0?1:-1)));if(target===index)return;designStudioPushHistory();const [item]=designStudioState.elements.splice(index,1);designStudioState.elements.splice(target,0,item);renderDesignStudioLibrary();drawDesignStudio();scheduleDesignStudioDraftSave()}
function duplicateDesignStudioElement(){const item=designStudioSelected();if(!item)return;designStudioPushHistory();const copy={...item,id:`${item.type}-copy-${Date.now()}-${Math.floor(Math.random()*99999)}`,name:item.name?I18n.msg`${item.name} copie`:item.name,x:Math.min(.92,item.x+.05),y:Math.min(.92,item.y+.05)};designStudioState.elements.push(copy);designStudioState.selectedId=copy.id;designStudioHydrateElement(copy);renderDesignStudioLibrary();renderDesignStudioInspector();refreshDesignStudioProductUI();scheduleDesignStudioDraftSave()}
function removeDesignStudioElement(){const index=designStudioState.elements.findIndex(item=>item.id===designStudioState.selectedId);if(index<0)return;designStudioPushHistory();designStudioState.elements.splice(index,1);designStudioState.selectedId=designStudioState.elements[Math.max(0,index-1)]?.id||null;renderDesignStudioLibrary();renderDesignStudioInspector();refreshDesignStudioProductUI();scheduleDesignStudioDraftSave()}
function waitForDesignStudioImages(){
  const waits=[];designStudioState.elements.filter(item=>item.type==='image').forEach(item=>{designStudioHydrateElement(item);['source','trace'].forEach(variant=>{const image=designStudioRuntime.images.get(designStudioImageKey(item,variant));if(image&&!image.complete)waits.push(new Promise(resolve=>{const done=()=>resolve();image.addEventListener('load',done,{once:true});image.addEventListener('error',done,{once:true})}))})});return Promise.all(waits);
}
async function exportDesignStudioView(view,crop=false){
  await waitForDesignStudioImages();const full=document.createElement('canvas');full.width=1200;full.height=900;renderDesignStudioScene(full.getContext('2d'),view,false);
  const output=document.createElement('canvas');if(crop){const print=designStudioGeometry().print;output.width=Math.round(print.w*1.6);output.height=Math.round(print.h*1.6);const context=output.getContext('2d');context.fillStyle='#fffdf9';context.fillRect(0,0,output.width,output.height);context.drawImage(full,print.x,print.y,print.w,print.h,0,0,output.width,output.height)}else{output.width=full.width;output.height=full.height;output.getContext('2d').drawImage(full,0,0)}
  return view==='trace'?output.toDataURL('image/png'):output.toDataURL('image/jpeg',.88);
}
async function exportDesignStudioProductionTrace(){
  await waitForDesignStudioImages();
  const spec=designStudioPrintSpec(),renderScale=2,full=document.createElement('canvas');
  full.width=1200*renderScale;full.height=900*renderScale;
  const fullContext=full.getContext('2d');fullContext.scale(renderScale,renderScale);renderDesignStudioScene(fullContext,'trace',false);
  const print=designStudioGeometry().print,output=document.createElement('canvas');output.width=spec.pixelWidth;output.height=spec.pixelHeight;
  const context=output.getContext('2d');context.fillStyle='#fffdf9';context.fillRect(0,0,output.width,output.height);context.drawImage(full,print.x*renderScale,print.y*renderScale,print.w*renderScale,print.h*renderScale,0,0,output.width,output.height);
  return output.toDataURL('image/png');
}
function designStudioProductionElements(){return designStudioState.elements.map(item=>{const base={id:item.id,type:item.type,x:item.x,y:item.y,w:item.w,h:item.h,rotation:item.rotation||0,opacity:item.opacity??100};if(item.type==='image')return{...base,name:item.name||'Image',fit:item.fit||'contain',contrast:item.contrast||100,brightness:item.brightness||100,saturation:item.saturation||100,traceDetail:item.traceDetail||48};if(item.type==='text')return{...base,text:item.text||'',fontFamily:item.fontFamily||'Outfit',fontSize:item.fontSize||10,color:item.color||'#1f6d78'};return{...base,shape:item.shape,color:item.color||'#e8863a',filled:item.filled!==false}})}
function handleDesignStudioPrimaryAction(){return isEventDesignStudio()?completeEventStudioDesign():addDesignStudioToCart()}
async function completeEventStudioDesign(){
  if(designStudioRuntime.busy)return;
  if(!designStudioState.elements.length)return showToast(I18n.t('Ajoutez une image, un texte ou une forme à votre création'),'error');
  const button=document.getElementById('designStudioCartButton');if(button){button.disabled=true;button.querySelector('b').textContent=I18n.t('Préparation...')}setDesignStudioBusy(true,I18n.t('Préparation de la création pour votre demande...'));
  try{
    const [paintedPreview,tracePreview,colorArtwork]=await Promise.all([exportDesignStudioView('painted',false),exportDesignStudioView('trace',true),exportDesignStudioView('edit',true)]),isBag=designStudioState.product==='bag',sizeInfo=designStudioSizes[designStudioState.size]||designStudioSizes.moyen,imageCount=designStudioState.elements.filter(item=>item.type==='image').length,textCount=designStudioState.elements.filter(item=>item.type==='text').length;
    eventCustomSourceData=colorArtwork;eventCustomTraceData=tracePreview;
    eventStudioDesign={studioVersion:1,productType:designStudioState.product,productLabel:designStudioProductLabel(),size:isBag?'standard':designStudioState.size,sizeLabel:isBag?I18n.t('Format sac standard'):sizeInfo.label,orientation:isBag?'verticale':designStudioState.orientation==='landscape'?'horizontale':'verticale',imageCount,textCount,elementCount:designStudioState.elements.length,paintedPreview,tracePreview,colorArtwork,elements:designStudioProductionElements()};
    eventBuilderState.customKit={...(eventBuilderState.customKit||{}),size:eventStudioDesign.size,quantity:designStudioState.quantity,notes:designStudioState.notes||'',productType:eventStudioDesign.productType,productLabel:eventStudioDesign.productLabel,orientation:eventStudioDesign.orientation};
    eventStudioDraftState=cloneDesignStudioState(designStudioState);eventBuilderState.step=3;navigate('#/event-builder');setTimeout(()=>showToast(I18n.t('Création jointe à votre demande'),'success'),120);
  }catch(error){console.error(error);showToast(I18n.t('Impossible de préparer votre création'),'error')}finally{setDesignStudioBusy(false);if(button){button.disabled=false;button.querySelector('b').textContent=I18n.t('Continuer mon événement')}}
}
async function addDesignStudioToCart(goCheckout=false){
  if(isEventDesignStudio())return completeEventStudioDesign();
  if(designStudioRuntime.busy)return;if(!designStudioState.elements.length)return showToast(I18n.t('Ajoutez une image, un texte ou une forme à votre création'),'error');
  const button=document.getElementById('designStudioCartButton');if(button){button.disabled=true;button.querySelector('b').textContent=I18n.t('Préparation...')}setDesignStudioBusy(true,I18n.t('Création de vos fichiers de production...'));
  try{
    const productionTracePromise=typeof document!=='undefined'&&typeof document.createElement==='function'?exportDesignStudioProductionTrace().catch(()=>null):Promise.resolve(null),[paintedPreview,tracePreview,colorArtwork,productionTrace]=await Promise.all([exportDesignStudioView('painted',false),exportDesignStudioView('trace',true),exportDesignStudioView('edit',true),productionTracePromise]),isBag=designStudioState.product==='bag',type=isBag?'custom-bag':'custom-photo',id=`${type}-${Date.now()}`,sizeInfo=designStudioSizes[designStudioState.size]||designStudioSizes.moyen,imageCount=designStudioState.elements.filter(item=>item.type==='image').length,textCount=designStudioState.elements.filter(item=>item.type==='text').length;
    cart.push({id,type,name:isBag?I18n.t('Sac personnalisé créé dans le Studio ARTY'):I18n.msg`Toile personnalisée ${sizeInfo.label} créée dans le Studio ARTY`,price:designStudioPrice(),image:paintedPreview,qty:designStudioState.quantity,customData:{kind:'design-studio',studioVersion:1,productType:designStudioState.product,productLabel:designStudioProductLabel(),size:isBag?'standard':designStudioState.size,sizeLabel:isBag?I18n.t('Format sac standard'):sizeInfo.label,orientation:isBag?'verticale':designStudioState.orientation==='landscape'?'horizontale':'verticale',notes:designStudioState.notes||'',imageCount,textCount,elementCount:designStudioState.elements.length,paintedPreview,tracePreview,productionTrace,colorArtwork,elements:designStudioProductionElements()}});
    clearDesignStudioDraft();saveCart();updateCartUI();showToast(I18n.msg`${isBag?I18n.t('Sac'):I18n.t('Toile')} personnalisé${isBag?'':'e'} ajouté${isBag?'':'e'} au panier`,'success');if(goCheckout)setTimeout(()=>goToCheckout(),250);else openCart();
  }catch(error){console.error(error);showToast(I18n.t('Impossible de préparer votre création'),'error')}finally{setDesignStudioBusy(false);if(button){button.disabled=false;button.querySelector('b').textContent=I18n.t('Ajouter au panier')}}
}
function buyDesignStudioNow(){addDesignStudioToCart(true)}
document.addEventListener('keydown',event=>{if(!(window.location.hash||'').startsWith('#/studio')||event.target?.matches?.('input,textarea,select,[contenteditable="true"]'))return;if(event.key==='Escape'){event.preventDefault();exitDesignStudio();return}if((event.key==='Delete'||event.key==='Backspace')&&designStudioState.selectedId){event.preventDefault();removeDesignStudioElement()}if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='z'){event.preventDefault();event.shiftKey?designStudioRedo():designStudioUndo()}});
window.addEventListener('resize',()=>{if((window.location.hash||'').startsWith('#/studio'))requestAnimationFrame(()=>fitDesignStudioCanvas())});
