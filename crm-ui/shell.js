'use strict';

const root = document.getElementById('app');
const preferences = {
  read(key, fallback) { try { return localStorage.getItem('arty-crm-' + key) || fallback; } catch { return fallback; } },
  write(key, value) { try { localStorage.setItem('arty-crm-' + key, value); } catch {} },
};
let language = preferences.read('language', navigator.language.startsWith('fr') ? 'fr' : 'en');
let theme = preferences.read('theme', 'light');
let collapsed = preferences.read('sidebar', 'open') === 'closed';
let mobileOpen = false;
let section = 'overview';
let pageVersion = 0;
let view;
let notice;
let layout;
let navButtons;
let dialog;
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
};
const nav = [
  [['Workspace', 'Espace de travail'], [
    ['overview','overview','Overview','Vue d’ensemble'], ['day','day','My Day','Ma journée'],
    ['tasks','tasks','Tasks & follow-ups','Tâches et suivis','leads'],
    ['inbox','inbox','Inbox','Boîte de réception','leads'], ['calendar','calendar','Calendar','Calendrier','leads'],
  ]],
  [['Sales', 'Ventes'], [
    ['leads','lead','Leads','Prospects','leads'], ['contacts','contact','Contacts','Contacts','leads'],
    ['companies','company','Companies','Entreprises','leads'], ['opportunities','opportunity','Opportunities','Opportunités','leads'],
    ['pipelines','pipelines','Sales pipelines','Filières de vente','leads'], ['quotes','quotes','Quotes','Devis','leads'],
    ['agreements','agreements','Agreements','Ententes','leads'],
  ]],
  [['Business operations','Opérations'], [
    ['events','calendar','Private & corporate events','Événements privés et corporatifs',['events','leads']],
    ['orders','orders','Customer orders','Commandes clients','orders'], ['customers','contact','Customers','Clients','customers'],
    ['partnerships','company','Partnerships','Partenariats','leads'], ['support','support','Customer service','Service à la clientèle','support'],
  ]],
  [['Management','Gestion'], [
    ['reports','opportunity','Reports','Rapports','crm_dashboard'], ['team','lead','Team management','Gestion d’équipe','owner'],
    ['notifications','bell','Notifications','Notifications'], ['settings','settings','Settings','Paramètres'],
    ['workspace','settings','Integrations','Intégrations','leads'],
  ]],
];
const navItems = new Map(nav.flatMap(([group, items]) => items.map(([key, glyph, en, fr, permission]) => [key,{group, glyph, en, fr, permission}])));
const salesKinds = { sales: 'company', leads: 'lead', contacts: 'contact', companies: 'company', opportunities: 'opportunity' };
const canOpen = (key) => {
  const item = navItems.get(key);
  if (key === 'sales') return allowed('leads');
  if (!item) return false;
  const { permission } = item;
  if (permission === 'owner') return currentUser?.role === 'admin';
  return !permission || [].concat(permission).some(allowed);
};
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
  const input = element(options.tag || 'input',wrapper,options.attrs || {});
  if (options.value != null) input.value = options.value;
  return input;
}
function brand(parent) {
  const node = element('div',parent,{class:'brand'});
  icon('brand',node,'brand-mark');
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

async function api(path, method = 'GET', body) {
  const response = await artyFetch(path, { method, ...(body !== undefined && { headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) }) });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message = data?.error || (response.status === 401 ? T('Sign-in required or credentials invalid.','Connexion requise ou identifiants invalides.') :
      response.status === 403 ? T('You do not have access to this action.','Vous n’avez pas accès à cette action.') :
      T('Unable to complete the request.','Impossible de traiter la demande.'));
    throw Object.assign(new Error(message), { status:response.status });
  }
  return data;
}

function settingsButtons(parent) {
  button(parent,T('Passer en français','Switch to English'),() => {
    language = T('fr','en');
    preferences.write('language',language);
    render();
  },{class:'icon-btn',iconOnly:true}).textContent = T('FR','EN');
  button(parent,T('Toggle colour mode','Changer le mode de couleur'),() => {
    theme = theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    preferences.write('theme',theme);
  },{class:'icon-btn',icon: theme === 'light' ? 'dark' : 'day',iconOnly:true});
}

function login() {
  const screen = element('div',root,{class:'login'});
  const intro = element('div',screen,{class:'login-intro'});
  brand(intro);
  element('h1',intro,{text:T('Your Arty workspace','Votre espace de travail Arty')});
  element('p',intro,{class:'login-footer',text:'Arty Création'});
  const main = element('main',screen,{class:'login-main',id:'content',tabindex:'-1'});
  settingsButtons(element('div',main,{class:'actions'}));
  const form = element('form',main,{class:'login-form'});
  element('h2',form,{text:T('Sign in','Se connecter')});
  const status = element('p',form,{class:'notice',role:'alert'});
  const email = field(form,T('Work email','Courriel professionnel'),{attrs:{type:'email',required:'',autocomplete:'username',maxlength:'240'}});
  const password = field(form,T('Password','Mot de passe'),{attrs:{type:'password',required:'',autocomplete:'current-password'}});
  const submit = element('button',form,{class:'button primary',type:'submit',text:T('Sign in to Arty CRM','Accéder à Arty CRM')});
  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      window.currentUser = await api('/api/crm/login','POST',{email:email.value,password:password.value});
      section = 'overview';
      render();
    } catch(error) {
      text(status,error.message);
      submit.disabled = false;
    }
  });
  const recovery = element('a',form,{href:'/index.html?lang='+language+'#/forgot-password',text:T('Reset your account password','Réinitialiser votre mot de passe')});
  recovery.rel = 'noreferrer';
}

async function signOut() {
  try {
    await api('/api/crm/logout','POST');
    window.currentUser = null;
    render();
  } catch(error) { text(notice,error.message); }
}

function toggleSidebar() {
  if (matchMedia('(max-width: 650px)').matches) {
    mobileOpen = !mobileOpen;
    layout.classList.toggle('mobile-open',mobileOpen);
  } else {
    collapsed = !collapsed;
    layout.classList.toggle('collapsed',collapsed);
    preferences.write('sidebar',collapsed?'closed':'open');
  }
}

function render() {
  ++pageVersion;
  document.documentElement.lang = language;
  document.documentElement.dataset.theme = theme;
  text(document.getElementById('skip'),T('Skip to content','Aller au contenu'));
  root.replaceChildren();
  root.setAttribute('aria-busy','false');
  if (!currentUser) return login();
  layout = element('div',root,{class:'layout' + (collapsed ? ' collapsed' : '')});
  const side = element('aside',layout,{class:'sidebar'});
  brand(element('div',side,{class:'side-brand'}));
  const list = element('nav',side,{class:'navigation','aria-label':T('Primary navigation','Navigation principale')});
  navButtons = new Map();
  for (const [[en, fr], items] of nav) {
    const group = element('div',list,{class:'nav-group'});
    element('p',group,{class:'nav-caption',text:T(en,fr)});
    for (const [key,glyph,title,translated] of items) {
      if (!canOpen(key)) continue;
      const link = button(group,T(title,translated),() => navigate(key,true),{class:'nav-link',icon:glyph,labelClass:'nav-text'});
      navButtons.set(key,link);
    }
  }
  const profile = element('div',side,{class:'side-profile'});
  element('span',profile,{class:'avatar',text:(currentUser.name || currentUser.email).split(/[\s@]+/).slice(0,2).map(part=>part[0]).join('').toUpperCase()});
  const identity = element('div',profile,{class:'identity'});
  element('strong',identity,{text:currentUser.name || currentUser.email});
  element('small',identity,{text:currentUser.role==='admin' ? T('Administrator','Administration') : T('Staff member','Membre du personnel')});
  button(profile,T('Sign out','Déconnexion'),signOut,{class:'icon-btn',icon:'exit',iconOnly:true});
  const right = element('div',layout);
  const bar = element('header',right,{class:'topbar'});
  const start = element('div',bar,{class:'top-start'});
  button(start,T('Toggle sidebar','Afficher ou masquer le menu'),toggleSidebar,{class:'icon-btn',icon:'menu',iconOnly:true});
  const search = button(start,T('Search workspace','Rechercher'),searchDialog,{class:'search-trigger',icon:'search',labelClass:'label'});
  element('kbd',search,{class:'shortcut',text:'Ctrl K'});
  const actions = element('div',bar,{class:'top-actions'});
  settingsButtons(actions);
  button(actions,T('Notifications','Notifications'),()=>navigate('notifications',true),{class:'icon-btn',icon:'bell',iconOnly:true});
  if (allowed('leads')) button(actions,T('Create','Créer'),createDialog,{class:'button primary',icon:'add',labelClass:'label'});
  const main = element('main',right,{class:'content',id:'content',tabindex:'-1'});
  dialog = element('dialog',root);
  dialog.addEventListener('click',event=>{ if (event.target===dialog) dialog.close(); });
  view = main;
  navigate(section);
}

function heading(target,key,title) {
  const item = navItems.get(key) || navItems.get('companies');
  const header = element('div',target,{class:'page-head'});
  const left = element('div',header);
  const crumb = element('p',left,{class:'crumb'});
  icon(item.glyph,crumb);
  element('span',crumb,{text:T(...item.group)});
  element('h1',left,{text:title || T(item.en,item.fr)});
  if (key==='overview' || key==='day') {
    const stamp = element('p',header,{class:'date'});
    icon('calendar',stamp);
    const today = new Intl.DateTimeFormat(T('en-CA','fr-CA'),{dateStyle:'full',timeZone:'America/Toronto'}).format(new Date());
    element('span',stamp,{text:today});
  }
  return header;
}

async function navigate(key, focus = false, detail = null) {
  if (!currentUser) return;
  if (!canOpen(key)) key = 'overview';
  section = key === 'sales' ? 'companies' : key;
  const request = ++pageVersion;
  mobileOpen = false;
  layout.classList.remove('mobile-open');
  for (const [id,link] of navButtons) {
    if (id===section) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  view.replaceChildren();
  heading(view,section,detail?.title);
  notice = element('p',view,{class:'notice',role:'alert'});
  const content = element('div',view);
  if (focus) view.focus();
  try {
    if (detail) await showDetail(content,detail);
    else if (salesKinds[key]) await window.ARTYSales.mount(content,salesKinds[key]);
    else if (['pipelines','quotes','agreements','partnerships'].includes(key)) {
      if (key==='quotes') await quoteIndex(content);
      else await window.ARTYPipeline.mount(content,key==='partnerships' || key==='agreements' ? 'partnership' : undefined);
    } else if (['inbox','calendar','workspace'].includes(key)) await window.ARTYWorkspace.mount(content);
    else if (commerceSections.includes(key)) await websiteList(content,key);
    else if (key==='team') await team(content);
    else if (key==='settings') {
      const panel = panelFor(content,T('Appearance and language','Apparence et langue'),'settings');
      const tools = element('div',panel,{class:'detail-body actions'});
      settingsButtons(tools);
      button(tools,T('Sign out','Déconnexion'),signOut,{icon:'exit'});
    } else await dashboard(content,key);
  } catch(error) {
    if (request!==pageVersion) return;
    if (error.status===401) {
      window.currentUser = null;
      render();
    } else text(notice,error.message);
  }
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
  for (const row of rows) item(list,options.map ? options.map(row) : row,()=>action(row),glyph);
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
  if (['overview','day'].includes(key) && activity?.agenda?.length) {
    links(right,T('Upcoming meetings','Prochaines réunions'),'calendar',activity.agenda,
      row=>window.ARTYWorkspace.open(row.opportunityId),{map:row=>({...row,subtitle:row.name})});
  }
  if (key==='overview') {
    links(left,T('New leads','Nouveaux prospects'),'lead',data.leads,openLegacy,{map:row=>({...row,subtitle:row.name})});
  }
  if (['overview','day'].includes(key)) {
    links(right,T('Upcoming events','Événements à venir'),'calendar',data.events,openLegacy,{map:row=>({...row,subtitle:[row.name,row.reference].filter(Boolean).join(' · ')})});
  }
  if (['overview','reports','notifications'].includes(key)) {
    const quotes=[...data.quotes,...(activity?.quotes||[])];
    links(right,T('Outstanding quotes','Devis en cours'),'quotes',quotes,row=>row.opportunityId?window.ARTYSales.openOpportunity(row.opportunityId):openLegacy(row),
      {map:row=>({...row,subtitle:row.name,badge:statusLabel(row.quoteStatus)})});
  }
  if (readSales) {
    const opportunities = (sales?.records || []).filter(row=>!['won','lost'].includes(row.details?.stage));
    links(key==='reports'?left:right,T('Active opportunities','Opportunités actives'),'opportunity',opportunities.slice(0,8),
      row=>window.ARTYSales.openOpportunity(row.id),{map:row=>({...row,title:row.name,subtitle:row.owner?.name}),
      empty:sales ? undefined : T('Sales data is unavailable.','Les données de vente sont indisponibles.')});
  }
  if (workspace?.configured) {
    const replies = workspace.unread ? [{title:T('Unread customer replies','Réponses clients non lues'),badge:String(workspace.unread)}] : [];
    links(right,T('Inbox','Boîte de réception'),'inbox',replies,()=>navigate('inbox',true),{empty:T('No unread replies.','Aucune réponse non lue.')});
  }
}

async function websiteList(content,kind) {
  const pending=loading(content);
  const rows=await api('/api/crm/website/'+kind);
  pending.remove();
  const {en,fr,glyph}=navItems.get(kind);
  links(content,T(en,fr),glyph,rows,row=>openWebsite(kind,row.id,row.title || row.name),{
    map:row=>({...row,subtitle:row.title===row.name?'':row.name,badge:statusLabel(row.status)}),
  });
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
      if (associated.length) links(stack,T('Linked sales contacts','Contacts commerciaux associés'),'contact',associated,
        row=>window.ARTYSales.open('contact',row.id));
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
    if (kind==='events') eventEditor(stack,record);
    if (record.tasks?.length) {
      const body=element('div',panelFor(stack,T('Follow-ups','Suivis'),'tasks'),{class:'detail-body'});
      for (const row of record.tasks) describe(body,[[date(row.dueAt),row.note || row.type]]);
    }
  }
}

function eventEditor(parent,record) {
  const card=panelFor(parent,T('Event quote','Devis événementiel'),'quotes');
  const form=element('form',card,{class:'detail-body'});
  if (record.quoteRevision) describe(form,[[T('Revision','Révision'),record.quoteRevision],[T('Quote status','Statut du devis'),statusLabel(record.quoteStage)],
    [T('Quoted total','Total du devis'),money(record.quoteAmount)],[T('Payment','Paiement'),statusLabel(record.quotePaymentStatus)]]);
  const fields=element('div',form,{class:'fields'});
  const province=field(fields,T('Province','Province'),{value:record.quoteAddress?.province || 'QC',attrs:{required:'',maxlength:'40'}});
  const company=field(fields,T('Company','Entreprise'),{value:record.quoteDetails?.company});
  const summary=field(fields,T('Customer-facing summary','Résumé pour le client'),{value:record.quoteDescription,wide:true,tag:'textarea',attrs:{rows:'2'}});
  const shipping=field(fields,T('Travel or delivery, CAD','Déplacement ou livraison, CAD'),{value:record.quoteShipping||0,attrs:{type:'number',min:'0',step:'.01'}});
  const discount=field(fields,T('Discount, CAD','Rabais, CAD'),{value:record.quoteDiscount||0,attrs:{type:'number',min:'0',step:'.01'}});
  const quoteDetails={};
  for (const [key,en,fr] of [
    ['duration','Duration','Durée'],['included','Included materials and services','Matériel et services inclus'],
    ['paymentTerms','Payment terms (French)','Modalités de paiement (français)'],['paymentTermsEn','Payment terms (English)','Modalités de paiement (anglais)'],
    ['cancellations','Cancellation terms (French)','Annulation (français)'],['cancellationsEn','Cancellation terms (English)','Annulation (anglais)'],
  ]) quoteDetails[key]=field(fields,T(en,fr),{value:record.quoteDetails?.[key]});
  const notes=field(fields,T('Internal notes','Notes internes'),{value:record.adminNote,tag:'textarea',wide:true,attrs:{rows:'2'}});
  const lines=element('div',form,{class:'stack'});
  const fieldsForLines=[];
  function line(row={}) {
    const grid=element('div',lines,{class:'fields'});
    const primary=field(grid,T('Item or service','Article ou service'),{value:row.name||'',attrs:{required:'',maxlength:'250'}});
    const alternate=field(grid,T('English item description','Description de l’article en anglais'),{value:row.en||'',attrs:{maxlength:'250'}});
    const quantity=field(grid,T('Quantity','Quantité'),{value:row.qty||1,attrs:{type:'number',min:'1',max:'1000',required:''}});
    const price=field(grid,T('Unit price, CAD','Prix unitaire, CAD'),{value:row.unitPrice,attrs:{type:'number',min:'0',max:'10000',step:'.01',required:''}});
    const entry={primary,alternate,quantity,price};
    fieldsForLines.push(entry);
    if(fieldsForLines.length>1) button(grid,T('Remove item','Retirer l’article'),()=>{fieldsForLines.splice(fieldsForLines.indexOf(entry),1);grid.remove();},{icon:'close'});
  }
  const existing=record.quoteLines?.length?record.quoteLines:[{name:record.eventType,unitPrice:record.quoteSubtotal||''}];
  for (const row of existing) line(row);
  button(form,T('Add line item','Ajouter une ligne'),()=>{if(fieldsForLines.length<30)line();},{icon:'add'});
  const result=element('div',form,{class:'status',role:'status'});
  const actions=element('div',form,{class:'actions'});
  const path='/api/admin/event-requests/'+encodeURIComponent(record.id);
  const payload=()=>({quoteDescription:summary.value,adminNote:notes.value,
    quoteShipping:Number(shipping.value),quoteDiscount:Number(discount.value),quoteAddress:{...record.quoteAddress,province:province.value},
    quoteDetails:{...record.quoteDetails,company:company.value,...Object.fromEntries(Object.entries(quoteDetails).map(([key,input])=>[key,input.value]))},
    quoteLines:fieldsForLines.map(({primary,alternate,quantity,price})=>({description:primary.value,descriptionEn:alternate.value,quantity:Number(quantity.value),unitPrice:Number(price.value)})),
  });
  let previewed;
  form.oninput=()=>{ previewed=null; };
  form.onsubmit=event=>event.preventDefault();
  button(actions,T('Preview quote','Aperçu du devis'),async()=>{
    if (!form.reportValidity()) return;
    try {
      const data=await api(path+'/quote-preview','POST',payload());
      previewed=JSON.stringify(payload());
      result.replaceChildren();
      describe(result,[[T('Subtotal','Sous-total'),money(data.quoteSubtotal)],[T('Discount','Rabais'),money(data.quoteDiscount)],
        [T('Taxes','Taxes'),money(data.quoteTaxTotal)],[T('Total','Total'),money(data.quoteAmount)]]);
      if (data.proposal) {
        const doc=element('details',result);
        element('summary',doc,{text:T('Customer proposal','Proposition client')});
        const frame=element('div',doc,{class:'detail-body quote-preview'});
        frame.innerHTML=data.proposal[language];
      }
    } catch(error) { text(result,error.message); }
  },{class:'button',icon:'quotes'});
  button(actions,T('Issue quote','Émettre le devis'),async()=>{
    if (!previewed || previewed!==JSON.stringify(payload())) return text(result,T('Preview the current quote before issuing.','Vérifiez l’aperçu du devis avant de l’émettre.'));
    if (!confirm(T('Issue this revision?','Émettre cette version?'))) return;
    try {
      const data=await api(path+'/payment-link','POST',payload());
      result.replaceChildren();
      const url=new URL(data.paymentLink,location.origin);
      element('a',result,{href:url.href,rel:'noopener noreferrer',target:'_blank',text:T('Open issued quote','Ouvrir le devis émis')});
    } catch(error) { text(result,error.message); }
  },{class:'button primary'});
  if (record.quoteRevision) button(actions,T('Resend existing quote','Renvoyer le devis existant'),async()=>{
    if (!confirm(T('Resend the existing customer link?','Renvoyer le lien actuel au client?'))) return;
    try {
      const data=await api(path+'/resend-quote','POST',{});
      text(result,T('Email status','Statut du courriel')+' · '+data.emailStatus);
    } catch(error) { text(result,error.message); }
  });
}

async function quoteIndex(content) {
  const data=await api('/api/crm/overview');
  links(content,T('Outstanding event quotes','Devis événementiels en cours'),'quotes',data.quotes,openLegacy,{map:row=>({...row,subtitle:row.name})});
  element('p',content,{class:'status',text:T('Product and partnership quotes are managed from their opportunities.','Les devis de produits et de partenariats se trouvent dans leurs opportunités.')});
  button(content,T('Open sales pipelines','Ouvrir les filières de vente'),()=>navigate('pipelines',true),{icon:'pipelines'});
}

const grantsPath='/api/admin/access-grants';
const permissionLabels={
  crm_dashboard:['CRM overview','Vue CRM'], leads:['Sales records','Dossiers commerciaux'], crm_manager:['Team sales scope','Équipe commerciale'],
  customers:['Customers','Clients'], crm_purchase_history:['Assigned customer purchase history','Historique d’achat des clients assignés'],
  crm_exports:['CRM exports','Exports CRM'], account_management:['Account management','Gestion des comptes'],
  events:['Events','Événements'], orders:['Orders','Commandes'], support:['Customer service','Service à la clientèle'],
};
async function team(content) {
  const rows=await api(grantsPath);
  links(content,T('Staff access','Accès du personnel'),'lead',rows,row=>editGrant(row),{
    map:row=>({...row,title:row.name||row.email,subtitle:row.email,badge:row.active?T('Active','Actif'):T('Inactive','Inactif')}),
  });
  const actions=element('div',content,{class:'detail-body actions'});
  button(actions,T('Invite staff','Inviter un membre'),()=>editGrant(),{class:'button primary',icon:'add'});
}
function editGrant(record) {
  const body=openDialog(record?T('Staff access','Accès du personnel'):T('Invite staff','Inviter un membre'));
  const form=element('form',body,{class:'stack'});
  const email=field(form,T('Work email','Courriel professionnel'),{value:record?.email,attrs:{type:'email',required:'',...(record&&{readonly:''})}});
  const name=field(form,T('Name','Nom'),{value:record?.name,attrs:{maxlength:'80'}});
  const teamId=field(form,T('Team identifier','Identifiant de l’équipe'),{value:record?.crmTeamId,attrs:{pattern:'[a-zA-Z0-9_\\-]{0,48}'}});
  const enabled=record && field(form,T('Active','Actif'),{attrs:{type:'checkbox'}});
  if(enabled) enabled.checked=record.active;
  const checkboxes=element('div',form,{class:'features'});
  const selected=new Set(record?.permissions||[]);
  for(const [key,word] of Object.entries(permissionLabels)){
    const label=element('label',checkboxes);
    const control=element('input',label,{type:'checkbox'});
    control.checked=selected.has(key);
    control.onchange=()=>control.checked?selected.add(key):selected.delete(key);
    element('span',label,{text:T(...word)});
  }
  const result=element('p',form,{class:'notice',role:'alert'});
  const actions=element('div',form,{class:'actions'});
  const save=element('button',actions,{class:'button primary',type:'submit',text:T('Save','Enregistrer')});
  form.onsubmit=async event=>{
    event.preventDefault();
    save.disabled=true;
    try{
      await api(grantsPath+(record?'/'+encodeURIComponent(record.id):''),record?'PUT':'POST',{
        email:email.value,name:name.value,crmTeamId:teamId.value,permissions:[...selected],...(enabled&&{active:enabled.checked}),
      });
      dialog.close();
      navigate('team',true);
    }catch(error){text(result,error.message);save.disabled=false;}
  };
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
function createDialog() {
  const body=openDialog(T('Create a record','Créer un dossier'));
  for (const [key,kind] of Object.entries(salesKinds)) {
    if(key==='sales') continue;
    const item=navItems.get(key);
    button(body,T(item.en,item.fr),async()=>{
      dialog.close();
      await navigate(key,true);
      window.ARTYSales.create(kind);
    },{icon:item.glyph});
  }
}

function searchDialog() {
  const body=openDialog(T('Search workspace','Rechercher dans le CRM'));
  const form=element('form',body,{class:'actions'});
  const input=field(form,T('Search names, records or sections','Rechercher par nom, dossier ou section'),{attrs:{type:'search',maxlength:'120',autofocus:''}});
  element('button',form,{class:'button primary',type:'submit',text:T('Search','Rechercher')});
  const matches=element('div',body,{class:'rows','aria-live':'polite'});
  let version=0;
  form.onsubmit=async event=>{
    event.preventDefault();
    const request=++version;
    const query=input.value.trim();
    matches.replaceChildren();
    const lower=query.toLowerCase();
    for(const [key,meta] of navItems){
      const label=T(meta.en,meta.fr);
      if(canOpen(key)&&label.toLowerCase().includes(lower))
        item(matches,{title:label},()=>{dialog.close();navigate(key,true);},meta.glyph);
    }
    if(query.length<2) return;
    const encoded=encodeURIComponent(query);
    const searches=commerceSections.filter(canOpen).map(kind=>api('/api/crm/website/'+kind+'?q='+encoded)
      .then(rows=>rows.slice(0,5).map(row=>({kind,row}))));
    if(allowed('leads')) for(const kind of ['company','contact','lead','opportunity']) {
      searches.push(api(salesPath+'/records?kind='+kind+'&q='+encoded)
        .then(data=>(data.records||[]).slice(0,5).map(row=>({kind,row,sales:true}))));
    }
    const result=await Promise.allSettled(searches);
    if(request!==version||!dialog.open) return;
    for(const group of result) {
      if(group.status!=='fulfilled') continue;
      for(const {kind,row,sales} of group.value) item(matches,{...row,title:row.title||row.name},()=>{
        dialog.close();
        if(sales) window.ARTYSales.open(kind,row.id);
        else openWebsite(kind,row.id,row.title||row.name);
      },sales?kind:navItems.get(kind).glyph);
    }
    if(!matches.children.length) element('p',matches,{class:'empty',text:T('No matches.','Aucun résultat.')});
  };
  input.focus();
}

window.ARTYCRM={
  section:key=>navigate(key),
  openLeadByKey:(kind,id)=>openLegacy({kind,id:decodeURIComponent(id)}),
  openCustomer:id=>openWebsite('customers',decodeURIComponent(id)),
  closeLeadEditor:()=>{},
};
window.addEventListener('keydown',event=>{
  if(currentUser&&(event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'){
    event.preventDefault();
    searchDialog();
  }
  if(event.key==='Escape'&&mobileOpen) toggleSidebar();
});
document.addEventListener('DOMContentLoaded',async()=>{
  try { window.currentUser=await api('/api/crm/session'); }
  catch { window.currentUser=null; }
  render();
});
