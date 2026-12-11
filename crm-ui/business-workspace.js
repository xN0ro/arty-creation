/* CRM business workspace: canonical data, bilingual UI, no duplicated payment processing. */
(()=>{
'use strict';
const permissions=[
 ['dashboard','Tableau de bord & statistiques','Dashboard & analytics','Voir les indicateurs généraux et les statistiques de vente.','View overall performance and sales analytics.'],
 ['crm_dashboard','Aperçu CRM','CRM overview','Voir le centre d’action, les suivis et les rapports CRM.','View the CRM action centre, follow-ups and reports.'],
 ['customers','Clients','Customers','Consulter et gérer les profils clients, notes et comptes.','View and manage customer profiles, notes and accounts.'],
 ['leads','Prospects & ventes','Leads & sales','Créer, attribuer et gérer les prospects et le pipeline de vente.','Create, assign and manage leads and the sales pipeline.'],
 ['crm_manager','Gestionnaire des ventes','Sales manager','Voir et gérer tous les prospects et clients de l’équipe CRM.','View and manage all CRM leads and customers across the sales team.'],
 ['crm_purchase_history','Achats des clients assignés','Assigned customer purchases','Voir les commandes des clients assignés dans le CRM.','View assigned customers’ orders in the CRM.'],
 ['crm_exports','Exports CRM','CRM exports','Exporter les prospects accessibles dans le CRM.','Export accessible leads from the CRM.'],
 ['account_management','Sécurité des comptes','Account security','Désactiver des comptes et envoyer des actions de sécurité.','Disable accounts and send security actions.'],
 ['products','Produits','Products','Créer, modifier et gérer les produits et le Studio.','Create, edit and manage products and Studio settings.'],
 ['inventory','Inventaire','Inventory','Consulter et ajuster les quantités en stock.','View and adjust inventory quantities.'],
 ['promotions','Promotions & rabais','Promotions & discounts','Créer des rabais automatiques et codes promo.','Create automatic discounts and promo codes.'],
 ['orders','Commandes','Orders','Gérer les commandes et les ventes de billets; remboursements réservés aux propriétaires.','Manage orders and ticket sales; refunds are owner-only.'],
 ['support','Service à la clientèle','Customer support','Renseignements, commandes, événements et aide générale.','General inquiries, orders, events and customer help.'],
 ['support_technical','Assistance technique','Technical support','Uniquement les demandes techniques.','Technical cases only.'],
 ['support_billing','Assistance facturation','Billing support','Uniquement les demandes de facturation.','Billing cases only.'],
 ['public_events','Événements publics & billets','Public events & tickets','Gérer les ateliers publics, invités et billets, sans accès aux demandes privées.','Manage public workshops, guests and tickets without private request access.'],
 ['events','Événements (ancien accès)','Events (legacy access)','Ancien accès combiné aux événements publics et privés. Vérifier avant migration.','Legacy combined public/private access. Review before migration.'],
 ['categories','Catégories','Categories','Créer et modifier les catégories de produits.','Create and edit product categories.'],
 ['marketing','Marketing','Marketing','Gérer GA4, Meta Pixel, liens de campagne et paramètres marketing.','Manage GA4, Meta Pixel, campaign links and marketing settings.'],
 ['settings','Paramètres du site','Site settings','Gérer la livraison, les taxes, les annonces et autres paramètres globaux.','Manage shipping, taxes, announcements and other site-wide settings.']
];
const presets={sales:['leads'],manager:['leads','crm_dashboard','crm_manager'],marketing:['marketing','promotions'],inventory:['inventory'],events:['public_events'],orders:['orders'],support:['support'],technical:['support_technical'],billing:['support_billing']};
const label=r=>T(r[2],r[1]),cash=c=>money(Number(c||0)/100),route='/api/crm/business/';
const notice=(host,value)=>element('p',host,{class:'notice',role:'status',text:value});
const modes=()=>[['all',T('All','Tous')],['live',T('Real','Réel')],['test',T('Test','Test')]];
function choice(parent,title,items,value){const el=field(parent,title,{tag:'select'});for(const [key,name] of items)element('option',el,{value:key,text:name});el.value=items.some(x=>x[0]===value)?value:items[0][0];return el;}
function table(host,headings){const t=element('table',element('div',host,{class:'data-table-wrap sheet'}),{class:'data-table'});const tr=element('tr',element('thead',t));for(const title of headings)element('th',tr,{scope:'col',text:title});return element('tbody',t);}
function row(body,values){const tr=element('tr',body);for(const value of values)element('td',tr,{text:value??'—'});return tr;}
function openTarget(kind,id){return openRecordRoute(kind,id,{key:kind});}
async function directory(host,params,{kind,filters,headings,draw}){
  const form=element('form',host,{class:'workspace-toolbar'}),query=field(form,T('Search','Rechercher'),{value:params.get('q')||'',attrs:{type:'search',maxlength:'120'}});
  const controls=filters.map(([key,title,items])=>[key,choice(form,title,items,params.get(key)||items[0][0])]);
  element('button',form,{type:'submit',class:'button primary',text:T('Search','Rechercher')});
  const results=element('div',host);let page=Math.max(1,Number(params.get('page'))||1),epoch=0;
  async function refresh(){
    const token=++epoch;results.replaceChildren();const pending=loading(results);
    try{
      const values={q:query.value.trim(),page,...Object.fromEntries(controls.map(([key,el])=>[key,el.value]))};
      const data=await api(route+kind+'?'+new URLSearchParams(values));
      if(token!==epoch||!results.isConnected)return;pending.remove();updateViewParams(values);
      const body=table(results,headings);for(const record of data.records)draw(body,record);
      if(!data.records.length)element('p',results,{class:'empty',text:T('No matching records.','Aucun dossier correspondant.')});
      const actions=element('div',results,{class:'actions paging'});
      if(page>1)button(actions,T('Previous','Précédent'),()=>{page--;void refresh();});
      element('span',actions,{text:page});if(data.more)button(actions,T('Next','Suivant'),()=>{page++;void refresh();});
    }catch(error){if(token===epoch&&results.isConnected)notice(results,error.message);}finally{pending.remove();}
  }
  form.onsubmit=e=>{e.preventDefault();page=1;void refresh();};for(const [,el] of controls)el.onchange=()=>{page=1;void refresh();};await refresh();
}
async function bookings(host,params){
  element('p',host,{class:'dim',text:T('Public event sales and booking history. Attendance, ticket emails and registration remain in Website Admin. Interac payments are not refundable through Stripe.','Ventes et historique des réservations publiques. Les présences, billets et inscriptions restent dans Admin. Les virements Interac ne sont pas remboursables par Stripe.')});
  await directory(host,params,{kind:'bookings',filters:[['method',T('Method','Mode'),[['all',T('All','Tous')],['online',T('Online','En ligne')],['interac','Interac']]],['mode',T('Environment','Environnement'),modes()]],headings:[T('Booking / event','Réservation / événement'),T('Customer','Client'),T('Admissions','Places'),T('Payment','Paiement'),T('Amount','Montant'),T('Date','Date'),T('Order','Commande')],draw(body,r){
    const tr=row(body,[r.id+' · '+r.eventTitle,[r.name,r.email].filter(Boolean).join(' · '),r.guests,r.method==='interac'?'Interac · '+statusLabel(r.paymentStatus):statusLabel(r.paymentStatus),cash(r.totalCents),date(r.date)]);
    if(r.isTest)element('small',tr.cells[0],{class:'pill',text:'Test'});
    if(r.reference)element('small',tr.cells[3],{class:'dim',text:T('Reference: ','Référence : ')+r.reference});
    const action=element('td',tr);if(r.orderId)button(action,T('Open order','Ouvrir la commande'),()=>openTarget('orders',r.orderId),{class:'text-button'});else text(action,'—');
  }});
}
async function refunds(host,params){
  element('p',host,{class:'dim',text:T('Recorded refunds for online orders and private-event quotes. Open the source record to review or issue an eligible refund.','Remboursements enregistrés pour les commandes et devis privés. Ouvrez le dossier source pour vérifier ou effectuer un remboursement admissible.')});
  await directory(host,params,{kind:'refunds',filters:[['mode',T('Environment','Environnement'),modes()],['status',T('Status','Statut'),['all','succeeded','pending','creating','requires_action','failed','canceled'].map(key=>[key,key==='all'?T('All','Tous'):statusLabel(key)||key])]],headings:[T('Record','Dossier'),T('Customer','Client'),T('Amount','Montant'),T('Status','Statut'),T('Date','Date'),T('Reason','Motif')],draw(body,r){
    const tr=row(body,['',r.name,cash(r.amountCents),statusLabel(r.status)||r.status,date(r.date),r.reason||'—']);
    button(tr.cells[0],r.reference,()=>openTarget(r.kind==='order'?'orders':'events',r.recordId),{class:'text-button'});if(r.isTest)element('small',tr.cells[0],{class:'pill',text:'Test'});
  }});
}
async function finance(host,params){
  const form=element('form',host,{class:'workspace-toolbar'}),now=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit'}).formatToParts(new Date());
  const month=field(form,T('Month','Mois'),{value:params.get('month')||now.find(x=>x.type==='year').value+'-'+now.find(x=>x.type==='month').value,attrs:{type:'month',required:''}});
  const mode=choice(form,T('Environment','Environnement'),modes().filter(([key])=>key!=='all'),params.get('mode')||'live');
  element('button',form,{type:'submit',class:'button primary',text:T('Refresh','Actualiser')});const results=element('div',host);let epoch=0;
  async function refresh(){const version=++epoch;results.replaceChildren();const pending=loading(results);try{
    const report=await api(route+'finance?'+new URLSearchParams({month:month.value,mode:mode.value}));
    if(version!==epoch||!results.isConnected)return;pending.remove();updateViewParams({month:month.value,mode:mode.value});
    const metrics=element('div',results,{class:'daily-stats sheet business-metrics'});
    for(const [title,value] of [[T('Captured','Encaissé'),report.capturedCents],[T('Refunded','Remboursé'),report.refundedCents],[T('Net receipts','Encaissements nets'),report.netCents],[T('Pending refunds','Remboursements en attente'),report.pendingCents]]){const node=element('div',metrics,{text:title});element('strong',node,{text:cash(value)});}
    const tbody=table(results,[T('Source','Source'),T('Transactions','Transactions'),T('Amount captured','Montant encaissé')]);
    for(const [key,title] of [['orders',T('Website / product orders','Commandes Web / produits')],['privateEvents',T('Private & corporate events','Événements privés et corporatifs')],['interac',T('Public event Interac tickets','Billets publics Interac')]])row(tbody,[title,report.groups[key].count,cash(report.groups[key].capturedCents)]);
    element('p',results,{class:'dim',text:T('Recorded captures and refunds in Toronto time, not profit or accounting revenue. Pending refunds are not deducted until completed. Manual bank refunds and unrecorded transactions are excluded.','Encaissements et remboursements enregistrés, heure de Toronto, et non bénéfice ou revenu comptable. Les remboursements en attente ne sont pas déduits. Les remboursements bancaires manuels et transactions non enregistrées sont exclus.')});
    const actions=element('div',results,{class:'actions'});button(actions,T('View refund history','Voir les remboursements'),()=>navigate('refunds',true,null,{params:{mode:mode.value}}));button(actions,T('View public ticket sales','Voir les ventes de billets'),()=>navigate('publicBookings',true,null,{params:{mode:mode.value}}));
  }catch(error){if(version===epoch&&results.isConnected)notice(results,error.message);}finally{pending.remove();}}
  form.onsubmit=e=>{e.preventDefault();void refresh();};await refresh();
}
async function team(host){
  if(currentUser.role!=='admin')throw Error(T('Owner access required','Accès propriétaire requis'));
  const status=notice(host,''),head=element('div',host,{class:'actions'}),body=element('div',host,{class:'stack'});let grants=[],busy=false;
  async function reload(){const data=await api(route+'team');if(!host.isConnected)return;grants=data;paint();}
  function edit(grant){
    if(busy)return;const dialog=openDialog(grant?T('Edit team member','Modifier le collaborateur'):T('Invite team member','Inviter un collaborateur'));
    const form=element('form',dialog,{class:'stack'}),fields=element('div',form,{class:'workspace-toolbar'});
    const name=field(fields,T('Name','Nom'),{value:grant?.name||'',attrs:{maxlength:'80'}});
    const email=field(fields,T('Email','Courriel'),{value:grant?.email||'',attrs:{type:'email',required:'',...(grant?{disabled:''}:{})}});
    const teamId=field(fields,T('CRM team (optional)','Équipe CRM (facultatif)'),{value:grant?.crmTeamId||'',attrs:{maxlength:'48',pattern:'[a-z0-9][a-z0-9_-]{0,47}'}});
    const active=grant?field(fields,T('Active access','Accès actif'),{attrs:{type:'checkbox'}}):null;if(active)active.checked=grant.active!==false;
    const actions=element('div',form,{class:'actions'}),checks=new Map();
    for(const [key,title] of [['sales',T('Sales','Ventes')],['manager',T('Sales manager','Gestionnaire ventes')],['marketing','Marketing'],['inventory',T('Inventory','Inventaire')],['events',T('Public events','Événements publics')],['orders',T('Order manager','Gestion des commandes')],['support',T('Support','Service')],['technical',T('IT support','Assistance technique')],['billing',T('Billing','Facturation')]])button(actions,title,()=>{for(const [permission,input] of checks)input.checked=presets[key].includes(permission);});
    const groups=element('div',form,{class:'business-permissions'});
    for(const r of permissions){const wrap=element('label',groups,{class:'business-permission'}),input=element('input',wrap,{type:'checkbox'});input.checked=Boolean(grant?.permissions?.includes(r[0]));checks.set(r[0],input);const copy=element('span',wrap);element('strong',copy,{text:label(r)});element('small',copy,{text:T(r[4],r[3])});}
    const msg=notice(form,''),save=element('button',form,{type:'submit',class:'button primary',text:grant?T('Save access','Enregistrer les accès'):T('Send invitation','Envoyer l’invitation')});
    form.onsubmit=async e=>{e.preventDefault();if(busy)return;const selected=[...checks].filter(([,input])=>input.checked).map(([key])=>key);if(!selected.length){text(msg,T('Select at least one permission.','Choisissez au moins une permission.'));return;}
      if(!confirm(grant?T('Apply these access changes?','Appliquer ces changements d’accès ?'):T('Create this staff invitation?','Créer cette invitation ?')))return;
      busy=true;save.disabled=true;
      try{const result=await api(route+'team'+(grant?'/'+encodeURIComponent(grant.id):''),grant?'PUT':'POST',{name:name.value,email:email.value,crmTeamId:teamId.value.trim().toLowerCase(),permissions:selected,...(grant?{active:active.checked,expectedUpdatedAt:grant.updatedAt||''}:{})});window.ARTYCRM.closeDialog();await reload();text(status,result.emailStatus&&result.emailStatus!=='sent'?T('Access saved. Invitation email was not sent; use Resend when configured.','Accès enregistré. Invitation non envoyée; utilisez Renvoyer lorsque configuré.'):T('Access saved.','Accès enregistré.'));}catch(error){text(msg,error.message);}finally{busy=false;save.disabled=false;}
    };
  }
  function paint(){body.replaceChildren();for(const grant of grants){const card=element('div',body,{class:'sheet detail-body'});element('strong',card,{text:grant.name||grant.email});element('p',card,{class:'dim',text:grant.email+' · '+(grant.active===false?T('Disabled','Désactivé'):grant.emailVerifiedAt?T('Active','Actif'):T('Invitation pending','Invitation en attente'))});element('p',card,{text:(grant.permissions||[]).map(key=>{const r=permissions.find(p=>p[0]===key);return r?label(r):key;}).join(' · ')});
      const actions=element('div',card,{class:'actions'});button(actions,T('Edit','Modifier'),()=>edit(grant));
      if(grant.active!==false&&!grant.emailVerifiedAt)button(actions,T('Resend invitation','Renvoyer l’invitation'),async()=>{if(busy||!confirm(T('Resend this invitation?','Renvoyer cette invitation ?')))return;busy=true;try{const result=await api(route+'team/'+encodeURIComponent(grant.id)+'/resend','POST',{});await reload();text(status,result.emailStatus==='sent'?T('Invitation sent.','Invitation envoyée.'):T('Invitation not sent. Check email configuration.','Invitation non envoyée. Vérifiez la configuration.'));}catch(error){text(status,error.message);}finally{busy=false;}});
      button(actions,T('Remove access','Retirer l’accès'),async()=>{if(busy||!confirm(T('Remove this member’s access and revoke their sessions?','Retirer cet accès et révoquer les sessions ?')))return;busy=true;try{await api(route+'team/'+encodeURIComponent(grant.id),'DELETE');await reload();text(status,T('Access removed.','Accès retiré.'));}catch(error){text(status,error.message);}finally{busy=false;}});
    }if(!grants.length)element('p',body,{class:'empty',text:T('No team members yet.','Aucun collaborateur pour le moment.')});}
  button(head,T('Invite collaborator','Inviter un collaborateur'),()=>edit(null),{class:'button primary'});
  button(head,T('Refresh','Actualiser'),()=>reload().catch(e=>text(status,e.message)));
  await reload();
}
window.ARTYBusiness={team,bookings,refunds,finance};
})();
