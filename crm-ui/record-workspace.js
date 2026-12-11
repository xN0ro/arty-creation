'use strict';

(() => {
  const tabs=()=>[
    ['overview',T('Overview','Vue d’ensemble')],['activity',T('Activity','Activité')],
    ['opportunities',T('Opportunities','Opportunités')],['quotes',T('Quotes & agreements','Devis et ententes')],
    ['orders',T('Orders & events','Commandes et événements')],['files',T('Files','Fichiers')],
  ];
  const names=()=>({
    company:T('Company','Entreprise'),contact:T('Contact','Contact'),lead:T('Lead','Prospect'),
    opportunity:T('Opportunity','Opportunité'),call:T('Call','Appel'),note:T('Note','Note'),
    email:T('Email','Courriel'),meeting:T('Meeting','Rencontre'),quote:T('Quote','Devis'),
    changed:T('Record updated','Dossier modifié'),state:T('Stage changed','Étape modifiée'),
    pipelineStage:T('Pipeline stage changed','Étape de filière modifiée'),created:T('Record created','Dossier créé'),
    assigned:T('Owner assigned','Responsable attribué'),archived:T('Archived','Archivé'),
  });
  let pendingQuote;
  const empty=(parent,label)=>element('p',parent,{class:'empty',text:label});
  const timestamp=value=>value?new Intl.DateTimeFormat(T('en-CA','fr-CA'),{dateStyle:'medium',timeStyle:'short'}).format(new Date(value)):'';
  const refreshRecord=()=>refreshWorkspace();
  const loadRecord=(id,params=new URLSearchParams())=>api(salesPath+'/records/'+id+(params.size?'?'+params:''));
  const loadContext=record=>record.archived?Promise.resolve({}):api(salesPath+'/records/'+record.id+'/workspace');
  const linkedSales=(row,options={})=>openRecordRoute(row.kind,row.id,{replace:true,...options});
  const group=(host,heading,glyph,rows,activate,options)=>links(host,heading,glyph,rows,activate,options);

  function sheet(host,title,glyph){
    return element('div',panelFor(host,title,glyph),{class:'detail-body'});
  }
  function problem(host){return element('p',host,{class:'notice',role:'alert'});}
  async function run(control,status,work){
    if(control.disabled)return;
    control.disabled=true;
    text(status,'');
    try{await work();}catch(error){text(status,error.message);}
    finally{control.disabled=false;}
  }

  function recordTabs(host,detail,active){
    const nav=element('nav',host,{class:'record-tabs workspace-tabs','aria-label':T('Record sections','Sections du dossier')});
    for(const [key,label] of tabs()){
      const params=new URLSearchParams(routeParams);
      params.set('detail',key);
      params.delete('thread');
      const link=element('a',nav,{href:routeURL(section,params),text:label,'aria-current':key===active?'page':null});
      link.onclick=event=>{
        if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
        event.preventDefault();
        void openRecordRoute(detail.kind,detail.id,{tab:key,replace:true});
      };
    }
  }

  function editRecord(record){
    const body=openDialog(T('Edit record','Modifier le dossier'));
    body.classList.add('crm-sales','compact-editor');
    api(salesPath+'/team').then(team=>{
      if(body.isConnected)window.ARTYSales.edit(body,record,{team,saved:async()=>{dialog.close();await refreshWorkspace();}});
    }).catch(error=>text(problem(body),error.message));
  }

  function create(kind,defaults={}){
    const body=openDialog(T('New record','Nouveau dossier')+' · '+(names()[kind]||kind));
    body.classList.add('crm-sales','compact-editor');
    const status=problem(body);
    api(salesPath+'/team').then(team=>{
      if(!body.isConnected)return;
      window.ARTYSales.edit(body,null,{kind,team,quick:true,defaults,company:defaults.company,contact:defaults.contact,saved:async saved=>{
        let stageError;
        if(kind==='opportunity'&&defaults.pipeline){
          try{
            const {pipelines}=await api(salesPath+'/pipelines');
            const pipeline=pipelines.find(row=>row.id===defaults.pipeline);
            const stage=pipeline?.stages.find(row=>!['won','lost'].includes(row.id));
            if(stage)await api(salesPath+'/records/'+saved.id+'/pipeline','PATCH',{
              pipeline:pipeline.id,stage:stage.id,automatic:true,revision:saved.revision,
            });
          }catch(error){stageError=error;}
        }
        dialog.close();
        if(typeof defaults.onSaved==='function')return defaults.onSaved(saved);
        if(defaults.after)await useOpportunity(saved.id,defaults.after,defaults.day);
        else await openRecordRoute(defaults.pipeline?'pipeline':kind,saved.id);
        await refreshWorkspace();
        if(stageError)text(problem(drawer.querySelector('.drawer-content')||view),stageError.message);
      }});
    }).catch(error=>text(status,error.message));
  }

  function useOpportunity(id,action,day){
    if(action==='newQuote')return openRecordRoute('pipeline',id,{tab:'newQuote',replace:drawer.open});
    return openRecordRoute('mail',id,{tab:action,thread:day,replace:drawer.open});
  }

  function pickOpportunity(action,day,options={}){
    if(action==='newQuote')return pickLead(options);
    const body=openDialog(T('Choose an opportunity','Choisir une opportunité'));
    const form=element('form',body,{class:'workspace-toolbar'});
    const query=field(form,T('Search opportunities','Rechercher les opportunités'),{attrs:{type:'search',maxlength:120}});
    element('button',form,{type:'submit',class:'button',text:T('Search','Rechercher')});
    const results=element('div',body,{class:'rows'});
    const status=problem(body);
    let epoch=0;
    async function load(){
      const request=++epoch;
      results.replaceChildren();
      const progress=loading(results);
      try{
        const rows=options.opportunities?options.opportunities.filter(row=>row.name.toLowerCase().includes(query.value.trim().toLowerCase())):
          (await api(salesPath+'/records?kind=opportunity&q='+encodeURIComponent(query.value))).records;
        if(request!==epoch||!body.isConnected)return;
        if(!rows.length)empty(results,T('No opportunities match.','Aucune opportunité trouvée.'));
        for(const row of rows)item(results,{title:row.name},()=>{
          dialog.close();void useOpportunity(row.id,action,day);
        },'opportunity');
      }catch(error){if(request===epoch)text(status,error.message);}
      finally{progress.remove();}
    }
    form.onsubmit=event=>{event.preventDefault();void load();};
    button(body,T('New opportunity','Nouvelle opportunité'),()=>create('opportunity',{...options.defaults,after:action,day}),{icon:'add'});
    query.focus();
    void load();
  }

  function pickLead(options={}){
    const host=openDialog(T('Select a lead for the quote','Sélectionner un prospect pour le devis'));
    const form=element('form',host,{class:'workspace-toolbar'});
    const category=field(form,T('Lead category','Catégorie du prospect'),{tag:'select'});
    for(const [value,label] of [['event',T('Customer Leads','Prospects clients')],['product',T('Wholesale','Vente en gros')],['partnership',T('Partnerships','Partenariats')]])element('option',category,{value,text:label});
    category.value=['event','product','partnership'].includes(options.category)?options.category:'event';
    const search=field(form,T('Search customer, lead or request','Rechercher un client, prospect ou demande'),{attrs:{type:'search',maxlength:100}});
    element('button',form,{type:'submit',class:'button',text:T('Search','Rechercher')});
    const results=element('div',host,{class:'rows'}),status=problem(host);
    let epoch=0,page=1,busy=false;
    async function selectLead(row,control){
      if(busy)return;busy=true;
      try{await run(control,status,async()=>{
        let detail;
        if(row.eventId)detail={kind:'events',id:String(row.eventId),tab:'newQuote'};
        else if(row.manualId){
          const saved=await api(salesPath+'/legacy','POST',{kind:'manual',id:String(row.manualId),prepareRequest:true});
          detail={kind:'opportunity',id:saved.id,tab:'newQuote'};
        }else if(row.kind==='lead'){
          await api(salesPath+'/records/'+encodeURIComponent(row.id)+'/convert','POST',{revision:row.revision,prepareLead:true});
          detail={kind:'lead',id:row.id,tab:'newQuote'};
        }else detail={kind:'opportunity',id:row.id,tab:'newQuote'};
        dialog.close();await navigate('pipelines',false,detail,{params:{pipeline:category.value}});
      });}finally{busy=false;}
    }
    async function load(){
      const request=++epoch;results.replaceChildren();text(status,'');
      const pending=loading(results);
      try{
        const data=await api(salesPath+'/pipelines/'+encodeURIComponent(category.value)+'/board?'+new URLSearchParams({requests:'1',q:search.value.trim(),page}));
        if(request!==epoch||!host.isConnected)return;
        const closed=new Set((data.stages||[]).filter(s=>s.outcome!=='open').map(s=>s.id));
        const rows=(data.records||[]).filter(row=>!closed.has(row.pipelineStage)&&!['won','lost','booked','signed','closed','ended'].includes(row.pipelineStage)&&!['won','lost'].includes(row.details?.stage));
        if(!rows.length)empty(results,T('No matching active leads. Create a lead first if needed.','Aucun prospect actif correspondant. Créez un prospect au besoin.'));
        for(const row of rows){
          const control=element('button',results,{class:'row-button',type:'button'});
          icon('lead',control);const copy=element('span',control,{class:'row-main'});
          element('strong',copy,{text:row.name});
          element('small',copy,{text:[row.customerName,row.details?.email,row.reference].filter(Boolean).join(' · ')});
          control.onclick=()=>void selectLead(row,control);
        }
        const paging=element('div',results,{class:'actions'});
        if(page>1)button(paging,T('Previous','Précédent'),()=>{page--;void load();});
        if(data.more)button(paging,T('Next','Suivant'),()=>{page++;void load();});
      }catch(error){if(request===epoch)text(status,error.message);}finally{pending.remove();}
    }
    form.onsubmit=e=>{e.preventDefault();page=1;void load();};
    category.onchange=()=>{page=1;void load();};
    button(host,T('Create a new lead first','Créer d’abord un prospect'),()=>window.ARTYEventWorkspace.createRequest({lead:true,quote:true,category:category.value}),{icon:'add'});
    search.focus();void load();
  }
  async function mountLeadPage(host,detail,lead){
    const info=lead.details||{},page=element('div',host,{class:'event-workspace opportunity-workspace stack'});
    const hero=element('section',page,{class:'event-hero'});
    element('h2',hero,{text:lead.name});
    element('span',hero,{class:'pill event-status',text:lead.archived?T('Archived','Archivé'):info.interest?T('Request received','Demande reçue'):T('New lead','Nouveau prospect')});
    const actions=element('div',hero,{class:'event-quick actions'}),notice=problem(hero);
    const go=tab=>openRecordRoute('lead',lead.id,{tab,replace:true});
    async function prepare(tab,attachContact=false){
      await api(salesPath+'/records/'+encodeURIComponent(lead.id)+'/convert','POST',{revision:lead.revision,prepareLead:true,attachContact});
      await go(tab);
    }
    if(!lead.archived){
      button(actions,T('Edit lead','Modifier le prospect'),()=>go('edit'),{icon:'settings'});
      button(actions,T('New quote','Nouveau devis'),event=>run(event.currentTarget,notice,()=>prepare('newQuote')),{icon:'quotes',class:'button primary'});
      if(info.email)button(actions,T('Email','Courriel'),event=>run(event.currentTarget,notice,()=>prepare('compose',true)),{icon:'inbox'});
      if(info.phone){
        button(actions,T('Call','Appeler'),()=>go('call'),{icon:'phone'});
        button(actions,T('SMS','SMS'),()=>go('sms'),{icon:'sms'});
      }
      button(actions,T('Add note','Ajouter une note'),()=>log(lead,'note',{}),{icon:'tasks'});
      button(actions,T('Follow-up','Suivi'),()=>window.ARTYOperations.taskEditor({linked:lead,refresh:refreshWorkspace,followup:true}),{icon:'calendar'});
    }
    const body=element('div',page,{class:'stack event-body'});
    if(detail.tab==='edit'&&!lead.archived){
      const panel=sheet(body,T('Edit lead details','Modifier les détails du prospect'),'lead'),team=await api(salesPath+'/team');
      if(host.isConnected){panel.classList.add('crm-sales','compact-editor');window.ARTYSales.edit(panel,lead,{team,saved:()=>go('overview')});}
      return;
    }
    if(['sms','call'].includes(detail.tab)&&!lead.archived){
      button(body,T('Back to overview','Retour à la vue d’ensemble'),()=>go('overview'));
      return window.ARTYPhone.mountRequest(body,lead,detail.tab);
    }
    const columns=element('div',body,{class:'event-columns'}),main=element('div',columns,{class:'stack event-main'}),side=element('aside',columns,{class:'stack event-side'});
    const request=sheet(main,T('Request details','Détails de la demande'),'quotes');
    element('p',request,{text:info.interest||T('No specific request yet.','Aucune demande précise pour le moment.')});
    if(info.notes)element('p',request,{class:'event-message',text:info.notes});
    describe(sheet(side,T('Customer','Client'),'contact'),[[T('Name','Nom'),lead.name],[T('Email','Courriel'),info.email||'—'],[T('Phone','Téléphone'),info.phone||'—'],[T('Owner','Responsable'),lead.owner?.name]]);
    timeline(sheet(main,T('Activity history','Historique des activités'),'tasks'),lead,{});
    if(!lead.archived)await window.ARTYOperations.tasks(main,{record:lead,mine:false,compact:false});
  }
  async function mountLegacyLeadPage(host,detail,lead){
    const page=element('div',host,{class:'event-workspace opportunity-workspace stack'}),hero=element('section',page,{class:'event-hero'});
    element('h2',hero,{text:lead.title||lead.name});
    element('span',hero,{class:'pill event-status',text:T('Lead','Prospect')+' · '+window.ARTYSales.word(lead.status)});
    const actions=element('div',hero,{class:'event-quick actions'}),notice=problem(hero);
    async function prepare(tab,attachContact=false){
      await api(salesPath+'/legacy','POST',{kind:'manual',id:String(lead.id),prepareRequest:true,attachContact});
      await openRecordRoute('leads',detail.id,{tab,replace:true});
    }
    for(const [label,tab,glyph,contact] of [[T('Edit lead','Modifier le prospect'),'edit','settings',false],[T('New quote','Nouveau devis'),'newQuote','quotes',false],
      [T('Email','Courriel'),'compose','inbox',true],[T('Call','Appeler'),'call','phone',true],[T('SMS','SMS'),'sms','sms',true]]){
      if(tab==='compose'&&!lead.email||['call','sms'].includes(tab)&&!lead.phone)continue;
      button(actions,label,event=>run(event.currentTarget,notice,()=>prepare(tab,contact)),{icon:glyph});
    }
    describe(sheet(page,T('Customer & request','Client et demande'),'contact'),[[T('Name','Nom'),lead.name],[T('Email','Courriel'),lead.email],[T('Phone','Téléphone'),lead.phone],[T('Owner','Responsable'),lead.owner],[T('Notes','Notes'),lead.message]]);
    const history=sheet(page,T('Original activity','Activité originale'),'tasks');
    for(const entry of lead.activities||[])describe(history,[[date(entry.at||entry.createdAt),entry.note||entry.outcome||entry.type]]);
  }

  function composeQuote(id,url){
    pendingQuote={id,url};
    if(view.querySelector('.opportunity-workspace'))return openRecordRoute('opportunity',id,{tab:'compose',replace:true});
    return openRecordRoute('mail',id,{tab:'compose',replace:drawer.open});
  }

  function log(record,method,context){
    const body=openDialog(method==='call'?T('Log a call','Consigner un appel'):T('Add a note','Ajouter une note'));
    const form=element('form',body,{class:'stack'});
    let opportunity;
    if(method==='call'&&record.kind!=='opportunity'&&context.opportunities?.length){
      opportunity=field(form,T('Related opportunity','Opportunité associée'),{tag:'select'});
      element('option',opportunity,{value:'',text:T('Record a general call','Consigner un appel général')});
      for(const row of context.opportunities)element('option',opportunity,{value:row.id,text:row.name});
      if(context.opportunities.length===1)opportunity.value=context.opportunities[0].id;
    }
    const memo=field(form,T('Details','Détails'),{tag:'textarea',attrs:{required:'',rows:4,maxlength:4000}});
    const status=problem(form);
    const save=element('button',form,{type:'submit',class:'button primary',text:T('Save activity','Enregistrer l’activité')});
    form.onsubmit=event=>{
      event.preventDefault();
      void run(save,status,async()=>{
        await api(salesPath+'/records/'+record.id+'/history','POST',{
          method,body:memo.value,...(opportunity?.value&&{opportunityId:opportunity.value}),
        });
        dialog.close();
        await openRecordRoute(record.kind,record.id,{tab:'activity',replace:true});
        if(record.kind==='opportunity'||opportunity?.value)void refreshWorkspace();
      });
    };
    memo.focus();
  }

  function quickActions(host,record,context){
    if(record.archived)return;
    const actions=element('div',host,{class:'record-quick actions'});
    const defaults={company:record.kind==='company'?record:record.parents.find(row=>row.kind==='company'),
      contact:record.kind==='contact'?record:record.parents.find(row=>row.kind==='contact')};
    function act(action){
      const opportunities=context.opportunities||[];
      if(opportunities.length===1)return useOpportunity(opportunities[0].id,action);
      pickOpportunity(action,null,{opportunities,defaults});
    }
    button(actions,T('Send email','Envoyer un courriel'),()=>record.kind==='contact'?
      openRecordRoute('contactMail',record.id,{tab:'compose',replace:true}):act('compose'),{icon:'inbox',class:'button primary'});
    if((['contact','lead'].includes(record.kind)&&record.details.phone)||(record.kind==='opportunity'&&record.contactId)){
      for(const [mode,caption] of [['sms',T('Text','Texter')],['call',T('Call','Appeler')]])button(actions,caption,
        ()=>window.ARTYPhone.open(record,mode).catch(error=>text(problem(host),error.message)),{icon:mode==='call'?'phone':'sms'});
    }
    button(actions,T('Log call','Consigner un appel'),()=>log(record,'call',context),{icon:'contact'});
    button(actions,T('Add task','Ajouter une tâche'),()=>window.ARTYOperations.taskEditor({linked:record,refresh:refreshRecord}),{icon:'tasks'});
    button(actions,T('Schedule meeting','Planifier une rencontre'),()=>act('schedule'),{icon:'calendar'});
    button(actions,T('Create opportunity','Créer une opportunité'),()=>create('opportunity',defaults),{icon:'opportunity'});
    button(actions,T('Prepare quote','Préparer un devis'),()=>act('newQuote'),{icon:'quotes'});
    button(actions,T('Add note','Ajouter une note'),()=>log(record,'note',context));
  }

  function recommendation(host,next,record){
    if(!next)return;
    const copy={
      contact:[T('Contact the customer','Contacter le client'),T('No outreach is recorded yet.','Aucune démarche n’est encore consignée.')],
      waiting:[T('Set a follow-up','Prévoir un suivi'),T('Outreach is recorded. A customer reply has not been recorded.','Une démarche est consignée. Aucune réponse client n’est consignée.')],
      overdue:[T('Follow up today','Effectuer le suivi aujourd’hui'),T('The opportunity’s follow-up date has passed.','La date de suivi de l’opportunité est dépassée.')],
      reply:[T('Reply to the customer','Répondre au client'),T('A customer reply arrived after the last recorded outreach.','Une réponse client est arrivée après la dernière démarche consignée.')],
      completeDraft:[T('Complete the quote draft','Terminer le brouillon du devis'),T('A proposal draft is ready to review.','Un brouillon de proposition est à réviser.')],
      proposal:[T('Prepare a proposal','Préparer une proposition'),T('The current stage is ready for a proposal.','L’étape actuelle permet de préparer une proposition.')],
      quoteSent:[T('Review the sent quote','Vérifier le devis envoyé'),T('The customer’s decision is still outstanding.','La décision du client est toujours attendue.')],
      quoteViewed:[T('Follow up on the viewed quote','Faire un suivi sur le devis consulté'),T('The proposal was opened. The customer has not accepted it.','La proposition a été ouverte. Le client ne l’a pas acceptée.')],
      revise:[T('Review requested changes','Examiner les modifications demandées'),T('The customer asked for changes to the quote.','Le client a demandé des modifications au devis.')],
      payment:[T('Review payment status','Vérifier le statut du paiement'),T('The quote was accepted. Verified payment is still pending.','Le devis est accepté. Le paiement vérifié est toujours attendu.')],
      renewQuote:[T('Review the expired quote','Vérifier le devis expiré'),T('The current proposal has expired.','La proposition actuelle est expirée.')],
      meeting:[T('Review the scheduled meeting','Vérifier la rencontre planifiée'),T('A meeting is on your calendar.','Une rencontre figure dans votre calendrier.')],
      confirmEvent:[T('Confirm event details','Confirmer les détails de l’événement'),T('Payment has been verified. The event still needs confirmation.','Le paiement est vérifié. L’événement doit être confirmé.')],
      prepareEvent:[T('Prepare the event','Préparer l’événement'),T('Payment is verified and the event is confirmed.','Le paiement est vérifié et l’événement est confirmé.')],
      eventComplete:[T('Create a post-event follow-up','Créer un suivi après l’événement'),T('An employee recorded that the event was completed.','Un membre de l’équipe a consigné la fin de l’événement.')],
    }[next.code];
    if(!copy)return;
    const target=next.target;
    const panel=element('section',host,{class:'next-action sheet'});
    icon('next',panel);
    const body=element('div',panel);
    element('h2',body,{text:T('Next action','Prochaine action')});
    element('p',body,{text:copy[1]});
    if(next.at)element('small',body,{class:'dim',text:[next.recordId!==record.id&&next.recordName,date(next.at)].filter(Boolean).join(' · ')});
    button(panel,copy[0],()=>{
      if(target.action==='task')return window.ARTYOperations.taskEditor({linked:{id:next.recordId,kind:next.recordKind,name:next.recordName},refresh:refreshRecord,followup:true});
      if(target.action==='quote')return next.recordKind==='opportunity'?useOpportunity(next.recordId,'newQuote'):pickOpportunity('newQuote');
      if(target.action==='contact'){
        if(next.recordKind==='contact')return openRecordRoute('contactMail',next.recordId,{tab:'compose',replace:true});
        if(next.recordKind==='opportunity'&&record.contactId)return useOpportunity(next.recordId,'compose');
        return log({...record,id:next.recordId,kind:next.recordKind},'call',{});
      }
      if(target.kind==='phone')return navigate('sms',true,null,{params:{conversation:target.id,medium:'phone'}});
      if(target.thread)return navigate('inbox',true,null,{params:{conversation:target.thread,medium:'mail',emailRecord:target.id,
        contactOnly:target.kind==='contactMail'?'1':''}});
      return openRecordRoute(target.kind,target.id,{replace:true,tab:target.action==='calendar'?'calendar':target.thread?'mail':undefined,thread:target.thread});
    },{class:'button'});
  }

  function timeline(host,record,context,websiteData){
    const activity=[
      ...(record?.history||[]).map(row=>({at:row.happened_at,title:names()[row.action]||window.ARTYSales.word(row.action),
        detail:row.value,actor:row.actor})),
      ...(context.meetings||[]).map(row=>({at:row.startsAt,title:names().meeting,detail:row.title,
        open:()=>openRecordRoute('mail',row.opportunityId,{tab:'calendar',replace:true})})),
      ...(context.quotes||[]).flatMap(row=>[
        [row.date,T('Quote created','Devis créé')],[row.issuedAt,T('Quote sent','Devis envoyé')],
        [row.decidedAt,row.status==='accepted'?T('Quote accepted','Devis accepté'):T('Quote decision','Décision sur le devis')],
      ].filter(([at])=>at).map(([at,title])=>({at,title,detail:row.title,
        open:()=>openRecordRoute('quote',row.id,{replace:true})}))),
      ...(context.email||[]).map(row=>({at:row.date,title:names().email,detail:row.subject,
        open:()=>openRecordRoute('mail',row.opportunityId,{tab:'mail',thread:row.id,replace:true})})),
      ...(websiteData?.timeline||[]).map(row=>({at:row.at,title:row.label||statusLabel(row.status)||row.type,detail:row.detail})),
    ].filter(row=>row.at).sort((a,b)=>new Date(b.at)-new Date(a.at));
    if(!activity.length)return empty(host,T('No activity recorded yet.','Aucune activité consignée pour le moment.'));
    const list=element('ol',host,{class:'activity-timeline sheet'});
    for(const row of activity){
      const item=element('li',list);
      const head=element('div',item,{class:'activity-heading'});
      if(row.open)button(head,row.title,row.open,{class:'text-button'});
      else element('strong',head,{text:row.title});
      element('time',head,{datetime:row.at,text:timestamp(row.at)});
      if(row.actor)element('small',item,{text:row.actor});
      if(row.detail)element('p',item,{text:row.detail});
    }
    if(record?.moreHistory)button(host,T('Older activity','Activités antérieures'),event=>{
      const control=event.currentTarget;
      const page=Number(control.dataset.page||1)+1;
      const status=problem(host);
      void run(control,status,async()=>{
        const older=await loadRecord(record.id,new URLSearchParams({historyPage:page}));
        timeline(host,older,{});
        control.remove();
        const controls=host.querySelectorAll('button');
        if(older.moreHistory)controls[controls.length-1].dataset.page=page;
      });
    });
  }

  function commerce(host,data){
    if(!data)return empty(host,T('No linked website customer is available.','Aucun client Web lié n’est accessible.'));
    group(host,T('Orders','Commandes'),'orders',data.orders||[],canOpen('orders')?row=>openRecordRoute('orders',row.id,{replace:true}):null,
      {map:row=>({...row,title:row.id,subtitle:statusLabel(row.paymentStatus),badge:money(row.total),date:row.createdAt})});
    group(host,T('Events','Événements'),'calendar',data.events||[],canOpen('events')?row=>openRecordRoute('events',row.id,{replace:true}):null,
      {map:row=>({...row,title:row.eventType,date:row.preferredDate,badge:statusLabel(row.status)})});
    if(data.bookings?.length)group(host,T('Bookings','Réservations'),'calendar',data.bookings,null,{map:row=>({...row,title:row.eventName})});
  }

  function tools(host,record){
    const path=salesPath+'/records/'+record.id;
    const menu=element('details',host,{class:'record-tools sheet'});
    element('summary',menu,{text:T('Record management','Gestion du dossier')});
    const controls=element('div',menu,{class:'actions'});
    const status=problem(menu);
    const candidates=element('div',menu,{class:'stack'});
    if(!record.archived)button(controls,T('Edit details','Modifier les détails'),()=>editRecord(record),{icon:'settings'});
    if(!record.merged&&!record.converted)button(controls,record.archived?T('Restore','Restaurer'):T('Archive','Archiver'),event=>
      run(event.currentTarget,status,async()=>{
        await api(path+'/archive','PATCH',{archived:!record.archived,revision:record.revision});await refreshWorkspace();
      }));
    if(record.archived)return;
    if(record.kind==='lead'&&record.details.stage==='qualified')button(controls,T('Convert to opportunity','Convertir en opportunité'),event=>
      run(event.currentTarget,status,async()=>{
        const saved=await api(path+'/convert','POST',{revision:record.revision});
        await openRecordRoute('opportunity',saved.id,{replace:true});await refreshWorkspace();
      }));
    button(controls,T('Find duplicates','Rechercher les doublons'),event=>run(event.currentTarget,status,async()=>{
      const matches=await api(path+'/duplicates');
      candidates.replaceChildren();
      if(!matches.length)empty(candidates,T('No likely duplicates found.','Aucun doublon probable.'));
      for(const source of matches){
        const row=element('div',candidates,{class:'actions'});
        button(row,source.name,()=>linkedSales({...source,kind:record.kind}),{class:'text-button'});
        button(row,T('Merge into this record','Fusionner dans ce dossier'),event=>{
          if(!confirm(T('Keep this record and archive the duplicate?','Conserver ce dossier et archiver le doublon?')))return;
          void run(event.currentTarget,status,async()=>{
            await api(path+'/merge','POST',{sourceId:source.id,sourceRevision:source.revision,revision:record.revision});
            await refreshWorkspace();
          });
        });
      }
    }));
  }

  function files(host,record){
    const panel=sheet(host,T('Attachments','Pièces jointes'),'quotes');
    const status=problem(panel);
    for(const file of record.attachments)button(panel,file.name,event=>run(event.currentTarget,status,()=>
      window.ARTYSales.download('/records/'+record.id+'/attachments/'+file.id,file.name)));
    if(!record.attachments.length)empty(panel,T('No files attached.','Aucun fichier joint.'));
    if(record.archived)return;
    const form=element('form',panel,{class:'actions'});
    const file=field(form,T('Attach a file','Joindre un fichier'),{attrs:{type:'file',required:'',accept:'.pdf,.png,.jpg,.jpeg,.txt'}});
    const save=element('button',form,{type:'submit',class:'button primary',text:T('Upload file','Téléverser le fichier')});
    form.onsubmit=event=>{
      event.preventDefault();
      void run(save,status,async()=>{
        const attachment=file.files[0];
        if(attachment.size>2097152)throw new Error(T('Choose a file under 2 MB.','Choisissez un fichier de moins de 2 Mo.'));
        await api(salesPath+'/records/'+record.id+'/attachments','POST',{name:attachment.name,base64:await window.ARTYSales.readFile(attachment)});
        await refreshRecord();
      });
    };
  }

  function quotes(host,context){
    group(host,T('Quotes','Devis'),'quotes',context.quotes||[],
      row=>openRecordRoute('quote',row.id,{replace:true}),{map:row=>({...row,badge:window.ARTYSales.word(row.status)})});
    group(host,T('Agreements','Ententes'),'agreements',context.agreements||[],
      row=>openRecordRoute('agreement',row.opportunityId,{replace:true}),{map:row=>({...row,badge:window.ARTYSales.word(row.status),date:row.renewOn})});
    if(context.legacy?.kind==='event')button(host,T('Open event proposal','Ouvrir le devis événementiel'),
      ()=>openRecordRoute('events',String(context.legacy.id),{replace:true}),{icon:'quotes'});
  }

  async function linkedWebsite(record){
    if(!allowed('customers'))return null;
    const candidates=[record,...(record.parents||[])].filter(row=>row.kind==='contact');
    const people=await Promise.all(candidates.map(row=>row===record?row:loadRecord(row.id)));
    const email=people.find(row=>row.website?.email)?.website.email;
    if(!email)return null;
    try{return await api('/api/crm/website/customers/'+encodeURIComponent(email));}
    catch(error){if(error.status!==404)throw error;return null;}
  }

  async function relatedContacts(host,record,context){
    const rows=new Map([...record.parents,...record.related,...(context.related||[])].map(row=>[row.id,row]));
    group(host,T('Related contacts and companies','Contacts et entreprises associés'),'contact',
      [...rows.values()].filter(row=>['contact','company'].includes(row.kind)),linkedSales,
      {map:row=>({...row,title:row.name,subtitle:names()[row.kind]})});
    if(!record.moreLinks)return;
    const status=problem(host);
    button(host,T('More linked records','Autres dossiers associés'),event=>{
      const control=event.currentTarget;
      void run(control,status,async()=>{
        const page=Number(control.dataset.page||1)+1;
        const batch=await loadRecord(record.id,new URLSearchParams({linkPage:page}));
        for(const row of batch.related)item(host,{title:row.name,subtitle:names()[row.kind]},()=>linkedSales(row),row.kind);
        control.dataset.page=page;
        if(!batch.moreLinks)control.remove();
      });
    });
  }

  async function website(host,detail,title){
    const encoded=encodeURIComponent(detail.id);
    const customer=await api('/api/crm/website/customers/'+encoded);
    const related=customer.accountId&&allowed('leads')?
      await api(salesPath+'/website/'+encodeURIComponent(customer.accountId)+'/contacts'):[];
    text(title,customer.name||customer.email);
    const active=tabs().some(([key])=>key===detail.tab)?detail.tab:'overview';
    recordTabs(host,detail,active);
    const contexts=['activity','opportunities','quotes'].includes(active)?
      await Promise.all(related.map(row=>loadContext({...row,kind:'contact'}))):[];
    const combined=Object.fromEntries(['quotes','agreements','opportunities','meetings','email'].map(key=>[
      key,[...new Map(contexts.flatMap(value=>value[key]||[]).map(row=>[row.id||row.opportunityId,row])).values()],
    ]));
    if(active==='orders')return commerce(host,customer);
    if(active==='activity')return timeline(host,null,combined,customer);
    if(active==='quotes')return quotes(host,combined);
    if(active==='opportunities')return group(host,T('Opportunities','Opportunités'),'opportunity',combined.opportunities,
      row=>linkedSales({...row,kind:'opportunity'}),{map:row=>({...row,title:row.name})});
    if(active==='files')return group(host,T('Contacts with sales files','Contacts et fichiers de vente'),'contact',related,
      row=>linkedSales({...row,kind:'contact'},{tab:'files'}),{map:row=>({...row,title:row.name})});
    const panel=sheet(host,T('Customer information','Informations client'),'contact');
    const contextsForNext=await Promise.all(related.slice(0,10).map(row=>loadContext({...row,kind:'contact'})));
    recommendation(host,contextsForNext.map(value=>value.next).filter(Boolean).sort((a,b)=>a.priority-b.priority)[0],{id:detail.id});
    const paid=customer.orders.filter(row=>['paid','refunded','partial_refund'].includes(row.paymentStatus));
    describe(panel,[[T('Email','Courriel'),customer.email],[T('Phone','Téléphone'),customer.phone],
      [T('Owner','Responsable'),customer.owner],[T('Purchase history','Historique d’achat'),money(paid.reduce((sum,row)=>sum+Number(row.total||0)-Number(row.refundedTotal||0),0))]]);
    group(host,T('Linked sales contacts','Contacts commerciaux associés'),'contact',related,
      row=>linkedSales({...row,kind:'contact'}),{map:row=>({...row,title:row.name})});
    if(currentUser.role!=='admin')return;
    const people=await api('/api/crm/customer-owners');
    const owner=field(panel,T('Assigned staff member','Membre du personnel assigné'),{tag:'select'});
    element('option',owner,{value:'',text:T('Unassigned','Sans responsable')});
    for(const person of people)element('option',owner,{value:person.email,text:person.name});
    owner.value=customer.owner||'';
    const status=problem(panel);
    button(panel,T('Save assignment','Enregistrer l’attribution'),event=>run(event.currentTarget,status,async()=>{
      await api('/api/crm/customers/'+encoded+'/assignment','PUT',{owner:owner.value});await refreshWorkspace();
    }));
  }

  async function mount(host,detail,title){
    if(detail.kind==='customers')return website(host,detail,title);
    if(detail.kind==='quote'){
      const entry=await api(salesPath+'/quotes/'+detail.id);
      const record=await loadRecord(entry.opportunityId);
      if(record.legacy?.kind==='event')return window.ARTYEventWorkspace.mount(host,{kind:'events',id:String(record.legacy.id),tab:detail.tab},title,record);
      text(title,entry.document?.title||record.name);
      button(host,record.name,()=>linkedSales(record),{class:'text-button',icon:'opportunity'});
      return window.ARTYPipeline.recordPanel(host,record,{tab:'quote',quoteId:detail.id,refresh:refreshWorkspace});
    }
    const record=await loadRecord(detail.id);
    if(!host.isConnected)return;
    if(['company','contact','lead','opportunity'].includes(detail.kind)&&detail.kind!==record.kind||
        ['mail','agreement','pipeline'].includes(detail.kind)&&record.kind!=='opportunity')
      throw new Error(T('Record unavailable.','Dossier indisponible.'));
    if(record.legacy?.kind==='event'&&['pipeline','opportunity'].includes(detail.kind)){
      return window.ARTYEventWorkspace.mount(host,{kind:'events',id:String(record.legacy.id),tab:detail.tab},title,record);
    }
    text(title,record.name);
    if(detail.kind==='contactMail'&&record.kind!=='contact')throw new Error(T('Contact unavailable.','Contact indisponible.'));
    if(['mail','contactMail'].includes(detail.kind)){
      const tab=detail.tab;
      const quoteUrl=pendingQuote?.id===record.id?pendingQuote.url:undefined;
      pendingQuote=undefined;
      return window.ARTYWorkspace.mount(host,{id:record.id,direct:detail.kind==='contactMail',tab:['schedule','calendar'].includes(tab)?'calendar':'mail',
        compose:tab==='compose',schedule:tab==='schedule',day:tab==='schedule'?detail.thread:undefined,quoteUrl,
        threadId:tab==='mail'?detail.thread:undefined,draftId:['drafts','scheduled','sent'].includes(tab)?detail.thread:undefined});
    }
    if(detail.kind==='agreement')return window.ARTYPipeline.recordPanel(host,record,{tab:'agreement',refresh:refreshWorkspace});
    if(detail.kind==='pipeline'&&detail.tab&&!tabs().some(([key])=>key===detail.tab)){
      button(host,T('Opportunity overview','Vue d’ensemble de l’opportunité'),
        ()=>openRecordRoute('pipeline',record.id,{tab:'overview',replace:true}),{class:'text-button',icon:'opportunity'});
      return window.ARTYPipeline.recordPanel(host,record,{tab:detail.tab,refresh:refreshWorkspace});
    }

    const active=tabs().some(([key])=>key===detail.tab)?detail.tab:'overview';
    const context=await loadContext(record);
    if(!host.isConnected)return;
    const banner=element('div',host,{class:'record-banner'});
    element('span',banner,{class:'pill',text:names()[record.kind]});
    if(record.archived)element('span',banner,{class:'pill overdue',text:T('Archived','Archivé')});
    if(record.owner)element('span',banner,{class:'dim',text:record.owner.name});
    if(record.details.email)element('span',banner,{class:'dim',text:record.details.email});
    quickActions(host,record,context);
    recordTabs(host,detail,active);
    const body=element('div',host,{class:'record-body stack'});
    if(active==='overview')recommendation(body,context.next,record);
    if(active==='files')return files(body,record);
    if(active==='orders')return commerce(body,await linkedWebsite(record));
    if(active==='activity'){
      const opportunities=new Set((context.opportunities||[]).map(row=>row.id));
      const [websiteData,mail]=await Promise.all([linkedWebsite(record),opportunities.size?
        api(salesPath+'/workspace/inbox').catch(()=>null):null]);
      context.email=(mail?.threads||[]).filter(row=>opportunities.has(row.opportunityId))
        .map(row=>({...row,date:row.updatedAt||row.date}));
      return timeline(body,record,context,websiteData);
    }
    if(active==='quotes')return quotes(body,context);
    if(active==='opportunities'){
      group(body,T('Opportunities','Opportunités'),'opportunity',context.opportunities||[],
        row=>linkedSales({...row,kind:'opportunity'}),{map:row=>({...row,title:row.name,
          badge:row.amountCents==null?'':money(row.amountCents/100)})});
      return;
    }
    const info=sheet(body,T('Record information','Informations du dossier'),record.kind);
    describe(info,[[T('Owner','Responsable'),record.owner?.name],
      [T('Status','Statut'),record.archived?T('Archived','Archivé'):record.stageLabel?T(record.stageLabel.en,record.stageLabel.fr):
        window.ARTYSales.word(record.pipelineStage||record.details.stage||record.details.status||'')],
      [T('Email','Courriel'),record.details.email],[T('Phone','Téléphone'),record.details.phone],
      [T('Interest or service','Intérêt ou service'),record.details.interest],
      [T('Company','Entreprise'),record.parents.find(row=>row.kind==='company')?.name],
      [T('Role','Poste'),record.details.title],[T('Website','Site Web'),record.details.website],
      [T('Sales value','Valeur des ventes'),record.details.amountCents!=null?money(record.details.amountCents/100):
        context.opportunities?.length?money(context.opportunities.reduce((sum,row)=>sum+Number(row.amountCents||0),0)/100):null],
      [T('Notes','Notes'),record.details.notes]]);
    if(record.website?.email&&allowed('customers'))button(info,T('Open linked website customer','Ouvrir le client Web associé'),
      ()=>openRecordRoute('customers',record.website.email,{replace:true}),{icon:'contact'});
    await relatedContacts(body,record,context);
    if(context.meetings?.length)group(body,T('Upcoming meetings','Rencontres à venir'),'calendar',context.meetings,
      row=>openRecordRoute('mail',row.opportunityId,{tab:'calendar',replace:true}),{map:row=>({...row,subtitle:timestamp(row.startsAt)})});
    if(!record.archived&&record.kind==='opportunity')await window.ARTYPipeline.recordPanel(body,record,{refresh:refreshWorkspace});
    if(!record.archived)void window.ARTYOperations.tasks(body,{record,mine:false,compact:true});
    tools(body,record);
  }

  // Use the same full-page layout for products, wholesale and partnerships.
  // Quotes remain authoritative, and every saved revision uses the existing editor/API.
  async function mountOpportunityPage(host,detail,record,selectedQuote,sourceLead){
    const context=await loadContext(record);
    if(!host.isConnected)return;
    const info=record.details||{},parents=record.parents||[];
    const contactRef=parents.find(x=>x.id===record.contactId&&x.kind==='contact');
    const companyRef=parents.find(x=>x.id===record.companyId&&x.kind==='company');
    const optionalRecord=async ref=>{
      if(!ref)return null;
      try{return await loadRecord(ref.id);}catch(error){if(error.status===403||error.status===404)return null;throw error;}
    };
    const [contact,company]=await Promise.all([optionalRecord(contactRef),optionalRecord(companyRef)]);
    if(!host.isConnected)return;
    const page=element('div',host,{class:'event-workspace opportunity-workspace stack'});
    const original=sourceLead?.details||sourceLead||{};
    const contactDetails=contact?.details||{email:original.email,phone:original.phone},companyDetails=company?.details||{};
    const customerName=contact?.name||contactRef?.name||sourceLead?.name||'';
    const profile=info.crmLeadProfile||{};
    record.customerDefaults={recipient:customerName||profile.name||'',email:contactDetails.email||'',company:profile.company||company?.name||companyRef?.name||'',description:info.interest||original.interest||original.message||'',address:profile.address||{country:'Canada',line1:companyDetails.address||''}};
    const go=(tab,thread)=>openRecordRoute(sourceLead?.kind==='lead'&&sourceLead.id?.includes('-')?'lead':'opportunity',sourceLead?.kind==='lead'&&sourceLead.id?.includes('-')?sourceLead.id:record.id,{tab,thread,replace:true});
    const pipelineName={product:T('Wholesale','Vente en gros'),partnership:T('Partnerships','Partenariats'),event:T('Customer Lead','Prospect client')}[record.category||record.pipeline]||T('Sales request','Demande commerciale');
    const stage=record.archived?T('Archived','Archivé'):record.stageLabel?T(record.stageLabel.en,record.stageLabel.fr):window.ARTYSales.word(record.pipelineStage||info.stage||'new');
    const raw=detail.tab||'overview';
    const active=['quote','newQuote','quotes','project'].includes(raw)?'project':
      ['mail','communication','compose','drafts','scheduled','sent','sms','call'].includes(raw)?'communication':
      ['calendar','schedule','activity'].includes(raw)||raw.startsWith('stage:')?'activity':
      raw==='agreement'?'agreement':['files','orders','edit','overview'].includes(raw)?raw:'overview';
    const head=element('section',page,{class:'event-hero'});
    const headline=element('div',head,{class:'event-hero-head'});
    const intro=element('div',headline);
    element('small',intro,{class:'dim',text:pipelineName});
    element('h2',intro,{text:record.name});
    element('strong',intro,{class:'event-customer-name',text:[customerName,company?.name||companyRef?.name].filter(Boolean).join(' · ')||T('No customer linked','Aucun client associé')});
    const stageBox=element('div',headline,{class:'event-stage'});
    element('small',stageBox,{class:'dim',text:T('Request status','Statut de la demande')});
    element('span',stageBox,{class:'pill event-status',text:stage});
    if(!record.archived)button(stageBox,T('Change status','Modifier le statut'),()=>go('stage:'+(record.pipelineStage||'new')),{class:'text-button'});
    const quick=element('div',head,{class:'event-quick actions'});
    const quickError=problem(head);
    if(!record.archived){
      if(record.contactId){
        button(quick,T('Email customer','Écrire au client'),()=>go('compose'),{icon:'inbox',class:'button primary'});
        if(contactDetails.phone){
          button(quick,T('Call','Appeler'),()=>go('call'),{icon:'phone'});
          button(quick,T('SMS','SMS'),()=>go('sms'),{icon:'sms'});
        }
      }
      button(quick,T('Follow-up','Suivi'),()=>window.ARTYOperations.taskEditor({linked:record,refresh:refreshWorkspace,followup:true}),{icon:'calendar'});
      button(quick,T('Add note','Ajouter une note'),()=>log(record,'note',context),{icon:'tasks'});
      button(quick,T('Edit request','Modifier la demande'),()=>go('edit'),{icon:'settings'});
    }
    const nav=element('nav',page,{class:'event-tabs record-tabs workspace-tabs','aria-label':T('Request sections','Sections de la demande')});
    const sections=[['overview',T('Overview','Vue d’ensemble')],['project',T('Items & quotes','Articles et devis')],['communication',T('Communication','Communication')],['activity',T('Activity & follow-ups','Activité et suivis')]];
    if(record.pipeline==='partnership')sections.push(['agreement',T('Agreement','Entente')]);
    sections.push(['orders',T('Orders & events','Commandes et événements')],['files',T('Files','Fichiers')]);
    if(active==='edit')sections.push(['edit',T('Edit request','Modifier la demande')]);
    for(const [key,label] of sections){
      const control=button(nav,label,()=>go(key),{class:'event-tab'});
      if(key===active)control.setAttribute('aria-current','page');
    }
    const body=element('div',page,{class:'stack event-body'});
    if(active==='edit'){
      if(record.archived)return empty(body,T('Archived request cannot be edited.','La demande archivée ne peut pas être modifiée.'));
      const panel=sheet(body,T('Edit request details','Modifier les détails de la demande'),'settings');
      const team=await api(salesPath+'/team');
      if(!host.isConnected)return;
      panel.classList.add('crm-sales','compact-editor');
      window.ARTYSales.edit(panel,record,{team,saved:()=>go('overview')});
      return;
    }
    if(active==='project'){
      const panel=sheet(body,T('Products, services & quotes','Produits, services et devis'),'quotes');
      if(!record.pipeline&&!record.archived){
        element('p',panel,{text:T('Choose a pipeline before preparing a quote.','Choisissez une filière avant de préparer un devis.')});
        await window.ARTYPipeline.recordPanel(panel,record,{tab:'overview',refresh:refreshWorkspace});
      }else await window.ARTYPipeline.recordPanel(panel,record,{tab:raw==='newQuote'?'newQuote':'quote',quoteId:detail.quoteId,refresh:refreshWorkspace});
      if(raw!=='newQuote'&&record.pipeline==='product'&&allowed('orders')){
        let quote=selectedQuote;
        if(!quote){const list=await api(salesPath+'/records/'+encodeURIComponent(record.id)+'/quotes').catch(()=>({quotes:[]}));
          const accepted=(list.quotes||[]).filter(row=>row.status==='accepted').slice(0,20);
          for(const row of accepted){const paid=await api(salesPath+'/quotes/'+encodeURIComponent(row.id)).catch(()=>null);
            if(host.isConnected&&paid?.opportunityId===record.id)window.ARTYOperations.paidQuoteOrder(body,paid);}
        }else if(host.isConnected&&quote.opportunityId===record.id)window.ARTYOperations.paidQuoteOrder(body,quote);
      }
      return;
    }
    if(active==='communication'){
      if(record.archived||!record.contactId)return empty(body,T('Link an active customer contact to use integrated email.','Associez un contact client actif pour utiliser le courriel intégré.'));
      const panel=sheet(body,T('Customer communication','Communication client'),'inbox');
      const channels=element('div',panel,{class:'actions'});
      button(channels,T('Email','Courriel'),()=>go('communication'),{icon:'inbox'}).setAttribute('aria-pressed',String(!['sms','call'].includes(raw)));
      if(contactDetails.phone){
        button(channels,T('SMS','SMS'),()=>go('sms'),{icon:'sms'}).setAttribute('aria-pressed',String(raw==='sms'));
        button(channels,T('Call','Appeler'),()=>go('call'),{icon:'phone'}).setAttribute('aria-pressed',String(raw==='call'));
      }
      if(['sms','call'].includes(raw))return window.ARTYPhone.mountRequest(panel,record,raw);
      const quoteUrl=pendingQuote?.id===record.id?pendingQuote.url:undefined;
      pendingQuote=undefined;
      await window.ARTYWorkspace.mount(panel,{id:record.id,tab:'mail',compose:raw==='compose',quoteUrl,threadId:raw==='mail'?detail.thread:undefined,
        draftId:['drafts','scheduled','sent'].includes(raw)?detail.thread:undefined});
      return;
    }
    if(active==='files')return files(body,record);
    if(active==='orders')return commerce(body,await linkedWebsite(record));
    if(active==='agreement')return window.ARTYPipeline.recordPanel(sheet(body,T('Agreement','Entente'),'agreements'),record,{tab:'agreement',refresh:refreshWorkspace});
    if(active==='activity'){
      if(['calendar','schedule'].includes(raw))return window.ARTYWorkspace.mount(sheet(body,T('Calendar & meetings','Calendrier et rencontres'),'calendar'),
        {id:record.id,tab:'calendar',schedule:raw==='schedule',day:raw==='schedule'?detail.thread:undefined});
      if(!record.archived){
        const controls=element('div',body,{class:'actions'});
        button(controls,T('Log call','Consigner un appel'),()=>log(record,'call',context),{icon:'phone'});
        if(record.contactId){
          button(controls,T('Text customer','Texter le client'),()=>window.ARTYPhone.open(record,'sms').catch(e=>text(problem(controls),e.message)),{icon:'sms'});
          button(controls,T('Schedule meeting','Planifier une rencontre'),()=>go('schedule'),{icon:'calendar'});
        }
        const stageEditor=element('details',body,{class:'panel detail-body'});
        stageEditor.open=raw.startsWith('stage:');
        element('summary',stageEditor,{text:T('Pipeline and status','Filière et statut')});
        await window.ARTYPipeline.recordPanel(stageEditor,record,{tab:raw.startsWith('stage:')?raw:'overview',refresh:refreshWorkspace});
        await window.ARTYOperations.tasks(body,{record,mine:false,compact:false});
      }
      const mail=record.archived?null:await api(salesPath+'/workspace/inbox').catch(()=>null);
      if(!host.isConnected)return;
      const activity={...context,quotes:(context.quotes||[]).filter(x=>x.opportunityId===record.id),meetings:(context.meetings||[]).filter(x=>x.opportunityId===record.id),
        email:(mail?.threads||[]).filter(x=>x.opportunityId===record.id).map(x=>({...x,date:x.updatedAt||x.date}))};
      const panel=sheet(body,T('Activity history','Historique des activités'),'tasks');
      timeline(panel,record,activity);
      if(sourceLead?.history?.length)timeline(sheet(body,T('Earlier lead activity','Activité antérieure du prospect'),'tasks'),sourceLead,{});
      return;
    }
    // Overview: only request essentials, the current quote and the linked customer.
    recommendation(body,context.next?.recordId===record.id?context.next:null,record);
    const columns=element('div',body,{class:'event-columns'});
    const main=element('div',columns,{class:'stack event-main'});
    const side=element('aside',columns,{class:'stack event-side'});
    const request=sheet(main,T('Request details','Détails de la demande'),'quotes');
    describe(request,[[T('Requested service','Service demandé'),info.interest||'—'],[T('Created','Créée le'),date(record.createdAt,true)],
      [T('Source','Source'),info.source],[T('Expected close','Clôture prévue'),date(info.closeOn,true)],[T('Priority','Priorité'),info.priority&&window.ARTYSales.word(info.priority)]]);
    if(info.notes)element('p',request,{class:'event-message opportunity-notes',text:info.notes});
    if(!record.archived)button(request,T('Edit request details','Modifier les détails de la demande'),()=>go('edit'),{icon:'settings'});
    const items=sheet(main,T('Requested products & services','Produits et services demandés'),'orders');
    let quote=selectedQuote||null,list=[],quoteError='';
    try{
      const result=await api(salesPath+'/records/'+encodeURIComponent(record.id)+'/quotes');
      list=result.quotes||[];
      if(!quote&&list.length)quote=await api(salesPath+'/quotes/'+encodeURIComponent(list[0].id));
    }catch(error){quoteError=error.message;}
    if(!host.isConnected)return;
    if(quote?.opportunityId!==record.id)quote=null;
    const doc=quote?.document||{};
    const quoteState=quote?statusLabel(quote.status)||quote.status:'';
    if(quoteError)element('p',items,{class:'notice',role:'alert',text:quoteError});
    if(quote){
      element('small',items,{class:'dim',text:doc.title+' · v'+quote.revision+' · '+quoteState});
      for(const line of doc.lines||[]){
        const row=element('div',items,{class:'event-project-item'});
        icon(line.kitId!=null?'orders':'tasks',row);
        const copy=element('div',row,{class:'event-item-copy'});
        element('strong',copy,{text:line.name});
        if(line.description)element('small',copy,{text:line.description});
        element('span',row,{class:'event-item-qty',text:'× '+line.quantity});
        if(line.unitCents!=null)element('strong',row,{class:'event-item-price',text:money(line.unitCents*line.quantity/100)});
      }
      describe(items,[[T('Subtotal','Sous-total'),doc.subtotalCents!=null?money(doc.subtotalCents/100):null]]);
      button(items,quote.status==='accepted'||record.archived?T('View quote','Voir le devis'):T('View / revise quote','Voir / réviser le devis'),()=>openRecordRoute('quote',quote.id,{replace:true}),{class:'button primary event-edit-button',icon:'quotes'});
      if(list.length>1)button(items,T('View all quotes','Voir tous les devis'),()=>go('project'),{icon:'quotes'});
    }else{
      if(!quoteError)element('p',items,{class:'dim',text:T('No quote items yet. Add the requested products or services to a quote draft.','Aucun article de devis. Ajoutez les produits ou services demandés à un brouillon.')});
      if(!record.archived)button(items,T('Prepare quote','Préparer un devis'),()=>go('newQuote'),{class:'button primary event-edit-button',icon:'quotes'});
    }
    const recent=sheet(main,T('Recent activity','Activité récente'),'tasks');
    timeline(recent,{...record,history:(record.history||[]).slice(0,3),moreHistory:false},{});
    button(recent,T('Full activity history','Historique complet'),()=>go('activity'),{icon:'tasks'});
    tools(main,record);
    const customer=sheet(side,T('Customer','Client'),'contact');
    element('strong',customer,{class:'event-contact-name',text:customerName||doc.recipient||T('No contact linked','Aucun contact associé')});
    describe(customer,[[T('Company','Entreprise'),profile.company||company?.name||companyRef?.name||doc.company||'—'],
      [T('Email','Courriel'),contactDetails.email||doc.email||'—'],[T('Phone','Téléphone'),contactDetails.phone||'—'],
      [T('Address','Adresse'),[...(Object.values(profile.address||{}))].filter(Boolean).join(', ')||[doc.address?.line1,doc.address?.city,doc.address?.province,doc.address?.postal,doc.address?.country].filter(Boolean).join(', ')||companyDetails.address||'—']]);
    if(contactRef)button(customer,T('Open customer contact','Ouvrir le contact client'),()=>linkedSales(contactRef,{replace:false}),{icon:'contact'});
    if(companyRef)button(customer,T('Open company','Ouvrir l’entreprise'),()=>linkedSales(companyRef,{replace:false}),{icon:'company'});
    if(!record.archived&&!contactRef)button(customer,T('Link customer','Associer un client'),()=>go('edit'),{icon:'contact'});
    const owner=sheet(side,T('Owner & follow-up','Responsable et suivi'),'calendar');
    describe(owner,[[T('Assigned to','Responsable'),record.owner?.name||T('Unassigned','Sans responsable')],
      [T('Next follow-up','Prochain suivi'),date(info.followUpOn,true)||'—']]);
    if(!record.archived)button(owner,T('View follow-ups','Voir les suivis'),()=>go('activity'),{icon:'tasks'});
    const totals=sheet(side,T('Quote & payment','Devis et paiement'),'quotes');
    element('span',totals,{class:'pill event-status',text:quote?quoteState:T('Not issued','Non émis')});
    const amount=doc.totalCents??info.amountCents;
    if(amount!=null)element('strong',totals,{class:'event-amount',text:money(amount/100)});
    element('p',totals,{class:'dim',text:quote?T('Quote total','Total du devis'):T('Estimated sales value','Valeur estimée')});
    describe(totals,[[T('Payment','Paiement'),quote?.payment?.state?statusLabel(quote.payment.state)||quote.payment.state:null],[T('Revision','Révision'),quote?.revision]]);
    button(totals,T('View quotes','Voir les devis'),()=>go('project'),{class:'button event-quote-button',icon:'quotes'});
    window.ARTYOperations.paidQuoteOrder(side,quote);
  }

  async function eventActivity(host,record,stage){
    const context=await loadContext(record);
    if(!host.isConnected)return;
    recommendation(host,context.next,record);
    if(!record.archived){
      const actions=element('div',host,{class:'actions'});
      button(actions,T('Log call','Consigner un appel'),()=>log(record,'call',context),{icon:'phone'});
      button(actions,T('Add note','Ajouter une note'),()=>log(record,'note',context));
      button(actions,T('Schedule meeting','Planifier une rencontre'),()=>useOpportunity(record.id,'schedule'),{icon:'calendar'});
      button(actions,T('Add follow-up','Ajouter un suivi'),()=>window.ARTYOperations.taskEditor({linked:record,refresh:refreshRecord,followup:true}),{icon:'tasks'});
    }
    timeline(host,record,context);
    if(!record.archived){
      await window.ARTYOperations.tasks(host,{record,mine:false,compact:true});
      const manager=element('details',host,{class:'panel detail-body'});
      manager.open=Boolean(stage);
      element('summary',manager,{text:T('Pipeline and stage','Filière et étape')});
      await window.ARTYPipeline.recordPanel(manager,record,{tab:stage||'overview',refresh:refreshWorkspace});
    }
  }
  window.ARTYRecord={mount,mountOpportunityPage,mountLeadPage,mountLegacyLeadPage,create,pickLead,pickOpportunity,composeQuote,eventActivity,eventFiles:files,eventLog:(record,method)=>log(record,method,{})};
})();
