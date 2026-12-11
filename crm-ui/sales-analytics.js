/* Company-wide, read-only sales analytics. Bilingual and responsive. */
(()=>{
'use strict';
const cash=v=>money(Number(v||0)/100),fmt=v=>new Intl.NumberFormat(T('en-CA','fr-CA')).format(Number(v)||0);
const sourceNames=()=>({all:T('All sources','Toutes les sources'),products:T('Online products','Produits en ligne'),publicEvents:T('Public events','Événements publics'),mixed:T('Mixed orders','Commandes mixtes'),quotedOrders:T('CRM quotes','Devis CRM'),privateEvents:T('Private / corporate events','Événements privés / corporatifs')});
const methods=()=>({all:T('All payment methods','Tous les modes de paiement'),stripe:'Stripe',interac:'Interac',complimentary:T('Complimentary','Gratuit'),other:T('Other / unspecified','Autre / non précisé')});
const states=()=>({all:T('All payment statuses','Tous les statuts'),paid:T('Paid','Payé'),partial:T('Partially refunded','Remboursé en partie'),refunded:T('Refunded','Remboursé'),pendingRefund:T('Refund pending','Remboursement en attente'),needsAttention:T('Needs attention','À vérifier')});
const personName=(id,name)=>id==='unassigned'?T('Unassigned / direct sales','Non attribué / ventes directes'):id==='unavailable'?T('Assignment unavailable','Attribution indisponible'):name==='Former / unknown assignee'?T('Former / unknown assignee','Ancien responsable / inconnu'):name;
function choices(parent,label,values,value){const input=field(parent,label,{tag:'select'});options(input,values,value);return input;}
function options(input,values,value){input.replaceChildren();for(const [key,label] of Object.entries(values))element('option',input,{value:key,text:label});input.value=Object.hasOwn(values,value)?value:Object.keys(values)[0];}
function table(parent,headings){const wrapper=element('div',parent,{class:'data-table-wrap analytics-table-wrap'}),t=element('table',wrapper,{class:'data-table analytics-table'}),head=element('tr',element('thead',t));for(const label of headings)element('th',head,{scope:'col',text:label});return element('tbody',t);}
function row(body,values){const tr=element('tr',body);for(const v of values)element('td',tr,{text:v??'—'});return tr;}
const card=(parent,title,desc)=>{const host=element('section',parent,{class:'analytics-card'});element('h3',host,{text:title});if(desc)element('p',host,{class:'dim analytics-desc',text:desc});return host;};
function dateLabel(value){if(!value)return T('Date unknown','Date inconnue');return new Intl.DateTimeFormat(T('en-CA','fr-CA'),{year:'numeric',month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(value+'T12:00:00Z'));}
function chart(parent,report){
 const section=card(parent,T('Sales over time','Évolution des ventes'),T('Net receipts by sale date, after recorded refunds.','Encaissements nets par date de vente, après remboursements enregistrés.'));
 if(!report.timeline.length){element('p',section,{class:'empty',text:T('No sales in this range.','Aucune vente pour cette période.')});return;}
 const items=report.timeline,scale=Math.max(1,...items.map(r=>r.netCents)),scroll=element('div',section,{class:'analytics-chart-scroll',tabindex:'0','aria-label':T('Scrollable sales chart','Graphique des ventes défilable')});
 const plot=element('div',scroll,{class:'analytics-chart'});plot.style.minWidth=Math.max(300,items.length*34)+'px';
 const step=items.length>18?Math.ceil(items.length/12):1;
 for(const [i,item] of items.entries()){
   const col=element('div',plot,{class:'analytics-chart-col',title:item.period+' · '+cash(item.netCents)+' · '+fmt(item.count)+' '+T('sales','ventes')});
   const bar=element('div',col,{class:'analytics-bar-area'}),fill=element('div',bar,{class:'analytics-bar'});fill.style.height=Math.max(item.netCents>0?2:0,100*item.netCents/scale)+'%';
   element('span',col,{class:'analytics-tick',text:i%step===0||i===items.length-1?(report.granularity==='day'?item.period.slice(5):item.period):' '});
 }
 const data=element('details',section,{class:'analytics-chart-data'});element('summary',data,{text:T('View chart data','Voir les données du graphique')});const body=table(data,[T('Period','Période'),T('Sales','Ventes'),T('Gross','Brut'),T('Net','Net')]);for(const item of items)row(body,[item.period,fmt(item.count),cash(item.grossCents),cash(item.netCents)]);
}
async function mount(host,params){
 const ranges={all:T('All time','Depuis le début'),today:T('Today','Aujourd’hui'),'7d':T('Last 7 days','7 derniers jours'),'30d':T('Last 30 days','30 derniers jours'),'90d':T('Last 90 days','90 derniers jours'),month:T('This month','Ce mois-ci'),year:T('This year','Cette année'),custom:T('Custom dates','Dates personnalisées')};
 const root=element('div',host,{class:'analytics-workspace'});
 const header=element('div',root,{class:'analytics-intro'});element('div',header,{class:'analytics-eyebrow',text:T('BUSINESS PERFORMANCE · CAD','PERFORMANCE COMMERCIALE · CAD')});element('h2',header,{text:T('Sales at a glance','Vos ventes en un coup d’œil')});element('p',header,{class:'dim',text:T('Every recorded paid sale, from online kits to public tickets and corporate bookings. Filter the entire report, then open any source transaction.','Toutes les ventes payées enregistrées, des kits aux billets publics et réservations corporatives. Filtrez le rapport, puis ouvrez chaque transaction source.')});
 const form=element('form',root,{class:'analytics-card analytics-filters'});
 const quick=element('div',form,{class:'analytics-presets',role:'group','aria-label':T('Date presets','Périodes rapides')});
 const controls=element('div',form,{class:'analytics-filter-grid'});
 const range=choices(controls,T('Date range','Période'),ranges,params.get('range')||'all');
 const from=field(controls,T('From','Du'),{value:params.get('from')||'',attrs:{type:'date'}}),to=field(controls,T('To','Au'),{value:params.get('to')||'',attrs:{type:'date'}});
 const source=choices(controls,T('Sales source','Source de vente'),sourceNames(),params.get('source')||'all');
 const person=choices(controls,T('Salesperson','Vendeur'),{all:T('All salespeople','Tous les vendeurs')},'all');
 const method=choices(controls,T('Payment method','Mode de paiement'),methods(),params.get('method')||'all');
 const status=choices(controls,T('Payment status','Statut du paiement'),states(),params.get('status')||'all');
 const mode=choices(controls,T('Records','Dossiers'),{live:T('Real sales only','Ventes réelles seulement'),test:T('Test sales only','Ventes tests seulement'),all:T('Real and test sales','Ventes réelles et tests')},params.get('mode')||'live');
 const query=field(controls,T('Search sale, customer or item','Rechercher vente, client ou article'),{value:params.get('q')||'',attrs:{type:'search',maxlength:'120'}});
 const sort=choices(controls,T('Sort transactions','Trier les transactions'),{newest:T('Newest first','Plus récentes'),oldest:T('Oldest first','Plus anciennes'),highest:T('Highest net value','Net le plus élevé'),lowest:T('Lowest net value','Net le plus bas')},params.get('sort')||'newest');
 const actions=element('div',form,{class:'analytics-filter-actions'});
 const submit=element('button',actions,{type:'submit',class:'button primary',text:T('Apply filters','Appliquer les filtres')});
 let desiredPerson=params.get('person')||'all',page=Math.max(1,Number(params.get('page'))||1),epoch=0;
 const message=element('p',root,{class:'notice',role:'status'}),results=element('div',root,{class:'analytics-results'});
 function syncDates(){const custom=range.value==='custom';for(const x of [from,to]){x.parentElement.hidden=!custom;x.disabled=!custom;x.required=custom;}for(const b of quick.children)b.setAttribute('aria-pressed',String(b.dataset.range===range.value));}
 for(const key of ['all','today','7d','30d','90d','month','year','custom']){const b=button(quick,ranges[key],()=>{range.value=key;syncDates();page=1;if(key!=='custom')void refresh();},{class:'analytics-preset'});b.dataset.range=key;}
 range.onchange=()=>{syncDates();page=1;if(range.value!=='custom')void refresh();};
 person.onchange=()=>{desiredPerson=person.value;page=1;void refresh();};
 for(const control of [source,method,status,mode,sort])control.onchange=()=>{page=1;void refresh();};
 button(actions,T('Reset filters','Réinitialiser'),()=>{range.value='all';source.value=method.value=status.value=person.value='all';desiredPerson='all';mode.value='live';sort.value='newest';query.value=from.value=to.value='';page=1;syncDates();void refresh();});
 function setFilter(control,value){control.value=value;if(control===person)desiredPerson=value;page=1;void refresh();}
 function render(report){
   const t=report.totals,selection=report.filters;
   element('div',results,{class:'analytics-period',text:selection.range==='all'?T('All recorded sales','Toutes les ventes enregistrées'):dateLabel(selection.from)+' – '+dateLabel(selection.to)});
   if(selection.mode!=='live')element('p',results,{class:'analytics-warning',text:T('Test transactions are included in this view.','Les transactions de test sont incluses dans cette vue.')});
   if(report.warnings.assignmentUnavailable)element('p',results,{class:'analytics-warning',text:T('CRM quote ownership is temporarily unavailable. Sales totals are still included, with unknown assignment marked separately.','L’attribution des devis CRM est temporairement indisponible. Les ventes sont incluses, avec attribution inconnue indiquée séparément.')});
   if(report.warnings.estimatedDates||report.warnings.unknownDates)element('p',results,{class:'analytics-warning',text:T('Some historic records lack exact payment dates. Estimated dates are marked; undated sales appear only in All time.','Certaines ventes historiques n’ont pas de date de paiement exacte. Les dates estimées sont signalées; les ventes sans date apparaissent uniquement dans Depuis le début.')});
   const grid=element('div',results,{class:'analytics-kpis'});
   for(const [key,label,value,detail] of [['net',T('Net receipts','Encaissements nets'),cash(t.netCents),T('After recorded refunds','Après remboursements enregistrés')],['gross',T('Gross collected','Montant encaissé brut'),cash(t.grossCents),T('Before refunds, incl. taxes','Avant remboursements, taxes incluses')],['sales',T('Paid transactions','Transactions payées'),fmt(t.count),T('Orders, quotes and Interac sales','Commandes, devis et ventes Interac')],['refunds',T('Completed refunds','Remboursements effectués'),cash(t.refundedCents),T('Pending: ','En attente : ')+cash(t.pendingCents)],['average',T('Average net sale','Vente nette moyenne'),cash(t.averageCents),T('Net divided by transactions','Net divisé par transactions')]]){const metric=element('article',grid,{class:'analytics-kpi '+(key==='net'?'primary-metric':'')});element('span',metric,{text:label});element('strong',metric,{text:value});element('small',metric,{text:detail});}
   const split=element('div',results,{class:'analytics-split'});chart(split,report);
   const breakdown=card(split,T('Sales by source','Ventes par source'),T('Select a source to filter all results.','Sélectionnez une source pour filtrer les résultats.'));
   for(const item of report.sources){const line=button(breakdown,'',()=>setFilter(source,item.id),{class:'analytics-source'});line.setAttribute('aria-label',sourceNames()[item.id]);const name=element('div',line,{class:'analytics-source-label'});element('span',name,{text:sourceNames()[item.id]||item.id});element('strong',name,{text:cash(item.netCents)});const track=element('div',line,{class:'analytics-source-track'}),fill=element('div',track);fill.style.width=Math.min(100,100*item.grossCents/Math.max(1,t.grossCents))+'%';element('small',line,{text:fmt(item.count)+' '+T('transactions','transactions')});}
   if(!report.sources.length)element('p',breakdown,{class:'empty',text:T('No sales to display.','Aucune vente à afficher.')});
   const team=card(results,T('Sales by salesperson','Ventes par vendeur'),T('Current CRM assignment. Direct orders and unassigned ticket sales are not credited to a salesperson.','Attribution CRM actuelle. Les commandes directes et ventes de billets non attribuées ne sont pas créditées à un vendeur.'));
   const people=table(team,[T('Salesperson','Vendeur'),T('Sales','Ventes'),T('Gross','Brut'),T('Refunds','Remboursements'),T('Net','Net'),T('Average net','Net moyen')]);
   for(const p of report.people){const tr=row(people,['',fmt(p.count),cash(p.grossCents),cash(p.refundedCents),cash(p.netCents),cash(p.count?p.netCents/p.count:0)]);button(tr.cells[0],personName(p.id,p.name),()=>setFilter(person,p.id),{class:'text-button'});}
   if(!report.people.length)element('p',team,{class:'empty',text:T('No matching sales.','Aucune vente correspondante.')});
   const detail=card(results,T('All sales','Toutes les ventes'),fmt(report.totalRecords)+' '+T('matching transactions','transactions correspondantes'));
   const body=table(detail,[T('Sale / customer','Vente / client'),T('Date','Date'),T('Source / payment','Source / paiement'),T('Salesperson','Vendeur'),T('Gross','Brut'),T('Refunded','Remboursé'),T('Net','Net'),T('Status','Statut')]);
   for(const r of report.records){
     const tr=row(body,['',dateLabel(r.date)+(r.dateEstimated?' *':''),'',personName(r.owner,r.ownerName),cash(r.grossCents),cash(r.refundedCents),cash(r.netCents),states()[r.status]||r.status]);
     const open=()=>r.kind==='booking'?navigate('publicBookings',true,null,{params:{q:r.id}}):openRecordRoute(r.kind==='event'?'events':'orders',r.id,{key:r.kind==='event'?'events':'orders'});
     button(tr.cells[0],r.reference,open,{class:'text-button'});if(r.customer)element('small',tr.cells[0],{class:'analytics-cell-sub',text:r.customer});if(r.label)element('small',tr.cells[0],{class:'analytics-cell-sub',text:r.label});if(r.test)element('small',tr.cells[0],{class:'pill',text:'Test'});
     element('span',tr.cells[2],{text:sourceNames()[r.source]});element('small',tr.cells[2],{class:'analytics-cell-sub',text:methods()[r.method]});
   }
   if(!report.records.length)element('p',detail,{class:'empty',text:T('No paid sales match your filters. Try All time or clear the filters.','Aucune vente payée ne correspond. Essayez Depuis le début ou réinitialisez les filtres.')});
   const paging=element('div',detail,{class:'actions paging'});if(page>1)button(paging,T('Previous','Précédent'),()=>{page--;void refresh();});element('span',paging,{text:fmt(report.totalRecords?((page-1)*40+1):0)+'–'+fmt(Math.min(page*40,report.totalRecords))+' / '+fmt(report.totalRecords)});if(report.more)button(paging,T('Next','Suivant'),()=>{page++;void refresh();});
   element('p',results,{class:'analytics-footnote',text:T('CAD. Sales are grouped by payment date (Toronto time); refunds are deducted from the original sale, including refunds processed later. Net receipts include taxes and shipping and are not profit. Unrecorded bank refunds and cancelled manual bookings are excluded. Test sales are excluded by default. Mixed orders are reported as one transaction, without counting the associated bookings twice.','CAD. Ventes groupées par date de paiement (heure de Toronto); les remboursements sont déduits de la vente originale, même traités plus tard. Les encaissements nets incluent taxes et livraison et ne représentent pas le bénéfice. Remboursements bancaires non enregistrés et réservations manuelles annulées exclus. Les tests sont exclus par défaut. Les commandes mixtes comptent une seule fois, sans double comptage des réservations.')});
 }
 async function refresh(){
   if(range.value==='custom'&&(!from.value||!to.value||from.value>to.value)){text(message,T('Choose a valid start and end date.','Choisissez des dates de début et de fin valides.'));return;}
   const request=++epoch,values={range:range.value,from:range.value==='custom'?from.value:'',to:range.value==='custom'?to.value:'',source:source.value,person:desiredPerson,method:method.value,status:status.value,mode:mode.value,q:query.value.trim(),sort:sort.value,page};
   text(message,'');results.replaceChildren();const pending=loading(results);submit.disabled=true;
   try{
     const report=await api('/api/crm/business/sales-analytics?'+new URLSearchParams(values));
     if(request!==epoch||!results.isConnected)return;
     pending.remove();options(person,{all:T('All salespeople','Tous les vendeurs'),...Object.fromEntries(report.availablePeople.map(p=>[p.id,personName(p.id,p.name)]))},desiredPerson);
     if(person.value!==desiredPerson&&desiredPerson!=='all'){desiredPerson='all';page=1;void refresh();return;}
     updateViewParams(values);render(report);
   }catch(error){if(request===epoch&&results.isConnected){text(message,error.message);button(results,T('Retry','Réessayer'),()=>void refresh());}}
   finally{pending.remove();if(request===epoch)submit.disabled=false;}
 }
 form.onsubmit=e=>{e.preventDefault();page=1;void refresh();};syncDates();await refresh();
}
window.ARTYSalesAnalytics={mount};
})();
