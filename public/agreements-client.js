(function(){
  'use strict';
  const language=()=>window.I18n?.language?.()==='en'?'en':'fr';
  const copy=(fr,en)=>language()==='en'?en:fr;
  const esc=value=>String(value??'').replace(/[&<>"']/g,key=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[key]));
  const englishChoice=()=>'<label class="agreement-check"><input type="checkbox" name="englishChoice">'+
    'I have been presented with the French version and expressly choose to enter into this agreement in English.</label>';
  const acceptanceChoice=()=>'<label class="agreement-check"><input type="checkbox" name="accepted" required>'+
    copy('J’accepte cette version du contrat.','I accept this version of the agreement.')+'</label>';
  function choice(form, selected) {
    return {accepted:form.elements.accepted?.checked===true,frenchVersionPresented:true,
      language:selected,englishChoice:selected==='en'&&form.elements.englishChoice?.checked===true};
  }
  async function request(path,body,headers) {
    const response=await artyFetch(path,{method:'POST',headers,body:JSON.stringify(body)});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||copy('Impossible de traiter cette demande. Réessayez.',
      'Could not process this request. Please try again.'));
    return data;
  }
  function saveBlob(blob,filename){
    const href=URL.createObjectURL(blob),anchor=document.createElement('a');
    anchor.href=href;
    anchor.download=filename;
    anchor.click();
    setTimeout(()=>URL.revokeObjectURL(href),30000);
  }
  function renderQuote(container,quote,token,actions) {
    let selected=quote.acceptedAt?language():'fr';
    const url='/api/event-quotes/'+encodeURIComponent(token);
    const stage=quote.agreementStage;
    const paid=['paid','refund_pending','refunded'].includes(quote.paymentStatus);
    const canRespond=Boolean(quote.offer)&&['sent','viewed','modification_requested'].includes(stage);
    const canPay=!paid&&quote.paymentStatus!=='processing'&&Boolean(quote.acceptedAt)&&['accepted','payment_pending'].includes(stage);
    const states={
      sent:['Proposition envoyée','Proposal sent'],viewed:['Proposition à vérifier','Review your proposal'],
      modification_requested:['Modification demandée','Changes requested'],accepted:['Contrat accepté','Agreement accepted'],
      payment_pending:['Paiement en attente','Payment pending'],fully_paid:['Paiement reçu','Payment received'],
      confirmed:['Événement confirmé','Event confirmed'],declined:['Proposition refusée','Proposal declined'],
      cancelled:['Proposition annulée','Proposal cancelled'],refunded:['Remboursé','Refunded']
    };
    const state=quote.confirmedAt&&quote.paymentStatus==='paid'?'confirmed':quote.paymentStatus==='refunded'?'refunded':stage;
    const status=states[state]||states.viewed;
    container.innerHTML='<div class="event-payment-shell agreement-proposal"><header><a href="/" class="event-payment-brand">'+
      '<img src="/logoarty.png" alt="Arty Création"></a><strong>'+copy(...status)+'</strong></header><div class="agreement-proposal-content">'+
      '<div class="agreement-tools"><a class="btn btn-ghost btn-sm" data-pdf>'+copy('Télécharger le PDF','Download PDF')+
      '</a><button type="button" class="btn btn-ghost btn-sm" data-print>'+copy('Imprimer','Print')+
      '</button><button type="button" class="btn btn-ghost btn-sm" data-language></button></div><div data-contract></div>'+
      (window.ArtyLegalLinks?.links(['private-events','privacy'])||'')+
      (canRespond?'<form data-response><div data-choices></div>'+acceptanceChoice()+
        '<div class="agreement-tools"><button type="submit" class="btn btn-orange">'+copy('Accepter cette proposition','Accept this proposal')+
        '</button><button type="button" class="btn btn-ghost" data-change>'+copy('Demander une modification','Request changes')+
        '</button><button type="button" class="btn btn-ghost" data-decline>'+copy('Refuser','Decline')+'</button></div></form>'+
        '<form data-change-form hidden><label>'+copy('Modifications souhaitées','Requested changes')+
        '<textarea name="message" maxlength="1400" rows="3" required></textarea></label><button type="submit" class="btn btn-teal">'+
        copy('Envoyer la demande','Send request')+'</button></form>':'')+
      (canPay?'<button type="button" class="btn btn-orange" id="eventQuotePrepareButton">'+copy('Continuer au paiement','Continue to payment')+
        '</button><div class="event-quote-stripe" id="eventQuoteStripePanel" hidden><div id="event-quote-payment-element"></div>'+
        '<div id="eventQuotePaymentMessage" role="status"></div><button type="button" class="btn btn-orange" id="eventQuotePayButton">'+
        copy('Payer','Pay')+' '+esc(I18n.currency(quote.quoteAmount))+'</button></div>':'')+
      (paid&&actions.totals?actions.totals(quote):'')+'<p role="status" data-feedback></p></div></div>';
    const form=container.querySelector('[data-response]'),edit=container.querySelector('[data-change-form]');
    const lang=container.querySelector('[data-language]');
    function display(){
      container.querySelector('[data-contract]').innerHTML=quote.proposal[selected];
      lang.textContent=selected==='fr'?'Read in English':'Lire en français';
      container.querySelector('[data-pdf]').href=url+'/proposal.pdf?lang='+selected;
      if(form){
        form.querySelector('[data-choices]').innerHTML=selected==='en'?englishChoice():'';
        if(form.elements.englishChoice)form.elements.englishChoice.required=true;
        form.elements.accepted.checked=false;
      }
    }
    lang.addEventListener('click',()=>{selected=selected==='fr'?'en':'fr';display();});
    container.querySelector('[data-print]').addEventListener('click',()=>window.print());
    async function respond(action,details={}){
      const buttons=Array.from(container.querySelectorAll('form button'));
      buttons.forEach(button=>button.disabled=true);
      try{
        const data=await request(url+'/respond',{action,revision:quote.revision,...details},{'Content-Type':'application/json'});
        actions.update(data);
      }catch(error){container.querySelector('[data-feedback]').textContent=error.message;}
      finally{buttons.forEach(button=>button.disabled=false);}
    }
    form?.addEventListener('submit',event=>{event.preventDefault();respond('accept',{...choice(form,selected),token:quote.offer.token});});
    container.querySelector('[data-decline]')?.addEventListener('click',()=>{
      if(confirm(copy('Refuser cette proposition?','Decline this proposal?')))respond('decline');
    });
    container.querySelector('[data-change]')?.addEventListener('click',()=>{edit.hidden=false;edit.elements.message.focus();});
    edit?.addEventListener('submit',event=>{event.preventDefault();respond('request_change',{message:edit.elements.message.value});});
    container.querySelector('#eventQuotePrepareButton')?.addEventListener('click',actions.prepare);
    container.querySelector('#eventQuotePayButton')?.addEventListener('click',actions.confirm);
    display();
  }
  window.ArtyAgreements={renderQuote,saveBlob};
})();