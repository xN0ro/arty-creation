(function(){
  'use strict';
  const language=()=>window.I18n?.language?.()==='en'?'en':'fr';
  const copy=(fr,en)=>language()==='en'?en:fr;
  const esc=value=>String(value??'').replace(/[&<>"']/g,key=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[key]));
  const englishChoice=()=>'<label class="agreement-check"><input type="checkbox" name="englishChoice">'+
    'I have been presented with the French version and expressly choose to enter into this agreement in English.</label>';
  const acceptanceChoice=()=>'<label class="agreement-check"><input type="checkbox" name="accepted" required>'+
    copy('J’ai lu et j’accepte le devis et ses conditions.','I have read and accept the proposal and its terms.')+'</label>';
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
  function renderPaidQuote(container,quote,token,actions) {
    const refunded=quote.paymentStatus==='refunded'||quote.quoteRefundStatus==='refunded';
    const pending=quote.paymentStatus==='refund_pending'||quote.quoteRefundStatus==='refund_pending';
    const partial=quote.quoteRefundStatus==='partial_refund'||Number(quote.quoteRefundedTotal)>0;
    const normal=!refunded&&!pending&&!partial&&quote.paymentStatus==='paid';
    const confirmed=normal&&Boolean(quote.confirmedAt);
    const summary=quote.proposalSummary||{};
    const heading=normal?copy('Merci pour votre paiement!','Thank you for your payment!'):
      refunded?copy('Votre paiement a été remboursé','Your payment has been refunded'):
      pending?copy('Votre remboursement est en cours','Your refund is processing'):
      copy('Votre paiement a été ajusté','Your payment has been adjusted');
    const message=normal?(confirmed?
      copy('Votre paiement a été reçu et votre événement est confirmé. Nous avons hâte de vous retrouver!','Your payment has been received and your event is confirmed. We look forward to seeing you!'):
      copy('Votre paiement a été reçu avec succès. Notre équipe vous contactera pour confirmer les derniers détails de votre événement.','Your payment was received successfully. Our team will contact you to confirm the final details of your event.')):
      refunded?copy('Retrouvez les détails du remboursement et de votre contrat dans votre compte.','Find your refund details and agreement in your account.'):
      copy('Vous pouvez suivre le montant net et l’état de votre remboursement dans votre compte.','You can track the net amount and refund status in your account.');
    const status=normal?copy('Paiement réussi','Payment successful'):refunded?copy('Remboursement confirmé','Refund confirmed'):
      pending?copy('Remboursement en cours','Refund processing'):copy('Remboursement partiel','Partial refund');
    const mark=normal?'<path d="m7 12 3.5 3.5L17 9"/>':pending?'<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>':'<path d="M5 12h14m-9-5-5 5 5 5"/>';
    const pdf='/api/event-quotes/'+encodeURIComponent(token)+'/proposal.pdf?lang='+encodeURIComponent(quote.agreementLanguage||language());
    container.innerHTML='<div class="quote-result '+(normal?'is-success':'is-adjusted')+'">'+
      '<a class="quote-result-brand" href="#/"><img src="/logoarty.png" alt="Arty Création"></a>'+
      '<div class="quote-result-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="42" height="42" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">'+mark+'</svg></div>'+
      '<div class="quote-result-status">'+status+'</div><h1 tabindex="-1" data-result-heading>'+heading+'</h1><p class="quote-result-message">'+message+'</p>'+
      '<div class="quote-result-summary"><div class="quote-result-ref"><span>'+copy('Référence','Reference')+'</span><strong>'+esc(quote.reference||'')+'</strong></div>'+
      '<h2>'+esc(summary.name||quote.eventName||copy('Votre événement','Your event'))+'</h2>'+
      (summary.date||quote.preferredDate?'<p class="quote-result-date">'+esc([summary.date||quote.preferredDate,summary.time||quote.eventTime].filter(Boolean).join(' · '))+'</p>':'')+
      (actions.totals?actions.totals(quote):'')+
      (normal?'<div class="quote-result-event-status"><span>'+copy('État de votre événement','Event status')+'</span><strong>'+ (confirmed?copy('Confirmé','Confirmed'):copy('En attente de confirmation','Awaiting confirmation'))+'</strong></div>':'')+'</div>'+
      '<div class="quote-result-actions"><a class="btn btn-orange" href="#/">'+copy('Retour à l’accueil','Back to homepage')+'</a>'+
      '<a class="btn btn-ghost" href="#/profile">'+copy('Voir dans mon compte','View my account')+'</a></div>'+
      (quote.proposal?'<a class="quote-result-pdf" href="'+esc(pdf)+'">'+copy('Télécharger mon contrat (PDF)','Download my agreement (PDF)')+'</a>':'')+
      '<p class="quote-result-help">'+copy('Une question?','Need help?')+' <a href="mailto:'+esc(summary.email||'info@creationarty.com')+'">'+esc(summary.email||'info@creationarty.com')+'</a></p></div>';
    container.querySelector('[data-result-heading]')?.focus({preventScroll:true});
    window.scrollTo(0,0);
  }
  function renderQuote(container,quote,token,actions) {
    if(['paid','refund_pending','refunded'].includes(quote.paymentStatus)){
      renderPaidQuote(container,quote,token,actions);return;
    }
    let selected=quote.acceptedAt?(quote.agreementLanguage||language()):'fr';
    const url='/api/event-quotes/'+encodeURIComponent(token);
    const stage=quote.agreementStage,paid=['paid','refund_pending','refunded'].includes(quote.paymentStatus),processing=quote.paymentStatus==='processing';
    const canRespond=Boolean(quote.offer)&&['sent','viewed','modification_requested'].includes(stage);
    const canPay=!paid&&!processing&&Boolean(quote.acceptedAt)&&['accepted','payment_pending'].includes(stage);
    const states={
      sent:['Proposition envoyée','Proposal sent'],viewed:['À accepter','Awaiting acceptance'],
      modification_requested:['Modification demandée','Changes requested'],accepted:['Contrat accepté','Agreement accepted'],
      payment_pending:['Paiement en attente','Payment pending'],fully_paid:['Paiement reçu','Payment received'],
      confirmed:['Événement confirmé','Event confirmed'],declined:['Proposition refusée','Proposal declined'],
      cancelled:['Proposition annulée','Proposal cancelled'],refunded:['Remboursé','Refunded'],
      processing:['Paiement en cours','Payment processing'],refund_pending:['Remboursement en cours','Refund pending'],
      partial_refund:['Partiellement remboursé','Partially refunded']
    };
    const state=quote.paymentStatus==='refunded'?'refunded':quote.paymentStatus==='refund_pending'?'refund_pending':
      quote.quoteRefundStatus==='partial_refund'?'partial_refund':processing?'processing':
      quote.confirmedAt&&quote.paymentStatus==='paid'?'confirmed':quote.paymentStatus==='paid'?'fully_paid':stage;
    const status=states[state]||states.viewed,summary=quote.proposalSummary||{};
    const dateText=value=>{
      if(!value)return '';
      const raw=String(value),date=new Date(raw.slice(0,10)+'T12:00:00Z');
      return Number.isNaN(date.getTime())?raw:new Intl.DateTimeFormat(language()==='en'?'en-CA':'fr-CA',{dateStyle:'long',timeZone:'UTC'}).format(date);
    };
    const facts=[
      [copy('Date et heure','Date and time'),[dateText(summary.date||quote.preferredDate),summary.time||quote.eventTime].filter(Boolean).join(' · ')],
      [copy('Participants','Participants'),summary.guests||quote.guests],
      [copy('Durée','Duration'),summary.duration],
      [copy('Lieu','Location'),summary.venue||quote.location]
    ].filter(([,value])=>value);
    const stages=[
      [copy('Proposition','Proposal'),true],[copy('Acceptation','Acceptance'),Boolean(quote.acceptedAt)],
      [copy('Paiement','Payment'),paid],[copy('Confirmation','Confirmation'),Boolean(quote.confirmedAt)&&quote.paymentStatus==='paid']
    ];
    const progress=stages.map(([label,done],i)=>'<li class="'+(done?'is-done':'')+'"><span>'+(done?'✓':i+1)+'</span><b>'+esc(label)+'</b></li>').join('');
    const recipient=[summary.company,summary.customer].filter(Boolean).join(' · '),contact=summary.email||'info@creationarty.com';
    const feedback=processing?copy('Votre paiement est en cours de traitement. Actualisez cette page pour vérifier son statut.','Your payment is processing. Refresh this page to check its status.'):
      state==='confirmed'?copy('Votre événement est confirmé. Retrouvez les détails et votre contrat dans votre compte.','Your event is confirmed. Find your details and agreement in your account.'):
      state==='fully_paid'?copy('Votre paiement a été reçu. Notre équipe vous confirmera les détails de l’événement.','Your payment has been received. Our team will confirm your event details.'):
      state==='modification_requested'?copy('Votre demande de modification a été transmise à notre équipe.','Your change request has been sent to our team.'):'';
    container.innerHTML='<div class="event-payment-shell agreement-proposal quote-experience"><header><a href="/" class="event-payment-brand">'+
      '<img src="/logoarty.png" alt="Arty Création"></a><div class="quote-header-right"><span>'+copy('Proposition privée et sécurisée','Private, secure proposal')+'</span><strong class="quote-status">'+esc(copy(...status))+'</strong></div></header>'+
      '<div class="quote-hero"><div class="quote-kicker">'+copy('Votre proposition personnalisée','Your personalized proposal')+'</div><h1>'+esc(summary.name||quote.eventName||copy('Votre événement','Your event'))+'</h1>'+
      (recipient?'<p class="quote-recipient">'+copy('Préparé pour','Prepared for')+' '+esc(recipient)+'</p>':'')+
      '<p class="quote-reference">'+esc(quote.reference||'')+(quote.revision?' · '+copy('Révision','Revision')+' '+esc(quote.revision):'')+
      (summary.expiresAt||quote.quoteExpiresAt?' · '+copy('Valide jusqu’au','Valid until')+' '+esc(dateText(summary.expiresAt||quote.quoteExpiresAt)):'')+'</p>'+
      '<ol class="quote-progress" aria-label="'+copy('Étapes de la réservation','Booking progress')+'">'+progress+'</ol></div>'+
      (facts.length?'<div class="quote-facts">'+facts.map(([label,value])=>'<div><span>'+esc(label)+'</span><strong>'+esc(value)+'</strong></div>').join('')+'</div>':'')+
      '<div class="quote-layout"><div class="agreement-proposal-content">'+
      '<div class="quote-section-head"><h2>'+copy('Votre proposition','Your proposal')+'</h2><p>'+copy('Les services, les prix et les conditions de votre entente.','Services, pricing and the terms of your agreement.')+'</p>'+
      '<div class="agreement-tools"><a class="btn btn-ghost btn-sm" data-pdf>'+copy('Télécharger le PDF','Download PDF')+
      '</a><button type="button" class="btn btn-ghost btn-sm" data-print>'+copy('Imprimer','Print')+
      '</button><button type="button" class="btn btn-ghost btn-sm" data-language></button></div></div><div data-contract></div>'+
      (window.ArtyLegalLinks?.links(['private-events','privacy'])||'')+
      (canRespond?'<section class="quote-acceptance"><h2>'+copy('Accepter votre proposition','Accept your proposal')+'</h2><form data-response><div data-choices></div>'+acceptanceChoice()+
        '<button type="button" class="quote-terms-link" data-read-terms>'+copy('Lire les conditions du devis','Read the proposal terms')+'</button>'+
        '<div class="agreement-tools"><button type="submit" class="btn btn-orange">'+copy('Accepter cette proposition','Accept this proposal')+
        '</button><button type="button" class="btn btn-ghost" data-change>'+copy('Demander une modification','Request changes')+
        '</button><button type="button" class="btn btn-ghost" data-decline>'+copy('Refuser','Decline')+'</button></div></form>'+
        '<form data-change-form hidden><label>'+copy('Modifications souhaitées','Requested changes')+
        '<textarea name="message" maxlength="1400" rows="3" required></textarea></label><button type="submit" class="btn btn-teal">'+
        copy('Envoyer la demande','Send request')+'</button></form></section>':'')+
      '<p role="status" data-feedback></p></div><aside class="quote-sidebar"><div class="quote-total-card"><h2>'+copy('Sommaire','Summary')+'</h2>'+
      (actions.totals?actions.totals(quote):'')+
      (feedback?'<p class="quote-feedback" role="status">'+esc(feedback)+'</p>':'')+
      (canRespond?'<button type="button" class="btn btn-orange" data-review>'+copy('Consulter et accepter','Review and accept')+'</button>':'')+
      (canPay?'<button type="button" class="btn btn-orange" id="eventQuotePrepareButton">'+copy('Continuer au paiement','Continue to payment')+
        '</button><div class="event-quote-stripe" id="eventQuoteStripePanel" hidden><div id="event-quote-payment-element"></div>'+
        '<div id="eventQuotePaymentMessage" role="status"></div><button type="button" class="btn btn-orange" id="eventQuotePayButton">'+
        copy('Payer','Pay')+' '+esc(I18n.currency(quote.quoteAmount))+'</button></div>':'')+
      (processing?'<button type="button" class="btn btn-ghost" data-refresh>'+copy('Actualiser le statut','Refresh status')+'</button>':'')+
      '<div class="quote-stripe-trust"><svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 018 0v4"/></svg><span>'+copy('Paiement sécurisé par Stripe','Secure payment powered by Stripe')+'</span></div>'+
      '<a class="quote-account-link" href="#/profile">'+copy('Retrouver mes devis dans mon compte','View my quotes in my account')+'</a></div>'+
      '<div class="quote-contact-card"><h3>'+copy('Une question?','Have a question?')+'</h3><p>'+copy('Notre équipe est là pour vous aider.','Our team is here to help.')+'</p>'+
      '<a href="mailto:'+esc(contact)+'">'+esc(contact)+'</a>'+(summary.phone?'<a href="tel:'+esc(String(summary.phone).replace(/[^+0-9]/g,''))+'">'+esc(summary.phone)+'</a>':'')+'</div></aside></div></div>';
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
    container.querySelector('[data-read-terms]')?.addEventListener('click',()=>{
      const terms=container.querySelector('[data-quote-terms]');
      if(!terms)return;
      terms.open=true;
      terms.querySelector('summary')?.focus({preventScroll:true});
      terms.scrollIntoView({behavior:'auto',block:'start'});
    });
    container.querySelector('[data-review]')?.addEventListener('click',()=>{
      form?.scrollIntoView({behavior:'auto',block:'center'});
      form?.elements.accepted?.focus({preventScroll:true});
    });
    container.querySelector('[data-refresh]')?.addEventListener('click',()=>location.reload());
    async function respond(action,details={}){
      const buttons=Array.from(container.querySelectorAll('form button'));
      buttons.forEach(button=>button.disabled=true);
      try{
        const data=await request(url+'/respond',{action,revision:quote.revision,...details},{'Content-Type':'application/json'});
        actions.update(data);
        container.querySelector('.quote-total-card')?.scrollIntoView({behavior:'auto',block:'nearest'});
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
  // Include the exact saved policies when printing, while keeping the interactive page concise.
  window.addEventListener('beforeprint',()=>{
    document.querySelectorAll('.quote-experience [data-quote-terms]:not([open])').forEach(terms=>{
      terms.dataset.printExpanded='true';terms.open=true;
    });
  });
  window.addEventListener('afterprint',()=>{
    document.querySelectorAll('[data-quote-terms][data-print-expanded]').forEach(terms=>{
      terms.open=false;delete terms.dataset.printExpanded;
    });
  });
  window.ArtyAgreements={renderQuote,renderPaidQuote,saveBlob};
})();