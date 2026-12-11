'use strict';

const root = document.getElementById('app');
const preferences = {
  read(key, fallback) { try { return localStorage.getItem('arty-crm-' + key) || fallback; } catch { return fallback; } },
  write(key, value) { try { localStorage.setItem('arty-crm-' + key, value); } catch {} },
};
let language = preferences.read('language', navigator.language.startsWith('fr') ? 'fr' : 'en');
let theme = preferences.read('theme', 'light');
let pinned = preferences.read('sidebar-pin', 'off') === 'on';
let mobileOpen = false;
let toolbar;
let chromeMenus=[],chromeLifetime;
let section = 'overview';
let pageVersion = 0;
let view;
let notice;
let layout;
let navButtons;
let dialog;
let website = {};
let drawer, drawerEpoch=0, renderedBase='';
let routeParams = new URLSearchParams();
const viewState = new Map();
window.currentUser = null;
window.I18n = { language: () => language };
window.authH = () => ({});
window.artyFetch = (url, options = {}) => fetch(url, {
  ...options, headers: { 'Accept-Language': language, ...options.headers }, credentials: 'same-origin',
});
const T = (en, fr) => language === 'fr' ? fr : en;
const allowed = permission => currentUser?.role === 'admin' || currentUser?.permissions?.includes(permission);
const commerceSections = ['events', 'customers', 'orders', 'support'];
const salesPath = '/api/admin/crm/sales';
const icons = {
  brand: '<path d="m4 18 6.8-13h2.4L20 18m-12.5-5.5h9M18 5v4m-2-2h4"/>',
  overview: '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>',
  day: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  tasks: '<rect x="5" y="4" width="14" height="16" rx="2"/><path d="m8 10 1 1 2-3m2 2h3m-8 6h8"/>',
  inbox: '<path d="M4 12l2-6h12l2 6v6H4zM4 12h5l1 3h4l1-3h5"/>',
  calendar: '<rect x="4" y="6" width="16" height="14" rx="2"/><path d="M8 4v4m8-4v4M4 11h16m-11 4h2m3 0h2"/>',
  lead: '<path d="M5 20v-3c0-2 2-3 5-3s5 1 5 3v3m-5-9a3 3 0 1 0 0-6 3 3 0 0 0 0 6m8-5v6m-3-3h6"/>',
  contact: '<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M6.5 16v-1c.5-1.3 4.5-1.3 5 0v1m3-6h3m-3 4h3"/>',
  company: '<path d="M5 20V5h11v15M3 20h18m-5-11h3v11M8 8h1m3 0h1m-5 4h1m3 0h1m-5 4h1m3 0h1"/>',
  opportunity: '<path d="M4 17l5-5 3 2 6-7m-5 0h5v5M4 5v14h16"/>',
  pipelines: '<path d="M5 5h4v14H5zm6 0h4v10h-4zm6 0h3v6h-3z"/>',
  quotes: '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/>',
  agreements: '<path d="M5 4h10v5m-10-5v16h14v-5m-11 1 3 .2 8-8-2-2-8 8z"/>',
  orders: '<path d="M5 8h14l1 12H4zm4 1V6a3 3 0 0 1 6 0v3"/>',
  support: '<path d="M5 12a7 7 0 1 1 14 0v4m-14-4v4h3v-5H5m14 1v4h-3v-5h3m0 5c0 3-2 4-5 4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="m12 3 2 3 4-.2.2 4 2.8 2.2-2.8 2.2-.2 4-4-.2-2 3-2-3-4 .2-.2-4L3 12l2.8-2.2.2-4 4 .2z"/>',
  search: '<circle cx="10" cy="10" r="5.5"/><path d="m14 14 5 5"/>',
  bell: '<path d="M5 17h14l-2-3V9a5 5 0 0 0-10 0v5zm5 3h4"/>',
  menu: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M9 5v14"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  next: '<path d="m9 6 6 6-6 6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  exit: '<path d="M11 5H5v14h6m3-4 3-3-3-3m-4 3h9"/>',
  dark: '<path d="M19.5 15A8 8 0 0 1 9 4.5 8 8 0 1 0 19.5 15Z"/>',
  pin: '<path d="m14 4 6 6-4 1-3 3v4l-2 2-6-6 2-2h4l3-3zM8 16l-4 4"/>',
  phone: '<path d="m7 3 3 5-2 2c1.3 2.5 2.5 3.7 5 5l2-2 5 3v3c0 1-1 2-2 2C10 20 4 14 3 6c0-1 1-2 2-2z"/>',
  sms: '<path d="M4 5h16v11H9l-5 4zM8 9h8m-8 3h5"/>',
};
const navItems = routes;
const salesKinds = { leads:'lead', contacts:'contact', companies:'company', opportunities:'opportunity', closedDeals:'opportunity' };
const text = (node, value) => { node.textContent = value == null ? '' : String(value); return node; };

function element(tag, parent, options = {}) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(options)) {
    if (name === 'text') text(node, value);
    else if (name === 'class') node.className = value;
    else if (value != null) node.setAttribute(name, value);
  }
  parent?.append(node);
  return node;
}
function icon(name, parent, kind = '') {
  const node = element('span', parent, { class: 'symbol ' + kind, 'aria-hidden':'true' });
  node.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">' +
    (icons[name] || icons.next) + '</svg>';
  return node;
}
function button(parent, label, action, options = {}) {
  const node = element('button', parent, { type:'button', class:options.class || 'button', title:label, 'aria-label':label });
  if (options.icon) icon(options.icon,node);
  if (!options.iconOnly) element('span',node,{text:label,class:options.labelClass || ''});
  node.addEventListener('click', action);
  return node;
}
function field(parent, label, options = {}) {
  const wrapper = element('label',parent,{class:'field' + (options.wide ? ' wide' : '')});
  element('span',wrapper,{text:label});
  const input = element(options.tag || 'input',wrapper,{'aria-label':label,...options.attrs});
  if (options.value != null) input.value = options.value;
  return input;
}
function brand(parent) {
  const node = element('div',parent,{class:'brand'});
  element('img',node,{class:'brand-mark',src:'/logoarty.png',alt:'',width:'34',height:'34'});
  const description = element('span',node,{class:'brand-word',text:'Arty'});
  element('small',description,{text:'CRM'});
}
const money = amount => new Intl.NumberFormat(T('en-CA','fr-CA'), { style:'currency', currency:'CAD' }).format(Number(amount) || 0);
function date(value, full = false) {
  if (!value) return '';
  const parsed = new Date(String(value).slice(0,10)+'T12:00:00');
  if (!Number.isFinite(parsed.getTime())) return '';
  return new Intl.DateTimeFormat(T('en-CA','fr-CA'), full ? { dateStyle:'full' } : { day:'numeric', month:'short' }).format(parsed);
}

async function api(path, method = 'GET', body, options = {}) {
  const response = await artyFetch(path, { ...options,method, ...(body !== undefined && { headers:{'Content-Type':'application/json',...options.headers}, body:JSON.stringify(body) }) });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message = data?.error || (response.status === 401 ? T('Sign-in required or credentials invalid.','Connexion requise ou identifiants invalides.') :
      response.status === 403 ? T('You do not have access to this action.','Vous n’avez pas accès à cette action.') :
      T('Unable to complete the request.','Impossible de traiter la demande.'));
    throw Object.assign(new Error(message), { status:response.status,operationStatus:data?.operationStatus });
  }
  return data;
}

function settingsButtons(parent) {
  button(parent,T('Passer en français','Switch to English'),() => {
    language = T('fr','en');
    preferences.write('language',language);
    render();
  },{class:'icon-btn',iconOnly:true}).textContent = T('FR','EN');
  const mode=button(parent,T('Toggle colour mode','Changer le mode de couleur'),() => {
    changeTheme();
    mode.replaceChildren();
    icon(theme==='light'?'dark':'day',mode);
  },{class:'icon-btn',icon: theme === 'light' ? 'dark' : 'day',iconOnly:true});
}

function changeTheme(){
  theme=theme==='light'?'dark':'light';
  document.documentElement.dataset.theme=theme;
  preferences.write('theme',theme);
}
function closeChromeMenus(except=null,focus=false){
  for(const entry of chromeMenus){
    if(entry===except||entry.panel.hidden)continue;
    entry.panel.hidden=true;entry.control.setAttribute('aria-expanded','false');
    if(focus)entry.control.focus();
  }
}
function toolbarMenu(parent,label,options,fill){
  const anchor=element('div',parent,{class:'chrome-menu-anchor'});
  let entry;
  const control=button(anchor,label,()=>{
    const open=entry.panel.hidden;
    closeChromeMenus();
    if(!open)return;
    toolbar?.close();
    entry.panel.replaceChildren();
    fill(entry.panel,()=>closeChromeMenus());
    entry.panel.hidden=false;
    control.setAttribute('aria-expanded','true');
  },options);
  const panel=element('div',anchor,{class:'chrome-menu',id:options.panelId,hidden:''});
  control.setAttribute('aria-controls',panel.id);
  control.setAttribute('aria-expanded','false');
  entry={anchor,control,panel};
  chromeMenus.push(entry);
  return control;
}
function login() {
  const screen=element('div',root,{class:'login crm-login'});
  const main=element('main',screen,{class:'login-main',id:'content',tabindex:'-1'});
  settingsButtons(element('div',main,{class:'login-preferences actions'}));
  const form=element('form',main,{class:'login-form'});
  element('img',form,{src:'/logoarty.png',alt:'Arty Création',class:'login-official-logo'});
  element('h2',form,{text:T('Sign in','Se connecter')});
  element('p',form,{text:T('Use the email and password for your Arty staff account.','Utilisez le courriel et le mot de passe de votre compte d’équipe Arty.')});
  const status = element('p',form,{class:'notice',role:'alert'});
  const email = field(form,T('Work email','Courriel professionnel'),{attrs:{type:'email',required:'',autocomplete:'username',maxlength:'240'}});
  const password = field(form,T('Password','Mot de passe'),{attrs:{type:'password',required:'',autocomplete:'current-password'}});
  const submit = element('button',form,{class:'button primary',type:'submit',text:T('Sign in to Arty CRM','Accéder à Arty CRM')});
  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      window.currentUser = await api('/api/crm/login','POST',{email:email.value,password:password.value});
      render();
    } catch(error) {
      text(status,error.message);
      submit.disabled = false;
    }
  });
  const recoveryUrl = new URL(website.passwordRecoveryUrl || '/index.html#/forgot-password',location.origin);
  recoveryUrl.searchParams.set('lang',language);
  const recovery = element('a',form,{href:recoveryUrl.href,text:T('Reset your account password','Réinitialiser votre mot de passe')});
  recovery.rel = 'noreferrer';
}

async function signOut() {
  try {
    await api('/api/crm/logout','POST');
    window.ARTYPhone?.disconnect();
    window.currentUser = null;
    render();
  } catch(error) { text(notice,error.message); }
}

function toggleSidebar() {
  if (matchMedia('(max-width: 650px), (hover: none), (pointer: coarse)').matches) {
    mobileOpen = !mobileOpen;
    layout.classList.toggle('mobile-open',mobileOpen);
    layout.querySelector('.sidebar-toggle').setAttribute('aria-expanded',String(mobileOpen));
  } else {
    pinned = !pinned;
    layout.classList.toggle('pinned',pinned);
    layout.querySelector('.sidebar-pin')?.setAttribute('aria-pressed',String(pinned));
    preferences.write('sidebar-pin',pinned?'on':'off');
  }
}

function render() {
  ++pageVersion;
  if(!currentUser)window.ARTYWorkspace?.reset?.();
  document.documentElement.lang = language;
  document.documentElement.dataset.theme = theme;
  text(document.getElementById('skip'),T('Skip to content','Aller au contenu'));
  toolbar?.destroy();
  chromeLifetime?.abort();
  chromeLifetime=new AbortController();
  chromeMenus=[];
  mobileOpen=false;
  root.replaceChildren();
  root.setAttribute('aria-busy','false');
  if (!currentUser) return login();
  layout = element('div',root,{class:'layout desk-layout' + (pinned ? ' pinned' : '')});
  const bar=element('header',layout,{class:'topbar','aria-label':T('Workspace toolbar','Barre d’outils')});
  const start=element('div',bar,{class:'top-start'});
  const toggle=button(start,T('Toggle sidebar','Afficher ou masquer le menu'),toggleSidebar,{class:'icon-btn sidebar-toggle',icon:'menu',iconOnly:true});
  toggle.setAttribute('aria-controls','app-sidebar');
  toggle.setAttribute('aria-expanded','false');
  const home=element('a',start,{class:'toolbar-brand',href:routeURL('overview'),title:'Arty CRM','aria-label':T('Arty CRM home','Accueil Arty CRM')});
  brand(home);
  home.addEventListener('click',event=>{if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;event.preventDefault();void navigate('overview',true);});
  const place=element('div',start,{class:'toolbar-location','aria-label':T('Current workspace','Espace de travail actuel')});
  element('span',place,{class:'toolbar-workspace-name',text:T('Home','Accueil')});
  const actions=element('div',bar,{class:'top-actions'});
  toolbar=window.ARTYDesk.mount(start,actions);
  if(allowed('leads'))toolbarMenu(actions,T('Create','Créer'),{class:'button primary toolbar-create',icon:'add',labelClass:'label',panelId:'toolbar-create-menu'},createMenu);
  const initials=(currentUser.name||currentUser.email).split(/[\s@]+/).filter(Boolean).slice(0,2).map(part=>part[0]).join('').toUpperCase();
  const account=toolbarMenu(actions,T('Account menu','Menu du compte'),{class:'avatar toolbar-account',iconOnly:true,panelId:'toolbar-account-menu'},accountMenu);
  account.textContent=initials||'A';
  const side=element('aside',layout,{class:'sidebar',id:'app-sidebar'});
  const list=element('nav',side,{class:'navigation','aria-label':T('Primary navigation','Navigation principale')});
  navButtons=new Map();
  const secondary=element('nav',side,{class:'secondary-nav','aria-label':T('Tools','Outils')});
  for(const [key,[glyph,title,translated]] of Object.entries(workspaces)){
    if(!baseTabs(key).length)continue;
    const parent=['reports','settings'].includes(key)?secondary:list;
    const link=button(parent,T(title,translated),()=>void navigate(key==='sales'?'pipelines':viewState.get(key)?.key||baseTabs(key)[0][1],true),
      {class:'nav-link',icon:glyph,labelClass:'nav-text'});
    navButtons.set(key,link);
  }
  const pin=button(secondary,T('Pin sidebar','Épingler la barre latérale'),toggleSidebar,{class:'nav-link sidebar-pin',icon:'pin',labelClass:'nav-text'});
  pin.setAttribute('aria-pressed',String(pinned));
  const overlay=button(layout,T('Close sidebar','Fermer la barre latérale'),toggleSidebar,{class:'navigation-scrim',iconOnly:true});
  overlay.tabIndex=-1;
  document.addEventListener('pointerdown',event=>{
    for(const entry of chromeMenus)if(!entry.anchor.contains(event.target)&&!entry.panel.hidden){
      entry.panel.hidden=true;entry.control.setAttribute('aria-expanded','false');
    }
  },{signal:chromeLifetime.signal});
  bar.addEventListener('focusin',event=>{
    for(const entry of chromeMenus)if(!entry.anchor.contains(event.target)&&!entry.panel.hidden){
      entry.panel.hidden=true;entry.control.setAttribute('aria-expanded','false');
    }
  },{signal:chromeLifetime.signal});
  const right=element('div',layout,{class:'workspace-frame'});
  const main = element('main',right,{class:'content',id:'content',tabindex:'-1'});
  dialog = element('dialog',root);
  dialog.addEventListener('click',event=>{ if (event.target===dialog) dialog.close(); });
  drawer=element('dialog',root,{class:'record-drawer'});
  drawer.addEventListener('cancel',event=>{event.preventDefault();closeRecordRoute();});
  drawer.addEventListener('click',event=>{if(event.target===drawer)closeRecordRoute();});
  view = main;
  renderedBase = '';
  const current=routeFromLocation();
  void showRoute(current.key,current.params);

}

function heading(target,key) {
  const active=routes.get(key),[glyph,en,fr]=workspaces[active.group];
  if(active.group==='inbox')return;
  const header=element('div',target,{class:'page-head'});
  element('h1',header,{text:T(en,fr)});
  if(active.group==='home'){
    const today=new Intl.DateTimeFormat(T('en-CA','fr-CA'),{dateStyle:'long',timeZone:'America/Toronto'}).format(new Date());
    element('p',header,{class:'date',text:today});
  }
  const tabs=baseTabs(active.group).filter(tab=>active.group!=='sales'||['pipelines'].includes(tab[1])||tab[1]===key);
  if(tabs.length>1&&active.group!=='inbox'){
    const row=element('nav',target,{class:'workspace-tabs','aria-label':T('Workspace views','Vues de travail')});
    for(const [,id,title,translated] of tabs){
      const params=active.group==='calendar'?baseParams():viewState.get(active.group)?.views.get(id);
      const tab=element('a',row,{class:'workspace-tab',text:T(title,translated),href:routeURL(id,params)});
      tab.onclick=event=>{
        if(event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return;
        event.preventDefault();
        void navigate(id,true,null,{params:active.group==='calendar'?baseParams():undefined});
      };
      if(id===key)tab.setAttribute('aria-current','page');
    }
  }
}

const detailKeys=['kind','record','detail','thread'];
function baseParams(params=routeParams) {
  const value=new URLSearchParams(params);
  for(const key of detailKeys)value.delete(key);
  return value;
}

function updateViewParams(values) {
  for(const [name,value] of Object.entries(values)){
    if(value==null||value==='')routeParams.delete(name);
    else routeParams.set(name,value);
  }
  const current=viewState.get(routes.get(section).group);
  if(current){current.params=baseParams();current.views.set(section,current.params);}
  renderedBase=section+'?'+baseParams().toString();
  history.replaceState(history.state,'',routeURL(section,routeParams));
}

async function navigate(key,focus=false,detail=null,options={}) {
  if(!currentUser)return;
  const requested=key;
  key=routeAliases[key]||key;
  if(!canOpen(key))key='overview';
  const previous=routes.get(section);
  const group=routes.get(key).group;
  const saved=viewState.get(group);
  const params=new URLSearchParams(options.params||(key===section?baseParams():saved?.views.get(key)));
  if (requested==='partnerships')params.set('pipeline','partnership');
  // The main Sales entry always returns to customer requests. Explicit deep
  // links, saved views and Back navigation retain their existing selections.
  if(key==='pipelines'&&!detail&&!options.params&&requested!=='partnerships'){
    params.set('pipeline','event');
    params.delete('requestView');params.delete('page');params.delete('renewals');
  }
  if(detail){
    params.set('kind',detail.kind);
    params.set('record',detail.id);
    if(detail.tab)params.set('detail',detail.tab);
    if(detail.thread)params.set('thread',detail.thread);
  }
  if(previous&&renderedBase&&key!==section){
    const last=viewState.get(previous.group);
    if(last)last.scroll.set(section,window.scrollY);
  }
  const href=routeURL(key,params);
  if(href!==location.hash)history[options.replace?'replaceState':'pushState']({
    record:Boolean(detail)&&key===section&&(!options.replace||Boolean(history.state?.record)),
  },'',href);
  return showRoute(key,params,focus,options.refresh);
}

async function openRecordRoute(kind,id,options={}) {
  const key=options.key||section;
  return navigate(key,false,{kind,id,tab:options.tab,thread:options.thread},{replace:options.replace});
}

function closeRecordRoute() {
  if(history.state?.record)return history.back();
  void navigate(section,false,null,{params:baseParams(),replace:true});
}

function refreshWorkspace() {
  return showRoute(section,new URLSearchParams(routeParams),false,true);
}

async function showDrawer(detail) {
  const request=++drawerEpoch;
  if(!detail){if(drawer.open)drawer.close();return;}
  drawer.classList.remove('event-drawer');
  drawer.replaceChildren();
  const header=element('div',drawer,{class:'dialog-head'});
  const title=element('h2',header,{id:'record-title',text:T('Record details','Détails du dossier')});
  drawer.setAttribute('aria-labelledby',title.id);
  button(header,T('Close record','Fermer le dossier'),closeRecordRoute,{class:'icon-btn',icon:'close',iconOnly:true});
  const body=element('div',drawer,{class:'drawer-content'});
  if(!drawer.open)drawer.showModal();
  const pending=loading(body);
  try{
    if(detail.kind==='events')await window.ARTYEventWorkspace.mount(body,detail,title);
    else if(['orders','support','leads'].includes(detail.kind))await showDetail(body,detail);
    else await window.ARTYRecord.mount(body,detail,title);
  }catch(error){
    if(request===drawerEpoch&&body.isConnected)element('p',body,{class:'notice',role:'alert',text:error.message});
  }finally{pending.remove();}
}

async function showRoute(key,params,focus=false,refresh=false) {
  if(!currentUser||!view?.isConnected)return;
  toolbar?.close();
  closeChromeMenus();
  if(!canOpen(key)){key='overview';params=new URLSearchParams();}
  const {group}=routes.get(key);
  const base=key+'?'+baseParams(params).toString();
  routeParams=new URLSearchParams(params);
  section=key;
  const remembered=viewState.get(group)||{views:new Map(),scroll:new Map()};
  remembered.key=key;
  remembered.params=baseParams(params);
  remembered.views.set(key,remembered.params);
  viewState.set(group,remembered);
  const detail=detailFromRoute(params);
  const request=++pageVersion;
  // Every sales opportunity and event inquiry has a dedicated workspace.
  // Keep the inbox and contact drawers for their unrelated workflows.
  const webFullPage=detail&&['orders','support'].includes(detail.kind);
  const fullPage=detail&&(webFullPage||['events','pipeline','opportunity','lead','leads','quote','agreement'].includes(detail.kind)||
    (detail.kind==='mail'&&['sales','quotes','operations'].includes(group)));
  if(fullPage){
    let eventRoute,routeError;
    try{if(!webFullPage)eventRoute=await window.ARTYEventWorkspace.resolveRoute(detail);}
    catch(error){routeError=error;}
    if(request!==pageVersion||!view.isConnected)return;
    if(eventRoute||routeError||detail.kind!=='mail'){
      if(renderedBase===base)remembered.scroll.set(key,window.scrollY);
      ++drawerEpoch;
      if(drawer.open)drawer.close();
      renderedBase='';
      mobileOpen=false;
      layout.classList.remove('mobile-open');
      layout.querySelector('.sidebar-toggle')?.setAttribute('aria-expanded','false');
      const meta=workspaces[group];
      text(layout.querySelector('.toolbar-workspace-name'),T(meta[1],meta[2]));
      for(const [id,link] of navButtons){
        if(id===group)link.setAttribute('aria-current','page');
        else link.removeAttribute('aria-current');
      }
      view.replaceChildren();
      const page=element('div',view,{class:'event-page'});
      const bar=element('div',page,{class:'event-page-breadcrumb'});
      button(bar,T('Back to '+routes.get(key).en,'Retour · '+routes.get(key).fr),
        ()=>closeRecordRoute(),{class:'button event-back'});
      const title=element('h1',bar,{class:'event-page-label',text:webFullPage?(detail.kind==='orders'?T('Order details','Détails de la commande'):T('Service case','Demande de service')):T('Lead details','Détails du prospect')});
      const host=element('div',page,{class:'event-page-content'});
      const pending=loading(host);
      window.scrollTo(0,0);
      try{
        if(routeError)throw routeError;
        if(webFullPage){await showDetail(host,detail);return;}
        if(!eventRoute)throw new Error(T('Request unavailable.','Demande indisponible.'));
        if(eventRoute.detail.kind==='events')await window.ARTYEventWorkspace.mount(host,eventRoute.detail,title,eventRoute.opportunity);
        else if(eventRoute.detail.kind==='lead')await window.ARTYRecord.mountLeadPage(host,eventRoute.detail,eventRoute.lead);
        else if(eventRoute.detail.kind==='leads')await window.ARTYRecord.mountLegacyLeadPage(host,eventRoute.detail,eventRoute.lead);
        else await window.ARTYRecord.mountOpportunityPage(host,eventRoute.detail,eventRoute.opportunity,eventRoute.quote,eventRoute.lead);
      }
      catch(error){
        if(request===pageVersion&&host.isConnected)element('p',host,{class:'notice',role:'alert',text:error.message});
      }finally{pending.remove();}
      if(request===pageVersion&&view.isConnected)view.focus({preventScroll:true});
      return;
    }
  }
  if(renderedBase===base&&!refresh)return showDrawer(detail);
  if(drawer.open)drawer.close();
  renderedBase=base;
  mobileOpen=false;
  layout.classList.remove('mobile-open');
  layout.querySelector('.sidebar-toggle')?.setAttribute('aria-expanded','false');
  const meta=workspaces[group];
  text(layout.querySelector('.toolbar-workspace-name'),T(meta[1],meta[2]));
  for(const [id,link] of navButtons){
    if(id===group)link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  view.replaceChildren();
  heading(view,key);
  notice=element('p',view,{class:'notice',role:'alert'});
  const content=element('div',view,{class:'workspace-view'});
  if(focus)view.focus({preventScroll:true});
  window.scrollTo(0,remembered.scroll.get(key)||0);
  try{
    if(salesKinds[key])await window.ARTYSales.mount(content,salesKinds[key],{closed:key==='closedDeals',state:routeParams,onState:updateViewParams});
    else if(key==='pipelines'||key==='pipelineSettings')await window.ARTYPipeline.mount(content,routeParams.get('pipeline'),{
      state:routeParams,onState:updateViewParams,settings:key==='pipelineSettings',
      open:(id,tab)=>openRecordRoute('pipeline',id,{tab}),managed:true,
    });
    else if(group==='quotes')await window.ARTYViews.quotes(content,key,routeParams);
    else if(group==='inbox')await window.ARTYInbox.mount(content,key,routeParams);
    else if(group==='calendar')await window.ARTYCalendar.mount(content,key,routeParams);
    else if(key==='workspace')await window.ARTYWorkspace.mount(content,{integration:true});
    else if(key==='integrations')await window.ARTYPhone.settings(content);
    else if(key==='settingsTemplates')await window.ARTYViews.templates(content);
    else if(key==='emailSignature')await window.ARTYWorkspace.signatureSettings(content);
    else if(key==='automation')await window.ARTYManagement.automation(content);
    else if(key==='reports'&&allowed('leads'))await window.ARTYManagement.reports(content);
    else if(key==='tasks')await window.ARTYOperations.tasks(content);
    else if(key==='overview')await window.ARTYDesk.home(content);
    else if(commerceSections.includes(key))await websiteList(content,key);
    else if(key==='team')await window.ARTYBusiness.team(content);
    else if(key==='publicBookings')await window.ARTYBusiness.bookings(content,routeParams);
    else if(key==='refunds')await window.ARTYBusiness.refunds(content,routeParams);
    else if(key==='finance')await window.ARTYBusiness.finance(content,routeParams);
    else if(key==='emailRouting')await emailRouting(content);
    else if(key==='system')await window.ARTYManagement.readiness(content);
    else if(key==='settings'){
      const panel=panelFor(content,T('Appearance and language','Apparence et langue'),'settings');
      settingsButtons(element('div',panel,{class:'detail-body actions'}));
    }else await dashboard(content,key);
  }catch(error){
    if(request!==pageVersion)return;
    if(error.status===401){window.currentUser=null;render();}
    else text(notice,error.message);
  }
  if(request===pageVersion&&detail)await showDrawer(detail);
}

function accountMenu(body,close){
  const identity=element('div',body,{class:'chrome-account-identity'});
  element('strong',identity,{text:currentUser.name||currentUser.email});
  element('small',identity,{text:currentUser.email});
  const storefront=new URL(website.websiteUrl||'/',location.origin);
  storefront.searchParams.set('lang',language);
  element('a',body,{class:'chrome-menu-item',href:storefront.href,text:T('Back to Arty website','Retour au site Arty')});
  button(body,T('Preferences','Préférences'),()=>{close();void navigate('settings',true);},{class:'chrome-menu-item',icon:'settings'});
  button(body,theme==='light'?T('Dark appearance','Mode sombre'):T('Light appearance','Mode clair'),()=>{close();changeTheme();},
    {class:'chrome-menu-item',icon:theme==='light'?'dark':'day'});
  button(body,T('Français','English'),()=>{close();language=T('fr','en');preferences.write('language',language);render();},
    {class:'chrome-menu-item',icon:'contact'});
  element('div',body,{class:'chrome-menu-divider','aria-hidden':'true'});
  button(body,T('Sign out','Déconnexion'),()=>{close();void signOut();},{class:'chrome-menu-item',icon:'exit'});
}

function panelFor(parent, title, glyph, count) {
  const panel = element('section',parent,{class:'panel'});
  const head = element('div',panel,{class:'panel-head'});
  if (glyph) icon(glyph,head);
  element('h2',head,{text:title});
  if (count != null) element('span',head,{class:'count',text:count});
  return panel;
}
function item(parent, row, action, glyph) {
  const node = element('button',parent,{class:'row-button',type:'button'});
  icon(glyph,node);
  const cell = element('span',node,{class:'row-main'});
  element('strong',cell,{text:row.title || row.name || row.id});
  if (row.subtitle) element('small',cell,{text:row.subtitle});
  const end = element('span',node,{class:'row-meta'});
  if (row.badge) element('span',end,{class:'pill'+(row.overdue?' overdue':''),text:row.badge});
  else if (row.date) text(end,date(row.date));
  else icon('next',end);
  node.onclick = action;
  return node;
}
function loading(content) {
  return element('p',content,{class:'status',role:'status',text:T('Loading…','Chargement…')});
}
function links(parent, title, glyph, rows, action, options = {}) {
  const box = panelFor(parent,title,glyph,rows.length || null);
  const list = element('div',box,{class:'rows'});
  for (const row of rows) {
    const displayed=options.map?options.map(row):row;
    if(action)item(list,displayed,()=>action(row),glyph);
    else describe(element('div',list,{class:'operation-row'}),[[displayed.title,displayed.badge||displayed.date||'—']]);
  }
  if (!rows.length) element('p',list,{class:'empty',text:options.empty || T('Nothing to display yet.','Aucun élément à afficher.')});
  return box;
}
function openWebsite(kind,id,title) {
  return navigate(kind==='leads' ? 'leads' : kind,true,{kind,id,title});
}
function openLegacy(row) {
  return row.kind==='event' ? openWebsite('events',row.id,row.title || row.name) :
    openWebsite('leads',row.kind+':'+row.id,row.title || row.name);
}
const taskNames = {
  call:['Call','Appel'],email:['Email','Courriel'],meeting:['Meeting','Rencontre'],quote:['Quote','Devis'],other:['Follow-up','Suivi'],
};
const statusLabel = value => ({
  'nouvelle':T('New','Nouvelle'), 'payée':T('Paid','Payée'), 'paiement prêt':T('Payment ready','Paiement prêt'),
  'en attente de paiement':T('Awaiting payment','En attente de paiement'),'préparation':T('Preparing','Préparation'),'expédiée':T('Shipped','Expédiée'),
  'livrée':T('Delivered','Livrée'),'annulée':T('Cancelled','Annulée'),'en cours':T('In progress','En cours'),'répondue':T('Replied','Répondue'),'fermée':T('Closed','Fermée'),
  refund_pending:T('Refund pending','Remboursement en attente'),partial_refund:T('Partially refunded','Partiellement remboursé'),refund_needed:T('Refund required','Remboursement requis'),refunded:T('Refunded','Remboursé'),
  'remboursée':T('Refunded','Remboursée'), 'paid':T('Paid','Payé'), 'sent':T('Sent','Envoyé'), 'accepted':T('Accepted','Accepté'),
  'pending':T('Pending','En attente'), 'ready':T('Ready','Prêt'), 'confirmed':T('Confirmed','Confirmé'),
  'viewed':T('Viewed','Consulté'), 'payment_pending':T('Payment pending','Paiement en attente'),
  'modification_requested':T('Changes requested','Modifications demandées'),
})[value] || value;

async function dashboard(content,key) {
  const pending = loading(content);
  const readSales = allowed('leads') && ['overview','reports'].includes(key);
  const readUnread = allowed('leads') && ['overview','notifications'].includes(key);
  const [data,sales,workspace,activity] = await Promise.all([
    api('/api/crm/overview'),
    readSales ? api(salesPath+'/records?kind=opportunity&state=active').catch(()=>null) : null,
    readUnread ? api(salesPath+'/workspace/status').catch(()=>null) : null,
    allowed('leads') ? api(salesPath+'/overview').catch(()=>null) : null,
  ]);
  pending.remove();
  if(key==='overview'){
    element('p',content,{class:'home-greeting',text:T('Welcome, ','Bienvenue, ')+(currentUser.name||currentUser.email).split(' ')[0]});
    const summary=element('div',content,{class:'home-summary sheet'});
    const today=data.today.length+(activity?.tasks||[]).filter(row=>row.date===data.date).length;
    const overdue=data.overdue.length+(activity?.tasks||[]).filter(row=>row.date<data.date).length;
    const outstanding=data.quotes.length+(activity?.quotes||[]).length;
    const metrics=[[T('Due today','À faire aujourd’hui'),today,'day'],[T('Overdue','En retard'),overdue,'day'],
      [T('Outstanding quotes','Devis en cours'),outstanding,'quotes']];
    for(const [label,value,destination] of metrics){
      if(!canOpen(destination))continue;
      const control=element('button',summary,{type:'button'});
      element('span',control,{text:label});
      element('strong',control,{text:value});
      control.onclick=()=>navigate(destination,true);
    }
  }
  const columns = element('div',content,{class:'overview'});
  const left = element('div',columns,{class:'column'});
  const right = element('div',columns,{class:'column'});
  const task = row => ({...row,title:taskNames[row.title] ? T(...taskNames[row.title]) : row.title,subtitle:row.name});
  const now=data.date;
  const followups=activity?.tasks||[];
  const openTask=row=>row.sales ? window.ARTYSales.open(row.kind,row.id) : openLegacy(row);
  const tasks=(existing,test)=>[...existing,...followups.filter(test).map(row=>({...row,sales:true,title:row.title||T('Follow up','Faire un suivi')}))];
  if (['overview','day','tasks','notifications'].includes(key)) {
    links(left,T('Today’s follow-ups','Suivis du jour'),'tasks',tasks(data.today,row=>row.date===now),openTask,{map:task,empty:T('No follow-ups due today.','Aucun suivi à faire aujourd’hui.')});
    links(left,T('Overdue follow-ups','Suivis en retard'),'day',tasks(data.overdue,row=>row.date<now),openTask,{
      map:row=>({...task(row),overdue:true,badge:date(row.date)}),empty:T('You’re up to date.','Vous êtes à jour.'),
    });
  }
  if (['day','tasks'].includes(key)) {
    links(right,T('Upcoming follow-ups','Prochains suivis'),'calendar',tasks(data.upcoming,row=>row.date>now),openTask,{map:task});
  }
  if (key==='day'&&allowed('leads')) void window.ARTYOperations.tasks(left,{todayOnly:true,compact:true});
  if (key==='notifications'&&allowed('leads')) void window.ARTYOperations.tasks(right,{todayOnly:true,compact:true});
  if (['overview','day'].includes(key) && activity?.agenda?.length) {
    links(right,T('Upcoming meetings','Prochaines réunions'),'calendar',activity.agenda,
      row=>openRecordRoute('mail',row.opportunityId,{tab:'calendar'}),{map:row=>({...row,subtitle:row.name})});
  }
  if (key==='overview') {
    links(left,T('New leads','Nouveaux prospects'),'lead',data.leads,openLegacy,{map:row=>({...row,subtitle:row.name})});
  }
  if (['overview','day'].includes(key)) {
    links(right,T('Upcoming events','Événements à venir'),'calendar',data.events,openLegacy,{map:row=>({...row,subtitle:[row.name,row.reference].filter(Boolean).join(' · ')})});
  }
  if (['overview','reports','notifications'].includes(key)) {
    const quotes=[...data.quotes,...(activity?.quotes||[])];
    links(right,T('Outstanding quotes','Devis en cours'),'quotes',quotes,row=>row.opportunityId?openRecordRoute('quote',row.id):openLegacy(row),
      {map:row=>({...row,subtitle:row.name,badge:statusLabel(row.quoteStatus)})});
  }
  if (readSales) {
    const opportunities = (sales?.records || []).filter(row=>!['won','lost'].includes(row.pipelineStage||row.details?.stage));
    links(key==='reports'?left:right,T('Active opportunities','Opportunités actives'),'opportunity',opportunities.slice(0,8),
      row=>openRecordRoute('opportunity',row.id),{map:row=>({...row,title:row.name,subtitle:row.owner?.name}),
      empty:sales ? undefined : T('Sales data is unavailable.','Les données de vente sont indisponibles.')});
  }
  if (workspace?.configured) {
    const replies = workspace.unread ? [{title:T('Unread customer replies','Réponses clients non lues'),badge:String(workspace.unread)}] : [];
    links(right,T('Inbox','Boîte de réception'),'inbox',replies,()=>navigate('inbox',true),{empty:T('No unread replies.','Aucune réponse non lue.')});
  }
}

const serviceNames=()=>({info:T('General inquiries','Renseignements généraux'),support:T('Customer support','Service à la clientèle'),technical:T('Technical support','Assistance technique'),billing:T('Billing','Facturation'),orders:T('Orders & delivery','Commandes et livraison'),events:T('Events','Événements'),review:T('Needs review','À vérifier')});
const servicePermission=key=>key==='technical'?'support_technical':key==='billing'?'support_billing':'support';
const serviceAllowed=key=>key==='review'?currentUser.role==='admin':allowed(servicePermission(key));
async function emailRouting(content){
  const data=await api('/api/crm/email-routing');
  const body=element('div',panelFor(content,T('Department email routing','Routage par service'),'inbox'),{class:'detail-body stack'});
  element('p',body,{class:'dim',text:T('Sales messages use the employee’s own Google account. Service replies use approved department senders.','Les messages de vente utilisent le compte Google de l’employé. Les réponses de service utilisent les expéditeurs autorisés.')});
  describe(body,[[T('Shared mailbox','Boîte partagée'),data.mailbox],[T('Outbound routing','Routage sortant'),data.enabled?T('Enabled','Activé'):T('Disabled','Désactivé')],[T('Inbound sync','Synchronisation entrante'),data.ingest?T('Enabled','Activée'):T('Disabled','Désactivée')],[T('Live email','Courriels réels'),data.mailDisabled?T('Disabled in staging','Désactivés en préproduction'):T('Provider configuration required','Configuration fournisseur requise')]]);
  const table=element('table',element('div',body,{class:'data-table-wrap'}),{class:'data-table'});
  const head=element('tr',element('thead',table));
  for(const label of [T('Purpose','Utilisation'),T('From','Expéditeur'),T('Reply to','Répondre à')])element('th',head,{text:label});
  const rows=element('tbody',table);
  for(const entry of data.routes){const tr=element('tr',rows);for(const value of [serviceNames()[entry.purpose]||entry.purpose,entry.from,entry.replyTo])element('td',tr,{text:value});}
  element('p',body,{class:'dim',text:T('Sender addresses are controlled by approved server configuration. No employee has access to the shared mailbox credentials.','Les adresses d’envoi sont contrôlées par la configuration autorisée du serveur. Aucun employé n’a accès aux identifiants de la boîte partagée.')});
}
async function websiteList(content,kind) {
  const toolbar=element('form',content,{class:'workspace-toolbar'});
  const query=field(toolbar,T('Search records','Rechercher les dossiers'),{value:routeParams.get('q')||'',attrs:{type:'search',maxlength:120}});
  const department=kind==='support'?field(toolbar,T('Department','Service'),{tag:'select'}):null;
  const state=['support','orders'].includes(kind)?field(toolbar,T('Status','Statut'),{tag:'select'}):null;
  const mode=kind==='orders'?field(toolbar,T('Payment environment','Environnement de paiement'),{tag:'select'}):null;
  if(department){
    element('option',department,{value:'',text:T('All accessible departments','Tous les services accessibles')});
    for(const [key,name] of Object.entries(serviceNames()))if(serviceAllowed(key))element('option',department,{value:key,text:name});
    department.value=routeParams.get('department')||'';
    department.onchange=()=>{page=1;updateViewParams({department:department.value,page:''});void refresh();};
    for(const [value,label] of [['open',T('Open cases','Demandes ouvertes')],['all',T('All cases','Toutes les demandes')],['nouvelle',T('New','Nouvelles')],['en cours',T('In progress','En cours')],['répondue',T('Replied','Répondues')],['fermée',T('Closed','Fermées')]])element('option',state,{value,text:label});
    state.value=routeParams.get('status')||'open';
    state.onchange=()=>{page=1;updateViewParams({status:state.value,page:''});void refresh();};
  }
  if(kind==='orders'){
    for(const value of ['all','en attente de paiement','payée','préparation','expédiée','livrée','annulée','remboursée'])element('option',state,{value,text:value==='all'?T('All orders','Toutes les commandes'):statusLabel(value)});
    state.value=routeParams.get('status')||'all';
    state.onchange=()=>{page=1;updateViewParams({status:state.value,page:''});void refresh();};
    for(const [value,label] of [['all',T('All','Tous')],['live',T('Real sales','Ventes réelles')],['test',T('Test orders','Commandes test')]])element('option',mode,{value,text:label});
    mode.value=routeParams.get('mode')||'all';mode.onchange=()=>{page=1;updateViewParams({mode:mode.value,page:''});void refresh();};
  }
  element('button',toolbar,{type:'submit',class:'button',text:T('Search','Rechercher')});
  const results=element('div',content);
  let page=Number(routeParams.get('page'))||1,epoch=0;
  async function refresh(){
    const token=++epoch;
    results.replaceChildren();
    const pending=loading(results);
    try{
      const data=await api('/api/crm/website/'+kind+'?'+new URLSearchParams({q:query.value.trim(),page,...(department&&{department:department.value}),...(state&&{status:state.value}),...(mode&&{mode:mode.value})}));
      if(token!==epoch||!results.isConnected)return;
      const table=element('table',element('div',results,{class:'data-table-wrap sheet'}),{class:'data-table'});
      const header=element('tr',element('thead',table));
      const headings=kind==='customers'?[T('Customer','Client'),T('Email','Courriel')]:
        [T('Record','Dossier'),T('Customer','Client'),...(kind==='support'?[T('Department','Service'),T('Assigned to','Responsable'),T('Priority','Priorité')]:kind==='orders'?[T('Items','Articles'),T('Total','Total'),T('Payment','Paiement')]:[]),T('Status','Statut'),T('Date','Date')];
      for(const value of headings)element('th',header,{scope:'col',text:value});
      const tbody=element('tbody',table);
      for(const row of data.records){
        const tr=element('tr',tbody);
        button(element('td',tr),kind==='customers'?row.name:(row.title||row.id),()=>openRecordRoute(kind,row.id),{class:'text-button'});
        const customerCell=element('td',tr,{text:kind==='customers'?row.title:row.name||'—'});
        if(kind==='orders'&&row.email&&row.email!==row.name)element('small',customerCell,{class:'dim',text:row.email});
        if(kind==='customers')continue;
        if(kind==='orders'){
          if(row.isTest)element('small',customerCell,{class:'pill',text:T('Test','Test')});
          element('td',tr,{text:row.quantity??'—'});
          element('td',tr,{text:row.total==null?'—':money(row.total)});
          element('td',tr,{text:statusLabel(row.paymentStatus)||'—'});
        }
        if(kind==='support'){
          element('td',tr,{text:serviceNames()[row.department]||row.department||'—'});
          element('td',tr,{text:row.assignedTo||T('Unassigned','Sans responsable')});
          element('td',tr,{text:row.priority||'normal'});
        }
        element('span',element('td',tr),{class:'pill',text:statusLabel(row.status)||'—'});
        element('td',tr,{text:date(row.date)||'—'});
      }
      if(!data.records.length)element('p',results,{class:'empty',text:T('No matching records.','Aucun dossier trouvé.')});
      if(page>1||data.more){
        const paging=element('div',results,{class:'actions paging'});
        const go=value=>{page=value;updateViewParams({page:page===1?'':page});void refresh();};
        if(page>1)button(paging,T('Previous','Précédent'),()=>go(page-1));
        element('span',paging,{text:page});
        if(data.more)button(paging,T('Next','Suivant'),()=>go(page+1));
      }
    }catch(error){if(token===epoch)element('p',results,{class:'notice',role:'alert',text:error.message});}
    finally{pending.remove();}
  }
  toolbar.onsubmit=event=>{event.preventDefault();page=1;updateViewParams({q:query.value.trim(),page:''});void refresh();};
  await refresh();
}
function describe(parent, pairs) {
  const list = element('dl',parent,{class:'details'});
  for (const [label,value] of pairs) {
    if (value==null || value==='') continue;
    const row = element('div',list);
    element('dt',row,{text:label});
    element('dd',row,{text:value});
  }
}
function fieldsForDetails(data) {
  return [[T('Name','Nom'),data.name],[T('Email','Courriel'),data.email],[T('Phone','Téléphone'),data.phone],
    [T('Reference','Référence'),data.reference||data.id],[T('Status','Statut'),statusLabel(data.status)],
    [T('Date','Date'),date(data.preferredDate||data.createdAt)],[T('Time','Heure'),data.eventTime],[T('Venue','Lieu'),data.location],
    [T('Participants','Participants'),data.guests],[T('Total','Total'),data.total==null?null:money(data.total)],
    [T('Refunded','Remboursé'),data.refundedTotal==null?null:money(data.refundedTotal)],
    [T('Message','Message'),data.message],[T('Reply','Réponse'),data.adminReply]];
}

async function showDetail(content,{kind,id}) {
  const pending = loading(content);
  const record = await api('/api/crm/website/'+kind+'/'+encodeURIComponent(id));
  pending.remove();
  const stack = element('div',content,{class:'stack'});
  const details = element('div',panelFor(stack,T('Record details','Détails du dossier'),navItems.get(kind).glyph),{class:'detail-body'});
  describe(details,fieldsForDetails(record));
  if (kind==='customers') {
    if (record.accountId && allowed('leads')) {
      const associated=await api(salesPath+'/website/'+encodeURIComponent(record.accountId)+'/contacts').catch(()=>[]);
      if (associated.length) {
        links(stack,T('Linked sales contacts','Contacts commerciaux associés'),'contact',associated,
          row=>window.ARTYSales.open('contact',row.id));
        if(associated.length===1)void window.ARTYOperations.record(stack,{...associated[0],kind:'contact'});
      }
    }
    if (currentUser.role==='admin') {
      const options=await api('/api/crm/customer-owners');
      const owner=field(details,T('Assigned staff member','Membre du personnel assigné'),{tag:'select'});
      element('option',owner,{value:'',text:T('Unassigned','Sans responsable')});
      for (const person of options) element('option',owner,{value:person.email,text:person.name});
      owner.value=record.owner||'';
      button(details,T('Save assignment','Enregistrer l’attribution'),async()=>{
        try { await api('/api/crm/customers/'+encodeURIComponent(id)+'/assignment','PUT',{owner:owner.value}); await openWebsite(kind,id,record.name); }
        catch(error) { text(notice,error.message); }
      });
    }
    links(stack,T('Orders','Commandes'),'orders',record.orders || [],row=>{ if (allowed('orders')) openWebsite('orders',row.id,row.id); },
      {map:row=>({...row,title:row.id,badge:money(row.total),subtitle:statusLabel(row.paymentStatus)})});
    links(stack,T('Events','Événements'),'calendar',record.events || [],row=>openWebsite('events',row.id,row.eventType),
      {map:row=>({...row,title:row.eventType,date:row.preferredDate})});
    if (record.timeline?.length) {
      const activity = element('div',panelFor(stack,T('Activity timeline','Historique des activités'),'tasks'),{class:'detail-body'});
      for (const row of record.timeline) describe(activity,[[date(row.at) || T('Activity','Activité'),row.detail || statusLabel(row.status) || row.label]]);
    }
  }
  if (kind==='events' || kind==='leads') {
    if (allowed('leads') && (kind==='events' || record.kind==='manual')) {
      button(details,T('Open linked opportunity','Ouvrir l’opportunité liée'),
        ()=>window.ARTYSales.fromLegacy(kind==='events'?'event':record.kind,record.id).catch(error=>text(notice,error.message)),
        {icon:'opportunity'});
    }
    if (kind==='events') {
      if(record.crmCompletedAt)describe(details,[[T('Completed','Terminé'),date(record.crmCompletedAt)]]);
      const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto'}).format(new Date());
      if(allowed('events')&&record.quoteConfirmedAt&&!record.crmCompletedAt&&record.preferredDate&&record.preferredDate<=day){
        const status=element('p',details,{class:'notice',role:'alert'});
        button(details,T('Mark event completed','Marquer l’événement comme terminé'),async event=>{
          const control=event.currentTarget;control.disabled=true;
          try{await api('/api/crm/website/events/'+encodeURIComponent(id)+'/complete','POST',{});await refreshWorkspace();}
          catch(error){text(status,error.message);control.disabled=false;}
        },{icon:'tasks'});
      }
      eventEditor(stack,record);
    }
    if (record.tasks?.length) {
      const body=element('div',panelFor(stack,T('Follow-ups','Suivis'),'tasks'),{class:'detail-body'});
      for (const row of record.tasks) describe(body,[[date(row.dueAt),row.note || row.type]]);
    }
  }
  window.ARTYOperations.webRecord(stack,kind,record);
}

function eventEditor(parent,record) {
  const card=panelFor(parent,T('Event quote','Devis événementiel'),'quotes');
  const original=record.originalRequest||{};
  const source=element('details',card,{class:'detail-body'});
  source.open=!record.quoteRevision;
  element('summary',source,{text:T('Original customer request','Demande originale du client')});
  for(const item of original.inventoryItems||[])element('p',source,{text:item.name+' × '+item.quantity});
  if(original.customKit)element('p',source,{text:[original.customKit.productLabel,original.customKit.sizeLabel,original.customKit.notes].filter(Boolean).join(' · ')});
  if(original.expertBrief||original.message)element('p',source,{text:original.expertBrief||original.message});
  const form=element('form',card,{class:'detail-body'});
  if (record.quoteRevision) describe(form,[[T('Revision','Révision'),record.quoteRevision],[T('Quote status','Statut du devis'),statusLabel(record.quoteStage)],
    [T('Quoted total','Total du devis'),money(record.quoteAmount)],[T('Payment','Paiement'),statusLabel(record.quotePaymentStatus)]]);
  window.ARTYProjectEditor.mount(form,record);
}


function openDialog(title) {
  dialog.replaceChildren();
  const header=element('div',dialog,{class:'dialog-head'});
  const heading=element('h2',header,{id:'dialog-title',text:title});
  dialog.setAttribute('aria-labelledby',heading.id);
  button(header,T('Close','Fermer'),()=>dialog.close(),{class:'icon-btn',icon:'close',iconOnly:true});
  const body=element('div',dialog,{class:'detail-body'});
  if (!dialog.open) dialog.showModal();
  return body;
}
function createMenu(body,close) {
  element('h3',body,{class:'chrome-menu-title',text:T('Create','Créer')});
  const entry=(label,description,iconName,fn,parent=body)=>{
    const control=button(parent,label,()=>{close();return fn();},{class:'chrome-menu-item request-create-item',icon:iconName});
    const caption=element('small',control,{class:'request-create-caption',text:description});
    return control;
  };
  entry(T('New lead','Nouveau prospect'),T('Customer information, with or without a request','Coordonnées client, avec ou sans demande'),'lead',()=>window.ARTYEventWorkspace.createRequest({lead:true}));
  entry(T('New quote','Nouveau devis'),T('Prepare a quote for an existing lead','Préparer un devis pour un prospect existant'),'quotes',()=>window.ARTYRecord.pickLead());
  entry(T('New task','Nouvelle tâche'),T('Reminder to call, email or follow up','Rappel pour appeler, écrire ou faire un suivi'),'tasks',async()=>{
    await navigate('tasks',true);window.ARTYOperations.taskEditor({refresh:()=>navigate('tasks')});
  });
}

window.ARTYCRM={
  section:key=>navigate(key),
  record:openRecordRoute,
  refresh:refreshWorkspace,
  dialog:openDialog,
  closeDialog:()=>dialog.close(),
  pipeline:params=>navigate('pipelines',true,null,{params}),
  canOpen,
  canExport:()=>allowed('crm_exports'),
  openLeadByKey:(kind,id)=>openLegacy({kind,id:decodeURIComponent(id)}),
  openCustomer:id=>openWebsite('customers',decodeURIComponent(id)),
  closeLeadEditor:()=>{},
};
window.addEventListener('keydown',event=>{
  if(currentUser&&(event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'){
    event.preventDefault();
    closeChromeMenus();
    toolbar?.search();
  }
  if(event.key==='Escape'){
    if(chromeMenus.some(entry=>!entry.panel.hidden)){closeChromeMenus(null,true);return;}
    if(mobileOpen)toggleSidebar();
  }
});
window.addEventListener('popstate',()=>{
  const route=routeFromLocation();
  void showRoute(route.key,route.params);
});
document.addEventListener('DOMContentLoaded',async()=>{
  document.getElementById('skip').onclick=event=>{
    event.preventDefault();
    document.getElementById('content')?.focus();
  };
  [website,window.currentUser]=await Promise.all([api('/api/crm/config').catch(()=>({})),api('/api/crm/session').catch(()=>null)]);
  render();
});
