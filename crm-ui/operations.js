'use strict';

(() => {
  const work = salesPath + '/workspace';
  const isDay = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '');
  const today = () => new Intl.DateTimeFormat('fr-CA', { dateStyle:'short', timeZone:'America/Toronto' }).format(new Date());
  const textDate = value => isDay(value) ? date(value) : new Intl.DateTimeFormat(T('en-CA','fr-CA'), {
    dateStyle:'medium',timeStyle:'short',
  }).format(new Date(value));
  const statusWords = () => ({
    nouvelle:T('New','Nouvelle'),'en cours':T('In progress','En cours'),répondue:T('Replied','Répondue'),
    fermée:T('Closed','Fermée'),'en étude':T('Under review','En étude'),contactée:T('Contacted','Contactée'),
    'devis préparé':T('Quote prepared','Devis préparé'),'en attente de paiement':T('Awaiting payment','En attente de paiement'),
    préparation:T('Preparing','Préparation'),expédiée:T('Shipped','Expédiée'),livrée:T('Delivered','Livrée'),
    annulée:T('Cancelled','Annulée'),remboursée:T('Refunded','Remboursée'),
    low:T('Low','Faible'),normal:T('Normal','Normale'),high:T('High','Élevée'),urgent:T('Urgent','Urgente'),
    draft:T('Draft','Brouillon'),issued:T('Issued','Émis'),accepted:T('Accepted','Accepté'),declined:T('Declined','Refusé'),
    signed:T('Signed','Signée'),ended:T('Ended','Terminée'),
  });
  const word = value => statusWords()[value] || statusLabel(value) || '';

  function choices(parent,label,values,current) {
    const control=field(parent,label,{tag:'select'});
    for(const value of values)element('option',control,{value,text:word(value)});
    control.value=values.includes(current)?current:values[0];
    return control;
  }

  async function submit(control,result,action) {
    if(control.disabled)return;
    control.disabled=true;
    text(result,'');
    try { await action(); }
    catch(error) { text(result,error.status===409 ?
      T('This record changed. Reopen it and try again.','Ce dossier a changé. Rouvrez-le et réessayez.') : error.message); }
    finally { control.disabled=false; }
  }

  function taskEditor({task,linked,team,refresh,followup=false}={}) {
    const title=task?T('Edit task','Modifier la tâche'):followup?T('Schedule follow-up','Planifier un suivi'):T('New task','Nouvelle tâche');
    const body=openDialog(title);
    const form=element('form',body,{class:'stack'});
    const about=linked || task?.record;
    if(about)element('p',form,{text:about.name});
    const subject=field(form,T('Task title','Titre de la tâche'),{value:task?.title,attrs:{required:'',maxlength:'180'}});
    const due=field(form,T('Due date','Date d’échéance'),{value:task?.dueOn || today(),attrs:{type:'date',required:''}});
    const memo=field(form,T('Notes','Notes'),{value:task?.note,tag:'textarea',attrs:{rows:'3',maxlength:'2000'}});
    const scheduled=field(form,T('Schedule at a specific time','Planifier à une heure précise'),{attrs:{type:'checkbox'}});
    scheduled.checked=Boolean(task?.schedule||followup);
    scheduled.disabled=Boolean(task?.schedule);
    const timing=element('div',form,{class:'fields'});
    const localTime=value=>{
      const d=new Date(value);
      return Number.isFinite(+d)?new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(11,16):'09:00';
    };
    const time=field(timing,T('Time (local)','Heure (locale)'),{value:task?.schedule?localTime(task.schedule.startsAt):'09:00',attrs:{type:'time'}});
    const duration=field(timing,T('Duration (minutes)','Durée (minutes)'),{value:task?.schedule?.durationMinutes??30,attrs:{type:'number',min:'1',max:'1440'}});
    const reminder=field(timing,T('Reminder (minutes before)','Rappel (minutes avant)'),{value:task?.schedule?.reminderMinutes??15,attrs:{type:'number',min:'0',max:'10080'}});
    const sync=field(timing,T('Sync to assigned employee’s Google Calendar','Synchroniser dans Google Agenda du responsable'),{attrs:{type:'checkbox'}});
    sync.checked=Boolean(task?.schedule?.sync);
    sync.disabled=Boolean(task?.schedule?.sync);
    const syncHint=element('p',timing,{class:'dim',text:T('The CRM calendar always shows this task. Google sync requires the assigned employee’s connected calendar.','La tâche figure toujours au calendrier CRM. La synchronisation Google nécessite le calendrier connecté du responsable.')});
    let syncTouched=false;
    sync.onchange=()=>{syncTouched=true;};
    if(!task?.schedule)void api(work+'/status').then(account=>{
      if(sync.isConnected&&!syncTouched&&account.status==='connected'&&account.features?.includes('calendar'))sync.checked=true;
    }).catch(()=>{});
    function updateTiming(){
      timing.hidden=!scheduled.checked;
      for(const control of [time,duration,reminder]){control.disabled=!scheduled.checked;control.required=scheduled.checked;}
      sync.disabled=!scheduled.checked||Boolean(task?.schedule?.sync);
    }
    scheduled.onchange=updateTiming;updateTiming();
    let assignee;
    if(team?.canAssign && !task?.schedule && (!about || task?.assignee)) {
      assignee=field(form,T('Assignee','Responsable'),{tag:'select'});
      for(const person of team.people)element('option',assignee,{value:person.email,text:person.name});
      assignee.value=task?.assignee || currentUser.email;
    }
    const problem=element('p',form,{class:'notice',role:'alert'});
    const save=element('button',form,{type:'submit',class:'button primary',text:T('Save task','Enregistrer la tâche')});
    const id=task?.id || crypto.randomUUID();
    form.onsubmit=event=>{
      event.preventDefault();
      void submit(save,problem,async()=>{
        await api(salesPath+'/tasks/'+id,'PUT',{
          revision:task?.revision||0,title:subject.value,note:memo.value,dueOn:due.value,completed:Boolean(task?.completedAt),
          ...(!task&&about&&{recordId:about.id}),...(assignee&&assignee.value&&{assignee:assignee.value}),
          ...(scheduled.checked&&{timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone||'America/Toronto',
            schedule:{startsAt:new Date(due.value+'T'+time.value).toISOString(),durationMinutes:Number(duration.value),reminderMinutes:Number(reminder.value),sync:sync.checked}}),
        });
        dialog.close();
        if(refresh)await refresh();
      });
    };
    subject.focus();
  }

  async function taskPanel(parent,{record,mine=true,todayOnly=false,compact=false}={}) {
    const host=element('div',parent,{class:'stack'});
    let team;
    try {team=await api(salesPath+'/team');}
    catch(error) {if(host.isConnected)element('p',host,{class:'status',role:'status',text:error.message});return;}
    if(!host.isConnected)return;
    let completed=!record&&routeParams.get('done')==='1';
    if(!record&&routeParams.get('team')==='1')mine=false;
    const redraw=async()=>{
      const options=new URLSearchParams({team:mine?'0':'1',completed:completed?'1':'0'});
      if(record)options.set('record',record.id);
      const source=await api(salesPath+'/tasks?'+options);
      if(!host.isConnected)return;
      let rows=todayOnly?source.filter(row=>row.dueOn<=today()):source;
      if(compact)rows=rows.slice(0,5);
      host.replaceChildren();
      const panel=panelFor(host,todayOnly?T('My tasks due','Mes tâches à faire'):T('Tasks','Tâches'),'tasks',rows.length||null);
      const actions=element('div',panel,{class:'detail-body actions'});
      button(actions,T('Add task','Ajouter une tâche'),()=>taskEditor({linked:record,team,refresh:redraw}),{class:'button primary',icon:'add'});
      if(team.canAssign&&!record&&!todayOnly)button(actions,mine?T('Show team tasks','Voir les tâches de l’équipe'):T('Show my tasks','Voir mes tâches'),()=>{
        mine=!mine;updateViewParams({team:mine?'':'1',task:''});redraw().catch(error=>text(problem,error.message));
      });
      if(!todayOnly)button(actions,completed?T('Show open tasks','Voir les tâches ouvertes'):T('Show completed','Voir les tâches terminées'),()=>{
        completed=!completed;
        if(!record)updateViewParams({done:completed?'1':'',task:''});
        redraw().catch(error=>text(problem,error.message));
      });
      if(compact)button(actions,T('Open tasks','Ouvrir les tâches'),()=>navigate('tasks',true));
      const problem=element('p',panel,{class:'notice',role:'alert'});
      if(!rows.length)element('p',panel,{class:'empty',text:completed?T('No completed tasks.','Aucune tâche terminée.'):T('No open tasks.','Aucune tâche ouverte.')});
      for(const task of rows){
        const row=element('div',panel,{class:'operation-row',id:'task-'+task.id,tabindex:'-1'});
        const name=element('div',row,{class:'row-main'});
        element('strong',name,{text:task.title});
        element('small',name,{text:[task.record?.name,date(task.dueOn),task.schedule&&new Intl.DateTimeFormat(T('en-CA','fr-CA'),{timeStyle:'short'}).format(new Date(task.schedule.startsAt)),task.assignee,task.automated&&T('Automation','Automatisation')].filter(Boolean).join(' · ')});
        if(task.schedule?.sync)element('small',name,{text:({synced:T('Google Calendar synced','Synchronisé avec Google Agenda'),pending:T('Google sync pending','Synchronisation Google en attente'),attention:T('Google sync needs attention','Synchronisation Google à vérifier'),paused:T('Google sync paused','Synchronisation Google suspendue')})[task.schedule.syncState]||''});
        if(task.note)element('p',name,{class:'operation-text',text:task.note});
        const controls=element('div',row,{class:'actions'});
        if(task.record&&!record)button(controls,T('Open record','Ouvrir le dossier'),()=>window.ARTYSales.open(task.record.kind,task.record.id),{icon:'next'});
        button(controls,T('Edit','Modifier'),()=>taskEditor({task,team,refresh:redraw}));
        if(!task.completedAt)button(controls,T('View in calendar','Voir au calendrier'),()=>navigate('calendarDay',true,null,{params:{date:task.dueOn,owner:'all'}}),{icon:'calendar'});
        const complete=button(controls,task.completedAt?T('Reopen','Rouvrir'):T('Mark complete','Terminer'),()=>submit(complete,problem,async()=>{
          await api(salesPath+'/tasks/'+task.id,'PUT',{
            revision:task.revision,title:task.title,note:task.note,dueOn:task.dueOn,completed:!task.completedAt,
          });
          await redraw();
        }),{icon:'tasks'});
        if(!record&&routeParams.get('task')===task.id){
          row.classList.add('task-target');
          row.focus({preventScroll:true});
          row.scrollIntoView({block:'nearest'});
        }
      }
    };
    try {await redraw();}
    catch(error) {if(host.isConnected)element('p',host,{class:'status',role:'status',text:error.message});}
  }

  async function recordDetail(parent,record) {
    const host=element('div',parent,{class:'stack record-workspace'});
    const tasks=element('div',host);
    void taskPanel(tasks,{record,mine:false});
    const summary=element('div',host,{class:'stack'});
    try {
      const data=await api(salesPath+'/records/'+record.id+'/workspace');
      if(!host.isConnected)return;
      const openOpportunity=async row=>{
        await navigate('pipelines',true);
        await window.ARTYPipeline.openOpportunity(row.opportunityId||row.id);
      };
      if(data.opportunities.length){
        const actions=element('div',panelFor(summary,T('Opportunity actions','Actions commerciales'),'opportunity'),{class:'detail-body'});
        const picker=field(actions,T('Opportunity','Opportunité'),{tag:'select'});
        for(const opportunity of data.opportunities)element('option',picker,{value:opportunity.id,text:opportunity.name});
        const commands=element('div',actions,{class:'actions'});
        button(commands,T('Prepare a quote','Préparer un devis'),()=>openOpportunity({id:picker.value}));
        button(commands,T('Draft an email','Rédiger un courriel'),()=>window.ARTYWorkspace.open(picker.value,{compose:true}));
        button(commands,T('Schedule a meeting','Planifier une rencontre'),()=>window.ARTYWorkspace.open(picker.value,{tab:'calendar',schedule:true}));
      }
      if(data.quotes.length)links(summary,T('Quotes','Devis'),'quotes',data.quotes,openOpportunity,{map:row=>({...row,badge:word(row.status)})});
      if(data.agreements.length)links(summary,T('Agreements','Ententes'),'agreements',data.agreements,openOpportunity,{map:row=>({...row,date:row.renewOn,badge:word(row.status)})});
      if(data.meetings.length)links(summary,T('Meetings','Rencontres'),'calendar',data.meetings,
        row=>window.ARTYWorkspace.open(row.opportunityId,{tab:'calendar'}),{map:row=>({...row,subtitle:textDate(row.startsAt)})});
    } catch(error) {
      if(host.isConnected)element('p',summary,{class:'status',role:'status',text:error.message});
    }
  }

  async function inbox(content) {
    const shell=element('div',content,{class:'stack'});
    let page=1, unread=false, epoch=0;
    async function refresh() {
      const request=++epoch;
      const data=await api(work+'/inbox?'+new URLSearchParams({page,unread:unread?'1':'0'}));
      if(request!==epoch||!shell.isConnected)return;
      shell.replaceChildren();
      const panel=panelFor(shell,T('Customer conversations','Conversations clients'),'inbox');
      const actions=element('div',panel,{class:'detail-body actions'});
      const error=element('p',panel,{class:'notice',role:'alert'});
      if(!data.enabled){
        element('p',panel,{class:'status',text:T('Connect Gmail and enable conversation sync to see tracked replies.','Connectez Gmail et activez la synchronisation pour voir les réponses suivies.')});
        button(actions,T('Open integrations','Ouvrir les intégrations'),()=>navigate('workspace',true));
        return;
      }
      button(actions,unread?T('Show all','Tout afficher'):T('Show unread','Afficher les non lues'),()=>{
        unread=!unread;page=1;refresh().catch(problem=>text(error,problem.message));
      });
      for(const row of data.threads)item(panel,{title:row.subject||T('Conversation','Conversation'),
        subtitle:[row.contactName,row.opportunityName,textDate(row.updatedAt)].join(' · '),badge:row.unread?T('Unread','Non lue'):''},
        ()=>window.ARTYWorkspace.open(row.opportunityId,{threadId:row.id}),'inbox');
      if(!data.threads.length)element('p',panel,{class:'empty',text:T('No conversations in this view.','Aucune conversation dans cette vue.')});
      if(page>1)button(actions,T('Previous','Précédent'),()=>{page--;refresh().catch(problem=>text(error,problem.message));});
      if(data.more)button(actions,T('Next','Suivant'),()=>{page++;refresh().catch(problem=>text(error,problem.message));});
    }
    await refresh();
    return shell;
  }

  async function calendar(content) {
    const [activity,site]=await Promise.all([api(salesPath+'/overview'),api('/api/crm/overview')]);
    const columns=element('div',content,{class:'overview'});
    const mine=element('div',columns,{class:'column'}), events=element('div',columns,{class:'column'});
    links(mine,T('My meetings and reminders','Mes rencontres et rappels'),'calendar',activity.agenda,
      row=>window.ARTYWorkspace.open(row.opportunityId,{tab:'calendar'}),{map:row=>({...row,date:'',subtitle:[row.name,textDate(row.date)].join(' · ')})});
    links(events,T('Upcoming events','Événements à venir'),'calendar',site.events,openLegacy,{map:row=>({...row,subtitle:row.name})});
    button(mine,T('Find an opportunity to schedule an activity','Trouver une opportunité pour planifier une activité'),()=>navigate('workspace',true),{icon:'add'});
  }

  function editorForm(parent,title,glyph) {
    const panel=panelFor(parent,title,glyph);
    const form=element('form',panel,{class:'detail-body'});
    const grid=element('div',form,{class:'fields'});
    const result=element('p',form,{class:'notice',role:'alert'});
    const actions=element('div',form,{class:'actions'});
    form.onsubmit=event=>event.preventDefault();
    return {panel,form,grid,result,actions};
  }

  const deliveryLabel=value=>({sent:T('Email sent','Courriel envoyé'),disabled:T('Email not sent (disabled)','Courriel non envoyé (désactivé)'),pending:T('Delivery pending','Envoi en attente'),failed:T('Email failed — review before retrying','Échec d’envoi — vérifier avant de réessayer'),attention:T('Delivery uncertain — verify in Resend','Livraison incertaine — vérifier dans Resend'),not_configured:T('Email not configured','Courriel non configuré')})[value]||value;
  const refundWord=value=>({creating:T('Awaiting verification','En attente de vérification'),pending:T('Pending','En attente'),requires_action:T('Action required','Action requise'),succeeded:T('Refunded','Remboursé'),failed:T('Failed','Échec'),canceled:T('Cancelled','Annulé')})[value]||value;
  const operationKey=()=>crypto.randomUUID();
  function conversationRows(panel,messages){
    for(const message of messages||[]){
      const row=element('div',panel,{class:'operation-row'});
      const copy=element('div',row,{class:'row-main'});
      element('strong',copy,{text:message.role==='staff'?(message.by||T('Arty team','Équipe Arty')):T('Customer','Client')});
      element('small',copy,{text:date(message.at)});
      const lines=String(message.body||'').split(/\r?\n/);
      const boundary=lines.findIndex((line,index)=>index>0&&(/^(?:On |Le ).{1,300}(?:wrote|a écrit)\s*:/i.test(line)||/^_{5,}$/.test(line)||/^-----Original Message-----$/i.test(line)));
      element('p',copy,{class:'operation-text',text:boundary>0?lines.slice(0,boundary).join('\n').trim():message.body});
      if(boundary>0){const quote=element('details',copy);element('summary',quote,{text:T('Show quoted history','Afficher l’historique cité')});element('p',quote,{class:'operation-text',text:lines.slice(boundary).join('\n')});}
      if(message.recipient)element('small',copy,{text:T('Received via ','Reçu via ')+message.recipient});
      for(const file of message.attachments||[])element('small',copy,{text:T('Attachment (in Gmail): ','Pièce jointe (dans Gmail) : ')+file.name});
      if(message.delivery)element('small',copy,{text:deliveryLabel(message.delivery)});
    }
  }
  function itemTable(host,items){
    if(!items?.length){element('p',host,{class:'empty',text:T('No item details recorded.','Aucun détail d’article enregistré.')});return;}
    const table=element('table',element('div',host,{class:'data-table-wrap'}),{class:'data-table'});
    const head=element('tr',element('thead',table));
    for(const name of [T('Product / service','Produit / service'),T('Qty','Qté'),T('Unit price','Prix unitaire'),T('Total','Total')])element('th',head,{scope:'col',text:name});
    const body=element('tbody',table);
    for(const item of items){
      const tr=element('tr',body),cell=element('td',tr);
      element('strong',cell,{text:item.name||item.id||'—'});
      for(const value of [item.options,item.detail])if(value)element('p',cell,{class:'dim',text:value});
      for(const row of item.components||[])element('small',cell,{text:[row.name,'× '+row.qty,row.size,row.canvasTracing].filter(Boolean).join(' · ')});
      element('td',tr,{text:item.qty});element('td',tr,{text:money(item.unitPrice)});element('td',tr,{text:money(item.lineTotal)});
    }
  }
  function attemptRead(key){try{return JSON.parse(sessionStorage.getItem(key)||'null');}catch{return null;}}
  function attemptWrite(key,value){try{if(value)sessionStorage.setItem(key,JSON.stringify(value));else sessionStorage.removeItem(key);}catch{}}
  function refundDialog(kind,data,financial){
    const storageKey='arty-crm-refund-'+kind+'-'+data.id;
    let attempt=attemptRead(storageKey);
    const host=openDialog(T('Refund payment','Rembourser le paiement'));
    const form=element('form',host,{class:'stack'});form.onsubmit=event=>event.preventDefault();
    describe(form,[[T('Record','Dossier'),data.reference||data.id],[T('Available to refund','Solde remboursable'),money(financial.remainingCents/100)],[T('Payment environment','Environnement de paiement'),financial.paymentMode||'—']]);
    element('p',form,{class:'dim',text:financial.paymentMode==='live'?T('This sends a real refund to Stripe. The funds return to the original payment method.','Cette action envoie un remboursement réel à Stripe. Les fonds retournent au mode de paiement original.'):T('This is a test-mode Stripe refund.','Ce remboursement Stripe est en mode test.')});
    const amount=field(form,T('Refund amount (CAD)','Montant du remboursement (CAD)'),{value:attempt?.amount??(financial.remainingCents/100).toFixed(2),attrs:{type:'number',step:'0.01',min:'0.01',required:''}});
    const reason=field(form,T('Reason','Motif'),{tag:'textarea',value:attempt?.reason||'',attrs:{required:'',maxlength:'450',rows:'3'}});
    let restock;
    if(kind==='order'){
      restock=field(form,T('Return inventory to stock (only for a full remaining refund)','Remettre en stock (seulement pour le remboursement intégral du solde)'),{attrs:{type:'checkbox'}});
      restock.checked=Boolean(attempt?.restock);
      const check=()=>{restock.disabled=Boolean(attempt)||Math.round(Number(amount.value)*100)!==financial.remainingCents;if(!attempt&&restock.disabled)restock.checked=false;};
      amount.addEventListener('input',check);check();
    }
    if(attempt){amount.disabled=true;reason.disabled=true;}
    const result=element('p',form,{class:'notice',role:'alert',text:attempt?T('An earlier request may have reached Stripe. Check Stripe first; retrying here uses the same operation key.','Une demande précédente a pu atteindre Stripe. Vérifiez Stripe; cette nouvelle tentative utilise le même identifiant.'):''});
    const actions=element('div',form,{class:'actions'});
    const send=button(actions,attempt?T('Retry same refund','Réessayer le même remboursement'):T('Confirm refund','Confirmer le remboursement'),async()=>{
      if(send.disabled)return;
      if(!attempt){
        const value=Number(amount.value),why=reason.value.trim();
        if(!Number.isFinite(value)||value<=0||Math.abs(value*100-Math.round(value*100))>0.00001||Math.round(value*100)>financial.remainingCents||why.length<2){text(result,T('Enter a valid amount and reason.','Saisissez un montant et un motif valides.'));return;}
        if(!confirm(T('Refund ','Rembourser ')+money(value)+T(' to the original payment method?',' au mode de paiement original?')))return;
        attempt={key:operationKey(),amount:value,reason:why,restock:Boolean(restock?.checked)};
        attemptWrite(storageKey,attempt);amount.disabled=true;reason.disabled=true;if(restock)restock.disabled=true;
      }else if(!confirm(T('Retry the exact same refund operation?','Réessayer exactement la même opération?')))return;
      send.disabled=true;text(result,'');
      const path='/api/admin/'+(kind==='order'?'orders':'event-requests')+'/'+encodeURIComponent(data.id)+'/refund';
      try{
        const outcome=await api(path,'POST',{amount:attempt.amount,reason:attempt.reason,restock:attempt.restock},{headers:{'Idempotency-Key':attempt.key}});
        attemptWrite(storageKey,null);attempt=null;
        window.ARTYCRM.closeDialog();await refreshWorkspace();
        if(outcome.stripeStatus!=='succeeded')alert(T('Refund submitted. Stripe status: ','Remboursement soumis. Statut Stripe : ')+refundWord(outcome.stripeStatus));
      }catch(error){
        if(['rejected','failed'].includes(error.operationStatus)){attemptWrite(storageKey,null);attempt=null;amount.disabled=false;reason.disabled=false;if(restock)restock.disabled=Math.round(Number(amount.value)*100)!==financial.remainingCents;}
        text(result,error.message+(attempt?' '+T('Verify Stripe before retrying the same operation.','Vérifiez Stripe avant de réessayer la même opération.'):''));
        send.textContent=attempt?T('Retry same refund','Réessayer le même remboursement'):T('Confirm refund','Confirmer le remboursement');
        send.disabled=false;
      }
    },{class:'button primary'});
    button(actions,T('Close','Fermer'),()=>window.ARTYCRM.closeDialog());
  }
  function refundPanel(parent,kind,data){
    const financial=data.refund;
    if(!financial||kind==='event'&&!data.quoteRevision&&!financial.capturedCents)return;
    const panel=element('div',panelFor(parent,T('Payment & refunds','Paiement et remboursements'),'quotes'),{class:'detail-body'});
    describe(panel,[[T('Payment status','Statut du paiement'),statusLabel(kind==='order'?data.paymentStatus:data.quotePaymentStatus)||'—'],
      [T('Captured','Encaissé'),money(financial.capturedCents/100)],[T('Refunded','Remboursé'),money(financial.refundedCents/100)],
      [T('Pending refund','Remboursement en attente'),money(financial.pendingCents/100)],[T('Available to refund','Solde remboursable'),money(financial.remainingCents/100)]]);
    if(financial.isTest)element('p',panel,{class:'dim',text:T('Test payment','Paiement test')});
    const attempt=attemptRead('arty-crm-refund-'+kind+'-'+data.id);
    if(financial.canRefund||attempt&&financial.permitted){
      button(panel,attempt?T('Review previous refund attempt','Vérifier la tentative de remboursement'):T('Refund payment','Rembourser le paiement'),()=>refundDialog(kind,data,financial),{class:'button',icon:'quotes'});
    }else if(currentUser.role==='admin'&&financial.capturedCents>0&&financial.remainingCents>0&&!financial.pendingCents){
      element('p',panel,{class:'dim',text:T('Refunding is unavailable in the current payment configuration.','Le remboursement est indisponible dans la configuration de paiement actuelle.')});
    }
    for(const row of financial.history||[])describe(panel,[[date(row.createdAt)||T('Refund','Remboursement'),money(row.amount)+' · '+refundWord(row.status)],[T('Reason','Motif'),row.reason],[T('Processed by','Traité par'),row.by]]);
  }
  function paidQuoteOrder(parent,quote){
    if(!quote||quote.pipeline!=='product'||!allowed('orders')||!['paid','refunded'].includes(quote.payment?.state))return;
    const panel=element('div',panelFor(parent,T('Paid quote','Devis payé'),'orders'),{class:'detail-body'});
    describe(panel,[[T('Captured','Encaissé'),money((quote.payment.capturedCents||0)/100)],[T('Refunded','Remboursé'),money((quote.payment.refundedCents||0)/100)]]);
    button(panel,T('Manage order & refund','Gérer la commande et le remboursement'),()=>openRecordRoute('orders','ARTY-Q-'+quote.id,{key:'orders'}),{class:'button primary',icon:'orders'});
  }
  function orderCommunication(parent,data){
    const communication=data.communication;
    if(!communication)return;
    const panel=element('div',panelFor(parent,T('Customer communication','Communication client'),'inbox'),{class:'detail-body stack'});
    describe(panel,[[T('From','Expéditeur'),communication.sender],[T('To','Destinataire'),communication.recipient],[T('Assigned to','Responsable'),communication.assignedTo]]);
    conversationRows(panel,communication.messages);
    if(communication.ticketId&&canOpen('support'))button(panel,T('Open linked service case','Ouvrir la demande de service associée'),()=>openRecordRoute('support',communication.ticketId,{key:'support'}),{icon:'support'});
    if(!communication.canSend){element('p',panel,{class:'dim',text:communication.transferred?T('This case is handled by another department.','Cette demande est traitée par un autre service.'):T('A valid customer address and case access are required.','Une adresse client valide et l’accès au dossier sont requis.')});return;}
    const compose=button(panel,T('Email customer','Écrire au client'),()=>{
      const host=openDialog(T('Email customer','Écrire au client'));
      describe(host,[[T('From','Expéditeur'),communication.sender],[T('To','Destinataire'),communication.recipient],[T('Subject','Objet'),T('Order ','Commande ')+data.id]]);
      const message=field(host,T('Message','Message'),{tag:'textarea',attrs:{rows:'5',maxlength:'2400'}});
      const result=element('p',host,{class:'notice',role:'alert'});
      let key=operationKey();
      const send=button(host,T('Send email','Envoyer le courriel'),()=>submit(send,result,async()=>{
        if(message.value.trim().length<2)throw new Error(T('Enter a message.','Saisissez un message.'));
        if(!confirm(T('Send this email to ','Envoyer ce courriel à ')+communication.recipient+'?'))return;
        const outcome=await api('/api/admin/orders/'+encodeURIComponent(data.id)+'/contact','POST',{message:message.value.trim(),requestKey:key,expectedUpdatedAt:communication.updatedAt||''});
        window.ARTYCRM.closeDialog();await refreshWorkspace();
        if(outcome.emailStatus!=='sent')alert(deliveryLabel(outcome.emailStatus));
      }),{class:'button primary',icon:'inbox'});
    },{class:'button primary',icon:'inbox'});
  }
  function supportReply(parent,data){
    if(!data.canWork||data.department==='review'||!data.email){
      if(data.department==='review')element('p',parent,{class:'dim',text:T('Choose and save a department before replying.','Choisissez et enregistrez un service avant de répondre.')});
      return;
    }
    const host=element('div',panelFor(parent,T('Reply to customer','Répondre au client'),'inbox'),{class:'detail-body stack'});
    describe(host,[[T('From','Expéditeur'),data.sender],[T('To','Destinataire'),data.email],[T('Subject','Objet'),data.title]]);
    const reply=field(host,T('Your message','Votre message'),{tag:'textarea',attrs:{rows:'5',maxlength:'2400'}});
    const result=element('p',host,{class:'notice',role:'alert'});
    const send=button(host,T('Send reply','Envoyer la réponse'),()=>submit(send,result,async()=>{
      const message=reply.value.trim();
      if(message.length<2)throw new Error(T('Enter a reply.','Saisissez une réponse.'));
      if(!confirm(T('Send this reply from ','Envoyer cette réponse depuis ')+data.sender+'?'))return;
      const outcome=await api('/api/admin/support-requests/'+encodeURIComponent(data.id)+'/reply','POST',{expectedUpdatedAt:data.updatedAt||'',message,status:'répondue'});
      await refreshWorkspace();
      if(outcome.emailStatus!=='sent')alert(deliveryLabel(outcome.emailStatus));
    }),{class:'button primary',icon:'inbox'});
  }
  function webRecord(parent,kind,data) {
    if(kind==='orders') {
      const products=element('div',panelFor(parent,T('Ordered products & services','Produits et services commandés'),'orders'),{class:'detail-body'});
      itemTable(products,data.items);
      describe(products,[[T('Subtotal','Sous-total'),data.subtotal==null?null:money(data.subtotal)],
        [T('Discount','Rabais'),data.discountTotal==null?null:money(data.discountTotal)],[T('Shipping','Livraison'),data.shipping==null?null:money(data.shipping)],
        ...(data.taxLines||[]).map(row=>[row.label,money(row.amount)]),[T('Total','Total'),money(data.total)]]);
      const address=data.address||{};
      if(Object.values(address).some(Boolean))describe(products,[[T('Delivery address','Adresse de livraison'),[address.line1,address.line2,address.city,address.province,address.postal,address.country].filter(Boolean).join(', ')]]);
      if(data.phone)element('a',products,{href:'tel:'+String(data.phone).replace(/[^0-9+]/g,''),class:'button',text:T('Call customer','Appeler le client')});
      if(data.crmQuoteId&&allowed('leads'))button(products,T('Open original quote','Ouvrir le devis original'),()=>openRecordRoute('quote',data.crmQuoteId,{key:'quotes'}),{icon:'quotes'});
      orderCommunication(parent,data);
      refundPanel(parent,'order',data);
      if(currentUser.role==='admin'){
        const box=element('div',panelFor(parent,T('Reporting classification','Classification des rapports'),'settings'),{class:'detail-body'});
        element('p',box,{class:'dim',text:T('Test classification affects reporting only, not refunds or the Stripe environment.','La classification test affecte seulement les rapports, pas les remboursements ni l’environnement Stripe.')});
        const status=element('p',box,{role:'status'});
        const toggle=button(box,data.isTest?T('Remove manual test flag','Retirer le marqueur test manuel'):T('Mark as test order','Marquer comme commande test'),()=>submit(toggle,status,async()=>{
          if(!confirm(T('Change this order’s reporting classification?','Modifier la classification de cette commande ?')))return;
          await api('/api/crm/business/orders/'+encodeURIComponent(data.id)+'/test','PATCH',{isTest:!data.isTest,expectedUpdatedAt:data.updatedAt||''});await refreshWorkspace();
        }));
      }
      const {grid,result,actions}=editorForm(parent,T('Order fulfillment','Traitement de la commande'),'orders');
      const status=choices(grid,T('Order status','Statut de la commande'),['en attente de paiement','payée','préparation','expédiée','livrée','annulée','remboursée'],data.status);
      const carrier=field(grid,T('Carrier','Transporteur'),{value:data.tracking?.carrier,attrs:{maxlength:'80'}});
      const number=field(grid,T('Tracking number','Numéro de suivi'),{value:data.tracking?.number,attrs:{maxlength:'100'}});
      const url=field(grid,T('Tracking URL','Lien de suivi'),{value:data.tracking?.url,attrs:{type:'url',maxlength:'500'}});
      const eta=field(grid,T('Estimated delivery','Livraison estimée'),{value:data.tracking?.estimatedDelivery,attrs:{type:'date'}});
      const cancelNote=field(grid,T('Cancellation note (if cancelling)','Motif d’annulation (si applicable)'),{tag:'textarea',attrs:{rows:'2',maxlength:'500'}});
      const update=button(actions,T('Save order update','Enregistrer la commande'),()=>submit(update,result,async()=>{
        if(status.value==='annulée'&&!confirm(T('Cancel this order?','Annuler cette commande?')))return;
        await api('/api/admin/orders/'+encodeURIComponent(data.id)+'/status','PUT',{
          expectedUpdatedAt:data.updatedAt||'',status:status.value,tracking:{carrier:carrier.value,number:number.value,url:url.value,estimatedDelivery:eta.value},...(status.value==='annulée'&&{cancelNote:cancelNote.value}),
        });
        await refreshWorkspace();
      }),{class:'button primary'});
      const history=element('div',panelFor(parent,T('Order history','Historique de la commande'),'tasks'),{class:'detail-body'});
      for(const row of data.history||[])describe(history,[[date(row.at),[word(row.from),word(row.to),row.by].filter(Boolean).join(' · ')]]);
      if(!data.history?.length)element('p',history,{class:'dim',text:T('No status changes recorded.','Aucun changement de statut consigné.')});
    }
    if(kind==='support') {
      const panel=panelFor(parent,T('Conversation','Conversation'),'inbox');
      describe(panel,[[T('Department','Service'),serviceNames()[data.department]],[T('Reply from','Expéditeur'),data.sender],[T('Assigned to','Responsable'),data.assignedTo||T('Unassigned','Sans responsable')]]);
      conversationRows(panel,data.messages);
      if(data.linkedOrder){
        const order=element('div',panelFor(parent,T('Related order','Commande associée'),'orders'),{class:'detail-body'});
        describe(order,[[T('Order','Commande'),data.linkedOrder.id],[T('Status','Statut'),word(data.linkedOrder.status)],[T('Payment','Paiement'),statusLabel(data.linkedOrder.paymentStatus)],[T('Total','Total'),money(data.linkedOrder.total)]]);
        itemTable(order,data.linkedOrder.items);
        if(allowed('orders'))button(order,T('Manage order','Gérer la commande'),()=>openRecordRoute('orders',data.linkedOrder.id,{key:'orders'}),{icon:'orders'});
      }
      supportReply(parent,data);
      for(const row of data.notes||[])describe(parent,[[date(row.at)||T('Private note','Note privée'),row.body]]);
      if(data.canWork===false){element('p',parent,{class:'dim',text:T('This case is assigned to another employee.','Cette demande est assignée à un autre employé.')});return;}
      const {grid,form,result,actions}=editorForm(parent,T('Service request','Demande de service'),'support');
      let department,owner,ownersReady=true;
      if(currentUser.role==='admin'){
        department=field(grid,T('Department','Service'),{tag:'select'});
        for(const [key,name] of Object.entries(serviceNames()))element('option',department,{value:key,text:name});
        department.value=data.department;
        owner=field(grid,T('Assigned to','Responsable'),{tag:'select'});
        async function loadOwners(){
          ownersReady=false;owner.disabled=true;
          owner.replaceChildren();element('option',owner,{value:'',text:T('Unassigned','Sans responsable')});
          const selected=department.value;
          try{const people=await api('/api/crm/support/assignees?department='+encodeURIComponent(selected));
            if(!owner.isConnected||selected!==department.value)return;
            for(const person of people)element('option',owner,{value:person.email,text:person.name});
            if(selected===data.department&&data.assignedTo&&!people.some(person=>person.email===data.assignedTo))
              element('option',owner,{value:data.assignedTo,text:data.assignedTo+' — '+T('Unavailable','Indisponible')});
            owner.value=selected===data.department?data.assignedTo||'':'';
            ownersReady=true;owner.disabled=false;
          }catch(error){text(result,error.message);}
        }
        department.onchange=()=>void loadOwners();void loadOwners();
      }else if(!data.assignedTo)button(actions,T('Assign to me','M’attribuer'),event=>submit(event.currentTarget,result,async()=>{
        await api('/api/admin/support-requests/'+encodeURIComponent(data.id),'PATCH',{expectedUpdatedAt:data.updatedAt||'',assignedTo:currentUser.email});
        await refreshWorkspace();
      }));
      const status=choices(grid,T('Status','Statut'),['nouvelle','en cours','répondue','fermée'],data.status);
      const priority=choices(grid,T('Priority','Priorité'),['low','normal','high','urgent'],data.priority||'normal');
      const save=button(actions,T('Save case changes','Enregistrer les modifications'),()=>submit(save,result,async()=>{
        if(!ownersReady)throw new Error(T('Wait for the assignee list to load.','Attendez le chargement des responsables.'));
        await api('/api/admin/support-requests/'+encodeURIComponent(data.id),'PATCH',{
          expectedUpdatedAt:data.updatedAt||'',status:status.value,
          priority:priority.value,...(department&&{department:department.value,assignedTo:owner.value}),
        });
        await refreshWorkspace();
      }),{class:'button primary'});
      const note=field(form,T('Private service note','Note de service privée'),{tag:'textarea',attrs:{rows:'2',maxlength:'2400'}});
      const add=button(form,T('Add private note','Ajouter une note privée'),()=>submit(add,result,async()=>{
        await api('/api/admin/support-requests/'+encodeURIComponent(data.id)+'/note','POST',{
          expectedUpdatedAt:data.updatedAt||'',note:note.value,
        });
        await refreshWorkspace();
      }));
    }
    if(kind==='events'&&allowed('events')){
      const {grid,result,actions}=editorForm(parent,T('Event operations','Gestion de l’événement'),'calendar');
      const values=['nouvelle','en étude','contactée','devis préparé','paiement prêt','fermée'];
      if(data.status&&!values.includes(data.status))values.push(data.status);
      const status=choices(grid,T('Request status','Statut de la demande'),values,data.status);
      const note=field(grid,T('Internal note','Note interne'),{tag:'textarea',value:data.adminNote,attrs:{rows:'2',maxlength:'3000'}});
      const save=button(actions,T('Save event update','Enregistrer l’événement'),()=>submit(save,result,async()=>{
        await api('/api/admin/event-requests/'+encodeURIComponent(data.id),'PATCH',{
          expectedUpdatedAt:data.updatedAt||'',status:status.value,adminNote:note.value,
        });
        await openWebsite('events',data.id,data.eventType);
      }),{class:'button primary'});
      if(data.hasAgreement&&data.quotePaymentStatus==='paid'&&!data.quoteConfirmedAt&&currentUser.role==='admin') {
        const confirmButton=button(actions,T('Confirm event','Confirmer l’événement'),()=>submit(confirmButton,result,async()=>{
          if(!confirm(T('Confirm the paid event?','Confirmer cet événement payé?')))return;
          await api('/api/admin/event-requests/'+encodeURIComponent(data.id)+'/agreement-confirmation','POST',{expectedUpdatedAt:data.updatedAt||''});
          await openWebsite('events',data.id,data.eventType);
        }));
      }
    }
  }

  window.ARTYOperations={tasks:taskPanel,taskEditor,record:recordDetail,inbox,calendar,webRecord,refundPanel,paidQuoteOrder};
})();
