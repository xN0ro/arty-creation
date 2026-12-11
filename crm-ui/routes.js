'use strict';

const workspaces = {
  home: ['overview','Home','Accueil',[
    ['overview','overview','Overview','Vue d’ensemble'],
    ['today','day','Today','Aujourd’hui'],
    ['tasks','tasks','Tasks','Tâches','leads'],
  ]],
  sales: ['pipelines','Leads','Prospects',[
    ['pipeline','pipelines','Pipeline','Filière','leads'],
    ['leads','leads','Leads','Prospects','leads'],
    ['opportunities','opportunities','Opportunities','Opportunités','leads'],
    ['closed','closedDeals','Closed deals','Affaires conclues','leads'],
  ]],
  contacts: ['contact','Customers','Clients',[
    ['people','contacts','Customer profiles','Profils clients','leads'],
    ['companies','companies','Companies','Entreprises','leads'],
    ['customers','customers','Website customers','Clients Web','customers'],
  ]],
  quotes: ['quotes','Quotes','Devis',[
    ['directory','quotes','All quotes','Tous les devis',['events','leads']],
    ['agreements','agreements','Agreements','Ententes','leads'],
  ]],
  inbox: ['inbox','Inbox','Boîte de réception',[
    ['conversations','inbox','Conversations','Conversations','leads'],
    ['email','inboxEmail','Email','Courriel','leads'],
    ['sms','sms','SMS','SMS','leads'],
    ['calls','calls','Calls','Appels','leads'],
    ['unread','unread','Unread','Non lus','leads'],
    ['drafts','drafts','Drafts','Brouillons','leads'],
    ['sent','sent','Sent','Envoyés','leads'],
    ['scheduled','scheduled','Scheduled','Planifiés','leads'],
    ['archived','inboxArchived','Archived','Archivées','leads'],
    ['templates','templates','Templates','Modèles','leads'],
  ]],
  calendar: ['calendar','Calendar','Calendrier',[
    ['month','calendarMonth','Month','Mois',['events','leads']],
    ['week','calendarWeek','Week','Semaine',['events','leads']],
    ['day','calendarDay','Day','Jour',['events','leads']],
    ['agenda','calendarAgenda','Agenda','Agenda',['events','leads']],
  ]],
  operations: ['orders','Operations','Opérations',[
    ['orders','orders','Orders','Commandes','orders'],
    ['public-bookings','publicBookings','Public ticket sales','Ventes de billets publics','orders'],
    ['refunds','refunds','Refund history','Historique des remboursements','owner'],
    ['events','events','Private & corporate events','Événements privés et corporatifs',['events','leads']],
  ]],
  service: ['support','Customer service','Service à la clientèle',[
    ['tickets','support','Tickets','Demandes',['support','support_technical','support_billing']],
  ]],
  reports: ['opportunity','Reports','Rapports',[
    ['finance','finance','Sales analytics','Statistiques de vente','owner'],
    ['overview','reports','Pipeline & targets','Filière et objectifs','crm_dashboard'],
  ]],
  settings: ['settings','Settings','Paramètres',[
    ['preferences','settings','Preferences','Préférences'],
    ['team','team','Team & access','Équipe et accès','owner'],
    ['email-routing','emailRouting','Email routing','Routage des courriels','owner'],
    ['google','workspace','Google Workspace','Google Workspace','leads'],
    ['integrations','integrations','Integrations','Intégrations','leads'],
    ['automation','automation','Automation','Automatisation','leads'],
    ['templates','settingsTemplates','Email templates','Modèles de courriel','leads'],
    ['signature','emailSignature','Email signature','Signature de courriel','leads'],
    ['pipelines','pipelineSettings','Pipelines','Filières','owner'],
    ['system','system','System','Système','owner'],
  ]],
};

const routes = new Map(Object.entries(workspaces).flatMap(([group,meta]) =>
  meta[3].map(([tab,key,en,fr,permission])=>[key,{ group,tab,key,en,fr,permission,glyph:meta[0] }])
));
const routeAliases = { sales:'pipelines', calendar:'calendarMonth',partnerships:'pipelines' };
const hasPermission = permission => permission==='owner' ? currentUser?.role==='admin' :
  !permission || [].concat(permission).some(allowed);
const canOpen = key => routes.has(routeAliases[key]||key) && hasPermission(routes.get(routeAliases[key]||key).permission);
const baseTabs = group => workspaces[group][3].filter(tab=>hasPermission(tab[4]));
const quoteIdRule = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function routeFromLocation() {
  const [path,query=''] = location.hash.slice(1).split('?');
  const [,group,tab] = path.split('/');
  const match = Object.hasOwn(workspaces,group) && (baseTabs(group).find(item=>item[0]===tab)||baseTabs(group)[0]);
  if (!match) return { key:'overview',params:new URLSearchParams() };
  return {key:match[1],params:new URLSearchParams(query)};
}

function routeURL(key,params) {
  const route=routes.get(key);
  const query=new URLSearchParams(params).toString();
  return '#/'+route.group+'/'+route.tab+(query?'?'+query:'');
}

function detailFromRoute(params) {
  const kind=params.get('kind'),id=params.get('record');
  if (!id || id.length>240) return null;
  if (['company','contact','opportunity','lead','pipeline','quote','agreement','mail','contactMail'].includes(kind)) {
    if (!quoteIdRule.test(id) || !allowed('leads')) return null;
    return {kind,id,tab:params.get('detail')||'',thread:params.get('thread')||''};
  }
  if (['orders','events','support','customers','leads'].includes(kind) && canOpen(kind)) return {kind,id,tab:params.get('detail')||''};
  return null;
}
