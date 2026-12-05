
(function(){
  'use strict';
  const en=()=>window.I18n?.language?.()==='en'||document.documentElement.lang.startsWith('en');
  const copy=(fr,english)=>en()?english:fr;
  const titles={'centre':['Toutes les politiques','All policies'],'privacy':['Confidentialité','Privacy Policy'],
    'sales':['Conditions de vente','Terms of Sale'],'privacy-request':['Demande de confidentialité','Privacy request']};
  function update(){
    for(const node of document.querySelectorAll('[data-legal-link]')){
      const key=node.dataset.legalLink,path=key==='centre'?'':'/'+key;
      node.href=(en()?'/en':'')+'/legal'+path;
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
  document.addEventListener('submit',async event=>{
    const form=event.target.closest('[data-privacy-request]');
    if(!form)return;
    event.preventDefault();
    const button=form.querySelector('button[type="submit"]'),status=form.querySelector('[role="status"]');
    button.disabled=true;
    try{
      const response=await fetch('/api/privacy/requests',{method:'POST',headers:{'Content-Type':'application/json',
        'X-Arty-Language':en()?'en':'fr'},body:JSON.stringify(Object.fromEntries(new FormData(form)))});
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(data.error||copy('Envoi impossible.','Could not send request.'));
      form.reset();
      status.textContent=copy('Demande reçue. Référence ','Request received. Reference ')+data.reference;
    }catch(error){status.textContent=error.message||copy('Envoi impossible.','Could not send request.');}
    finally{button.disabled=false;}
  });
  document.addEventListener('DOMContentLoaded',update);
  new MutationObserver(update).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
  update();
})();
