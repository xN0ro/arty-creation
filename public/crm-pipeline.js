/* Arty CRM pipelines */
(() => {
  'use strict';
  const base='/api/admin/crm/sales';
  const state={ pipeline:'partnership',mode:'board',page:1,q:'',renewals:false,request:0,selectedRequest:0 };
  const T=(en,fr)=>I18n.language?.()==='en'?en:fr;
  const label=row=>T(row.en,row.fr);

  function el(tag,parent,props={}) {
    const item=document.createElement(tag);
    for (const [key,value] of Object.entries(props)) {
      if (key.startsWith('aria-')) item.setAttribute(key,value);
      else item[key]=value;
    }
    parent?.append(item);
    return item;
  }
  function field(parent,labelText,props={},tag='input') {
    const wrap=el('label',parent);
    el('span',wrap,{textContent:labelText});
    return el(tag,wrap,{'aria-label':labelText,...props});
  }
  function fill(control,choices,value) {
    control.replaceChildren();
    for (const [key,textContent] of choices) el('option',control,{value:key,textContent});
    if (value!==undefined) control.value=value;
  }
  function select(parent,labelText,choices,value) {
    const control=field(parent,labelText,{},'select');
    fill(control,choices,value);
    return control;
  }
  function button(parent,title,handler,primary=false) {
    return el('button',parent,{type:'button',textContent:title,className:'btn btn-sm '+(primary?'btn-orange':'btn-ghost'),onclick:handler});
  }
  function message(value,error=false) {
    state.notice.textContent=value;
    state.notice.setAttribute('role',error?'alert':'status');
  }
  async function run(button,work) {
    if (button.disabled) return;
    message('');
    button.disabled=true;
    try { await work(); }
    catch (error) { message(error.message,true); }
    finally { button.disabled=false; }
  }
  function submit(form,title,work) {
    const save=el('button',form,{type:'submit',className:'btn btn-orange btn-sm',textContent:title});
    form.onsubmit=event=>{event.preventDefault();run(save,work);};
  }
  async function api(path,method='GET',data) {
    const headers={ ...authH() };
    if (data!==undefined) headers['Content-Type']='application/json';
    const res=await artyFetch(base+path,{method,headers,body:data===undefined?undefined:JSON.stringify(data)});
    if (!res.ok) {
      const error=await res.json().catch(()=>({}));
      throw new Error(error.error||T('Could not complete the request.','Impossible de traiter la demande.'));
    }
    return res;
  }
  async function json(...args) { return (await api(...args)).json(); }
  async function download(path,name) {
    const url=URL.createObjectURL(await (await api(path)).blob());
    const a=el('a',document.body,{href:url,download:name});
    a.click();
    a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  const money=cents=>new Intl.NumberFormat(T('en-CA','fr-CA'),{style:'currency',currency:'CAD'}).format(Number(cents||0)/100);
  const kit={ T,el,field,fill,select,button,message,run,submit,json,download,money };

  function stageChoices(pipeline) { return pipeline.stages.map(stage=>[stage.id,label(stage)]); }
  function currentPipeline() { return state.pipelines.find(p=>p.id===state.pipeline); }
  function progressLabel(fact) {
    return ({
      contact:T('Contact recorded','Contact consigné'),quote:T('Quote published','Devis publié'),
      changes:T('Changes requested','Modifications demandées'),acceptance:T('Quote accepted','Devis accepté'),
      payment:T('Payment recorded','Paiement consigné'),agreement:T('Agreement signed','Entente signée'),
      reply:T('Customer replied','Réponse du client'),meeting:T('Meeting scheduled','Rencontre planifiée'),
      confirmation:T('Event confirmed','Événement confirmé'),completion:T('Event completed','Événement terminé'),
    })[fact?.reason] || '';
  }

  async function choose(id) {
    state.pipeline=id;
    state.selectedRequest++;
    state.page=1;
    state.renewals=false;
    if(!state.managed)state.q='';
    state.requestView='';
    state.onState?.({pipeline:id,renewals:'',page:'',requestView:''});
    render();
    await loadBoard();
  }

  async function loadBoard() {
    const request=++state.request, block=state.board, pipeline=currentPipeline();
    if(!block||!pipeline)return;
    if(state.managed&&!state.settings&&pipeline.id==='event'&&state.requestView!=='sales')return loadRequests(request,block);
    const scrollLeft=block.querySelector('.crm-pipeline-columns')?.scrollLeft||0;
    try {
      const response=await json('/pipelines/'+pipeline.id+'/board?'+new URLSearchParams({
        q:state.q,page:state.page,renewals:state.renewals?'1':'0',owner:state.owner||'',sort:state.sort||'recent',
      }));
      if (request!==state.request || !block.isConnected) return;
      block.replaceChildren();
      const launch=state.open||openOpportunity;
      if (state.mode==='table') {
        const scroll=el('div',block,{className:'crm-pipeline-scroll',tabIndex:0,role:'region','aria-label':T('Pipeline table','Tableau de la filière')});
        const table=el('table',scroll,{className:'crm-pipeline-table'});
        const head=el('tr',el('thead',table));
        for (const title of [T('Opportunity','Opportunité'),T('Stage','Étape'),T('Owner','Responsable'),T('Estimated revenue','Revenu estimé'),
          T('Next action','Prochaine action'),T('Quote','Devis'),T('Payment','Paiement')]) {
          el('th',head,{textContent:title,scope:'col'});
        }
        const rows=el('tbody',table);
        for (const record of response.records) {
          const row=el('tr',rows);
          button(el('td',row),record.name,()=>launch(record.id));
          const stage=stageChoices(pipeline).find(([id])=>id===record.pipelineStage)?.[1]||'';
          el('td',row,{textContent:[stage,progressLabel(record.pipelineProgress)].filter(Boolean).join(' · ')});
          el('td',row,{textContent:record.owner?.name||'—'});
          el('td',row,{textContent:record.details.amountCents==null?'—':money(record.details.amountCents)});
          el('td',row,{textContent:record.details.nextAction||record.details.followUpOn||'—'});
          el('td',row,{textContent:dealStatus(record.quoteStatus)});
          el('td',row,{textContent:dealStatus(record.paymentStatus)});
        }
      } else {
        const columns=el('div',block,{className:'crm-pipeline-columns',tabIndex:0,role:'region','aria-label':T('Kanban board','Tableau Kanban')});
        for (const stage of pipeline.stages) {
          const column=el('section',columns,{className:'crm-pipeline-column'});
          const totals=response.stageTotals?.[stage.id];
          const head=el('header',column,{className:'stage-heading'});
          el('h3',head,{textContent:label(stage)});
          if(state.managed||totals){
            el('span',head,{textContent:String(totals?.count||0)});
            el('strong',head,{textContent:money(totals?.valueCents||0)});
          }
          if(state.managed){
            column.ondragover=event=>{if(state.dragged){event.preventDefault();column.classList.add('drop-target');}};
            column.ondragleave=event=>{if(!column.contains(event.relatedTarget))column.classList.remove('drop-target');};
            column.ondrop=event=>{
              event.preventDefault();column.classList.remove('drop-target');
              const record=state.dragged;state.dragged=null;
              if(record&&record.pipelineStage!==stage.id)void moveCard(record,stage,pipeline);
            };
          }
          for (const rec of response.records.filter(record=>record.pipelineStage===stage.id)) {
            const card=button(column,rec.name,()=>launch(rec.id));
            card.classList.add('crm-pipeline-card');
            if(state.managed){
              card.draggable=true;
              card.ondragstart=event=>{state.dragged=rec;event.dataTransfer?.setData('text/plain',rec.id);};
              card.ondragend=()=>{state.dragged=null;for(const target of columns.querySelectorAll('.drop-target'))target.classList.remove('drop-target');};
            }
            if (rec.owner) el('small',card,{textContent:rec.owner.name});
            if(rec.details.amountCents!=null)el('strong',card,{className:'deal-value',textContent:money(rec.details.amountCents)});
            if (rec.pipelineProgress) el('small',card,{textContent:progressLabel(rec.pipelineProgress)});
            if(rec.details.followUpOn||rec.details.nextAction)el('small',card,{className:rec.details.followUpOn<response.today?'deal-overdue':'',
              textContent:[rec.details.nextAction,rec.details.followUpOn].filter(Boolean).join(' · ')});
            if(rec.quoteStatus||rec.paymentStatus)el('small',card,{textContent:[rec.quoteStatus&&dealStatus(rec.quoteStatus),rec.paymentStatus&&dealStatus(rec.paymentStatus)].filter(Boolean).join(' · ')});
            if (rec.renewOn) el('small',card,{textContent:T('Renewal review ','Révision du renouvellement ')+rec.renewOn});
          }
        }
        columns.scrollLeft=scrollLeft;
      }
      if (response.records.length===0) el('p',block,{textContent:T('No matching opportunities.','Aucune opportunité correspondante.')});
      const pages=el('div',block,{className:'crm-pipeline-actions'});
      if (state.page>1) button(pages,T('Previous','Précédent'),()=>changePage(-1));
      if (response.more) button(pages,T('Next','Suivant'),()=>changePage(1));
    } catch (error) { if (request===state.request) message(error.message,true); }
  }

  const requestStages=()=>[
    ['new',T('New requests','Nouvelles demandes')],['working',T('In progress','En cours')],
    ['quote',T('Quote sent / review','Devis envoyé / révision')],['payment',T('Awaiting payment','En attente de paiement')],
    ['paid',T('Paid / confirmed','Payées / confirmées')],['closed',T('Closed','Fermées')]
  ];
  const requestDay=value=>value?String(value).slice(0,10):'—';
  async function loadRequests(request,block){
    try{
      const res=await artyFetch('/api/crm/website/events?'+new URLSearchParams({requestBoard:'1',q:state.q,page:state.page,closed:state.closed?'1':'0'}));
      if(!res.ok)throw Error(T('Could not load customer requests.','Impossible de charger les demandes clients.'));
      const data=await res.json();
      if(request!==state.request||!block.isConnected)return;
      block.replaceChildren();
      const stages=requestStages().filter(([id])=>id!=='closed'||state.closed);
      const open=row=>window.ARTYCRM.record('events',String(row.id));
      const nameOf=id=>stages.find(x=>x[0]===id)?.[1]||id;
      if(state.mode==='table'){
        const table=el('table',el('div',block,{className:'crm-pipeline-scroll'}),{className:'crm-pipeline-table'});
        const head=el('tr',el('thead',table));
        for(const title of [T('Request','Demande'),T('Customer','Client'),T('Status','Statut'),T('Requested date','Date souhaitée'),T('Owner','Responsable'),T('Quote total','Total du devis')])
          el('th',head,{textContent:title,scope:'col'});
        const tbody=el('tbody',table);
        for(const row of data.records){
          const tr=el('tr',tbody);
          button(el('td',tr),row.title||row.reference,()=>open(row));
          for(const value of [row.name,nameOf(row.stage),requestDay(row.date),row.owner||'—',row.amountCents==null?'—':money(row.amountCents)])
            el('td',tr,{textContent:value});
        }
      }else{
        const columns=el('div',block,{className:'crm-pipeline-columns request-board-columns',tabIndex:0,role:'region','aria-label':T('Customer request board','Tableau des demandes clients')});
        for(const [id,label] of stages){
          const column=el('section',columns,{className:'crm-pipeline-column'});
          const head=el('header',column,{className:'stage-heading'});
          el('h3',head,{textContent:label});
          el('span',head,{textContent:String(data.totals?.[id]||0)});
          for(const row of data.records.filter(x=>x.stage===id)){
            const card=button(column,row.title||row.reference,()=>open(row));
            card.classList.add('crm-pipeline-card','customer-request-card');
            el('small',card,{className:'customer-request-name',textContent:row.name||'—'});
            el('small',card,{textContent:[row.reference,row.manual?T('Staff request','Demande interne'):T('Website','Web')].filter(Boolean).join(' · ')});
            if(row.date)el('small',card,{textContent:T('Requested: ','Souhaité : ')+requestDay(row.date)});
            if(row.owner)el('small',card,{textContent:row.owner});
            if(row.amountCents!=null)el('strong',card,{className:'deal-value',textContent:money(row.amountCents)});
          }
        }
      }
      if(!data.records.length)el('p',block,{textContent:T('No matching customer requests.','Aucune demande client correspondante.')});
      const pages=el('div',block,{className:'crm-pipeline-actions'});
      if(state.page>1)button(pages,T('Previous','Précédent'),()=>changePage(-1));
      if(data.more)button(pages,T('Next','Suivant'),()=>changePage(1));
    }catch(error){if(request===state.request)message(error.message,true);}
  }
  function renderRequestBoard(host,nav){
    const heading=el('div',host,{className:'customer-request-intro'});
    el('h3',heading,{textContent:T('Incoming customer requests','Demandes clients reçues')});
    el('p',heading,{textContent:T('Website kit orders, custom requests and private or corporate events appear here automatically.','Les demandes Web de trousses, de créations personnalisées et d’événements privés ou corporatifs apparaissent ici automatiquement.')});
    const form=el('form',host,{className:'crm-pipeline-filters request-board-filters'});
    const search=field(form,T('Search customer requests','Rechercher une demande client'),{type:'search',value:state.q,maxLength:120});
    const mode=select(form,T('View','Vue'),[['board','Kanban'],['table',T('List','Liste')]],state.mode);
    mode.onchange=()=>{state.mode=mode.value;state.onState?.({view:state.mode});void loadBoard();};
    const closed=field(form,T('Include closed requests','Inclure les demandes fermées'),{type:'checkbox',checked:state.closed});
    submit(form,T('Search','Rechercher'),async()=>{
      state.q=search.value;state.closed=closed.checked;state.page=1;
      state.onState?.({q:state.q,closed:state.closed?'1':'',page:''});await loadBoard();
    });
    const actions=el('div',host,{className:'crm-pipeline-actions board-actions'});
    button(actions,T('New customer request','Nouvelle demande client'),()=>window.ARTYEventWorkspace.createRequest(),true);
    if(window.ARTYCRM.canOpen?.('orders'))button(actions,T('Online orders','Commandes Web'),()=>window.ARTYCRM.section('orders'));
    button(actions,T('Advanced sales board','Filière commerciale avancée'),()=>{
      state.requestView='sales';state.page=1;state.q='';
      state.onState?.({requestView:'sales',q:'',page:''});render();void loadBoard();
    });
    state.board=el('div',host);
    state.detail=el('article',host,{className:'crm-pipeline-detail'});
  }
  function changePage(delta){state.page+=delta;state.onState?.({page:state.page===1?'':state.page});void loadBoard();}
  function dealStatus(value) {
    return ({
      draft:T('Draft','Brouillon'),issued:T('Quote available','Devis disponible'),accepted:T('Accepted','Accepté'),
      sent:T('Sent','Envoyé'),viewed:T('Viewed','Consulté'),expired:T('Expired','Expiré'),pending:T('Payment pending','Paiement en attente'),
      paid:T('Paid','Payé'),refunded:T('Refunded','Remboursé'),payment_pending:T('Payment pending','Paiement en attente'),
      confirmed:T('Confirmed','Confirmé'),fully_paid:T('Paid','Payé'),cancelled:T('Cancelled','Annulé'),declined:T('Declined','Refusé'),
      modification_requested:T('Changes requested','Modifications demandées'),ready:T('Payment ready','Paiement prêt'),
    })[value]||'—';
  }
  async function moveCard(record,stage,pipeline) {
    if(stage.outcome!=='open'||pipeline.stages.findIndex(item=>item.id===stage.id)<pipeline.stages.findIndex(item=>item.id===record.pipelineStage)){
      return state.open(record.id,'stage:'+stage.id);
    }
    try{
      await json('/records/'+record.id+'/pipeline','PATCH',{pipeline:pipeline.id,stage:stage.id,revision:record.revision,automatic:record.pipelineAutomatic!==false});
      await loadBoard();
    }catch(error){message(error.message,true);}
  }

  function configure(parent,pipeline) {
    const form=el('form',parent,{className:'crm-pipeline-editor'});
    const names=el('div',form,{className:'crm-pipeline-fields'});
    const en=field(names,T('Pipeline name · English','Nom de la filière · Anglais'),{value:pipeline.en,required:true,maxLength:100});
    const fr=field(names,T('Pipeline name · French','Nom de la filière · Français'),{value:pipeline.fr,required:true,maxLength:100});
    const list=el('div',form,{className:'crm-pipeline-settings'});
    const stages=pipeline.stages.map(item=>({...item}));
    function draw() {
      list.replaceChildren();
      for (const [index,s] of stages.entries()) {
        const row=el('div',list,{className:'crm-pipeline-stage-settings'});
        for (const [key,caption] of [['en',T('English stage name','Nom anglais')],['fr',T('French stage name','Nom français')]]) {
          field(row,caption,{value:s[key],required:true,maxLength:100,oninput:e=>{s[key]=e.target.value;}});
        }
        const result=select(row,T('Outcome','Résultat'),[['open',T('Open','En cours')],['won',T('Won','Gagné')],['lost',T('Lost','Perdu')]],s.outcome);
        result.onchange=e=>{s.outcome=e.target.value;};
        const actions=el('div',row,{className:'crm-pipeline-actions'});
        for (const [delta,caption] of [[-1,T('Earlier','Plus tôt')],[1,T('Later','Plus tard')]]) {
          const move=button(actions,caption,()=>{[stages[index],stages[index+delta]]=[stages[index+delta],stages[index]];draw();});
          move.disabled=index+delta<0||index+delta>=stages.length;
        }
        button(actions,T('Remove','Retirer'),()=>{stages.splice(index,1);draw();});
      }
    }
    draw();
    button(form,T('Add stage','Ajouter une étape'),()=>{
      if (stages.length>=24) return;
      stages.push({id:'custom-'+crypto.randomUUID().slice(0,8),en:'',fr:'',outcome:'open'});
      draw();
      list.lastElementChild?.querySelector('input')?.focus();
    });
    submit(form,T('Save pipeline','Enregistrer la filière'),async()=>{
      const saved=await json('/pipelines/'+pipeline.id,'PUT',{en:en.value,fr:fr.value,revision:pipeline.revision,stages});
      state.pipelines=state.pipelines.map(item=>item.id===saved.id?saved:item);
      render();
      await loadBoard();
      message(T('Pipeline saved.','Filière enregistrée.'));
    });
  }

  async function showAgreement(host,record,helpers={submit,run,message}) {
    const path='/records/'+record.id+'/agreement';
    const {revisions}=await json(path);
    const latest=revisions[0];
    host.replaceChildren();
    el('h4',host,{textContent:T('Partnership agreement','Entente de partenariat')});
    if (latest) el('p',host,{textContent:latest.title+' · '+({draft:T('Draft','Brouillon'),signed:T('Signed','Signée'),ended:T('Ended','Terminée')})[latest.status]});
    const history=el('details',host);
    el('summary',history,{textContent:T('Agreement history','Historique des ententes')});
    for (const version of revisions) {
      const row=el('div',history,{className:'crm-pipeline-actions'});
      el('span',row,{textContent:'v'+version.revision+' · '+version.title});
      if (version.attachment_id) button(row,T('Download document','Télécharger le document'),event=>helpers.run(event.currentTarget,
        ()=>download('/records/'+record.id+'/attachments/'+version.attachment_id,record.attachments.find(item=>item.id===version.attachment_id)?.name||'Arty-agreement')));
    }
    if (record.archived) return;
    const form=el('form',host,{className:'crm-pipeline-editor'});
    const grid=el('div',form,{className:'crm-pipeline-fields'});
    const title=field(grid,T('Agreement title','Titre de l’entente'),{value:latest?.title||'',maxLength:180,required:true});
    const status=select(grid,T('Agreement status','Statut de l’entente'),[['draft',T('Draft','Brouillon')],['signed',T('Signed','Signée')],['ended',T('Ended','Terminée')]],latest?.status||'draft');
    const dates=[
      ['signedOn','signed_on',T('Signed date','Date de signature')],
      ['effectiveOn','effective_on',T('Effective date','Date d’entrée en vigueur')],
      ['endsOn','ends_on',T('End date','Date de fin')],
      ['renewOn','renew_on',T('Renewal review date','Date de révision du renouvellement')],
    ].map(([key,stored,name])=>[key,field(grid,name,{type:'date',value:latest?.[stored]||''})]);
    const file=select(grid,T('Document from attachments','Document joint'),[['','—'],...record.attachments.map(item=>[item.id,item.name])],latest?.attachment_id||'');
    const notes=field(form,T('Internal notes','Notes internes'),{value:latest?.notes||'',maxLength:4000,rows:2},'textarea');
    helpers.submit(form,T('Save agreement revision','Enregistrer la révision de l’entente'),async()=>{
      await json(path,'POST',{revision:latest?.revision||0,title:title.value,status:status.value,attachmentId:file.value,notes:notes.value,
        ...Object.fromEntries(dates.map(([name,control])=>[name,control.value]))});
      await showAgreement(host,record,helpers);
      await loadBoard();
      helpers.message(T('Agreement recorded.','Entente enregistrée.'));
    });
  }

  async function openOpportunity(id) {
    const request=++state.selectedRequest;
    try {
      const record=await json('/records/'+id);
      if (request!==state.selectedRequest) return;
      if (record.pipeline && record.pipeline!==state.pipeline) {
        state.pipeline=record.pipeline; state.page=1; state.q=''; state.renewals=false;
        render(); await loadBoard();
        if (request!==state.selectedRequest) return;
      }
      const panel=state.detail;
      panel.replaceChildren();
      const heading=el('h3',panel,{textContent:record.name,tabIndex:-1});
      heading.focus();
      if (record.pipelineProgress) el('p',panel,{textContent:progressLabel(record.pipelineProgress)});
      button(panel,T('Open record and attachments','Ouvrir le dossier et les pièces jointes'),()=>window.ARTYSales.openOpportunity(id));
      if (!record.archived) {
        const form=el('form',panel,{className:'crm-pipeline-editor'});
        const grid=el('div',form,{className:'crm-pipeline-fields'});
        const pipeline=select(grid,T('Pipeline','Filière'),state.pipelines.map(p=>[p.id,label(p)]),record.pipeline||state.pipeline);
        const stage=select(grid,T('Manual stage','Étape manuelle'),stageChoices(state.pipelines.find(p=>p.id===pipeline.value)),record.manualPipelineStage||record.pipelineStage||undefined);
        pipeline.onchange=()=>fill(stage,stageChoices(state.pipelines.find(p=>p.id===pipeline.value)));
        const automatic=field(grid,T('Advance from recorded activity','Avancer selon les activités consignées'),{type:'checkbox',checked:record.pipelineAutomatic!==false});
        const reason=field(grid,T('Reason for won or lost','Motif du gain ou de la perte'),{value:record.details.reason||'',maxLength:180});
        submit(form,T('Save stage','Enregistrer l’étape'),async()=>{
          await json('/records/'+id+'/pipeline','PATCH',{pipeline:pipeline.value,stage:stage.value,revision:record.revision,reason:reason.value,automatic:automatic.checked});
          await openOpportunity(id);
          await loadBoard();
        });
      }
      if (record.pipeline) {
        const quote=el('section',panel,{className:'crm-pipeline-section'});
        if (record.pipeline==='event') {
          const data=await json('/records/'+id+'/quotes');
          if (data.eventId) button(quote,T('Open event quote','Ouvrir le devis événementiel'),()=>window.ARTYCRM.openLeadByKey('event',data.eventId));
          else el('p',quote,{textContent:T('Link an event inquiry to prepare its quote.','Associez une demande d’événement pour préparer son devis.')});
        } else await window.ARTYQuoteEditor.mount(quote,record,kit);
        if (record.pipeline==='partnership') {
          const agreement=el('section',panel,{className:'crm-pipeline-section'});
          await showAgreement(agreement,record);
        }
      }
    } catch (error) { if (request===state.selectedRequest) message(error.message,true); }
  }

  function render() {
    const host=state.view,current=currentPipeline();
    host.replaceChildren();
    const nav=el('div',host,{className:'crm-pipeline-actions'});
    const ordered=state.managed&&!state.settings?[...state.pipelines].sort((a,b)=>['event','product','partnership'].indexOf(a.id)-['event','product','partnership'].indexOf(b.id)):state.pipelines;
    for (const row of ordered) {
      const title=state.managed&&!state.settings&&row.id==='event'?T('Customer requests','Demandes clients'):label(row);
      const control=button(nav,title,()=>choose(row.id),row.id===state.pipeline);
      control.setAttribute('aria-pressed',String(row.id===state.pipeline));
      if(state.managed&&!state.settings&&row.id==='event')control.classList.add('customer-requests-tab');
    }
    if(state.settings){configure(host,current);return;}
    if(state.managed&&current.id==='event'){
      if(state.requestView!=='sales'){renderRequestBoard(host,nav);return;}
      const back=el('div',host,{className:'crm-pipeline-actions'});
      button(back,T('Back to customer requests','Retour aux demandes clients'),()=>choose('event'),true);
      el('small',back,{textContent:T('Advanced board for linked sales opportunities.','Filière avancée pour les opportunités commerciales associées.')});
    }else if(state.managed){
      el('p',host,{className:'customer-request-intro dim',textContent:current.id==='product'?
        T('For proactive wholesale and business kit sales. Website requests are in Customer requests.','Pour la vente proactive de trousses aux entreprises. Les demandes Web sont dans Demandes clients.'):
        T('For collaborations, venues, resellers and commercial agreements.','Pour les collaborations, lieux, revendeurs et ententes commerciales.')});
    }
    const form=el('form',host,{className:'crm-pipeline-filters'});
    const search=field(form,T('Search opportunities','Rechercher une opportunité'),{type:'search',value:state.q,maxLength:100});
    const modes=select(form,T('View','Vue'),[['board','Kanban'],['table',T('Table','Tableau')]],state.mode);
    modes.onchange=()=>{state.mode=modes.value;state.onState?.({view:state.mode});loadBoard();};
    const reminders=current.id==='partnership'?field(form,T('Renewal review due within 30 days','Révision du renouvellement dans les 30 jours'),{type:'checkbox',checked:state.renewals}):null;
    const staff=state.managed?select(form,T('Owner','Responsable'),[
      ['',T('Everyone in scope','Toute l’équipe autorisée')],...(state.people||[]).map(person=>[person.email,person.name]),
    ],state.owner):null;
    const sorting=state.managed?select(form,T('Sort','Trier'),[['recent',T('Last updated','Dernière mise à jour')],
      ['value',T('Highest value','Valeur la plus élevée')],['action',T('Next follow-up','Prochain suivi')],['name',T('Name','Nom')]],state.sort):null;
    submit(form,T('Apply filters','Appliquer les filtres'),async()=>{
      state.q=search.value; state.page=1; state.renewals=Boolean(reminders?.checked);
      state.owner=staff?.value||'';state.sort=sorting?.value||'recent';
      state.onState?.({q:state.q,renewals:state.renewals?'1':'',owner:state.owner,sort:state.sort,page:''});
      await loadBoard();
    });
    if(state.managed){
      const actions=el('div',host,{className:'crm-pipeline-actions board-actions'});
      button(actions,current.id==='product'?T('New wholesale sale','Nouvelle vente en gros'):current.id==='partnership'?T('New partnership','Nouveau partenariat'):T('New opportunity','Nouvelle opportunité'),()=>window.ARTYRecord.create('opportunity',{pipeline:current.id}),true);
      button(actions,T('Saved views','Vues enregistrées'),()=>savedViews());
      if(window.ARTYCRM.canExport?.())button(actions,T('Export current view','Exporter la vue actuelle'),async event=>run(event.currentTarget,()=>exportBoard()));
    }
    state.board=el('div',host);
    state.detail=el('article',host,{className:'crm-pipeline-detail'});
    if (state.canConfigure&&!state.managed) {
      const settings=el('details',host,{className:'crm-pipeline-detail'});
      el('summary',settings,{textContent:T('Pipeline settings','Paramètres de la filière')});
      configure(settings,current);
    }
  }

  function savedViews() {
    const parent=window.ARTYCRM.dialog(T('Saved views','Vues enregistrées'));
    const key='arty-crm-pipeline-views-'+(currentUser.userId||currentUser.email);
    let stored=[];
    try{stored=JSON.parse(localStorage.getItem(key)||'[]');}catch{}
    if(!Array.isArray(stored))stored=[];
    for(const entry of stored)button(parent,entry.name,()=>{
      window.ARTYCRM.closeDialog();window.ARTYCRM.pipeline(entry.filters);
    });
    const form=el('form',parent,{className:'crm-pipeline-actions'});
    const name=field(form,T('View name','Nom de la vue'),{required:true,maxLength:50});
    submit(form,T('Save current view','Enregistrer la vue actuelle'),async()=>{
      const value=name.value.trim();if(!value)return;
      const filters={pipeline:state.pipeline,q:state.q,sort:state.sort,owner:state.owner,view:state.mode,renewals:state.renewals?'1':''};
      const next=[...stored.filter(entry=>entry.name!==value),{name:value,filters}].slice(-12);
      localStorage.setItem(key,JSON.stringify(next));
      savedViews();
    });
  }

  async function exportBoard() {
    const pages=[];
    for(let page=1;page<=56;page++){
      const result=await json('/pipelines/'+state.pipeline+'/board?'+new URLSearchParams({q:state.q,owner:state.owner,sort:state.sort,page,renewals:state.renewals?'1':'0'}));
      pages.push(...result.records);
      if(!result.more)break;
    }
    const cell=value=>{const text=String(value??'');return '"'+(/^[\s]*[=+\-@]/.test(text)?"'":'')+text.replaceAll('"','""')+'"';};
    const csv=[['Opportunity','Stage','Owner','Value (CAD)','Next action'],...pages.map(row=>[row.name,row.pipelineStage,row.owner?.name,
      (Number(row.details.amountCents)||0)/100,row.details.nextAction])].map(row=>row.map(cell).join(',')).join('\r\n');
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));
    const link=el('a',document.body,{href:url,download:'arty-pipeline.csv'});
    link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  async function mount(host,pipeline,options={}) {
    if (pipeline) { state.pipeline=pipeline; state.page=1; state.q=''; state.renewals=false; }
    state.managed=Boolean(options.managed);state.settings=Boolean(options.settings);
    state.onState=options.onState;state.open=options.open;state.dragged=null;
    if(state.managed){
      const params=options.state;
      state.pipeline=pipeline||'event';state.page=Number(params.get('page'))||1;
      state.requestView=params.get('requestView')==='sales'?'sales':'';state.closed=params.get('closed')==='1';
      state.q=params.get('q')||'';state.owner=params.get('owner')||'';state.sort=params.get('sort')||'recent';
      state.mode=params.get('view')==='table'?'table':'board';state.renewals=params.get('renewals')==='1';
    }
    const marker=++state.request;
    state.selectedRequest=(state.selectedRequest||0)+1;
    state.notice=el('p',host,{role:'status',className:'crm-sales-notice'});
    state.view=el('div',host,{className:'crm-pipeline crm-sales'});
    try {
      const [data,team]=await Promise.all([json('/pipelines'),state.managed?json('/team'):null]);
      if (marker!==state.request) return;
      state.pipelines=data.pipelines; state.canConfigure=data.canConfigure;
      if(!currentPipeline())state.pipeline=data.pipelines[0].id;
      state.people=team?.people||[];
      render();
      if(!state.settings)await loadBoard();
    } catch (error) { if (marker===state.request) message(error.message,true); }
  }

  async function recordPanel(host,record,options={}) {
    const outer=el('div',host,{className:'crm-pipeline crm-sales compact-editor'});
    const notice=el('p',outer,{role:'alert',className:'notice'});
    const localMessage=value=>{notice.textContent=value;};
    const localRun=async(control,work)=>{
      if(control.disabled)return;
      localMessage('');
      control.disabled=true;
      try{await work();}catch(error){localMessage(error.message);}finally{control.disabled=false;}
    };
    const localSubmit=(form,title,work)=>{
      const control=el('button',form,{type:'submit',className:'btn btn-orange btn-sm',textContent:title});
      form.onsubmit=event=>{event.preventDefault();void localRun(control,work);};
    };
    const {pipelines}=await json('/pipelines');
    if(!outer.isConnected)return;
    const subtype=options.tab||'overview';
    if(!record.archived&&(subtype==='overview'||subtype.startsWith('stage:')||!record.pipeline)){
      const form=el('form',outer,{className:'crm-pipeline-editor'});
      const grid=el('div',form,{className:'crm-pipeline-fields'});
      const pipeline=select(grid,T('Pipeline','Filière'),pipelines.map(row=>[row.id,label(row)]),record.pipeline||pipelines[0].id);
      const picked=subtype.startsWith('stage:')?subtype.slice(6):'';
      const rewind=picked&&pipelines.find(row=>row.id===pipeline.value).stages.findIndex(row=>row.id===picked)<
        pipelines.find(row=>row.id===pipeline.value).stages.findIndex(row=>row.id===record.pipelineStage);
      const stage=select(grid,T('Manual stage','Étape manuelle'),stageChoices(pipelines.find(row=>row.id===pipeline.value)),
        picked||record.manualPipelineStage||record.pipelineStage||undefined);
      pipeline.onchange=()=>fill(stage,stageChoices(pipelines.find(row=>row.id===pipeline.value)));
      const automatic=field(grid,T('Advance from recorded activity','Avancer selon les activités consignées'),
        {type:'checkbox',checked:record.pipelineAutomatic!==false&&!rewind});
      const reason=field(grid,T('Reason for won or lost','Motif du gain ou de la perte'),{value:record.details.reason||'',maxLength:180});
      localSubmit(form,T('Save stage','Enregistrer l’étape'),async()=>{
        await json('/records/'+record.id+'/pipeline','PATCH',{pipeline:pipeline.value,stage:stage.value,revision:record.revision,reason:reason.value,automatic:automatic.checked});
        await options.refresh?.();
      });
    }
    if(!record.pipeline)return;
    if(subtype==='agreement'&&record.pipeline==='partnership')return showAgreement(outer,record,{submit:localSubmit,run:localRun,message:localMessage});
    if(!['quote','newQuote'].includes(subtype))return;
    if(record.pipeline==='event'){
      const data=await json('/records/'+record.id+'/quotes');
      if(data.eventId)button(outer,T('Open event proposal','Ouvrir le devis événementiel'),()=>window.ARTYCRM.record('events',String(data.eventId)));
      else el('p',outer,{textContent:T('Link an event inquiry before creating an event proposal.','Associez une demande d’événement avant de préparer le devis.')});
    }else await window.ARTYQuoteEditor.mount(outer,record,{...kit,submit:localSubmit,run:localRun,message:localMessage},{quoteId:options.quoteId,create:subtype==='newQuote'});
  }

  window.ARTYPipeline={mount,openOpportunity,recordPanel};
})();
