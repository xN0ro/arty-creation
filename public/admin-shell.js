/* Phase 2: canonical website navigation, with temporary legacy action adapters. */
(()=>{
'use strict';
const groups=[
 {id:'overview',icon:'home',fr:'Vue d’ensemble',en:'Overview',tabs:[['dashboard','Vue d’ensemble','Overview','dashboard']]},
 {id:'catalog',icon:'grid',fr:'Catalogue',en:'Catalog',tabs:[['kits','Produits','Products','products'],['categories','Catégories','Categories','categories'],['studio','Arty Studio','Arty Studio','products']]},
 {id:'inventory',icon:'box',fr:'Inventaire',en:'Inventory',tabs:[['inventory','Stocks','Stock','inventory']]},
 {id:'events',icon:'calendar',fr:'Événements publics',en:'Public events',tabs:[['events','Événements et billets','Events & tickets',['public_events','events']]]},
 {id:'marketing',icon:'chart',fr:'Marketing',en:'Marketing',tabs:[['marketing','Statistiques','Analytics','marketing'],['campaignLinks','Liens de campagne','Campaign links','marketing'],['discounts','Promotions et codes','Promotions & codes','promotions'],['bundleDeals','Rabais de groupe','Bundle deals','promotions'],['reviews','Avis clients','Customer reviews','owner'],['emailCampaigns','Campagnes courriel','Email campaigns','owner']]},
 {id:'website',icon:'globe',fr:'Site web',en:'Website',tabs:[['announcement','Annonces','Announcements','settings'],['featured','Produits en vedette','Featured products',['settings','products']],['tutorials','Tutoriels','Tutorials','owner'],['gallery','Galerie','Gallery','owner'],['seo','SEO et réseaux sociaux','SEO & social previews','marketing'],['legal','Documents juridiques','Legal documents','owner']]},
 {id:'settings',icon:'settings',fr:'Paramètres',en:'Settings',tabs:[['commerce','Livraison et taxes','Shipping & taxes','settings'],['tracking','Google et Meta','Google & Meta tracking','marketing']]},
 {id:'transition',icon:'archive',fr:'Outils de transition',en:'Transition tools',tabs:[['orders','Commandes et remboursements','Orders & refunds','orders'],['support','Service à la clientèle','Customer service',['support','support_technical','support_billing']],['access','Accès équipe','Staff access','owner']]}
];
const registry=new Map(groups.flatMap(group=>group.tabs.map(tab=>[tab[0],{group,tab}])));
const can=(actor,rule)=>Boolean(actor&&(actor.role==='admin'||actor.role==='staff'&&rule!=='owner'&&[].concat(rule).some(key=>(actor.permissions||[]).includes(key))));
const canCRM=actor=>can(actor,['crm_dashboard','customers','leads','orders','events','support','support_technical','support_billing']);
const transitionKeys=new Set(['orders','support','access']);
function permitted(actor,available=key=>!transitionKeys.has(key)){return groups.map(group=>({...group,tabs:group.tabs.filter(tab=>can(actor,tab[3])&&available(tab[0]))})).filter(group=>group.tabs.length);}
function resolve(actor,requested,available=key=>!transitionKeys.has(key)){const keys=permitted(actor,available).flatMap(group=>group.tabs.map(tab=>tab[0]));return keys.includes(requested)?requested:keys[0]||'';}
if(typeof module==='object'&&module.exports){module.exports={groups,can,canCRM,permitted,resolve};return;}
const root=document.getElementById('page-admin'),sidebar=document.getElementById('artyAdminSidebar');
if(!root||!sidebar)return;
const by=id=>document.getElementById(id);
const T=(fr,en)=>I18n.language()==='en'?en:fr;
const actor=()=>currentUser;
const el=(tag,parent,options={})=>{const node=document.createElement(tag);if(options.cls)node.className=options.cls;if(options.text!=null)node.textContent=String(options.text);if(options.title)node.title=options.title;if(tag==='button')node.type='button';parent?.append(node);return node;};
const icons={home:'M3 10l9-7 9 7v10h-6v-6H9v6H3z',grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',box:'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 5 9-5M12 12v9',calendar:'M3 5h18v16H3zM3 10h18M7 2v6M17 2v6',chart:'M3 3v18h18M7 16l5-6 4 3 5-8',globe:'M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20M2 12h20M12 2c-7 6-7 14 0 20M12 2c7 6 7 14 0 20',settings:'M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2 2M16.4 16.4l2 2M5.6 18.4l2-2M16.4 7.6l2-2M12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10',archive:'M3 3h18v5H3zM5 8v13h14V8M10 12h4',arrow:'M7 17L17 7M7 7h10v10'};
function icon(name,parent){const ns='http://www.w3.org/2000/svg',s=document.createElementNS(ns,'svg');s.setAttribute('viewBox','0 0 24 24');s.setAttribute('fill','none');s.setAttribute('stroke','currentColor');s.setAttribute('stroke-width','1.7');s.setAttribute('stroke-linecap','round');s.setAttribute('stroke-linejoin','round');s.setAttribute('aria-hidden','true');const p=document.createElementNS(ns,'path');p.setAttribute('d',icons[name]||icons.arrow);s.append(p);parent.append(s);}
function button(parent,label,action,{cls='',glyph,active=false}={}){const node=el('button',parent,{cls});if(glyph)icon(glyph,node);el('span',node,{text:label});if(active)node.setAttribute('aria-current','page');node.addEventListener('click',action);return node;}
function legacyButton(key){return [...root.querySelectorAll('.admin-tabs .admin-tab')].find(node=>node.dataset.adminTabKey===key||String(node.getAttribute('onclick')||'').match(/switchAdminTab\(['"]([^'"]+)/)?.[1]===key);}
let legacyOperations=false,modeLoaded=false;
const available=key=>(!transitionKeys.has(key)||legacyOperations)&&(key!=='studio'||Boolean(window.ARTYStudioAdmin));
async function loadMode(){if(modeLoaded)return;try{const r=await artyFetch('/api/admin/workspace-mode',{headers:authH(),cache:'no-store'});if(!r.ok)throw Error('Workspace mode unavailable');const data=await r.json();legacyOperations=data.legacyOperations===true;modeLoaded=true;}catch(error){console.warn('Workspace mode:',error.message);}}
let selected='',overview=null,busy=false,failed='',entered=false,revision=0;
const queryKey=()=>{const q=new URLSearchParams(location.search);return q.get('staff')==='access'?'access':q.get('adminTab')||'';};
function activeKey(){return resolve(actor(),selected||queryKey(),available);}
function allowed(key){return registry.has(key)&&can(actor(),registry.get(key).tab[3])&&available(key);}
function urlFor(key){if(location.hash!=='#/admin')return;const url=new URL(location.href);url.searchParams.delete('staff');if(key==='dashboard'||!key)url.searchParams.delete('adminTab');else url.searchParams.set('adminTab',key);if(url.href!==location.href)history.replaceState(history.state,'',url.pathname+url.search+url.hash);}
function closeMenu(){root.classList.remove('arty-admin-menu-open');by('artyAdminMenuToggle')?.setAttribute('aria-expanded','false');}
function notice(message='',error=false){const node=by('artyAdminNotice');node.textContent=message;node.hidden=!message;node.classList.toggle('error',error);}
const descriptions={
 overview:['La santé de votre catalogue, de vos stocks et de vos événements publics.','Catalog health, inventory and upcoming public events.'],
 catalog:['Organisez les produits et les offres visibles sur le site.','Manage products and offerings available on the website.'],
 inventory:['Suivez les quantités et les disponibilités.','Monitor quantities and product availability.'],
 events:['Gérez les événements publiés par Arty et leurs billets.','Manage Arty-published events and tickets.'],
 marketing:['Gérez les campagnes, les promotions et les performances du site.','Manage campaigns, promotions and website performance.'],
 website:['Gérez le contenu et les documents du site.','Manage website content and documents.'],
 settings:['Consultez la configuration de la boutique.','Review your store configuration.'],
 transition:['Accès temporaire aux outils existants pendant la migration vers le CRM.','Temporary access to existing tools during the CRM migration.']
};
function paint(){
  const user=actor(),key=activeKey(),record=registry.get(key),group=record?.group;
  by('artyAdminBrandLabel').textContent=T('Administration du site','Website Admin');
  const nav=by('artyAdminNav');nav.replaceChildren();
  const list=permitted(user,available);
  for(const item of list){
    const active=item.id===group?.id, label=T(item.fr,item.en);
    const node=button(nav,label,()=>void activate(active?key:item.tabs[0][0]),{cls:'arty-admin-nav-item'+(active?' active':'')+(item.id==='transition'?' transition':''),glyph:item.icon,active});
    node.disabled=busy;
  }
  const links=by('artyAdminLinks');links.replaceChildren();
  if(canCRM(user)){const launch=button(links,T('Ouvrir le CRM','Open CRM'),()=>window.ARTYCRM?.openAdmin(launch),{cls:'arty-admin-crm-link',glyph:'arrow'});}
  const website=el('a',links,{cls:'arty-admin-site-link',text:T('Voir le site web','View website')});website.href=I18n.language()==='en'?'/en/':'/';icon('arrow',website);
  by('artyAdminBreadcrumb').textContent=T('Administration','Admin')+(group?' / '+T(group.fr,group.en):'');
  by('artyAdminTitle').textContent=record?T(record.tab[1],record.tab[2]):T('Espace de travail','Workspace');
  by('artyAdminDescription').textContent=group?T(...descriptions[group.id]):T('Aucune section du site ne vous est attribuée.','No website section is assigned to you.');
  const account=by('artyAdminAccount');account.replaceChildren();el('span',account,{cls:'arty-admin-avatar',text:String(user?.name||user?.email||'A').trim().slice(0,1).toUpperCase()||'A'});
  const info=el('div',account);el('strong',info,{text:user?.name||user?.email||''});el('small',info,{text:user?.role==='admin'?T('Administrateur','Administrator'):T('Équipe','Staff')});
  const sub=by('artyAdminSubnav');sub.replaceChildren();const tabs=list.find(item=>item.id===group?.id)?.tabs||[];
  sub.hidden=tabs.length<2;
  for(const tab of tabs){const node=button(sub,T(tab[1],tab[2]),()=>void activate(tab[0]),{cls:'arty-admin-subtab'+(tab[0]===key?' active':''),active:tab[0]===key});node.disabled=busy;}
}
function hidePanels(){root.querySelectorAll('[id^="admin"][id$="Panel"]').forEach(panel=>panel.style.display='none');}
function card(parent,title,value,detail){const node=el('article',parent,{cls:'arty-admin-kpi'});el('span',node,{text:title});el('strong',node,{text:value??'—'});if(detail)el('small',node,{text:detail});return node;}
function section(parent,title){const node=el('section',parent,{cls:'arty-admin-card'});el('h2',node,{text:title});return node;}
function rows(parent,values,formatter,empty){if(!values?.length){el('p',parent,{cls:'arty-admin-empty',text:empty});return;}for(const value of values){const data=formatter(value),row=el('div',parent,{cls:'arty-admin-row'});el('strong',row,{text:data[0]});el('span',row,{text:data[1]});}}
function renderOverview(){
  const panel=by('adminDashboardPanel');if(!panel)return;panel.replaceChildren();const data=overview||{};
  const metrics=el('div',panel,{cls:'arty-admin-kpis',translate:'no'});metrics.setAttribute('translate','no');
  card(metrics,T('Produits du catalogue','Catalog products'),data.catalogCount,T('Total des fiches','Total product records'));
  card(metrics,T('Alertes stock','Stock alerts'),data.stockAlertCount,T('Stock bas ou épuisé','Low or out of stock'));
  card(metrics,T('Événements à venir','Upcoming events'),data.scheduledEvents,T('Événements publics planifiés','Scheduled public events'));
  card(metrics,T('Promotions actives','Active promotions'),data.promotionCount);
  const quick=section(panel,T('Accès rapides','Quick actions'));quick.setAttribute('translate','no');const actions=el('div',quick,{cls:'arty-admin-quick'});
  for(const [key,fr,en,glyph] of [['kits','Gérer les produits','Manage products','grid'],['inventory','Vérifier les stocks','Review inventory','box'],['events','Gérer les événements','Manage events','calendar'],['discounts','Gérer les promotions','Manage promotions','chart'],['marketing','Statistiques du site','Website analytics','chart']])if(allowed(key))button(actions,T(fr,en),()=>void activate(key),{cls:'arty-admin-quick-button',glyph});
  if(!actions.childElementCount)el('p',actions,{cls:'arty-admin-empty',text:T('Aucun raccourci disponible.','No shortcuts available.')});
  const grid=el('div',panel,{cls:'arty-admin-overview-grid'});grid.setAttribute('translate','no');
  const stock=section(grid,T('À surveiller : inventaire','Inventory needs attention'));
  rows(stock,data.stockAlerts,value=>[T(value.name,value.nameEn||value.name),value.out?T('Épuisé','Out of stock'):T('Stock bas','Low stock')],overview?T('Aucune alerte stock.','No stock alerts.'):T('Données non disponibles.','Data unavailable.'));
  if(allowed('inventory'))button(stock,T('Ouvrir l’inventaire','Open inventory'),()=>void activate('inventory'),{cls:'arty-admin-inline',glyph:'arrow'});
  const events=section(grid,T('Prochains événements publics','Upcoming public events'));
  rows(events,data.upcoming,value=>[T(value.title,value.titleEn||value.title),[value.date,value.time,value.status==='draft'?T('Brouillon','Draft'):''].filter(Boolean).join(' · ')],overview?T('Aucun événement à venir.','No upcoming events.'):T('Données non disponibles.','Data unavailable.'));
  if(allowed('events'))button(events,T('Voir les événements','View events'),()=>void activate('events'),{cls:'arty-admin-inline',glyph:'arrow'});
  if(canCRM(actor())){const help=section(panel,T('Gestion des clients et des ventes','Customers and sales'));help.setAttribute('translate','no');el('p',help,{text:T('Les commandes, les devis, les remboursements et les demandes clients sont gérés dans le CRM.','Orders, quotes, refunds and customer requests belong in the CRM.')});const launch=button(help,T('Ouvrir le CRM','Open CRM'),()=>window.ARTYCRM?.openAdmin(launch),{cls:'arty-admin-primary',glyph:'arrow'});}
}
function renderCommerce(config){const panel=by('adminCommercePanel');panel.replaceChildren();panel.setAttribute('translate','no');const shipping=config?.shipping||{},taxes=config?.taxes||{},s=section(panel,T('Configuration actuelle','Current configuration'));
  el('p',s,{text:T('Aperçu en lecture seule. L’éditeur complet sera intégré avec les paramètres du site.','Read-only preview. The full editor will be integrated with the website settings phase.')});
  const grid=el('div',s,{cls:'arty-admin-kpis'}),yes=value=>value==null?'—':value?T('Activé','Enabled'):T('Désactivé','Disabled');
  card(grid,T('Livraison','Shipping'),yes(shipping.enabled),shipping.defaultPrice==null?'':I18n.currency(shipping.defaultPrice));
  card(grid,T('Livraison gratuite','Free shipping'),yes(shipping.freeShippingEnabled),shipping.freeShippingEnabled?I18n.currency(shipping.freeShippingThreshold):'');
  card(grid,T('Taxes','Taxes'),yes(taxes.enabled),taxes.defaultProvince||'');
}
const originalSwitch=window.switchAdminTab;
async function load(key){
  if(!key||!allowed(key))return false;
  try{await loadWebsiteAdminSection(key);failed='';return true;}
  catch(error){failed=key;console.warn('Website Admin section load failed:',error.message);return false;}
}
async function refresh(){
  await loadMode();const key=activeKey();selected=key;const marker=++revision;
  if(!key){if(entered){hidePanels();paint();notice();}return;}
  const ok=await load(key);
  if(marker!==revision)return;
  if(entered){paint();if(!ok){hidePanels();notice(T('Impossible de charger cette section. Réessayez.','Unable to load this section. Please try again.'),true);}}
}
async function activate(key,skipLoad=false){
  if(!allowed(key)||busy||location.hash!=='#/admin')return;
  if(!skipLoad&&key!==selected&&selected==='events'&&!window.ARTYAdminPublicEvents?.canLeave())return;
  if(!skipLoad&&key!==selected&&window.ARTYAdminContent&&!window.ARTYAdminContent.canLeave(selected))return;
  if(!skipLoad&&key!==selected&&window.ARTYAdminCatalog&&!window.ARTYAdminCatalog.canLeave())return;
  if(key==='crm')return window.ARTYCRM?.openAdmin();
  selected=key;urlFor(key);closeMenu();busy=true;paint();notice(T('Chargement…','Loading…'));const marker=++revision;
  try{
    const ok=skipLoad?failed!==key:await load(key);
    if(marker!==revision||!allowed(key)||location.hash!=='#/admin')return;
    if(!ok){hidePanels();notice(T('Impossible de charger cette section. Réessayez.','Unable to load this section. Please try again.'),true);return;}
    const custom=window.ARTYAdminContent?.panelFor(key);
    if(custom){
      hidePanels();closeAdminOrderDetail();window.ArtyTutorialAdmin?.stopPreview();window.ArtyLegalAdmin?.clear();
      const panel=by(custom);if(!panel)throw Error('Section unavailable');panel.style.display='block';
      if(key==='reviews'||key==='emailCampaigns')await window.ArtyPostEventAdmin?.open(key==='reviews'?'reviews':'campaigns');
      if(key==='gallery')await window.ArtyGallery?.admin();
    }else{
      const node=legacyButton(key);
      if(!node){hidePanels();notice(T('Section indisponible.','Section unavailable.'),true);return;}
      hidePanels();await Promise.resolve(originalSwitch.call(window,key,node));
    }
    if(key==='dashboard')renderOverview();
    if(registry.get(key).group.id==='transition')notice(T('Outil conservé temporairement pendant le transfert vers le CRM.','This tool is temporarily retained during the CRM migration.'));

    else notice();
  }catch(error){notice(T('Impossible d’ouvrir cette section.','Unable to open this section.'),true);console.warn('Website Admin navigation:',error.message);}
  finally{busy=false;paint();}
}
async function enter(){entered=true;await loadMode();const requested=queryKey();if(!legacyOperations&&transitionKeys.has(requested)&&canCRM(actor())&&can(actor(),registry.get(requested).tab[3])){if(await window.ARTYCRM?.openAdmin(null,requested==='access'?'team':requested))return;}const key=activeKey();if(!key){hidePanels();paint();notice(canCRM(actor())?T('Vos outils de travail se trouvent dans le CRM.','Your business tools are in CRM.'):T('Aucune section attribuée.','No assigned section.'));return;}await activate(key,true);}
function leave(){modeLoaded=false;legacyOperations=false;if(!entered&&!selected)return;window.ARTYAdminContent?.reset();window.ARTYAdminPublicEvents?.reset();window.ARTYAdminCatalog?.reset();entered=false;selected='';overview=null;failed='';revision++;closeMenu();const url=new URL(location.href);if(url.searchParams.has('adminTab')){url.searchParams.delete('adminTab');history.replaceState(history.state,'',url.pathname+url.search+url.hash);}}
window.switchAdminTab=function(key,button,...args){
  if(key==='crm')return window.ARTYCRM?.openAdmin(button);
  if(transitionKeys.has(key)&&!legacyOperations){if(can(actor(),registry.get(key).tab[3]))return window.ARTYCRM?.openAdmin(button,key==='access'?'team':key);return;}
  if(registry.has(key))return activate(key);
  if(legacyOperations)return originalSwitch.call(this,key,button,...args);
};
by('artyAdminMenuToggle').addEventListener('click',()=>{const open=root.classList.toggle('arty-admin-menu-open');by('artyAdminMenuToggle').setAttribute('aria-expanded',String(open));});
document.addEventListener('keydown',event=>{if(event.key==='Escape')closeMenu();});
window.ARTYWebsiteAdmin={enter,leave,refresh,activeKey,legacyOperations:()=>legacyOperations,renderOverview,renderCommerce,setOverview(value){overview=value;renderOverview();}};
})();
