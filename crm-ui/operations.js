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

  function webRecord(parent,kind,data) {
    if(kind==='orders') {
      const {grid,result,actions}=editorForm(parent,T('Order fulfillment','Traitement de la commande'),'orders');
      const status=choices(grid,T('Order status','Statut de la commande'),['en attente de paiement','payée','préparation','expédiée','livrée','annulée','remboursée'],data.status);
      const carrier=field(grid,T('Carrier','Transporteur'),{value:data.tracking?.carrier,attrs:{maxlength:'80'}});
      const number=field(grid,T('Tracking number','Numéro de suivi'),{value:data.tracking?.number,attrs:{maxlength:'100'}});
      const url=field(grid,T('Tracking URL','Lien de suivi'),{value:data.tracking?.url,attrs:{type:'url',maxlength:'500'}});
      const update=button(actions,T('Save order update','Enregistrer la commande'),()=>submit(update,result,async()=>{
        if(status.value==='annulée'&&!confirm(T('Cancel this order?','Annuler cette commande?')))return;
        await api('/api/admin/orders/'+encodeURIComponent(data.id)+'/status','PUT',{
          expectedUpdatedAt:data.updatedAt||'',status:status.value,tracking:{carrier:carrier.value,number:number.value,url:url.value},
        });
        await openWebsite('orders',data.id,data.id);
      }),{class:'button primary'});
      for(const row of data.history||[])describe(parent,[[date(row.at),word(row.to)]]);
      for(const row of data.refunds||[])describe(parent,[[T('Refund','Remboursement'),money(row.amount)+' · '+word(row.status)]]);
    }
    if(kind==='support') {
      const panel=panelFor(parent,T('Conversation','Conversation'),'inbox');
      describe(panel,[[T('Department','Service'),serviceNames()[data.department]],[T('Reply from','Expéditeur'),data.sender],[T('Assigned to','Responsable'),data.assignedTo||T('Unassigned','Sans responsable')]]);
      for(const message of data.messages||[]){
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
        if(message.delivery)element('small',copy,{text:({sent:T('Email sent','Courriel envoyé'),disabled:T('Email not sent (staging)','Courriel non envoyé (préproduction)'),pending:T('Delivery pending','Envoi en attente'),failed:T('Email failed — review before retrying','Échec d’envoi — vérifier avant de réessayer'),not_configured:T('Email not configured','Courriel non configuré')})[message.delivery]||message.delivery});
      }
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
      const reply=field(grid,T('Reply to customer','Réponse au client'),{tag:'textarea',wide:true,attrs:{rows:'3',maxlength:'2400'}});
      const save=button(actions,T('Save update','Enregistrer'),()=>submit(save,result,async()=>{
        const message=reply.value.trim();
        if(!ownersReady)throw new Error(T('Wait for the assignee list to load.','Attendez le chargement des responsables.'));
        if(message&&(data.department==='review'||department&&department.value!==data.department))throw new Error(T('Save the department change before replying.','Enregistrez le changement de service avant de répondre.'));
        if(message&&!confirm(T('Send this reply from ','Envoyer cette réponse depuis ')+data.sender+'?'))return;
        const updated=await api('/api/admin/support-requests/'+encodeURIComponent(data.id),'PATCH',{
          expectedUpdatedAt:data.updatedAt||'',status:message&&status.value==='nouvelle'?'répondue':status.value,
          priority:priority.value,...(department&&{department:department.value,assignedTo:owner.value}),...(message&&{adminReply:message}),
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

  window.ARTYOperations={tasks:taskPanel,taskEditor,record:recordDetail,inbox,calendar,webRecord};
})();
