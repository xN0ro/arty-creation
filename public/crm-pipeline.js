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
    state.activity='';state.stage='';state.visibility='active';state.period='';
    state.onState?.({pipeline:id,renewals:'',page:'',requestView:'',activity:'',stage:'',visibility:'',period:''});
    render();
    await loadBoard();
  }

  async function loadBoard() {
    const request=++state.request, block=state.board, pipeline=currentPipeline();
    if(!block||!pipeline)return;
     const scrollLeft=block.querySelector('.crm-pipeline-columns')?.scrollLeft||0;
    try {
      const response=await json('/pipelines/'+pipeline.id+'/board?'+new URLSearchParams({
        q:state.q,page:state.page,renewals:state.renewals?'1':'0',owner:state.owner||'',sort:state.sort||'recent',requests:state.managed?'1':'0',activity:state.activity||'',stage:state.stage||'',visibility:state.visibility||'active',period:state.period||'',
      }));
      if (request!==state.request || !block.isConnected) return;
      block.replaceChildren();
      const unified=Boolean(state.managed&&pipeline.id==='event'&&response.stages);
      const boardPipeline=unified?{...pipeline,stages:response.stages}:pipeline;
      if(unified&&response.stats)renderStats(block,response.stats);
      const selected=new Set();
      const launch=record=>record.eventId&&state.managed?window.ARTYCRM.record('events',String(record.eventId)):
        record.manualId&&state.managed?window.ARTYCRM.record('leads','manual:'+record.manualId):
        record.kind==='lead'&&state.managed?window.ARTYCRM.record('lead',record.id):
        record.sourceLeadId&&state.managed?window.ARTYCRM.record('lead',record.sourceLeadId):
        (state.open||openOpportunity)(record.id);
      if (state.mode==='table') {
        const scroll=el('div',block,{className:'crm-pipeline-scroll',tabIndex:0,role:'region','aria-label':T('Pipeline table','Tableau de la filière')});
        const table=el('table',scroll,{className:'crm-pipeline-table'});
        const head=el('tr',el('thead',table));
        if(unified)el('th',head,{textContent:T('Select','Sélect.'),scope:'col'});
        for (const title of [unified?T('Lead','Prospect'):T('Opportunity','Opportunité'),T('Stage','Étape'),T('Owner','Responsable'),T('Estimated revenue','Revenu estimé'),
          T('Next action','Prochaine action'),T('Quote','Devis'),T('Payment','Paiement')]) {
          el('th',head,{textContent:title,scope:'col'});
        }
        const rows=el('tbody',table);
        for (const record of response.records) {
          const row=el('tr',rows);
          if(unified){const cell=el('td',row);if(record.canArchive&&!record.archived){const check=el('input',cell,{type:'checkbox','aria-label':record.name});check.onchange=()=>{if(check.checked)selected.add(record.eventId);else selected.delete(record.eventId);};}}
          const leadCell=el('td',row);button(leadCell,record.name,()=>launch(record));
          if(record.company&&record.company!==record.name)el('small',leadCell,{className:'lead-table-sub',textContent:record.company});
          if(record.prospecting?.status&& !['won','lost'].includes(record.pipelineStage))el('small',leadCell,{className:'lead-table-sub',textContent:record.prospecting.status==='interested'?T('Interested','Intéressé'):T('Contacted','Contacté')});
          if(record.prospecting?.awaitingReply)el('small',leadCell,{className:'lead-table-sub',textContent:T('Awaiting reply','En attente de réponse')});
          const stage=stageChoices(boardPipeline).find(([id])=>id===record.pipelineStage)?.[1]||'';
          el('td',row,{textContent:[stage,progressLabel(record.pipelineProgress)].filter(Boolean).join(' · ')});
          el('td',row,{textContent:record.owner?.name||'—'});
          el('td',row,{textContent:record.details.amountCents==null?'—':money(record.details.amountCents)});
          el('td',row,{textContent:record.prospecting?.followUp||record.details.nextAction||record.details.followUpOn||'—'});
          el('td',row,{textContent:dealStatus(record.quoteStatus)});
          el('td',row,{textContent:dealStatus(record.paymentStatus)});
        }
      } else {
        const columns=el('div',block,{className:'crm-pipeline-columns',tabIndex:0,role:'region','aria-label':T('Kanban board','Tableau Kanban')});
        for (const stage of boardPipeline.stages) {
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
              if(record&&record.pipelineStage!==stage.id)void moveCard(record,stage,boardPipeline,unified);
            };
          }
          for (const rec of response.records.filter(record=>record.pipelineStage===stage.id)) {
            const card=button(column,rec.name,()=>launch(rec));
            card.classList.add('crm-pipeline-card');
            if(state.managed&&!rec.requestOnly&&rec.kind!=='lead'&&(!unified||rec.pipeline)){
              card.draggable=true;
              card.ondragstart=event=>{state.dragged=rec;event.dataTransfer?.setData('text/plain',rec.id);};
              card.ondragend=()=>{state.dragged=null;for(const target of columns.querySelectorAll('.drop-target'))target.classList.remove('drop-target');};
            }
            if(rec.customerName)el('small',card,{className:'customer-request-name',textContent:rec.customerName});
            if(rec.reference)el('small',card,{textContent:rec.reference});
            if (rec.owner) el('small',card,{textContent:rec.owner.name});
            if(rec.details.amountCents!=null)el('strong',card,{className:'deal-value',textContent:money(rec.details.amountCents)});
            if (rec.pipelineProgress) el('small',card,{textContent:progressLabel(rec.pipelineProgress)});
            if(rec.prospecting?.status&&!['won','lost'].includes(rec.pipelineStage))el('small',card,{className:'lead-prospect-status',textContent:rec.prospecting.status==='interested'?T('Interested','Intéressé'):T('Contacted','Contacté')});
            if(rec.details.followUpOn||rec.details.nextAction)el('small',card,{className:rec.details.followUpOn<response.today?'deal-overdue':'',
              textContent:[rec.details.nextAction,rec.details.followUpOn].filter(Boolean).join(' · ')});
            if(rec.quoteStatus||rec.paymentStatus)el('small',card,{textContent:[rec.quoteStatus&&dealStatus(rec.quoteStatus),rec.paymentStatus&&dealStatus(rec.paymentStatus)].filter(Boolean).join(' · ')});
            if (rec.renewOn) el('small',card,{textContent:T('Renewal review ','Révision du renouvellement ')+rec.renewOn});
          }
        }
        columns.scrollLeft=scrollLeft;
      }
      if(unified&&state.mode==='table'&&state.visibility!=='archived'){const bar=el('div',block,{className:'crm-pipeline-actions'});button(bar,T('Archive selected','Archiver la sélection'),async event=>run(event.currentTarget,async()=>{if(!selected.size||!confirm(T('Archive selected leads?','Archiver les prospects sélectionnés?')))return;let failed=0;for(const id of selected){try{const r=await artyFetch('/api/crm/website/events/'+encodeURIComponent(id)+'/prospect',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'archive'})});if(!r.ok)failed++;}catch{failed++;}}await loadBoard();if(failed)message(T('Some leads could not be archived.','Certains prospects n’ont pas pu être archivés.'),true);}));}
      if (response.records.length===0) el('p',block,{textContent:unified?T('No matching leads.','Aucun prospect correspondant.'):T('No matching opportunities.','Aucune opportunité correspondante.')});
      const pages=el('div',block,{className:'crm-pipeline-actions'});
      if (state.page>1) button(pages,T('Previous','Précédent'),()=>changePage(-1));
      if (response.more) button(pages,T('Next','Suivant'),()=>changePage(1));
    } catch (error) { if (request===state.request) message(error.message,true); }
  }

  function renderStats(block,s){
    const wrap=el('section',block,{className:'lead-stats','aria-label':T('Lead statistics','Statistiques des prospects')});
    for(const [name,value] of [[T('Total leads','Total prospects'),s.total],[T('Contacted','Contactés'),s.contacted],[T('Awaiting reply','En attente de réponse'),s.awaitingReply],[T('Follow-ups','Suivis'),s.followUps],[T('Quotes / advanced','Devis / avancés'),s.quoted],[T('Won','Gagnés'),s.won],[T('Conversion','Conversion'),(s.total?100*s.won/s.total:0).toFixed(1)+'%'],[T('Paid event revenue','Revenus événements payés'),money(s.revenueCents)]]){
      const item=el('div',wrap,{className:'lead-stat'});el('small',item,{textContent:name});el('strong',item,{textContent:String(value)});
    }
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
  async function moveCard(record,stage,pipeline,unified=false) {
    if(unified){
      const actual=state.pipelines.find(p=>p.id===record.pipeline);
      const target={new:record.pipeline==='partnership'?'prospecting':'new',discussion:'contacted',quoted:record.pipeline==='partnership'?'proposed':'quoted',payment:'payment',won:record.pipeline==='event'?'booked':'won',lost:'lost'}[stage.id];
      const next=actual?.stages.find(s=>s.id===target);
      if(!next||record.prospectOnly){message(T('Open the lead to change its status or add request details.','Ouvrez le prospect pour modifier son statut ou ajouter sa demande.'),true);return;}
      const current={...record,pipelineStage:record.actualPipelineStage};
      return moveCard(current,next,actual,false);
    }
    if(stage.outcome!=='open'||pipeline.stages.findIndex(item=>item.id===stage.id)<pipeline.stages.findIndex(item=>item.id===record.pipelineStage)){
      return record.eventId?window.ARTYCRM.record('events',String(record.eventId),{tab:'stage:'+stage.id}):state.open(record.id,'stage:'+stage.id);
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
      const title=state.managed&&!state.settings?({event:T('Customer Leads','Prospects clients'),product:T('Wholesale','Vente en gros'),partnership:T('Partnerships','Partenariats')}[row.id]||label(row)):label(row);
      const control=button(nav,title,()=>choose(row.id),row.id===state.pipeline);
      control.setAttribute('aria-pressed',String(row.id===state.pipeline));
      if(state.managed&&!state.settings&&row.id==='event')control.classList.add('customer-requests-tab');
    }
    if(state.settings){configure(host,current);return;}
    if(state.managed&&current.id==='event'){
      el('p',host,{className:'customer-request-intro dim',textContent:T('Customer leads and website requests, from first contact to confirmed sale.','Prospects clients et demandes Web, du premier contact à la vente confirmée.')});
    }else if(state.managed){
      el('p',host,{className:'customer-request-intro dim',textContent:current.id==='product'?
        T('For stores, distributors and resellers. Customer kit and event requests belong in Customer Leads.','Pour les boutiques, distributeurs et revendeurs. Les demandes clients sont dans Prospects clients.'):
        T('For collaborations, venues, resellers and commercial agreements.','Pour les collaborations, lieux, revendeurs et ententes commerciales.')});
    }
    const form=el('form',host,{className:'crm-pipeline-filters'});
    const search=field(form,current.id==='event'&&state.managed?T('Search leads','Rechercher les prospects'):T('Search opportunities','Rechercher une opportunité'),{type:'search',value:state.q,maxLength:100});
    const modes=select(form,T('View','Vue'),[['board','Kanban'],['table',T('Table','Tableau')]],state.mode);
    modes.onchange=()=>{state.mode=modes.value;state.onState?.({view:state.mode});loadBoard();};
    const reminders=current.id==='partnership'?field(form,T('Renewal review due within 30 days','Révision du renouvellement dans les 30 jours'),{type:'checkbox',checked:state.renewals}):null;
    const staff=state.managed?select(form,T('Owner','Responsable'),[
      ['',T('Everyone in scope','Toute l’équipe autorisée')],...(state.people||[]).map(person=>[person.email,person.name]),
    ],state.owner):null;
    const sorting=state.managed?select(form,T('Sort','Trier'),[['recent',T('Last updated','Dernière mise à jour')],
      ['value',T('Highest value','Valeur la plus élevée')],['action',T('Next follow-up','Prochain suivi')],['name',T('Name','Nom')]],state.sort):null;
    const customer=state.managed&&current.id==='event';
    const activity=customer?select(form,T('Activity','Activité'),[['',T('All activity','Toutes les activités')],['active',T('Active leads','Prospects actifs')],['untouched',T('Not contacted','Non contactés')],['contacted',T('Contacted','Contactés')],['interested',T('Interested','Intéressés')],['waiting',T('Contacted, no reply','Contactés, sans réponse')],['replied',T('Replied','Réponse reçue')],['followup',T('Follow-up scheduled','Suivi planifié')],['overdue',T('Overdue follow-up','Suivi en retard')],['nofollowup',T('No follow-up','Sans suivi')],['closed',T('Closed','Fermés')]],state.activity):null;
    const stage=customer?select(form,T('Stage / status','Étape / statut'),[['',T('All stages','Toutes les étapes')],['prospect',T('New lead','Nouveau prospect')],['new',T('Request received','Demande reçue')],['discussion',T('In discussion','En discussion')],['quoted',T('Quote sent','Devis envoyé')],['payment',T('Awaiting payment','En attente de paiement')],['won',T('Won','Gagné')],['lost',T('Lost','Perdu')],['contacted',T('Contacted (status)','Contacté (statut)')],['interested',T('Interested (status)','Intéressé (statut)')]],state.stage):null;
    const visibility=customer?select(form,T('Visibility','Visibilité'),[['active',T('Active list','Liste active')],['archived',T('Archived / deleted','Archivés / supprimés')]],state.visibility):null;
    const period=customer?field(form,T('Created since','Créé depuis'),{type:'date',value:state.period||''}):null;
    submit(form,T('Apply filters','Appliquer les filtres'),async()=>{
      state.q=search.value; state.page=1; state.renewals=Boolean(reminders?.checked);
      state.owner=staff?.value||'';state.sort=sorting?.value||'recent';
      state.activity=activity?.value||'';state.stage=stage?.value||'';state.visibility=visibility?.value||'active';state.period=period?.value||'';
      state.onState?.({q:state.q,renewals:state.renewals?'1':'',owner:state.owner,sort:state.sort,activity:state.activity,stage:state.stage,visibility:state.visibility,period:state.period,page:''});
      await loadBoard();
    });
    if(state.managed){
      const actions=el('div',host,{className:'crm-pipeline-actions board-actions'});
      button(actions,T('New lead','Nouveau prospect'),()=>window.ARTYEventWorkspace.createRequest({lead:true,category:current.id}),true);
      button(actions,T('New quote','Nouveau devis'),()=>window.ARTYRecord.pickLead({category:current.id}));
      if(current.id==='event'&&window.ARTYCRM.canOpen?.('orders'))button(actions,T('Online orders','Commandes Web'),()=>window.ARTYCRM.section('orders'));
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
    for(const entry of stored){const row=el('div',parent,{className:'crm-pipeline-actions'});button(row,entry.name,()=>{window.ARTYCRM.closeDialog();window.ARTYCRM.pipeline(entry.filters);});button(row,T('Remove','Retirer'),()=>{localStorage.setItem(key,JSON.stringify(stored.filter(x=>x.name!==entry.name)));window.ARTYCRM.closeDialog();savedViews();});}
    const form=el('form',parent,{className:'crm-pipeline-actions'});
    const name=field(form,T('View name','Nom de la vue'),{required:true,maxLength:50});
    submit(form,T('Save current view','Enregistrer la vue actuelle'),async()=>{
      const value=name.value.trim();if(!value)return;
      const filters={pipeline:state.pipeline,q:state.q,sort:state.sort,owner:state.owner,view:state.mode,renewals:state.renewals?'1':'',activity:state.activity||'',stage:state.stage||'',visibility:state.visibility||'active',period:state.period||''};
      const next=[...stored.filter(entry=>entry.name!==value),{name:value,filters}].slice(-12);
      localStorage.setItem(key,JSON.stringify(next));
      savedViews();
    });
  }

  async function exportBoard() {
    const pages=[];
    for(let page=1;page<=56;page++){
      const result=await json('/pipelines/'+state.pipeline+'/board?'+new URLSearchParams({q:state.q,owner:state.owner,sort:state.sort,page,renewals:state.renewals?'1':'0',requests:state.managed?'1':'0',activity:state.activity||'',stage:state.stage||'',visibility:state.visibility||'active',period:state.period||''}));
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
       
      state.q=params.get('q')||'';state.owner=params.get('owner')||'';state.sort=params.get('sort')||'recent';
      state.mode=params.get('view')==='board'?'board':params.get('view')==='table'||state.pipeline==='event'?'table':'board';state.renewals=params.get('renewals')==='1';
      state.activity=params.get('activity')||'';state.stage=params.get('stage')||'';state.visibility=params.get('visibility')||'active';state.period=params.get('period')||'';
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
