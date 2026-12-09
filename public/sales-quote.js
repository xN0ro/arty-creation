(() => {
  'use strict';
  const host=document.getElementById('customerQuote');
  let language='en';
  let token=location.hash.slice(1);
  const query=new URLSearchParams(location.search);
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  let accountId=query.get('accountQuote')||'';
  const returned=query.get('checkout')==='returned';
  if (returned && !token && !accountId) {
    try {
      const saved=sessionStorage.getItem('arty-quote-return')||'';
      sessionStorage.removeItem('arty-quote-return');
      if (saved.startsWith('account:')&&uuid.test(saved.slice(8))) {
        accountId=saved.slice(8);
        history.replaceState(null,'',location.pathname+'?accountQuote='+accountId);
      } else if (/^[A-Za-z0-9_-]{43}$/.test(saved)) {
        token=saved;
        history.replaceState(null,'',location.pathname+'#'+token);
      }
    } catch {}
  }
  const account=uuid.test(accountId);
  const base=account?'/api/users/quotes/'+accountId:'/api/sales-quote';
  const T=(en,fr)=>language==='fr'?fr:en;
  const labels=()=>({
    issued:T('Awaiting your decision','En attente de votre décision'), accepted:T('Accepted','Accepté'),
    declined:T('Declined','Refusé'), expired:T('Expired','Expiré'), pending:T('Payment pending','Paiement en attente'),
    paid:T('Payment received','Paiement reçu'), refunded:T('Refunded','Remboursé'),
    cancelled:T('Checkout expired','Paiement expiré'), none:'',
  });

  function el(tag,parent,text,klass) {
    const node=document.createElement(tag);
    if (text!==undefined) node.textContent=text;
    if (klass) node.className=klass;
    parent.append(node);
    return node;
  }
  async function request(path='',method='GET',body) {
    const headers={ Authorization:'Bearer '+(account?(localStorage.getItem('arty_token')||''):token),'X-Arty-Language':language };
    if (body) headers['Content-Type']='application/json';
    const res=await fetch(base+path,{method,headers,body:body?JSON.stringify(body):undefined,cache:'no-store',referrerPolicy:'no-referrer'});
    if (!res.ok) {
      const e=await res.json().catch(()=>({}));
      throw new Error(res.status===401&&account?T('Sign in to your Arty account to open this quote.','Connectez-vous à votre compte Arty pour ouvrir ce devis.'):
        e.error||T('This quotation is unavailable.','Ce devis est indisponible.'));
    }
    return res;
  }
  function money(amount) {
    return new Intl.NumberFormat(language==='fr'?'fr-CA':'en-CA',{style:'currency',currency:'CAD'}).format(Number(amount)/100);
  }
  function button(parent,label,notice,callback,primary=false) {
    const control=el('button',parent,label,primary?'primary':'');
    control.type='button';
    control.onclick=async()=>{
      control.disabled=true;
      notice.textContent='';
      try { await callback(); }
      catch (error) { notice.textContent=error.message; }
      finally { control.disabled=false; }
    };
    return control;
  }
  function totals(parent,document) {
    const amounts=el('dl',parent,undefined,'quote-money');
    const tax={ GST:'TPS',QST:'TVQ',PST:'TVP',HST:'TVH',RST:'TVD' };
    const rates=new Intl.NumberFormat(T('en-CA','fr-CA'),{maximumFractionDigits:3});
    const rows=[
      [T('Subtotal','Sous-total'),document.subtotalCents],
      [T('Discount','Rabais'),-document.discountCents],
      [T('Shipping','Livraison'),document.shippingCents],
      ...document.taxLines.map(line=>[T(line.code,tax[line.code]||line.code)+' · '+rates.format(line.rate)+' %',line.amountCents]),
      ['Total CAD',document.totalCents,true],
    ];
    for (const [label,value,highlight] of rows) {
      const row=el('div',amounts,undefined,highlight?'quote-total':'');
      el('dt',row,label);
      el('dd',row,money(value));
    }
  }

  function render(quote) {
    const data=quote.document;
    language=data.language;
    document.documentElement.lang=language;
    document.title=data.title+' · Arty Création';
    host.replaceChildren();
    el('span',host,labels()[quote.status],'quote-state');
    el('h1',host,data.title);
    el('p',host,T('Prepared for ','Préparé pour ')+data.recipient+' · '+T('Valid through ','Valide jusqu’au ')+data.expiresOn,'quote-context');
    if (data.company) el('p',host,data.company,'quote-context');
    if (data.description) el('p',host,data.description,'quote-description');
    const list=el('ul',host,undefined,'quote-items');
    for (const line of data.lines) {
      const row=el('li',list);
      const names=el('div',row);
      el('strong',names,line.name);
      if (line.description) el('small',names,line.description);
      el('small',names,line.quantity+' × '+money(line.unitCents));
      el('strong',row,money(line.lineCents));
    }
    totals(host,data);
    if (quote.terms?.fr) {
      const terms=el('details',host,undefined,'quote-terms');
      terms.open=true;
      el('summary',terms,T('Terms and policies · French','Conditions et politiques · français'));
      el('div',terms).innerHTML=quote.terms.fr;
      if (language==='en' && quote.terms.en) {
        const english=el('details',host,undefined,'quote-terms');
        el('summary',english,'Terms and policies · English');
        el('div',english).innerHTML=quote.terms.en;
      }
    }
    if (quote.payment?.state!=='none' && labels()[quote.payment?.state]) {
      el('p',host,labels()[quote.payment.state]+(quote.payment.isTest?T(' · Test',' · Test'):''));
    }
    if (account) {
      const shipping={awaiting_payment:T('Shipping after payment','Livraison après le paiement'),
        awaiting_shipment:T('Awaiting shipment','En attente d’expédition'),preparing:T('Preparing shipment','Préparation de l’expédition'),
        shipped:T('Shipped','Expédiée'),delivered:T('Delivered','Livrée'),cancelled:T('Cancelled','Annulée'),refunded:T('Refunded','Remboursée')};
      if (shipping[quote.order?.state]) el('p',host,shipping[quote.order.state]);
      el('a',host,T('Back to my Arty account','Retour à mon compte Arty')).href='/index.html#/profile';
    }
    const notice=el('p',host);
    notice.setAttribute('role','alert');
    const actions=el('div',host,undefined,'quote-actions');
    const submit=(path,body)=>request(path,'POST',account?{...body,revision:quote.revision}:body);
    button(actions,T('Download PDF','Télécharger le PDF'),notice,async()=>{
      const blob=await (await request('/pdf')).blob(),url=URL.createObjectURL(blob);
      const link=el('a',document.body);
      link.href=url;
      link.download='Arty-'+quote.id.split('-')[0]+'-v'+quote.revision+'.pdf';
      link.click();
      link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    });
    if (quote.status==='issued'&&quote.canDecide!==false) {
      const label=el('label',actions,T('Your name','Votre nom'));
      const name=el('input',label);
      name.autocomplete='name';
      name.maxLength=180;
      name.required=true;
      name.oninput=()=>name.setCustomValidity('');
      const consent=el('label',actions,T('I accept the quote and acknowledge that I received the French terms.','J’accepte le devis et confirme avoir reçu les conditions en français.'));
      const check=el('input',consent);
      check.type='checkbox';
      check.required=true;
      let choice;
      if (language==='en') {
        const label=el('label',actions,'I expressly choose the English version.');
        choice=el('input',label);
        choice.type='checkbox';
      }
      for (const [decision,caption] of [['accepted',T('Accept quote','Accepter le devis')],['declined',T('Decline quote','Refuser le devis')]]) {
        button(actions,caption,notice,async()=>{
          if (!name.value.trim()) {
            name.setCustomValidity(T('Enter your name.','Saisissez votre nom.'));
            name.reportValidity();
            return;
          }
          if (decision==='accepted' && (!check.checked || (choice&&!choice.checked))) {
            notice.textContent=T('Review the terms and confirm your language choice.','Consultez les conditions et confirmez votre choix de langue.');
            return;
          }
          if (!confirm(T('Confirm this decision?','Confirmer cette décision?'))) return;
          await submit('/decision',{ decision,name:name.value,token:quote.offer?.token,language,
            accepted:check.checked,frenchVersionPresented:true,englishChoice:choice?.checked===true });
          await load();
        },decision==='accepted');
      }
      const message=el('label',host,T('Requested changes','Modifications souhaitées'));
      const change=el('textarea',message);
      change.maxLength=1400;
      button(host,T('Request a change','Demander une modification'),notice,async()=>{
        if (!name.value.trim() || !change.value.trim()) {
          notice.textContent=T('Enter your name and the changes you need.','Saisissez votre nom et les modifications souhaitées.');
          return;
        }
        await submit('/decision',{ decision:'request_change',name:name.value,message:change.value });
        await load();
      });
      if (quote.changeRequested) el('p',host,T('Change request received.','Demande de modification reçue.'));
    }
    if (quote.payable) button(actions,T('Continue to secure payment','Continuer vers le paiement sécurisé'),notice,async()=>{
      const result=await (await submit('/payment',{})).json();
      if (!result.url) { await load(); return; }
      const url=new URL(result.url,location.origin);
      if (url.origin!=='https://checkout.stripe.com' && url.origin!==location.origin) throw new Error(T('Payment link unavailable.','Lien de paiement indisponible.'));
      if (url.origin==='https://checkout.stripe.com') {
        try { sessionStorage.setItem('arty-quote-return',account?'account:'+accountId:token); } catch {}
      }
      location.assign(url);
    },true);
  }

  async function load() {
    const result=await request();
    render(await result.json());
  }
  if (!account&&!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    host.textContent=returned?'Checkout return / Retour du paiement':'Quotation link required / Lien du devis requis';
    return;
  }
  load().catch(error=>{
    host.replaceChildren();
    const message=el('p',host,error.message);
    message.setAttribute('role','alert');
    if (account) el('a',host,T('Open my Arty account','Ouvrir mon compte Arty')).href='/index.html#/profile';
  });
})();
