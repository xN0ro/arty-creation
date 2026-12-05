
(function(){
  'use strict';
  const en=()=>window.I18n?.language?.()==='en'||document.documentElement.lang.startsWith('en');
  const copy=(fr,english)=>en()?english:fr;
  const titles={'centre':['Toutes les politiques','All policies'],'privacy':['Confidentialité','Privacy Policy'],
    'sales':['Conditions de vente','Terms of Sale'],'privacy-request':['Demande de confidentialité','Privacy request'],
    'shipping':['Livraison','Shipping'],'returns':['Retours et remboursements','Returns and refunds'],
    'public-events':['Conditions des ateliers','Workshop terms'],'private-events':['Événements privés','Private event terms'],
    'studio':['Conditions du Studio','Studio terms'],'cookies':['Témoins','Cookies']};
  const pathFor=(key,language=en()?'en':'fr')=>(language==='en'?'/en':'')+'/legal'+(key==='centre'?'':'/'+key);
  function links(keys){
    return '<p class="store-policy-links">'+keys.map(key=>'<a href="'+pathFor(key)+'" target="_blank" rel="noopener">'+copy(...titles[key])+'</a>').join(' · ')+'</p>';
  }
  function applyCheckoutPolicies(policies){
    const box=document.getElementById('coPolicyLinks');
    if(!box||!Array.isArray(policies))return;
    const matched=new Map(policies.map(policy=>[policy.slug,policy.version]));
    for(const link of box.querySelectorAll('[data-checkout-policy]')){
      const key=link.dataset.checkoutPolicy;
      const url=pathFor(key,link.lang||undefined),version=matched.get(key);
      link.href=url+(version?'?version='+encodeURIComponent(version):'');
    }
  }
  window.ArtyLegalLinks={links,pathFor,applyCheckoutPolicies};
  function update(){
    for(const node of document.querySelectorAll('[data-legal-link]')){
      const key=node.dataset.legalLink;
      if(!Object.hasOwn(titles,key))continue;
      node.href=pathFor(key);
      node.textContent=copy(...titles[key]);
    }
    const footer=document.querySelector('[data-legal-footer-heading]');
    if(footer)footer.textContent=copy('Politiques','Policies');
    const tab=document.querySelector('[data-admin-tab-key="legal"]');
    if(tab)tab.textContent=copy('Documents juridiques','Legal & Compliance');
    for(const node of document.querySelectorAll('#mainFooter [data-privacy-preferences]')){
      node.textContent=copy('Préférences de confidentialité','Privacy preferences');
    }
  }
  document.addEventListener('click',event=>{
    if(event.target.closest('[data-privacy-preferences]')){
      if(window.ARTYMarketing)window.ARTYMarketing.openConsent();
      else location.assign((en()?'/en/':'/')+'#privacy-preferences');
    }
  });
  const submitted=new WeakMap();
  document.addEventListener('submit',async event=>{
    const form=event.target.closest('[data-privacy-request], [data-legal-help]');
    if(!form)return;
    event.preventDefault();
    const button=form.querySelector('button[type="submit"]'),status=form.querySelector('[role="status"]');
    button.disabled=true;
    try{
      const help=form.hasAttribute('data-legal-help');
      const payload=Object.fromEntries(new FormData(form));
      if(help){
        payload.requestKind=form.dataset.kind;
        const fingerprint=JSON.stringify(payload),previous=submitted.get(form);
        const requestKey=previous?.fingerprint===fingerprint?previous.requestKey:crypto.randomUUID();
        submitted.set(form,{fingerprint,requestKey});
        payload.requestKey=requestKey;
      }
      const response=await fetch(help?'/api/contact':'/api/privacy/requests',{method:'POST',headers:{'Content-Type':'application/json',
        'X-Arty-Language':en()?'en':'fr'},body:JSON.stringify(payload)});
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(data.error||copy('Envoi impossible.','Could not send request.'));
      form.reset();
      submitted.delete(form);
      status.textContent=copy('Demande reçue. Référence ','Request received. Reference ')+data.reference;
    }catch(error){status.textContent=error.message||copy('Envoi impossible.','Could not send request.');}
    finally{button.disabled=false;}
  });
  document.addEventListener('DOMContentLoaded',update);
  new MutationObserver(update).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
  update();
})();
