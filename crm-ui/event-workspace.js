'use strict';
(()=>{
  const labels=()=>[['overview',T('Overview','Vue d’ensemble')],['project',T('Items & quote','Articles et devis')],['communication',T('Communication','Communication')],['activity',T('Activity','Activité')],['files',T('Files','Fichiers')]];
  const addressText=a=>[a?.line1,a?.city,a?.province,a?.postal,a?.country].filter(Boolean).join(', ');
  const route=(record,tab)=>openRecordRoute('events',String(record.id),{tab,replace:true});
  function sectionBox(host,title,iconName){
    return element('div',panelFor(host,title,iconName),{class:'detail-body'});
  }
  function original(host,record){
    const o=record.originalRequest||{};
    const detail=element('details',host,{class:'panel detail-body event-original'});
    element('summary',detail,{text:T('Original website request','Demande Web originale')});
    describe(detail,[[T('Customer','Client'),o.name],[T('Email','Courriel'),o.email],[T('Phone','Téléphone'),o.phone],[T('Event','Événement'),o.eventType],[T('Date','Date'),date(o.preferredDate)],[T('Participants','Participants'),o.guests],
      [T('Address','Adresse'),addressText(o.address)],[T('Notes','Notes'),o.message],[T('Concept','Concept'),o.expertBrief]]);
    for(const x of o.inventoryItems||[])element('p',detail,{text:x.name+' × '+x.quantity});
    if(o.customKit)element('p',detail,{text:[o.customKit.productLabel,o.customKit.sizeLabel,o.customKit.notes].filter(Boolean).join(' · ')});
    return detail;
  }
  function projectSummary(host,record){
    const p=record.project||{},lines=record.projectLocked?(record.quoteLines?.length?record.quoteLines.map(x=>({name:x.name,en:x.en,quantity:x.qty,unitCents:Math.round(x.unitPrice*100)})):record.issuedItems||p.lines||[]):p.lines||[];
    const panel=panelFor(host,T('Requested items','Articles demandés'),'quotes');
    const body=element('div',panel,{class:'detail-body'});
    if(!lines.length)element('p',body,{class:'empty',text:T('No proposal items yet. Add products or services to prepare a quote.','Aucun article pour le moment. Ajoutez des produits ou services pour préparer un devis.')});
    for(const line of lines){
      const row=element('div',body,{class:'event-project-item'});
      const img=(record.originalRequest?.inventoryItems||[]).find(x=>String(x.kitId)===String(line.kitId))?.image;
      // Only load first-party, relative catalog artwork; never leak a staff visit to an arbitrary URL.
      if(typeof img==='string'&&/^\/(?!\/)[^\s\\]+$/.test(img))element('img',row,{src:img,alt:'',loading:'lazy',class:'event-item-thumb'});
      else icon(line.kind==='service'?'tasks':'orders',row);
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
    if(!record.projectLocked)button(body,T('Edit items & prepare quote','Modifier les articles et préparer le devis'),()=>route(record,'project'),{class:'button primary event-edit-button',icon:'quotes'});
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
  async function resolveRoute(detail){
    if(detail.kind==='events')return {detail};
    if(detail.kind==='leads'){
      const match=/^(event|manual):(.+)$/.exec(detail.id);
      if(!match)return null;
      if(match[1]==='event')return {detail:{...detail,kind:'events',id:match[2]}};
      const lead=await api('/api/crm/website/leads/'+encodeURIComponent(detail.id));
      const link=await api(salesPath+'/legacy/manual/'+encodeURIComponent(match[2]));
      if(!link.opportunityId)return {detail,lead};
      const opportunity=await api(salesPath+'/records/'+encodeURIComponent(link.opportunityId));
      if(opportunity.legacy?.kind==='event')return {detail:{...detail,kind:'events',id:String(opportunity.legacy.id)},opportunity};
      return {detail:{...detail,kind:'opportunity',id:opportunity.id},opportunity,lead};
    }
    const entry=detail.kind==='quote'?await api(salesPath+'/quotes/'+encodeURIComponent(detail.id)):null;
    let opportunity=await api(salesPath+'/records/'+encodeURIComponent(entry?.opportunityId||detail.id)),lead;
    if(opportunity.kind==='lead'&&detail.kind==='lead'){
      lead=opportunity;
      const linked=lead.related?.find(row=>row.kind==='opportunity'&&!row.archived);
      if(!linked)return {detail,lead};
      opportunity=await api(salesPath+'/records/'+encodeURIComponent(linked.id));
    }
    if(opportunity.kind!=='opportunity')return null;
    if(opportunity.legacy?.kind==='event'&&detail.kind!=='mail'&&detail.kind!=='agreement')
      return {detail:{kind:'events',id:String(opportunity.legacy.id),tab:detail.tab||(entry?'project':'overview')},opportunity};
    if(opportunity.legacy?.kind==='event'&&detail.kind==='mail')return null;
    if(!lead&&opportunity.sourceLeadId){
      try{lead=await api(salesPath+'/records/'+encodeURIComponent(opportunity.sourceLeadId));}
      catch(error){if(error.status!==403&&error.status!==404)throw error;}
    }
    if(!lead&&opportunity.legacy?.kind==='manual'){
      try{lead=await api('/api/crm/website/leads/'+encodeURIComponent('manual:'+opportunity.legacy.id));}
      catch(error){if(error.status!==403&&error.status!==404)throw error;}
    }
    return {detail:{kind:'opportunity',id:opportunity.id,tab:detail.kind==='agreement'?'agreement':
      detail.kind==='quote'?'quote':detail.kind==='mail'?(detail.tab||'mail'):(detail.tab||'overview'),
      thread:detail.thread,quoteId:entry?.id},opportunity,quote:entry,lead};
  }
  function quoteLanguageField(host,value){
    const select=field(host,T('Quote & email language','Langue du devis et du courriel'),{tag:'select'});
    for(const [code,label] of [['en','English'],['fr','Français']])element('option',select,{value:code,text:label});
    select.value=value==='en'?'en':'fr';return select;
  }
  function requestForm(host,record,expanded=false){
    const panel=element('details',host,{class:'panel detail-body event-original event-edit-details'});
    panel.open=expanded;
    element('summary',panel,{text:record.prospectOnly?T('Add request details','Ajouter les détails de la demande'):T('Edit customer & request details','Modifier le client et la demande')});
    if(record.detailsLocked){
      element('p',panel,{class:'dim',text:T('Details are protected while a payment is in progress or the event is paid, confirmed, completed or closed.','Les détails sont protégés pendant un paiement ou lorsque l’événement est payé, confirmé, terminé ou fermé.')});
      return panel;
    }
    const editing={...record,...record.pendingRequestDetails};
    const form=element('form',panel,{class:'stack'}),grid=element('div',form,{class:'fields'});
    const name=field(grid,T('Request contact name','Nom du contact de la demande'),{value:editing.name,attrs:{required:'',maxlength:140}});
    const phone=field(grid,T('Request phone','Téléphone de la demande'),{value:editing.phone,attrs:{type:'tel',maxlength:80}});
    const company=field(grid,T('Business / company name','Nom de l’entreprise'),{value:record.project?.quoteDetails?.company||'',attrs:{maxlength:500}});
    const quoteLanguage=quoteLanguageField(grid,record.project?.language||record.locale);
    const subject=field(grid,T('Requested product, service or event','Produit, service ou événement demandé'),{value:editing.eventType,attrs:{...(!record.prospectOnly&&{required:''}),maxlength:180}});
    const dateField=field(grid,T('Event date','Date de l’événement'),{value:(editing.preferredDate||'').slice(0,10),attrs:{type:'date'}});
    const time=field(grid,T('Event time','Heure de l’événement'),{value:(editing.eventTime||'').slice(0,5),attrs:{type:'time'}});
    const guests=field(grid,T('Participants','Participants'),{value:editing.guests??'',attrs:{type:'number',min:1,max:1000,...(!record.prospectOnly&&{required:''})}});
    const email=!record.email&&record.manualRequest?field(grid,T('Customer email','Courriel du client'),{attrs:{type:'email',maxlength:240}}):null;
    element('p',form,{class:'dim',text:T('Email/account identity stays unchanged. Address and pricing are edited under Items & quote.','L’identité du compte et le courriel restent inchangés. Modifiez l’adresse et le prix dans Articles et devis.')});
    if(record.quoteRevision)element('p',form,{class:'dim',text:T('Save a draft, then publish a revised quote to update the customer link and account.','Enregistrez un brouillon, puis émettez le devis révisé pour actualiser le lien et le compte client.')});
    const status=element('p',form,{class:'notice',role:'status'});
    const save=element('button',form,{class:'button primary',type:'submit',text:record.quoteRevision?T('Save draft changes','Enregistrer les modifications'):T('Save request details','Enregistrer les détails')});
    form.onsubmit=async event=>{
      event.preventDefault();if(save.disabled||!form.reportValidity())return;
      save.disabled=true;text(status,'');
      try{
        await api('/api/crm/website/events/'+encodeURIComponent(record.id)+'/details','PUT',{expectedUpdatedAt:record.updatedAt||'',name:name.value,phone:phone.value,...(email&&{email:email.value}),company:company.value,language:quoteLanguage.value,eventType:subject.value,preferredDate:dateField.value,eventTime:time.value,guests:guests.value?Number(guests.value):null});
        if(record.quoteRevision)await route(record,'project');else await refreshWorkspace();
      }catch(e){text(status,e.message);}
      finally{save.disabled=false;}
    };
    return panel;
  }
  function quoteSummary(host,record){
    const p=record.project||{},lines=p.lines||[];
    const panel=sectionBox(host,T('Quote & payment','Devis et paiement'),'quotes');
    element('span',panel,{class:'event-status pill',text:record.quoteRevision?statusLabel(record.quoteStage||record.status):T('Not issued','Non émis')});
    const amount=record.quoteRevision?record.quoteAmount:lines.length&&lines.every(x=>x.unitCents!=null)?(lines.reduce((n,x)=>n+x.unitCents*x.quantity,0)+(p.shippingCents||0)-(p.discountCents||0))/100:null;
    if(amount!=null)element('strong',panel,{class:'event-amount',text:money(amount)});
    element('p',panel,{class:'dim',text:record.quoteRevision?T('Issued total','Total émis'):T('Estimated total before taxes','Total estimé avant taxes')});
    describe(panel,[[T('Payment','Paiement'),record.quotePaymentStatus&&statusLabel(record.quotePaymentStatus)],[T('Quote version','Version du devis'),record.quoteRevision||null],[T('Quote email','Courriel du devis'),record.quoteRevision?({queued:T('Queued','En attente'),sending:T('Sending','En cours'),sent:T('Sent','Envoyé'),requires_review:T('Needs review','À vérifier'),failed:T('Failed','Échec'),disabled:T('Disabled','Désactivé')}[record.quoteEmailStatus]||record.quoteEmailStatus):'']]);
    if(record.quoteRevision&&record.quotePaymentStatus!=='paid'&&record.status!=='fermée'&&['failed','requires_review','not_configured','disabled'].includes(record.quoteEmailStatus)){
      const notice=element('p',panel,{class:'dim',role:'status'});
      const retry=button(panel,T('Resend existing quote','Renvoyer le devis existant'),async()=>{
        if(retry.disabled||!confirm(T('Verify delivery with the customer first. Resend the existing quote without changing it?','Vérifiez d’abord la livraison auprès du client. Renvoyer le devis sans modification?')))return;
        retry.disabled=true;
        try{const response=await api('/api/admin/event-requests/'+encodeURIComponent(record.id)+'/resend-quote','POST',{});
          text(notice,T('Email status: ','Statut du courriel : ')+response.emailStatus);
          if(response.emailStatus!=='sent')retry.disabled=false;
        }catch(error){text(notice,error.message);retry.disabled=false;}
      },{class:'button'});
    }
    button(panel,record.projectLocked?T('View quote','Voir le devis'):T('Prepare / revise quote','Préparer / réviser le devis'),()=>route(record,'project'),{class:'button event-quote-button',icon:'quotes'});
  }
  function createRequest(options={}){
    const host=openDialog(options.lead?T('New lead','Nouveau prospect'):T('New customer request','Nouvelle demande client'));
    const form=element('form',host,{class:'stack request-create-form'});
    element('p',form,{class:'dim',text:options.lead?T('Enter customer information. Leave the request title blank if they have not asked for anything yet.','Saisissez les coordonnées. Laissez le titre vide si aucune demande précise.'):T('Use this for a request received by phone, email or in person. Website requests appear automatically.','Pour une demande reçue par téléphone, courriel ou en personne. Les demandes Web apparaissent automatiquement.')});
    const grid=element('div',form,{class:'fields'});
    const category=field(grid,T('Lead category','Catégorie du prospect'),{tag:'select',wide:true});
    for(const [value,label] of [['event',T('Customer Lead','Prospect client')],['product',T('Wholesale','Vente en gros')],['partnership',T('Partnership','Partenariat')]])element('option',category,{value,text:label});
    category.value=['event','product','partnership'].includes(options.category)?options.category:'event';
    const name=field(grid,T('Customer name','Nom du client'),{attrs:{required:'',maxlength:140}});
    const email=field(grid,T('Email','Courriel'),{attrs:{...(!options.lead&&{required:''}),type:'email',maxlength:240}});
    const phone=field(grid,T('Phone (optional)','Téléphone (facultatif)'),{attrs:{type:'tel',maxlength:80}});
    const company=field(grid,T('Company (optional)','Entreprise (facultatif)'),{attrs:{maxlength:180}});
    const quoteLanguage=quoteLanguageField(grid,T('en','fr'));
    const syncLanguage=()=>{quoteLanguage.closest('label').hidden=category.value!=='event';};category.addEventListener('change',syncLanguage);syncLanguage();
    const title=field(grid,T('What are they requesting?','Que demande le client?'),{wide:true,attrs:{...(!options.lead&&{required:''}),maxlength:180,placeholder:T('e.g. 30 painting kits or corporate workshop','Ex. 30 trousses ou atelier corporatif')}});
    const guests=field(grid,T('Quantity / participants','Quantité / participants'),{value:options.lead?'':1,attrs:{type:'number',min:1,max:1000,...(!options.lead&&{required:''})}});
    const preferredDate=field(grid,T('Requested date (optional)','Date souhaitée (facultatif)'),{attrs:{type:'date'}});
    const message=field(form,T('Request notes','Notes de la demande'),{tag:'textarea',attrs:{rows:3,maxlength:3000}});
    const extra=element('details',form,{class:'panel detail-body'});
    element('summary',extra,{text:T('Delivery or event address (optional)','Adresse de livraison ou de l’événement (facultatif)')});
    const addressFields=element('div',extra,{class:'fields'}),address={};
    for(const [key,en,fr,max] of [['line1','Street','Rue',240],['city','City','Ville',120],['province','Province','Province',80],['postal','Postal code','Code postal',30],['country','Country','Pays',80]])
      address[key]=field(addressFields,T(en,fr),{value:key==='country'?'Canada':'',attrs:{maxlength:max}});
    if(options.lead){
      const more=element('details',form,{class:'panel detail-body'});
      element('summary',more,{text:T('Additional information (optional)','Informations supplémentaires (facultatives)')});
      const fields=element('div',more,{class:'fields'});
      for(const node of [company,title,guests,preferredDate])fields.append(node.closest('label'));
      more.append(message.closest('label'),extra);
      const sync=()=>{
        const quick=category.value==='event';email.required=!quick;guests.required=!quick;
        if(!quick&&!guests.value)guests.value='1';
      };
      category.addEventListener('change',sync);sync();
    }
    const status=element('p',form,{class:'notice',role:'alert'});
    const save=element('button',form,{type:'submit',class:'button primary',text:options.lead?T('Create lead','Créer le prospect'):T('Create request','Créer la demande')});
    form.onsubmit=async e=>{
      e.preventDefault();if(save.disabled||!form.reportValidity())return;
      if(!email.value&&!phone.value.trim()){text(status,T('Enter an email or phone number.','Saisissez un courriel ou un téléphone.'));return;}
      save.disabled=true;text(status,'');
      try{
        const data={prospect:Boolean(options.lead),name:name.value,email:email.value,phone:phone.value,company:company.value,title:title.value,
          guests:guests.value?Number(guests.value):null,preferredDate:preferredDate.value,message:message.value,address:Object.fromEntries(Object.entries(address).map(([key,node])=>[key,node.value]))};
        const selected=category.value;
        const result=selected==='event'?await api('/api/crm/website/events','POST',{...data,language:quoteLanguage.value}):
          await api(salesPath+'/records','POST',{kind:'opportunity',businessLead:{...data,category:selected}});
        dialog.close();
        await navigate('pipelines',false,{kind:selected==='event'?'events':'opportunity',id:result.id,tab:options.quote?'newQuote':undefined},{params:{pipeline:selected}});
      }catch(error){text(status,error.message);save.disabled=false;}
    };
  }
  function requestStageLabel(value){
    return ({new:T('Request received','Demande reçue'),working:T('In progress','En cours'),quote:T('Quote sent / review','Devis envoyé / révision'),
      payment:T('Awaiting payment','En attente de paiement'),paid:T('Paid / confirmed','Payé / confirmé'),closed:T('Closed','Fermée')})[value]||'';
  }
  async function mount(host,detail,title,provided){
    const record=await api('/api/crm/website/events/'+encodeURIComponent(detail.id));
    if(!host.isConnected)return;
    if(!host.closest('.event-page'))drawer.classList.add('event-drawer');
    if(!host.closest('.event-page'))text(title,record.eventType||T('Event request','Demande d’événement'));
    let opportunity=null,opportunityError='';
    try{opportunity=await resolveOpportunity(record,provided);}catch(e){opportunityError=e.message;}
    if(!host.isConnected)return;
    const root=element('div',host,{class:'event-workspace stack'});
    const top=element('section',root,{class:'event-hero'});
    const headline=element('div',top,{class:'event-hero-head'});
    const intro=element('div',headline);
    element('small',intro,{class:'dim',text:[record.reference,record.prospectOnly?T('Manual lead','Prospect manuel'):record.manualRequest?T('Staff-recorded request','Demande consignée par l’équipe'):T('Website request','Demande Web')].filter(Boolean).join(' · ')});
    element('h2',intro,{text:record.eventType||record.name||T('New lead','Nouveau prospect')});
    element('strong',intro,{class:'event-customer-name',text:record.name||record.email||''});
    element('p',intro,{class:'dim',text:[date(record.preferredDate),record.eventTime,!record.prospectOnly&&record.guests?record.guests+' '+T('participants','participants'):''].filter(Boolean).join(' · ')});
    const stageBadge=element('div',headline,{class:'event-stage'});
    element('small',stageBadge,{class:'dim',text:T('Request status','Statut de la demande')});
    element('span',stageBadge,{class:'pill event-status',text:record.prospectOnly?T('New lead','Nouveau prospect'):requestStageLabel(record.requestStage)||(statusLabel(record.quoteStage||record.status)||T('Request received','Demande reçue'))});
    if(record.prospectOnly&&allowed('leads')&&!record.archived){
      const stageChoice=field(stageBadge,T('Prospect stage','Étape du prospect'),{tag:'select'});
      for(const [value,label] of [['new',T('New lead','Nouveau prospect')],['contacted',T('Contacted','Contacté')],['interested',T('Interested','Intéressé')],['lost',T('Lost','Perdu')]])element('option',stageChoice,{value,text:label});
      stageChoice.value=record.prospectStage||'new';
      stageChoice.onchange=()=>void action(async()=>{await api('/api/crm/website/events/'+record.id+'/prospect','PATCH',{action:stageChoice.value});await refreshWorkspace();});
    }else if(allowed('leads'))button(stageBadge,T('Change status','Modifier le statut'),()=>void action(async()=>{
      const linked=await prepare(false);await route(record,'stage:'+(linked.pipelineStage||'new'));
    }),{class:'text-button'});
    else if(allowed('events'))button(stageBadge,T('Change status','Modifier le statut'),()=>route(record,'request-status'),{class:'text-button'});
    const nav=element('nav',root,{class:'event-tabs record-tabs workspace-tabs','aria-label':T('Project sections','Sections du projet')});
    const stage=detail.tab?.startsWith('stage:')?detail.tab:'';
    const active=stage||detail.tab==='request-status'?'activity':['quote','newQuote','quotes','project'].includes(detail.tab)?'project':['communication','compose','sms','call'].includes(detail.tab)?'communication':['activity','files'].includes(detail.tab)?detail.tab:'overview';
    for(const [key,label] of labels()){
      const tab=button(nav,label,()=>route(record,key),{class:'event-tab'});
      if(key===active)tab.setAttribute('aria-current','page');
    }
    const body=element('div',root,{class:'stack event-body'});
    const actions=element('div',top,{class:'event-quick actions'});
    const error=element('p',top,{class:'notice',role:'alert',text:opportunityError});
    let busy=false;
    async function action(fn){
      if(busy)return;busy=true;text(error,'');
      try{await fn();}catch(e){text(error,e.message);}finally{busy=false;}
    }
    async function prepare(attachContact=false){
      if(!allowed('leads'))throw new Error(T('Sales access is required.','L’accès commercial est requis.'));
      const linked=await api(salesPath+'/legacy','POST',{kind:'event',id:String(record.id),prepareRequest:true,attachContact});
      opportunity=await api(salesPath+'/records/'+encodeURIComponent(linked.id));
      return opportunity;
    }
    const communicate=mode=>void action(async()=>{await prepare(true);await route(record,mode);});
    if(record.email){
      if(allowed('leads'))button(actions,T('Email customer','Écrire au client'),()=>communicate('compose'),{icon:'inbox',class:'button primary'});
      else if(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(record.email))element('a',actions,{href:'mailto:'+record.email,class:'button',text:T('Email customer','Écrire au client')});
    }
    if(!record.detailsLocked)button(actions,record.quoteRevision?T('Edit / revise request','Modifier / réviser la demande'):T('Edit request','Modifier la demande'),()=>route(record,'project'),{icon:'settings'});
    if(record.phone&&allowed('leads')){
      button(actions,T('Call','Appeler'),()=>communicate('call'),{icon:'phone'});
      button(actions,T('SMS','SMS'),()=>communicate('sms'),{icon:'sms'});
    }else if(record.phone)element('a',actions,{href:'tel:'+String(record.phone).replace(/[^0-9+]/g,''),class:'button',text:T('Call','Appeler')});
    if(allowed('leads')&&!opportunity?.archived){
      button(actions,T('Add note','Ajouter une note'),()=>void action(async()=>window.ARTYRecord.eventLog(await prepare(false),'note')),{icon:'tasks'});
      button(actions,T('Follow-up','Suivi'),()=>void action(async()=>window.ARTYOperations.taskEditor({linked:await prepare(false),refresh:refreshWorkspace,followup:true})),{icon:'calendar'});
      if(!record.projectLocked)button(actions,T('New quote','Nouveau devis'),()=>route(record,'newQuote'),{icon:'quotes'});
    }
    if(record.canArchive){
      for(const [key,label] of record.archived?[['restore',T('Restore lead','Restaurer le prospect')]]:[['archive',T('Archive lead','Archiver le prospect')],['delete',T('Delete lead','Supprimer le prospect')]]){
        button(actions,label,()=>void action(async()=>{if(key!=='restore'&&!confirm(T('Remove this lead from the active list? History is retained.','Retirer ce prospect de la liste active? L’historique est conservé.')))return;
          await api('/api/crm/website/events/'+record.id+'/prospect','PATCH',{action:key});await navigate('pipelines',false,null,{params:{pipeline:'event'}});
        }),{class:'button'});
      }
    }
    if(active==='overview'){
      const columns=element('div',body,{class:'event-columns'});
      const main=element('div',columns,{class:'stack event-main'});
      const side=element('aside',columns,{class:'stack event-side'});
      const info=sectionBox(main,T('Request details','Détails de la demande'),'calendar');
      const a=record.project?.address||record.address||{};
      describe(info,[[T('Event','Événement'),record.eventType],[T('Date & time','Date et heure'),[date(record.preferredDate,true),record.eventTime].filter(Boolean).join(' · ')||'—'],
        [T('Participants','Participants'),record.guests],[T('Venue / address','Lieu / adresse'),addressText(a)||record.location||'—']]);
      if(record.pendingRequestDetails){
        const pending=sectionBox(main,T('Unpublished request changes','Modifications non publiées'),'quotes'),d=record.pendingRequestDetails;
        describe(pending,[[T('Name','Nom'),d.name],[T('Event','Événement'),d.eventType],[T('Date & time','Date et heure'),[date(d.preferredDate,true),d.eventTime].filter(Boolean).join(' · ')],[T('Participants','Participants'),d.guests]]);
        button(pending,T('Review and publish revised quote','Vérifier et émettre le devis révisé'),()=>route(record,'project'),{class:'button primary'});
      }
      const requestEditor=requestForm(main,record,record.prospectOnly);
      projectSummary(main,record);
      const message=sectionBox(main,T('Customer message','Message du client'),'inbox');
      element('p',message,{class:'event-message',text:record.originalRequest?.message||record.originalRequest?.expertBrief||T('No additional message.','Aucun message supplémentaire.')});
      original(main,record);
      const customer=sectionBox(side,T('Customer','Client'),'contact');
      element('strong',customer,{class:'event-contact-name',text:record.name||record.email||'—'});
      const company=record.project?.quoteDetails?.company??opportunity?.parents?.find(x=>x.kind==='company')?.name;
      describe(customer,[[T('Company','Entreprise'),company||T('Not specified','Non précisée')],[T('Quote & email language','Langue du devis et du courriel'),(record.project?.language||record.locale)==='en'?'English':'Français'],[T('Email','Courriel'),record.email||'—'],[T('Phone','Téléphone'),record.phone||'—'],
        [T('Preferred contact','Contact préféré'),record.contactPreference==='phone'?T('Phone','Téléphone'):record.contactPreference==='email'?T('Email','Courriel'):'—'],
        [T('Address','Adresse'),addressText(record.project?.address||record.address)||'—']]);
      if(!record.detailsLocked)button(customer,T('Edit customer details','Modifier les coordonnées'),()=>{requestEditor.open=true;requestEditor.scrollIntoView({block:'start'});requestEditor.querySelector('input')?.focus();},{class:'button',icon:'contact'});
      if(opportunity?.contactId)button(customer,T('Edit customer profile','Modifier le profil client'),()=>openRecordRoute('contact',opportunity.contactId),{class:'button',icon:'contact'});
      if(record.relatedRequests?.length){
        const related=sectionBox(side,T('Other requests from this customer','Autres demandes de ce client'),'quotes');
        for(const item of record.relatedRequests)button(related,[item.title,requestStageLabel(item.status)].filter(Boolean).join(' · '),()=>openRecordRoute('events',String(item.id)),{class:'button'});
      }
      const owner=sectionBox(side,T('Owner & follow-up','Responsable et suivi'),'calendar');
      describe(owner,[[T('Assigned to','Responsable'),opportunity?.owner?.name||T('Unassigned','Sans responsable')],[T('Next follow-up','Prochain suivi'),date(opportunity?.details?.followUpOn,true)||T('View scheduled tasks','Voir les tâches planifiées')]]);
      if(opportunity&&!opportunity.archived)button(owner,T('View follow-ups','Voir les suivis'),()=>route(record,'activity'),{class:'button',icon:'tasks'});
      quoteSummary(side,record);
      window.ARTYOperations.refundPanel(side,'event',record);
      if(opportunity&&!opportunity.archived){
        const recent=sectionBox(main,T('Recent activity','Activité récente'),'tasks');
        for(const entry of (opportunity.history||[]).slice(0,3)){
          const row=element('div',recent,{class:'event-history-row'});
          element('strong',row,{text:window.ARTYSales?.word(entry.action)||entry.action});
          element('small',row,{class:'dim',text:[date(entry.happened_at),entry.actor].filter(Boolean).join(' · ')});
        }
        if(!opportunity.history?.length)element('p',recent,{class:'dim',text:T('No recorded activity yet.','Aucune activité consignée.')});
        button(recent,T('Full activity history','Historique complet'),()=>route(record,'activity'),{class:'button',icon:'tasks'});
      }
    }else if(active==='project'){
      if(record.prospectOnly){
        element('p',body,{class:'dim',text:T('This lead is already selected. Enter what the customer is requesting to prepare their quote.','Ce prospect est déjà sélectionné. Saisissez sa demande pour préparer son devis.')});
        requestForm(body,record,true);return;
      }
      if(record.projectLocked)projectSummary(body,record);
      else {
        const panel=panelFor(body,T('Edit items & quote','Modifier les articles et le devis'),'quotes');
        const form=element('form',panel,{class:'detail-body'});
        if(record.quoteRevision)describe(form,[[T('Issued revision','Révision émise'),record.quoteRevision],[T('Issued total','Total émis'),money(record.quoteAmount)]]);
        window.ARTYProjectEditor.mount(form,record);
      }
      window.ARTYOperations.refundPanel(body,'event',record);
      original(body,record);
    }else if(active==='communication'){
      const panel=sectionBox(body,T('Customer communication','Communication client'),'inbox');
      const channels=element('div',panel,{class:'actions'});
      if(record.email&&allowed('leads')){
        const email=button(channels,T('Email','Courriel'),()=>communicate('communication'),{icon:'inbox'});
        email.setAttribute('aria-pressed',String(!['sms','call'].includes(detail.tab)));
      }
      if(record.phone&&allowed('leads')){
        button(channels,T('SMS','SMS'),()=>communicate('sms'),{icon:'sms'}).setAttribute('aria-pressed',String(detail.tab==='sms'));
        button(channels,T('Call','Appeler'),()=>communicate('call'),{icon:'phone'}).setAttribute('aria-pressed',String(detail.tab==='call'));
      }
      if(opportunity?.contactId&&!opportunity.archived){
        if(['sms','call'].includes(detail.tab))await window.ARTYPhone.mountRequest(panel,opportunity,detail.tab);
        else await window.ARTYWorkspace.mount(panel,{id:opportunity.id,tab:'mail',compose:detail.tab==='compose'});
      }else element('p',panel,{class:'dim',text:T('Choose a channel above to start communicating with this customer.','Choisissez un canal ci-dessus pour communiquer avec ce client.')});
    }
    if(active==='activity'){
      if(opportunity)await window.ARTYRecord.eventActivity(body,opportunity,stage);
      else{
        const panel=sectionBox(body,T('Project activity','Activité du projet'),'tasks');
        element('p',panel,{text:T('No recorded activity yet.','Aucune activité consignée.')});
        if(allowed('leads'))button(panel,T('Add follow-up','Ajouter un suivi'),()=>void action(async()=>window.ARTYOperations.taskEditor({linked:await prepare(false),refresh:refreshWorkspace,followup:true})),{icon:'calendar'});
      }
      const operations=element('details',body,{class:'panel detail-body event-original'});
      operations.open=detail.tab==='request-status';
      element('summary',operations,{text:T('Request status & operations','Statut et gestion de la demande')});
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
  window.ARTYEventWorkspace={mount,resolveRoute,createRequest,requestStageLabel};
})();
