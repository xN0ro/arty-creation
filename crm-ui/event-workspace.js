'use strict';
(()=>{
  const labels=()=>[['overview',T('Overview','Vue d’ensemble')],['project',T('Project & quote','Projet et devis')],['activity',T('Activity','Activité')],['files',T('Files','Fichiers')]];
  const addressText=a=>[a?.line1,a?.city,a?.province,a?.postal,a?.country].filter(Boolean).join(', ');
  const route=(record,tab)=>openRecordRoute('events',String(record.id),{tab,replace:true});
  function sectionBox(host,title,iconName){
    return element('div',panelFor(host,title,iconName),{class:'detail-body'});
  }
  function original(host,record){
    const o=record.originalRequest||{};
    const detail=element('details',host,{class:'panel detail-body event-original'});
    element('summary',detail,{text:T('Original website request','Demande Web originale')});
    describe(detail,[[T('Event','Événement'),o.eventType],[T('Date','Date'),date(o.preferredDate)],[T('Participants','Participants'),o.guests],
      [T('Address','Adresse'),addressText(o.address)],[T('Notes','Notes'),o.message],[T('Concept','Concept'),o.expertBrief]]);
    for(const x of o.inventoryItems||[])element('p',detail,{text:x.name+' × '+x.quantity});
    if(o.customKit)element('p',detail,{text:[o.customKit.productLabel,o.customKit.sizeLabel,o.customKit.notes].filter(Boolean).join(' · ')});
    return detail;
  }
  function projectSummary(host,record){
    const p=record.project||{},lines=record.projectLocked?(record.issuedItems||record.quoteLines?.map(x=>({name:x.name,quantity:x.qty,unitCents:Math.round(x.unitPrice*100)}))||p.lines||[]):p.lines||[];
    const panel=panelFor(host,T('Current project','Projet actuel'),'quotes');
    const body=element('div',panel,{class:'detail-body'});
    if(!lines.length)element('p',body,{class:'empty',text:T('No proposal items yet. Add products or services to prepare a quote.','Aucun article pour le moment. Ajoutez des produits ou services pour préparer un devis.')});
    for(const line of lines){
      const row=element('div',body,{class:'event-project-item'});
      icon(line.kind==='service'?'tasks':'orders',row);
      const copy=element('div',row,{class:'event-item-copy'});
      element('strong',copy,{text:T(line.en||line.name,line.name)});
      const cfg=line.configuration||{};
      const spec=line.spec||T(cfg.translations?.en?.selectionLabel||cfg.selectionLabel||'',cfg.selectionLabel||'');
      if(spec)element('small',copy,{text:spec});
      if(line.kind==='catalog'&&!p.version&&!record.quoteRevision)element('small',copy,{text:T('Suggested options · confirm with customer','Options suggérées · à confirmer')});
      element('span',row,{class:'event-item-qty',text:'× '+line.quantity});
      if(line.unitCents!=null)element('strong',row,{class:'event-item-price',text:money(line.unitCents*line.quantity/100)});
    }
    if(record.projectLocked&&record.quoteAmount!=null)describe(body,[[T('Issued total','Total émis'),money(record.quoteAmount)]]);
    else if(lines.length)describe(body,[[T('Items subtotal (before taxes)','Sous-total articles (avant taxes)'),lines.some(x=>x.unitCents==null)?T('Price to confirm','Prix à confirmer'):money(lines.reduce((n,x)=>n+x.unitCents*x.quantity,0)/100)]]);
    if(p.version)element('small',body,{class:'dim',text:T('Saved draft','Brouillon enregistré')+' · v'+p.version});
    if(!record.projectLocked)button(body,T('Edit project & prepare quote','Modifier le projet et préparer le devis'),()=>route(record,'project'),{class:'button primary event-edit-button',icon:'quotes'});
    else element('p',body,{class:'dim',text:T('This project is locked to protect the payment or completed event.','Ce projet est verrouillé pour protéger le paiement ou l’événement terminé.')});
  }
  async function resolveOpportunity(record,provided){
    if(provided)return provided;
    if(!allowed('leads'))return null;
    try{
      const x=await api(salesPath+'/legacy/event/'+encodeURIComponent(record.id));
      if(!x.opportunityId)return null;
      return await api(salesPath+'/records/'+encodeURIComponent(x.opportunityId));
    }catch(e){if(e.status===404||e.status===403||e.status===503)return null;throw e;}
  }
  async function mount(host,detail,title,provided){
    const record=await api('/api/crm/website/events/'+encodeURIComponent(detail.id));
    if(!host.isConnected)return;
    drawer.classList.add('event-drawer');
    text(title,record.eventType||T('Event request','Demande d’événement'));
    const root=element('div',host,{class:'event-workspace stack'});
    const top=element('section',root,{class:'event-hero'});
    const headline=element('div',top,{class:'event-hero-head'});
    const intro=element('div',headline);
    element('small',intro,{class:'dim',text:[record.reference,T('Website request','Demande Web')].filter(Boolean).join(' · ')});
    element('h2',intro,{text:record.name||record.eventType});
    element('p',intro,{class:'dim',text:[date(record.preferredDate),record.eventTime,record.guests?record.guests+' '+T('participants','participants'):''].filter(Boolean).join(' · ')});
    element('span',headline,{class:'pill',text:statusLabel(record.quoteStage||record.status)||T('New request','Nouvelle demande')});
    const nav=element('nav',root,{class:'event-tabs record-tabs workspace-tabs','aria-label':T('Project sections','Sections du projet')});
    const stage=detail.tab?.startsWith('stage:')?detail.tab:'';
    const active=stage?'activity':['quote','newQuote','quotes','project'].includes(detail.tab)?'project':['activity','files'].includes(detail.tab)?detail.tab:'overview';
    for(const [key,label] of labels()){
      const tab=button(nav,label,()=>route(record,key),{class:'event-tab'});
      if(key===active)tab.setAttribute('aria-current','page');
    }
    const body=element('div',root,{class:'stack event-body'});
    if(active==='overview'){
      const info=sectionBox(body,T('Customer & event details','Client et détails de l’événement'),'contact');
      const a=record.project?.address||record.address||{};
      describe(info,[[T('Customer','Client'),record.name],[T('Email','Courriel'),record.email],[T('Phone','Téléphone'),record.phone],
        [T('Contact preference','Contact préféré'),record.contactPreference==='phone'?T('Phone','Téléphone'):record.contactPreference==='email'?T('Email','Courriel'):null],
        [T('Event','Événement'),record.eventType],[T('Date & time','Date et heure'),[date(record.preferredDate,true),record.eventTime].filter(Boolean).join(' · ')],
        [T('Participants','Participants'),record.guests],[T('Venue / address','Lieu / adresse'),addressText(a)||record.location],
        [T('Customer notes','Notes du client'),record.originalRequest?.message||record.originalRequest?.expertBrief]]);
      projectSummary(body,record);
      original(body,record);
    }else if(active==='project'){
      if(record.projectLocked)projectSummary(body,record);
      else {
        const panel=panelFor(body,T('Edit project & quote','Modifier le projet et le devis'),'quotes');
        const form=element('form',panel,{class:'detail-body'});
        if(record.quoteRevision)describe(form,[[T('Issued revision','Révision émise'),record.quoteRevision],[T('Issued total','Total émis'),money(record.quoteAmount)]]);
        window.ARTYProjectEditor.mount(form,record);
      }
      original(body,record);
    }
    const opportunity=await resolveOpportunity(record,provided);
    if(!host.isConnected)return;
    const actions=element('div',top,{class:'event-quick actions'});
    const error=element('p',top,{class:'notice',role:'alert'});
    async function action(fn){
      try{await fn();}catch(e){text(error,e.message);}
    }
    if(record.email){
      if(opportunity)button(actions,T('Email','Courriel'),()=>openRecordRoute('mail',opportunity.id,{tab:'compose',replace:true}),{icon:'inbox'});
      else if(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(record.email))element('a',actions,{href:'mailto:'+record.email,class:'button',text:T('Email','Courriel')});
    }
    if(record.phone)element('a',actions,{href:'tel:'+String(record.phone).replace(/[^0-9+]/g,''),class:'button',text:T('Call','Appeler')});
    if(opportunity&&!opportunity.archived)button(actions,T('Follow-up','Suivi'),()=>window.ARTYOperations.taskEditor({linked:opportunity,refresh:refreshWorkspace}),{icon:'calendar'});
    if(active==='activity'){
      if(opportunity)await window.ARTYRecord.eventActivity(body,opportunity,stage);
      else{
        const panel=sectionBox(body,T('Project activity','Activité du projet'),'tasks');
        element('p',panel,{text:T('Link this request to Sales to log calls, notes, meetings and tasks.','Associez la demande à Ventes pour consigner les appels, notes, rencontres et tâches.')});
        if(allowed('leads'))button(panel,T('Link to sales pipeline','Associer à la filière'),()=>void action(async()=>{await api(salesPath+'/legacy','POST',{kind:'event',id:String(record.id)});await refreshWorkspace();}),{icon:'opportunity'});
      }
      const operations=element('details',body,{class:'panel detail-body event-original'});
      element('summary',operations,{text:T('Event operations','Gestion de l’événement')});
      window.ARTYOperations.webRecord(operations,'events',record);
      const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto'}).format(new Date());
      if(allowed('events')&&record.quoteConfirmedAt&&!record.crmCompletedAt&&record.preferredDate&&record.preferredDate<=day)
        button(operations,T('Mark event completed','Marquer l’événement comme terminé'),()=>void action(async()=>{await api('/api/crm/website/events/'+encodeURIComponent(record.id)+'/complete','POST',{});await refreshWorkspace();}),{icon:'tasks'});
    }
    if(active==='files'){
      const source=sectionBox(body,T('Customer design files','Fichiers de création du client'),'quotes');
      const files=record.originalRequest?.customKit?.designFiles||[];
      const names={paintedPreview:T('Painted preview','Aperçu peint'),sourceImage:T('Original artwork','Création originale'),traceImage:T('Production tracing','Tracé de production')};
      for(const key of files)element('a',source,{href:'/api/crm/website/events/'+encodeURIComponent(record.id)+'/design/'+key,target:'_blank',rel:'noopener noreferrer',text:names[key]||key,class:'button'});
      if(!files.length)element('p',source,{class:'empty',text:T('No customer artwork attached.','Aucune création client jointe.')});
      if(opportunity)window.ARTYRecord.eventFiles(body,opportunity);
    }
  }
  window.ARTYEventWorkspace={mount};
})();
