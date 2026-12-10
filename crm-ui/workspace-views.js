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

  function quotePage(query,agreements=false,pipeline='',page=1,status='',signal) {
    const params=new URLSearchParams({q:query||'',page,pipeline,status,includeEvents:'1'});
    const base=allowed('leads')?salesPath+(agreements?'/agreement-directory':'/quote-directory')+'?':'/api/crm/website/events?quotes=1&';
    return api(base+params,'GET',undefined,{signal});
  }
  async function quoteData(query,signal) {
    return (await quotePage(query,false,'',1,'',signal)).records;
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
    let page=Number(params.get('page'))||1,epoch=0;
    function display({records,more}) {
      results.replaceChildren();
      if(!records.length)empty(results,'No matching records.','Aucun dossier trouvé.');
      else {
      const body=table(results,agreements?[T('Agreement','Entente'),T('Opportunity','Opportunité'),T('Status','Statut'),T('Renewal','Renouvellement')]:
        [T('Quote','Devis'),T('Customer','Client'),T('Type','Type'),T('Status','Statut'),T('Amount','Montant')]);
      for(const row of records){
        const line=element('tr',body);
        button(element('td',line),row.title||row.reference||T('Proposal','Proposition'),
          ()=>agreements?openRecordRoute('agreement',row.opportunityId):openQuote(row),{class:'text-button'});
        element('td',line,{text:row.customer||'—'});
        if(!agreements)element('td',line,{text:business()[row.pipeline]||'—'});
        element('span',element('td',line),{class:'pill',text:(stateLabels[row.state||row.status]||'—')+
          (row.confirmed?' · '+stateLabels.confirmed:'')});
        element('td',line,{text:agreements?date(row.renewOn)||'—':row.totalCents?money(row.totalCents/100):'—'});
      }
      }
      pages(results,page,more,value=>{page=value;updateViewParams({page:page===1?'':page});void load();});
    }
    async function load() {
      const request=++epoch;
      results.replaceChildren();
      const pending=loading(results);
      try{
        const value=await quotePage(query.value.trim(),agreements,pipeline.value,page,status.value);
        if(request===epoch&&results.isConnected)display(value);
      }catch(error){if(request===epoch)element('p',results,{class:'notice',role:'alert',text:error.message});}
      finally{pending.remove();}
    }
    toolbar.onsubmit=event=>{event.preventDefault();page=1;updateViewParams({q:query.value.trim(),pipeline:pipeline.value,status:status.value,page:''});void load();};
    pipeline.onchange=()=>{page=1;updateViewParams({pipeline:pipeline.value,page:''});void load();};
    status.onchange=()=>{page=1;updateViewParams({status:status.value,page:''});void load();};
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

  window.ARTYViews={quotes,templates,quoteData,openQuote};
})();
