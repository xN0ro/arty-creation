/* Phase 4: public-event list, editor and attendance views. Existing ticket APIs are canonical. */
(()=>{
'use strict';
function dateKey(now=new Date()){
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
  const get=t=>parts.find(p=>p.type===t)?.value;
  return [get('year'),get('month'),get('day')].join('-');
}
function matchesEvent(event,filter,query='',today=dateKey()){
  const status=event.status||'published',past=Boolean(event.date&&event.date<today);
  const term=String(query).trim().toLowerCase();
  if(term&&!([event.title,event.titleEn,event.translations?.en?.title,event.location,event.date].join(' ').toLowerCase().includes(term)))return false;
  if(filter==='all')return true;
  if(filter==='draft')return status==='draft'||status==='cancelled';
  if(filter==='past')return status==='published'&&past;
  return status==='published'&&!past;
}
if(typeof module==='object'&&module.exports){module.exports={matchesEvent,dateKey};return;}
const T=(fr,en)=>I18n.language()==='en'?en:fr;
const by=id=>document.getElementById(id);
const add=(tag,parent,text,cls)=>{const node=document.createElement(tag);if(text!=null)node.textContent=text;if(cls)node.className=cls;parent?.append(node);return node;};
const button=(parent,label,action,cls='pm-button')=>{const b=add('button',parent,label,cls);b.type='button';b.addEventListener('click',action);return b;};
const panel=()=>by('adminEventsPanel');
let mode='list',filter='upcoming',query='',dirty=false,saving=false,manualBusy=false;
function canLeave(){
  if(saving||manualBusy){showToast(T('Une opération est en cours.','An operation is in progress.'),'error');return false;}
  if(dirty&&!confirm(T('Abandonner les modifications non enregistrées ?','Discard unsaved changes?')))return false;
  dirty=false;return true;
}
function reset(){mode='list';filter='upcoming';query='';dirty=false;}
function applyFilter(){
  const p=panel();if(!p)return;
  let count=0;
  for(const card of p.querySelectorAll('[data-public-event-id]')){
    const record=adminEvents.find(e=>String(e.id)===card.dataset.publicEventId);
    card.hidden=!record||!matchesEvent(record,filter,query);
    if(!card.hidden)count++;
  }
  const empty=by('artyPublicEventEmpty');
  if(empty)empty.hidden=count>0||!adminEvents.length;
  for(const b of p.querySelectorAll('[data-event-filter]'))b.setAttribute('aria-pressed',String(b.dataset.eventFilter===filter));
}
function display(){
  const p=panel();if(!p)return;
  const list=p.querySelector('.admin-event-list'),guest=by('adminGuestManager'),editor=by('adminEventEditor');
  if(list)list.hidden=mode!=='list';
  if(guest)guest.hidden=mode!=='guests';
  if(editor){editor.hidden=mode!=='editor';editor.open=mode==='editor';}
  if(by('artyPublicEventTools'))by('artyPublicEventTools').hidden=mode!=='list';
  if(by('artyPublicEventBack'))by('artyPublicEventBack').hidden=mode==='list';
  if(by('artyPublicEventTitle'))by('artyPublicEventTitle').hidden=mode==='list';
  if(by('artyPublicEventTitle'))by('artyPublicEventTitle').textContent=mode==='editor'?T('Éditeur d’événement','Event editor'):T('Invités et billets','Guests & tickets');
  if(p.querySelector('.admin-ticket-dashboard'))p.querySelector('.admin-ticket-dashboard').hidden=mode!=='list';
}
function setMode(next){mode=next;display();}
function openList(){if(!canLeave())return;setMode('list');applyFilter();}
function create(){if(!canLeave())return;setMode('editor');resetEvForm();const status=by('aEvStatus');if(status)status.value='draft';by('aEvTitle')?.focus();}
function saved(id){dirty=false;saving=false;mode='list';if(id&&adminGuestEventId)adminGuestEventId=String(id);}
function manualForm(host){
  if(!adminGuestEventId)return;
  const event=adminEvents.find(e=>String(e.id)===String(adminGuestEventId));
  if(!event||!matchesEvent(event,'upcoming'))return;
  const details=add('details',host,null,'arty-event-manual');
  add('summary',details,T('Inscription manuelle (virement reçu)','Manual registration (payment received)'));
  add('p',details,T('Utilisez ce formulaire uniquement après avoir confirmé le paiement. Les billets seront envoyés par courriel.','Use this form only after confirming payment. Tickets will be emailed.'));
  const form=add('form',details,null,'arty-event-manual-form');
  function field(name,label,type='text',required=true){
    const wrap=add('label',form,label);const input=add('input',wrap);input.name=name;input.type=type;input.required=required;return input;
  }
  field('name',T('Nom','Name'));field('email',T('Courriel','Email'),'email');
  field('phone',T('Téléphone (facultatif)','Phone (optional)'),'tel',false);
  const guests=field('guests',T('Nombre de places','Number of guests'),'number');guests.min='1';guests.max='50';guests.step='1';guests.value='1';
  field('paymentReference',T('Référence du virement','Transfer reference'));
  const amount=field('amount',T('Montant reçu (CAD)','Amount received (CAD)'),'number');amount.min='0';amount.max='100000';amount.step='0.01';
  const check=add('label',form,null,'arty-event-confirm');const confirmInput=add('input',check);confirmInput.type='checkbox';confirmInput.required=true;check.append(document.createTextNode(T(' Je confirme avoir reçu le paiement.',' I confirm payment has been received.')));
  const submit=add('button',form,T('Créer et envoyer les billets','Create and send tickets'),'btn btn-orange');submit.type='submit';
  form.addEventListener('submit',async e=>{
    e.preventDefault();if(manualBusy||!form.reportValidity())return;
    if(!confirm(T('Confirmer la création des billets ?','Confirm ticket creation?')))return;
    const payload=Object.fromEntries(new FormData(form));payload.eventId=Number(event.id);payload.guests=Number(payload.guests);payload.amount=Number(payload.amount);payload.paymentConfirmed=confirmInput.checked;payload.locale=I18n.language();
    manualBusy=true;submit.disabled=true;
    try{
      const r=await artyFetch('/api/admin/bookings/manual',{method:'POST',headers:authH(),body:JSON.stringify(payload)});
      const result=await r.json().catch(()=>({}));if(!r.ok)throw Error(result.error||T('Inscription impossible','Registration failed'));
      showToast(result.emailStatus==='sent'?T('Billets créés et envoyés.','Tickets created and sent.'):T('Billets créés. Vérifiez l’envoi du courriel.','Tickets created. Check email delivery.'),'success');
      form.reset();try{await Promise.all([loadAdminEvents(true),loadAdminBookings(true)]);renderAdminEvents()}catch{showToast(T('Inscription enregistrée. Rechargez la liste.','Registration saved. Refresh the list.'),'error');}
    }catch(error){showToast(error.message||T('Erreur de connexion','Connection error'),'error');}
    finally{manualBusy=false;submit.disabled=false;}
  });
}
function enhance(){
  const p=panel();if(!p)return;
  const head=p.querySelector('.admin-events-heading'),list=p.querySelector('.admin-event-list');if(!head||!list)return;
  const back=button(head,T('← Retour aux événements','← Back to events'),openList,'btn btn-ghost');back.id='artyPublicEventBack';
  const title=add('h3',p);title.id='artyPublicEventTitle';head.after(title);
  const tools=add('div',null,null,'arty-public-event-tools');tools.id='artyPublicEventTools';list.before(tools);
  const filters=add('div',tools,null,'arty-public-event-filters');
  for(const [value,fr,en] of [['upcoming','À venir','Upcoming'],['past','Passés','Past'],['draft','Brouillons et annulés','Drafts & cancelled'],['all','Tous','All']]){
    const b=button(filters,T(fr,en),()=>{filter=value;applyFilter()});b.dataset.eventFilter=value;
  }
  const search=add('input',tools);search.type='search';search.placeholder=T('Rechercher un événement…','Search events…');search.setAttribute('aria-label',search.placeholder);search.value=query;search.addEventListener('input',()=>{query=search.value;applyFilter()});
  const empty=add('p',list,T('Aucun événement ne correspond à ces filtres.','No events match these filters.'),'admin-muted');empty.id='artyPublicEventEmpty';
  const notice=add('div',head,null,'arty-public-event-ownership');
  add('p',notice,T('Demandes privées, événements corporatifs, ventes et remboursements : CRM.','Private requests, corporate events, sales and refunds: CRM.'));
  if(currentUser?.role==='admin'||currentUser?.permissions?.includes('leads')||currentUser?.permissions?.includes('crm_dashboard')){
    button(notice,T('Ouvrir le CRM','Open CRM'),()=>{if(canLeave())window.ARTYCRM?.openAdmin()},'btn btn-ghost btn-sm');
  }
  const guest=by('adminGuestManager');if(guest){
    manualForm(guest);
    if(currentUser?.role==='admin'||currentUser?.permissions?.includes('orders')){
      const box=add('div',guest,null,'arty-public-event-ownership');
      add('p',box,T('Les paiements et remboursements de ces réservations sont gérés dans le CRM.','Payments and refunds for these bookings are managed in CRM.'));
      button(box,T('Voir les ventes de billets dans le CRM','View ticket sales in CRM'),()=>window.ARTYCRM?.openAdmin(null,'publicBookings'), 'btn btn-ghost btn-sm');
      const bookings=adminEventBookings(adminGuestEventId),contacts=guest.querySelectorAll('.admin-booking-contact');
      contacts.forEach((node,i)=>{const booking=bookings[i];if(!booking)return;button(node,T('Ouvrir dans le CRM','Open in CRM'),()=>window.ARTYCRM?.openAdmin(null,booking.sourceOrderId?'orders':'publicBookings',booking.sourceOrderId||booking.id),'btn btn-ghost btn-sm');});
    }
  }
  const editor=by('adminEventEditor');if(editor){
    editor.addEventListener('input',()=>{dirty=true});
    editor.addEventListener('change',()=>{dirty=true});
    editor.addEventListener('click',e=>{if(e.target.closest('#artyAddTicketPrice,.ticket-remove'))dirty=true});
  }
  applyFilter();display();
}
const originalRender=window.renderAdminEvents;
window.renderAdminEvents=function(...args){const result=originalRender.apply(this,args);enhance();return result;};
const originalGuest=window.selectAdminGuestEvent;
window.selectAdminGuestEvent=function(...args){if(!canLeave())return;mode='guests';return originalGuest.apply(this,args);};
const originalEditor=window.openAdminEventEditor;
window.openAdminEventEditor=function(id){if(!canLeave())return;setMode('editor');return originalEditor.call(this,id);};
const originalReset=window.resetEvForm;
window.resetEvForm=function(...args){const result=originalReset.apply(this,args);dirty=false;return result;};
const originalSave=window.saveEv;
window.saveEv=async function(...args){if(saving)return;saving=true;try{return await originalSave.apply(this,args)}catch(error){showToast(error.message||T('Erreur de connexion','Connection error'),'error')}finally{saving=false}};
window.ARTYAdminPublicEvents={create,saved,canLeave,reset};
})();
