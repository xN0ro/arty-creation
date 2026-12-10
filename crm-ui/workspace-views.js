'use strict';

(() => {
  const workspacePath=salesPath+'/workspace';
  const empty=(parent,en,fr)=>element('p',parent,{class:'empty',text:T(en,fr)});
  const labels=()=>({
    draft:T('Draft','Brouillon'),sent:T('Sent','Envoyé'),issued:T('Awaiting acceptance','En attente d’acceptation'),
    viewed:T('Viewed','Consulté'),accepted:T('Accepted','Accepté'),pending:T('Awaiting payment','En attente de paiement'),
    paid:T('Paid','Payé'),processing:T('Processing','Traitement en cours'),confirmed:T('Confirmed','Confirmé'),
    expired:T('Expired','Expiré'),cancelled:T('Cancelled','Annulé'),declined:T('Declined','Refusé'),
    refunded:T('Refunded','Remboursé'),changes:T('Changes requested','Modifications demandées'),
    signed:T('Signed','Signée'),ended:T('Ended','Terminée'),queued:T('Scheduled','Planifié'),
    sending:T('Sending','Envoi en cours'),failed:T('Failed','Échec'),uncertain:T('Check delivery','Vérifier la livraison'),
  });
  const business=()=>({product:T('Products & wholesale','Produits et vente en gros'),
    partnership:T('Partnership','Partenariat'),event:T('Private & corporate events','Événements privés et corporatifs')});
  const title=(element,value)=>text(element,value);

  function option(parent,value,label) {
    return element('option',parent,{value,text:label});
  }

  function table(parent,headings) {
    const table=element('table',element('div',parent,{class:'data-table-wrap sheet'}),{class:'data-table'});
    const row=element('tr',element('thead',table));
    for(const heading of headings)element('th',row,{scope:'col',text:heading});
    return element('tbody',table);
  }

  function pages(parent,current,more,update) {
    if(current<2&&!more)return;
    const actions=element('div',parent,{class:'actions paging'});
    if(current>1)button(actions,T('Previous','Précédent'),()=>update(current-1));
    element('span',actions,{text:String(current)});
    if(more)button(actions,T('Next','Suivant'),()=>update(current+1));
  }

  function openQuote(row) {
    return row.pipeline==='event' ? openRecordRoute('events',row.id) : openRecordRoute('quote',row.id);
  }

  async function quotePage(query,agreements=false,pipeline='',page=1) {
    const params=new URLSearchParams({q:query||'',page});
    const sources=[];
    if(allowed('leads')&&(pipeline!=='event'||agreements))sources.push(api(salesPath+(agreements?'/agreement-directory':'/quote-directory')+
      '?'+params+'&pipeline='+encodeURIComponent(pipeline)));
    if(!agreements&&(!pipeline||pipeline==='event')&&canOpen('events'))sources.push(api('/api/crm/website/events?quotes=1&'+params));
    const results=await Promise.all(sources);
    return {records:results.flatMap(result=>result.records).sort(byDate),more:results.some(result=>result.more)};
  }
  function byDate(a,b){
    return (Date.parse(b.date)||0)-(Date.parse(a.date)||0)||String(a.id||a.opportunityId).localeCompare(String(b.id||b.opportunityId));
  }
  async function quoteData(query) {
    return (await quotePage(query)).records;
  }

  function quoteState(row) {
    if(['cancelled','declined','expired'].includes(row.status))return row.status;
    if(row.payment==='paid'||row.status==='fully_paid')return 'paid';
    if(row.payment==='refunded'||row.status==='refunded')return 'refunded';
    if(row.status==='draft')return 'draft';
    if(row.changed||row.status==='modification_requested')return 'changes';
    if(row.expiresOn&&Date.parse(row.expiresOn+(row.expiresOn.length===10?'T23:59:59-05:00':''))<Date.now()&&
      !['paid','refunded'].includes(row.payment))return 'expired';
    if(row.status==='payment_pending'||row.status==='accepted'&&row.pipeline!=='partnership'||
      ['pending','processing'].includes(row.payment))return 'pending';
    return row.status==='issued'?'issued':row.status;
  }

  async function quotes(host,key,params) {
    const agreements=key==='agreements';
    const toolbar=element('form',host,{class:'workspace-toolbar'});
    const query=field(toolbar,T('Search quotes','Rechercher un devis'),{value:params.get('q')||'',attrs:{type:'search',maxlength:100}});
    const pipeline=field(toolbar,T('Quote type','Type de devis'),{tag:'select'});
    option(pipeline,'',T('All types','Tous les types'));
    for(const [id,label] of Object.entries(business()))option(pipeline,id,label);
    pipeline.value=params.get('pipeline')||'';
    if(agreements)pipeline.closest('label').hidden=true;
    const status=field(toolbar,T('Status','Statut'),{tag:'select'});
    option(status,'',T('All statuses','Tous les statuts'));
    const stateLabels=labels();
    for(const id of (agreements?['draft','signed','ended']:['draft','sent','issued','changes','accepted','pending','paid','expired','cancelled','declined','refunded'])) {
      option(status,id,stateLabels[id]);
    }
    status.value=params.get('status')||'';
    element('button',toolbar,{type:'submit',class:'button',text:T('Apply','Appliquer')});
    if(allowed('leads'))button(toolbar,T('Create quote','Créer un devis'),()=>window.ARTYRecord.pickOpportunity('newQuote'),{icon:'add',class:'button primary'});
    const results=element('div',host);
    let list=[],page=Number(params.get('page'))||1,sourcePage=0,more=false,epoch=0;
    function display() {
      results.replaceChildren();
      const rows=list.filter(row=>!pipeline.value||pipeline.value===row.pipeline).filter(row=>{
        if(!status.value)return true;
        const state=agreements?row.status:quoteState(row);
        if(status.value==='sent')return ['sent','viewed','issued','changes','accepted','pending','paid'].includes(state);
        if(status.value==='issued')return ['sent','viewed','issued'].includes(state);
        return status.value===state;
      });
      if(!rows.length)empty(results,'No matching records in loaded results.','Aucun résultat parmi les dossiers chargés.');
      else {
      const body=table(results,agreements?[T('Agreement','Entente'),T('Opportunity','Opportunité'),T('Status','Statut'),T('Renewal','Renouvellement')]:
        [T('Quote','Devis'),T('Customer','Client'),T('Type','Type'),T('Status','Statut'),T('Amount','Montant')]);
      for(const row of rows.slice((page-1)*25,page*25)){
        const line=element('tr',body);
        button(element('td',line),row.title||row.reference||T('Proposal','Proposition'),
          ()=>agreements?openRecordRoute('agreement',row.opportunityId):openQuote(row),{class:'text-button'});
        element('td',line,{text:row.customer||'—'});
        if(!agreements)element('td',line,{text:business()[row.pipeline]||'—'});
        element('span',element('td',line),{class:'pill',text:(stateLabels[agreements?row.status:quoteState(row)]||'—')+
          (row.confirmed?' · '+stateLabels.confirmed:'')});
        element('td',line,{text:agreements?date(row.renewOn)||'—':row.totalCents?money(row.totalCents/100):'—'});
      }
      }
      pages(results,page,rows.length>page*25,value=>{page=value;updateViewParams({page:page===1?'':page});display();});
      if(more)button(results,T('Load older records','Charger les dossiers antérieurs'),()=>void load(false),{class:'button'});
    }
    async function load(reset=true) {
      const request=++epoch;
      if(reset){sourcePage=0;list=[];}
      results.replaceChildren();
      const pending=loading(results);
      try{
        do {
          const value=await quotePage(query.value.trim(),agreements,pipeline.value,sourcePage+1);
          if(request!==epoch||!results.isConnected)return;
          sourcePage++;more=value.more;
          list=[...new Map([...list,...value.records].map(row=>[(row.pipeline||'agreement')+':'+(row.id||row.opportunityId),row])).values()].sort(byDate);
        }while(reset&&more&&sourcePage<Math.ceil(page*25/40));
        page=Math.min(page,Math.max(1,Math.ceil(list.length/25)));
        display();
      }catch(error){if(request===epoch)element('p',results,{class:'notice',role:'alert',text:error.message});}
      finally{pending.remove();}
    }
    toolbar.onsubmit=event=>{event.preventDefault();page=1;updateViewParams({q:query.value.trim(),pipeline:pipeline.value,status:status.value,page:''});void load();};
    pipeline.onchange=()=>{page=1;updateViewParams({pipeline:pipeline.value,page:''});void load();};
    status.onchange=()=>{page=1;updateViewParams({status:status.value,page:''});display();};
    await load();
  }

  async function templates(host) {
    const rows=await api(workspacePath+'/templates');
    const area=element('div',host,{class:'sheet'});
    const actions=element('div',area,{class:'workspace-toolbar'});
    button(actions,T('New template','Nouveau modèle'),()=>edit(),{class:'button primary',icon:'add'});
    function edit(existing) {
      const body=openDialog(existing?T('Edit template','Modifier le modèle'):T('New template','Nouveau modèle'));
      const form=element('form',body,{class:'stack'});
      const name=field(form,T('Name','Nom'),{value:existing?.title,attrs:{required:'',maxlength:140}});
      const subject=field(form,T('Subject','Objet'),{value:existing?.subject,attrs:{required:'',maxlength:180}});
      const previousMessage=new DOMParser().parseFromString(existing?.html||'','text/html').body.textContent;
      const message=field(form,T('Message','Message'),{tag:'textarea',value:previousMessage,
        attrs:{rows:5,required:'',maxlength:4000}});
      const status=element('p',form,{class:'notice',role:'alert'});
      element('button',form,{type:'submit',class:'button primary',text:T('Save template','Enregistrer le modèle')});
      form.onsubmit=async event=>{
        event.preventDefault();
        const paragraph=document.createElement('p');paragraph.textContent=message.value;
        try{
          await api(workspacePath+'/templates/'+(existing?.id||crypto.randomUUID()),'PUT',{title:name.value,subject:subject.value,
            html:existing&&message.value===previousMessage?existing.html:paragraph.outerHTML});
          dialog.close();await refreshWorkspace();
        }catch(error){title(status,error.message);}
      };
    }
    if(!rows.length)empty(area,'No email templates yet.','Aucun modèle de courriel.');
    for(const row of rows)item(area,{title:row.title,subtitle:row.subject},()=>edit(row),'inbox');
  }

  async function inbox(host,key,params) {
    if(key==='templates')return templates(host);
    const actions=element('div',host,{class:'workspace-toolbar'});
    button(actions,T('Compose','Rédiger'),()=>window.ARTYRecord.pickOpportunity('compose'),{class:'button primary',icon:'add'});
    button(actions,T('Mailbox settings','Paramètres de la boîte'),()=>navigate('workspace',true),{icon:'settings'});
    const pane=element('div',host,{class:'inbox-shell sheet'});
    const list=element('section',pane,{class:'inbox-rows','aria-label':T('Messages','Messages')});
    const preview=element('section',pane,{class:'mail-preview','aria-label':T('Message preview','Aperçu du message')});
    const conversations=['inbox','unread'].includes(key);
    let page=Number(params.get('page'))||1,epoch=0,selection=0;
    async function load() {
      const request=++epoch;
      list.replaceChildren();
      const pending=loading(list);
      const data=await api(workspacePath+(conversations?'/inbox?'+new URLSearchParams({page,unread:key==='unread'?'1':'0'}):
        '/outbox?'+new URLSearchParams({page,view:key})));
      pending.remove();
      if(request!==epoch||!pane.isConnected)return;
      const rows=conversations?data.threads:data.messages;
      if(conversations&&!data.enabled)empty(list,'Connect Google Workspace to view synced conversations.','Connectez Google Workspace pour consulter les conversations synchronisées.');
      else if(!rows.length)empty(list,'No messages in this view.','Aucun message dans cette vue.');
      for(const row of rows)item(list,{title:row.subject||row.title||T('No subject','Sans objet'),
        subtitle:[row.contactName,row.opportunityName].filter(Boolean).join(' · '),badge:row.unread?T('Unread','Non lu'):labels()[row.status]},
      ()=>void show(row),'inbox');
      pages(list,page,data.more,value=>{page=value;updateViewParams({page:value===1?'':value});void load();});
    }
    async function show(row) {
      const id=++selection;
      preview.replaceChildren();
      element('h2',preview,{text:row.subject||row.title||T('No subject','Sans objet')});
      element('p',preview,{class:'dim',text:[row.contactName,row.opportunityName].filter(Boolean).join(' · ')});
      try{
        const entry=conversations?await api(workspacePath+'/opportunities/'+row.opportunityId+'/threads/'+encodeURIComponent(row.id)):
          await api(workspacePath+'/drafts/'+row.id);
        if(selection!==id||!preview.isConnected)return;
        for(const message of entry.messages||[]){
          const article=element('article',preview,{class:'message-preview'});
          element('strong',article,{text:message.direction==='incoming'?row.contactName:T('Sent','Envoyé')});
          element('p',article,{text:message.snippet||''});
        }
        if(!conversations)element('p',preview,{class:'message-preview',text:new DOMParser().parseFromString(entry.content?.html||'','text/html').body.textContent});
        button(preview,conversations?T('Open conversation','Ouvrir la conversation'):T('Open message','Ouvrir le message'),
          ()=>openRecordRoute('mail',row.opportunityId,{tab:conversations?'mail':key,thread:row.id}),{icon:'next'});
      }catch(error){if(selection===id)element('p',preview,{class:'notice',role:'alert',text:error.message});}
    }
    const prompt=element('div',preview,{class:'preview-empty'});
    icon('inbox',prompt);
    element('p',prompt,{text:T('Select a message to read it here.','Sélectionnez un message pour le lire ici.')});
    await load();
  }

  const keyOf=day=>day.toISOString().slice(0,10);
  function calendarDay(raw) {
    const value=/^\d{4}-\d{2}-\d{2}$/.test(raw||'')?new Date(raw+'T12:00:00Z'):null;
    return value&&Number.isFinite(+value)?value:new Date((new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto'}).format(new Date()))+'T12:00:00Z');
  }
  function offset(day,n) {
    const value=new Date(day);value.setUTCDate(value.getUTCDate()+n);return value;
  }
  function startWeek(day){return offset(day,-((day.getUTCDay()+6)%7));}
  function displayDate(day,options){return new Intl.DateTimeFormat(T('en-CA','fr-CA'),{...options,timeZone:'UTC'}).format(day);}
  function openActivity(row) {
    if(row.kind==='event')return openRecordRoute('events',row.id);
    if(row.kind==='task')return row.recordId?openRecordRoute(row.recordKind,row.recordId,{tab:'activity'}):navigate('tasks');
    return openRecordRoute('mail',row.opportunityId,{tab:'calendar'});
  }

  async function calendar(host,key,params) {
    let selected=calendarDay(params.get('date'));
    let mode=params.get('filter')||'';
    let epoch=0;
    const toolbar=element('div',host,{class:'workspace-toolbar calendar-toolbar'});
    const caption=element('h2',toolbar);
    const controls=element('div',toolbar,{class:'actions'});
    const movement=n=>{selected=step(n);update();};
    button(controls,T('Previous period','Période précédente'),()=>movement(-1),{class:'button calendar-previous',icon:'next',iconOnly:true});
    button(controls,T('Today','Aujourd’hui'),()=>{selected=calendarDay();update();});
    button(controls,T('Next period','Période suivante'),()=>movement(1),{class:'button',icon:'next',iconOnly:true});
    const filter=field(toolbar,T('Type','Type'),{tag:'select'});
    for(const [id,name] of [['',T('All activity','Toutes les activités')],['meeting',T('Meetings','Rencontres')],
      ['followups',T('Follow-ups','Suivis')],['event',T('Events','Événements')]])option(filter,id,name);
    filter.value=mode;
    filter.onchange=()=>{mode=filter.value;update();};
    if(allowed('leads'))button(toolbar,T('Schedule activity','Planifier une activité'),()=>window.ARTYRecord.pickOpportunity('schedule',keyOf(selected)),{class:'button primary',icon:'add'});
    const area=element('div',host,{class:'calendar-area'});
    function step(n) {
      if(key==='calendarMonth'||key==='calendarAgenda')return new Date(Date.UTC(selected.getUTCFullYear(),selected.getUTCMonth()+n,1,12));
      return offset(selected,n*(key==='calendarWeek'?7:1));
    }
    function update(){updateViewParams({date:keyOf(selected),filter:mode});void load();}
    async function load() {
      const request=++epoch;
      const monthStart=new Date(Date.UTC(selected.getUTCFullYear(),selected.getUTCMonth(),1,12));
      const monthEnd=new Date(Date.UTC(selected.getUTCFullYear(),selected.getUTCMonth()+1,0,12));
      const month=key==='calendarMonth',week=key==='calendarWeek',day=key==='calendarDay';
      const start=month?startWeek(monthStart):week?startWeek(selected):day?selected:monthStart;
      const end=month?offset(start,41):week?offset(start,6):day?selected:monthEnd;
      title(caption,month||key==='calendarAgenda'?displayDate(selected,{month:'long',year:'numeric'}):
        displayDate(start,{month:'short',day:'numeric'})+(week?' – '+displayDate(end,{month:'short',day:'numeric'}):''));
      area.replaceChildren();
      const pending=loading(area);
      try{
        const period=new URLSearchParams({start:keyOf(start),end:keyOf(end)});
        const [cal,events]=await Promise.all([allowed('leads')?api(salesPath+'/calendar-range?'+period):[],
          canOpen('events')?api('/api/crm/website/events?'+period):[]]);
        if(epoch!==request||!area.isConnected)return;
        const entries=[...cal,...events.map(row=>({...row,kind:'event',day:row.date}))].filter(row=>!mode||
          (mode==='followups'?['followup','reminder','task'].includes(row.kind):mode===row.kind));
        const grouped=new Map();
        for(const entry of entries){if(!grouped.has(entry.day))grouped.set(entry.day,[]);grouped.get(entry.day).push(entry);}
        if(month||week){
          const scroll=element('div',area,{class:'calendar-scroll sheet',role:'region','aria-label':T('Calendar grid','Grille du calendrier'),tabindex:'0'});
          const grid=element('div',scroll,{class:'calendar-grid'+(week?' week':'')});
          for(let i=0;i<7;i++)element('div',grid,{class:'calendar-weekday',text:displayDate(offset(start,i),{weekday:'short'})});
          for(let i=0;i<(month?42:7);i++){
            const date=offset(start,i),key=keyOf(date);
            const cell=element('section',grid,{class:'calendar-cell'+(month&&date.getUTCMonth()!==selected.getUTCMonth()?' outside':'')});
            const dateButton=button(cell,String(date.getUTCDate()),()=>navigate('calendarDay',true,null,{params:{date:key,filter:mode}}),{class:'date-cell-button'});
            dateButton.setAttribute('aria-label',displayDate(date,{dateStyle:'full'}));
            if(key===keyOf(calendarDay()))dateButton.setAttribute('aria-current','date');
            for(const row of (grouped.get(key)||[]).slice(0,month?3:12)){
              const event=button(cell,row.title,()=>openActivity(row),{class:'calendar-entry'});
              event.dataset.kind=row.kind;
            }
            const remaining=(grouped.get(key)||[]).length-(month?3:12);
            if(remaining>0)button(cell,T(remaining+' more',remaining+' de plus'),()=>navigate('calendarDay',true,null,{params:{date:key,filter:mode}}),{class:'text-button'});
          }
        }else{
          const sheet=element('div',area,{class:'sheet'});
          if(!entries.length)empty(sheet,'No activities in this period.','Aucune activité pour cette période.');
          for(const [day,records] of [...grouped].sort(([a],[b])=>a.localeCompare(b))){
            element('h3',sheet,{class:'agenda-day',text:displayDate(calendarDay(day),{dateStyle:'full'})});
            for(const row of records)item(sheet,{title:row.title,subtitle:row.name||'',badge:row.syncState==='synced'?T('Synced','Synchronisé'):''},
              ()=>openActivity(row),row.kind==='task'?'tasks':'calendar');
          }
        }
      }catch(error){if(request===epoch)element('p',area,{class:'notice',role:'alert',text:error.message});}
      finally{pending.remove();}
    }
    await load();
  }

  window.ARTYViews={quotes,inbox,calendar,quoteData,openQuote};
})();
