(function(){
  'use strict';
  const t=(fr,en)=>I18n.language()==='en'?en:fr;
  const e=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fields={
    company:['Entreprise','Company'],duration:['Durée','Duration'],facilitation:['Animation','Facilitation'],
    experience:['Expérience (FR)','Experience (FR)'],experienceEn:['Expérience (EN)','Experience (EN)'],
    included:['Matériel et services compris','Included materials and services'],
    conditions:['Conditions et échéances (FR)','Terms and deadlines (FR)'],
    conditionsEn:['Conditions et échéances (EN)','Terms and deadlines (EN)'],
    paymentTerms:['Modalités de paiement (FR)','Payment terms (FR)'],
    paymentTermsEn:['Modalités de paiement (EN)','Payment terms (EN)'],
    cancellations:['Annulation et report (FR)','Cancellation and rescheduling (FR)'],
    cancellationsEn:['Annulation et report (EN)','Cancellation and rescheduling (EN)'],
    responsibilities:['Responsabilités (FR)','Responsibilities (FR)'],
    responsibilitiesEn:['Responsabilités (EN)','Responsibilities (EN)']
  };
  function input(label,name,value='',type='text',extra=''){
    return '<label>'+e(label)+'<input name="'+name+'" type="'+type+'" value="'+e(value)+'" '+extra+'></label>';
  }
  function line(value={}){
    const row=document.createElement('div');
    row.className='legal-admin-grid';
    row.dataset.quoteLine='';
    row.innerHTML=input(t('Description (FR)','Description (FR)'),'description',value.name,'text','maxlength="250"')+
      input(t('Description (EN)','Description (EN)'),'descriptionEn',value.en,'text','maxlength="250"')+
      input(t('Quantité','Quantity'),'quantity',value.qty||1,'number','min="1" max="1000" step="1"')+
      input(t('Prix unitaire CAD','Unit price CAD'),'unitPrice',value.unitPrice,'number','min="0" max="10000" step="0.01"')+
      '<button type="button" class="btn btn-ghost btn-sm">'+t('Retirer','Remove')+'</button>';
    row.querySelector('button').onclick=()=>row.remove();
    return row;
  }
  function mount(container,request,refresh){
    if(!container)return;
    const detail=request.quoteDetails||{},locked=Boolean(request.quotePaidAt);
    container.innerHTML='<details class="legal-admin-section"><summary>'+t('Détails et lignes du devis','Quote details and line items')+
      '</summary><div class="legal-admin-grid">'+Object.entries(fields).map(([key,labels])=>
      input(t(...labels),key,detail[key],'text','maxlength="'+(/^(conditions|paymentTerms|cancellations|responsibilities)/.test(key)?2800:500)+'"')).join('')+
      input(t('Rabais CAD','Discount CAD'),'discount',request.quoteDiscount||0,'number','min="0" step="0.01"')+
      '</div><div data-quote-lines></div><button type="button" class="btn btn-teal btn-sm" data-add-line>'+
      t('Ajouter un article','Add a line item')+'</button></details>'+
      (request.quoteRevision?'<details class="legal-admin-section"><summary>'+t('Contrat et révisions','Agreement and revisions')+'</summary>'+
        '<p>'+e('Rev. '+request.quoteRevision+' · '+(!locked&&new Date(request.paymentLinkExpiresAt).getTime()<Date.now()?
          t('Expiré','Expired'):request.quoteStage))+'</p>'+
        (request.quoteContactResponse?.message?'<p>'+e(request.quoteContactResponse.message)+'</p>':'')+
        (request.quoteHistory||[]).slice().reverse().map(history=>'<p>'+e('Rev. '+history.revision+' · '+history.stage+
          (history.agreement?' · '+history.agreement.acceptedAt:''))+'</p>').join('')+
        (currentUser?.role==='admin'&&!request.quoteAgreement&&['sent','viewed','modification_requested'].includes(request.quoteStage)?
          '<form data-external class="legal-admin-section">'+input(t('Preuve d’acceptation avec livraison du contrat français','Acceptance and French delivery evidence'),
            'evidence','','text','required maxlength="1200"')+'<label>'+t('Langue du contrat','Agreement language')+
            '<select name="language"><option value="fr">Français</option><option value="en">English</option></select></label>'+
            '<label><input type="checkbox" name="englishChoice">'+t('Choix exprès de l’anglais, si applicable','Express choice of English, if applicable')+
            '</label><button class="btn btn-teal btn-sm">'+t('Consigner l’acceptation','Record acceptance')+'</button></form>':'')+
        (currentUser?.role==='admin'&&locked&&!request.quoteConfirmedAt&&request.quotePaymentStatus==='paid'?
          '<button type="button" class="btn btn-teal btn-sm" data-confirm-event>'+t('Confirmer l’événement','Confirm event')+'</button>':'')+
        (currentUser?.role==='admin'&&!locked&&request.quoteStage!=='cancelled'?
          '<form data-cancel class="legal-admin-section">'+input(t('Motif interne d’annulation','Internal cancellation reason'),
          'reason','','text','required maxlength="600"')+'<button class="btn btn-ghost btn-sm">'+t('Annuler la proposition','Cancel proposal')+'</button></form>':'')+
        '<p role="status"></p></details>':'');
    const list=container.querySelector('[data-quote-lines]');
    (request.quoteLines||[]).forEach(value=>list.append(line(value)));
    const add=container.querySelector('[data-add-line]');
    add.onclick=()=>{if(list.children.length<30)list.append(line());};
    if(locked)for(const control of container.querySelectorAll('details:first-child input,details:first-child button'))control.disabled=true;
    async function save(action,body,button){
      button.disabled=true;
      try{
        const response=await artyFetch('/api/admin/event-requests/'+request.id+'/'+action,{method:'POST',headers:authH(),body:JSON.stringify(body)});
        if(!response.ok)throw new Error(t('Vérifiez le statut, les renseignements et la version du devis.','Check the quote status, details and revision.'));
        await refresh();
      }catch(error){container.querySelector('[role="status"]').textContent=error.message;}
      finally{button.disabled=false;}
    }
    const external=container.querySelector('[data-external]');
    if(external)external.onsubmit=event=>{
      event.preventDefault();
      save('agreement',{evidence:external.elements.evidence.value,language:external.elements.language.value,revision:request.quoteRevision,
        accepted:true,frenchVersionPresented:true,englishChoice:external.elements.englishChoice.checked},event.submitter);
    };
    const cancel=container.querySelector('[data-cancel]');
    if(cancel)cancel.onsubmit=event=>{
      event.preventDefault();
      if(confirm(t('Annuler cette proposition?','Cancel this proposal?')))save('agreement-cancellation',{reason:cancel.elements.reason.value},event.submitter);
    };
    const confirmButton=container.querySelector('[data-confirm-event]');
    if(confirmButton)confirmButton.onclick=()=>save('agreement-confirmation',{},confirmButton);
  }
  function payload(id){
    const container=document.getElementById('event-quote-admin-details-'+id);
    if(!container)return {};
    const value=(node,name)=>node.querySelector('[name="'+name+'"]')?.value||'';
    const quoteDetails=Object.fromEntries(Object.keys(fields).map(key=>[key,value(container,key)]));
    const quoteLines=Array.from(container.querySelectorAll('[data-quote-line]'),node=>({
      description:value(node,'description'),descriptionEn:value(node,'descriptionEn'),
      quantity:value(node,'quantity'),unitPrice:value(node,'unitPrice')
    }));
    return {quoteLines,quoteDiscount:value(container,'discount'),quoteDetails};
  }
  window.ArtyQuoteAdmin={mount,payload};
})();