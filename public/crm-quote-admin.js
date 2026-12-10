/* Arty CRM quote editor */
(() => {
  'use strict';

  const lineBlank={ name:'',description:'',quantity:1,unitCents:null,kitId:null };
  const parseMoney=value=>value===''?null:Math.round(Number(value)*100);
  const valueMoney=cents=>cents==null?'':cents/100;
  const defaultDate=()=>new Date(Date.now()+14*86400000).toISOString().slice(0,10);
  const labels=(T)=>({
    draft:T('Draft','Brouillon'),issued:T('Shared','Partagé'),accepted:T('Accepted','Accepté'),declined:T('Declined','Refusé'),expired:T('Expired','Expiré'),
    pending:T('Payment pending','Paiement en attente'),paid:T('Payment received','Paiement reçu'),refunded:T('Refunded','Remboursé'),
    cancelled:T('Checkout expired','Paiement expiré'),
  });

  function editor(host,record,existing,kit,show) {
    const { T,el,field,fill,select,button,run,submit,json }=kit;
    const doc=existing?.document||record.customerDefaults||{};
    const form=el('form',host,{className:'crm-pipeline-editor'});
    const grid=el('div',form,{className:'crm-pipeline-fields'});
    const title=field(grid,T('Quote title','Titre du devis'),{value:doc.title||record.name,required:true,maxLength:180});
    const recipient=field(grid,T('Recipient name','Nom du destinataire'),{value:doc.recipient||'',required:true,maxLength:180});
    const company=field(grid,T('Company','Entreprise'),{value:doc.company||'',maxLength:180});
    const email=field(grid,T('Recipient email','Courriel du destinataire'),{type:'email',value:doc.email||'',maxLength:240});
    const language=select(grid,T('Customer language','Langue du client'),[['en','English'],['fr','Français']],doc.language||T('en','fr'));
    const expires=field(grid,T('Valid through','Valide jusqu’au'),{type:'date',value:doc.expiresOn||defaultDate(),required:true});
    const address=Object.fromEntries([
      ['line1',T('Street address','Adresse municipale')],['city',T('City','Ville')],['province',T('Province code (e.g. QC)','Code de province (ex. QC)')],
      ['postal',T('Postal code','Code postal')],['country',T('Country','Pays')],
    ].map(([key,caption])=>[key,field(grid,caption,{value:doc.address?.[key]||({country:'Canada'})[key]||'',maxLength:key==='line1'?180:80})]));
    const description=field(form,T('Customer-facing description','Description pour le client'),{value:doc.description||'',rows:3,maxLength:4000},'textarea');
    const notes=field(form,T('Internal notes','Notes internes'),{value:doc.notes||'',rows:2,maxLength:4000},'textarea');
    const lineHost=el('div',form,{className:'crm-pipeline-editor'});
    const lines=[];

    function addLine(data) {
      if (lines.length>=40) return;
      const row=el('fieldset',lineHost,{className:'crm-quote-line'});
      el('legend',row,{textContent:T('Item or service','Article ou service')});
      const values={ element:row,kitId:data.kitId };
      lines.push(values);
      const fields=el('div',row,{className:'crm-pipeline-fields'});
      values.name=field(fields,T('Item name','Nom de l’article'),{value:data.name,required:true,maxLength:160});
      values.quantity=field(fields,T('Quantity','Quantité'),{type:'number',min:'1',max:'5000',step:'1',value:data.quantity,required:true});
      values.price=field(fields,T('Unit price (CAD)','Prix unitaire (CAD)'),{type:'number',min:'0',step:'0.01',value:valueMoney(data.unitCents),required:true});
      values.description=field(row,T('Item description','Description de l’article'),{value:data.description,maxLength:600,rows:2},'textarea');
      if (record.pipeline==='product') {
        const lookup=el('div',row,{className:'crm-pipeline-actions'});
        const search=field(lookup,T('Search painting kits','Rechercher des trousses'),{type:'search',maxLength:100});
        const offered=select(lookup,T('Catalog item','Article du catalogue'),[['','—']], '');
        let matches=[];
        button(lookup,T('Find kits','Rechercher'),event=>run(event.currentTarget,async()=>{
          matches=await json('/catalog?'+new URLSearchParams({q:search.value,language:language.value}));
          fill(offered,[['','—'],...matches.map(item=>[String(item.id),item.name])],'');
        }));
        const attached=el('small',row,{textContent:data.kitId==null?'':T('Kit linked · ','Trousse liée · ')+data.kitId});
        offered.onchange=()=>{
          const item=matches.find(match=>String(match.id)===offered.value);
          if (!item) return;
          values.kitId=item.id;
          attached.textContent=T('Kit linked · ','Trousse liée · ')+item.id;
          values.name.value=item.name;
          values.price.value=valueMoney(item.unitCents);
        };
        button(lookup,T('Use custom item','Utiliser un article personnalisé'),()=>{
          values.kitId=null; offered.value=''; attached.textContent='';
        });
        search.onkeydown=event=>{ if (event.key==='Enter') event.preventDefault(); };
      }
      button(row,T('Remove line','Supprimer la ligne'),()=>{
        if (lines.length>1) { lines.splice(lines.indexOf(values),1); row.remove(); }
      });
    }
    for (const line of doc.lines||[lineBlank]) addLine(line);
    button(form,T('Add line','Ajouter une ligne'),()=>addLine(lineBlank));
    const charges=el('div',form,{className:'crm-pipeline-fields'});
    const discount=field(charges,T('Discount (CAD)','Rabais (CAD)'),{type:'number',min:'0',step:'0.01',value:valueMoney(doc.discountCents)});
    const shipping=field(charges,T('Shipping override (CAD)','Livraison personnalisée (CAD)'),{type:'number',min:'0',step:'0.01',
      value:valueMoney(doc.shippingOverride),placeholder:T('Calculated automatically','Calcul automatique')});
    const shipCustom=record.pipeline==='product'?field(charges,T('Ship custom products','Expédier les produits personnalisés'),{type:'checkbox',checked:Boolean(doc.shipCustom)}):null;
    submit(form,existing?T('Save new revision','Enregistrer une nouvelle révision'):T('Save draft','Enregistrer le brouillon'),async()=>{
      const payload={
        title:title.value,recipient:recipient.value,company:company.value,email:email.value,language:language.value,expiresOn:expires.value,
        address:Object.fromEntries(Object.entries(address).map(([key,value])=>[key,value.value])),
        description:description.value,notes:notes.value,shipCustom:Boolean(shipCustom?.checked),
        discountCents:parseMoney(discount.value)??0,shippingCents:parseMoney(shipping.value),
        lines:lines.map(line=>({name:line.name.value,description:line.description.value,quantity:Number(line.quantity.value),
          unitCents:parseMoney(line.price.value),kitId:line.kitId})),
      };
      if (existing) payload.revision=existing.revision;
      const saved=await json(existing?'/quotes/'+existing.id:'/records/'+record.id+'/quotes',existing?'PATCH':'POST',payload);
      await show(saved.id);
    });
  }

  async function mount(host,record,kit,options={}) {
    const { T,el,field,button,run,json,download,money }=kit;
    const names=labels(T);
    host.replaceChildren();
    const top=el('div',host,{className:'crm-pipeline-actions'});
    if(!options.quoteId)el('h4',top,{textContent:T('Quotes and proposals','Devis et propositions')});
    const list=el('div',host,{className:'crm-pipeline-actions'});
    const pane=el('div',host,{className:'crm-quote-pane'});

    async function load() {
      const {quotes}=await json('/records/'+record.id+'/quotes');
      list.replaceChildren();
      for (const item of quotes) {
        button(list,item.title+' · '+names[item.status]+' · '+money(item.totalCents),event=>run(event.currentTarget,()=>show(item.id)));
      }
    }
    function pdf(path,version,id) {
      return download(path+'/pdf?version='+version,'Arty-'+id.split('-')[0]+'-v'+version+'.pdf');
    }
    async function show(id) {
      if(!options.quoteId)await load();
      const path='/quotes/'+id;
      const quote=await json(path);
      const doc=quote.document;
      pane.replaceChildren();
      const title=el('div',pane,{className:'crm-pipeline-actions'});
      if(!options.quoteId)el('h4',title,{textContent:doc.title});
      el('span',title,{textContent:names[quote.status]+' · v'+quote.revision});
      if (quote.status!=='draft') el('p',pane,{textContent:quote.accountLinked?
        T('Visible in the customer’s Arty account','Visible dans le compte Arty du client'):
        T('Link the recipient’s Arty account to the sales contact before publishing a quote for account access.',
          'Associez le compte Arty du destinataire au contact avant de publier un devis dans son compte.')});
      const amounts=el('dl',pane,{className:'crm-quote-amounts'});
      for (const [label,value] of [
        [T('Subtotal','Sous-total'),doc.subtotalCents],[T('Discount','Rabais'),-doc.discountCents],[T('Shipping','Livraison'),doc.shippingCents],
        [T('Taxes','Taxes'),doc.taxTotalCents],['Total CAD',doc.totalCents],
      ]) {
        const row=el('div',amounts);
        el('dt',row,{textContent:label}); el('dd',row,{textContent:money(value)});
      }
      if (quote.payment && names[quote.payment.state]) {
        const amount=quote.payment.capturedCents ? ' · '+money(quote.payment.capturedCents-quote.payment.refundedCents) : '';
        el('p',pane,{textContent:names[quote.payment.state]+amount+(quote.payment.isTest?' · Test':'')});
      }
      const actions=el('div',pane,{className:'crm-pipeline-actions'});
      if(window.ARTYCRM?.record){
        el('a',actions,{href:'/api/admin/crm/sales'+path+'/pdf?preview=1&version='+quote.revision,target:'_blank',
          rel:'noopener noreferrer',className:'btn btn-ghost btn-sm',textContent:T('Preview proposal','Voir la proposition')});
        if(quote.payment?.capturedCents&&window.ARTYCRM.canOpen?.('orders'))button(actions,T('View related order','Voir la commande associée'),
          ()=>window.ARTYCRM.record('orders','ARTY-Q-'+id,{replace:true}));
      }
      button(actions,T('Download quote PDF','Télécharger le devis PDF'),event=>run(event.currentTarget,()=>pdf(path,quote.revision,id)));
      if (!record.archived && ['draft','issued'].includes(quote.status)) {
        button(actions,quote.status==='issued'?T('Replace share link','Remplacer le lien de partage'):T('Create share link','Créer un lien de partage'),
          event=>run(event.currentTarget,async()=>{
            if (quote.status==='issued' && !confirm(T('Replace the previous customer link?','Remplacer le lien client précédent?'))) return;
            const shared=await json(path+'/issue','POST',{revision:quote.revision});
            await show(id);
            const target=new URL(shared.sharePath,location.origin);
            if (target.origin!==location.origin || target.pathname!=='/sales-quote.html') return;
            const link=field(pane,T('Customer share link','Lien de partage client'),{value:target.href,readOnly:true});
            link.focus();link.select();
            const sharing=el('div',pane,{className:'crm-pipeline-actions'});
            button(sharing,T('Copy link','Copier le lien'),event=>run(event.currentTarget,()=>navigator.clipboard.writeText(target.href)));
            el('a',sharing,{href:target.href,target:'_blank',rel:'noopener noreferrer',className:'btn btn-ghost btn-sm',
              textContent:T('Open customer proposal','Ouvrir le devis client')});
            if(window.ARTYRecord)button(sharing,T('Compose quote email','Rédiger le courriel de devis'),()=>{
              void window.ARTYRecord.composeQuote(record.id,target.href);
            });
          }),true);
      }
      const history=el('details',pane);
      el('summary',history,{textContent:T('Quote revisions','Révisions du devis')});
      for (const item of quote.versions) {
        const row=el('div',history,{className:'crm-pipeline-actions'});
        const when=new Date(item.created_at).toLocaleDateString(T('en-CA','fr-CA'));
        el('span',row,{textContent:'v'+item.revision+' · '+item.title+' · '+when+(item.decision?' · '+names[item.decision]:'')});
        button(row,T('Download PDF','Télécharger le PDF'),event=>run(event.currentTarget,()=>pdf(path,item.revision,id)));
      }
      if (!record.archived && quote.status!=='accepted') {
        const revise=el('details',pane);
        el('summary',revise,{textContent:T('Create a new revision','Créer une nouvelle révision')});
        editor(revise,record,quote,kit,show);
      }
    }
    const create=()=>{
      const saved=options.create&&window.ARTYCRM?.record?id=>window.ARTYCRM.record('quote',id,{replace:true}):show;
      pane.replaceChildren(); editor(pane,record,null,kit,saved); pane.querySelector('input')?.focus();
    };
    if (!record.archived&&!options.quoteId) button(top,T('New quote','Nouveau devis'),create,true);
    if(options.quoteId)await show(options.quoteId);
    else{
      await load();
      if(options.create&&!record.archived)create();
    }
  }

  window.ARTYQuoteEditor={ mount };
})();
