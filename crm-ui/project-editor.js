'use strict';
(()=>{
 const moneyInput=v=>v==null?'':(v/100).toFixed(2);
 const cents=v=>v===''?null:Math.round(Number(v)*100);
 function mount(form,record){
  if(record.projectLocked){element('p',form,{text:T('This project is locked.','Ce projet est verrouillé.')});return;}
  let draft=record.project,updatedAt=record.updatedAt||'',preview=null,busy=false,issued=false;
  const editing={...record,...record.pendingRequestDetails},requestFields={};
  element('h3',form,{text:T('Request details','Détails de la demande')});
  const languageFields=element('div',form,{class:'fields'});
  const quoteLanguage=field(languageFields,T('Quote & email language','Langue du devis et du courriel'),{tag:'select'});
  for(const [code,label] of [['en','English'],['fr','Français']])element('option',quoteLanguage,{value:code,text:label});
  quoteLanguage.value=(draft.language||record.locale)==='en'?'en':'fr';
  const company=field(languageFields,T('Business / company name','Nom de l’entreprise'),{value:draft.quoteDetails?.company,attrs:{maxlength:500}});
  element('p',form,{class:'dim',text:T('The selected language controls the quote, email and payment link. Enter custom item names and descriptions in the chosen language.','La langue sélectionnée détermine le devis, le courriel et le lien de paiement. Rédigez les articles personnalisés et descriptions dans cette langue.')});
  if(!record.detailsLocked){
    const grid=element('div',form,{class:'fields'});
    for(const [key,en,fr,attrs] of [
      ['name','Contact name','Nom du contact',{required:'',maxlength:140}],
      ['phone','Phone','Téléphone',{type:'tel',maxlength:80}],
      ['eventType','Event or request title','Titre de la demande',{required:'',maxlength:180}],
      ['preferredDate','Event date','Date de l’événement',{type:'date'}],
      ['eventTime','Event time','Heure de l’événement',{type:'time'}],
      ['guests','Number of guests','Nombre de participants',{type:'number',min:1,max:1000,required:''}],
    ])requestFields[key]=field(grid,T(en,fr),{value:key==='guests'?editing[key]||1:editing[key]||'',attrs});
    element('p',form,{class:'dim',text:record.quoteRevision?T('These changes remain a draft until you issue a new revision. Review item quantities below separately.','Les modifications restent en brouillon jusqu’à l’émission du devis révisé. Vérifiez aussi les quantités ci-dessous.'):T('Edit the customer request here. The account email is unchanged.','Modifiez la demande ici. Le courriel du compte reste inchangé.')});
  }else element('p',form,{class:'dim',text:T('Request details are protected by the current payment or event status.','Les détails sont protégés par le paiement ou le statut actuel.')});
  const rows=[],list=element('div',form,{class:'stack'});
  element('h3',list,{text:T('Proposal items','Articles du devis')});
  const items=element('div',list,{class:'stack'});
  const option=(select,value,label)=>element('option',select,{value,text:label});
  function add(data,kit){
   const panel=element('div',items,{class:'panel detail-body stack'});
   const head=element('div',panel,{class:'actions'});
   element('strong',head,{text:data.kind==='catalog'?T('Catalog product','Article catalogue'):data.kind==='custom'?T('Custom product','Article personnalisé'):T('Service','Service')});
   const row={data,panel};rows.push(row);
   button(head,T('Remove','Retirer'),()=>{rows.splice(rows.indexOf(row),1);panel.remove();changed();});
   const grid=element('div',panel,{class:'fields'});
   row.name=field(grid,T('Item','Article'),{value:data.name,attrs:{required:'',maxlength:160}});
   row.en=field(grid,T('English name','Nom anglais'),{value:data.en,attrs:{maxlength:160}});
   row.qty=field(grid,T('Quantity','Quantité'),{value:data.quantity||1,attrs:{type:'number',min:1,max:1000,required:''}});
   if(requestFields.guests)button(head,T('Use guest count','Utiliser le nombre de participants'),()=>{if(requestFields.guests.reportValidity()){row.qty.value=requestFields.guests.value;changed();}},{class:'text-button'});
   row.price=field(grid,T('Unit price CAD','Prix unitaire CAD'),{value:moneyInput(data.unitCents),attrs:{type:'number',min:0,max:10000,step:'.01'}});
   if(data.kind!=='catalog'){row.spec=field(panel,T('Specifications','Spécifications'),{tag:'textarea',value:data.spec,attrs:{rows:2,maxlength:500}});changed();return;}
   row.name.readOnly=row.en.readOnly=true;row.ready=false;
   const controls=element('div',panel,{class:'fields'});
   const configure=k=>{
    if(!panel.isConnected)return;
    controls.replaceChildren();const cfg=data.configuration||{};
    const size=field(controls,T('Size','Format'),{tag:'select'});
    if(!k.sizes.length)option(size,'','Standard');for(const x of k.sizes)option(size,x.id,T(x.en||x.label,x.label));
    size.value=cfg.sizeId||k.defaultSizeId||'';
    const tracing=field(controls,T('Tracing','Traçage'),{tag:'select'});
    const mode=field(controls,T('Pricing','Tarification'),{tag:'select'});option(mode,'catalog',T('Catalog','Catalogue'));option(mode,'manual',T('Negotiated','Négocié'));mode.value=data.priceMode==='manual'?'manual':'catalog';
    const extras=k.addOns.map(x=>{const c=field(controls,T(x.en||x.label,x.label)+' + '+money(x.priceCents/100),{attrs:{type:'checkbox'}});c.checked=(cfg.addOnIds||[]).map(String).includes(x.id);return {x,c};});
    function trace(){const old=tracing.value||cfg.canvasTracing;tracing.replaceChildren();const choices=k.sizes.find(x=>x.id===size.value)?.tracing||[];if(!choices.length)option(tracing,'','—');for(const x of choices)option(tracing,x,x==='pretraced'?T('Pre-traced','Pré-tracée'):T('Untraced','Non tracée'));if(choices.includes(old))tracing.value=old;}
    function price(){row.price.readOnly=mode.value==='catalog';if(row.price.readOnly)row.price.value=moneyInput(k.unitCents+(k.sizes.find(x=>x.id===size.value)?.priceCents||0)+extras.reduce((sum,x)=>sum+(x.c.checked?x.x.priceCents:0),0));changed();}
    row.config=()=>({sizeId:size.value,canvasTracing:tracing.value,addOnIds:extras.filter(x=>x.c.checked).map(x=>x.x.id)});row.mode=mode;row.ready=true;
    size.onchange=()=>{trace();price();};tracing.onchange=price;mode.onchange=price;for(const x of extras)x.c.onchange=price;
    if(!k.available)element('p',panel,{text:T('Check stock before committing to delivery.','Vérifiez le stock avant de confirmer la livraison.')});
    trace();price();
   };
   button(head,T('Convert to custom','Convertir en personnalisé'),()=>{const next={kind:'custom',name:row.name.value,en:row.en.value,quantity:Number(row.qty.value),unitCents:null,spec:''};rows.splice(rows.indexOf(row),1);panel.remove();add(next);changed();});
   if(kit)configure(kit);else void api('/api/crm/catalog?id='+encodeURIComponent(data.kitId)).then(ks=>{if(ks.length)configure(ks[0]);else text(controls,T('Unavailable: convert to custom.','Indisponible : convertir en personnalisé.'));}).catch(e=>text(controls,e.message));
  }
  const tools=element('div',list,{class:'actions'}),picker=element('div',list,{class:'stack',hidden:''});
  button(tools,T('Add catalog product','Ajouter du catalogue'),()=>{
   picker.hidden=!picker.hidden;if(picker.hidden)return;picker.replaceChildren();
   const query=field(picker,T('Search products','Rechercher les produits'),{attrs:{type:'search',maxlength:100}}),matches=element('div',picker,{class:'stack'});let epoch=0;
   async function search(){const token=++epoch;matches.replaceChildren();try{const ks=await api('/api/crm/catalog?q='+encodeURIComponent(query.value));if(token!==epoch)return;for(const k of ks)button(matches,T(k.en||k.name,k.name)+' · '+money(k.unitCents/100),()=>{if(rows.length<30)add({kind:'catalog',kitId:k.id,name:k.name,en:k.en,quantity:1,unitCents:k.unitCents},k);picker.hidden=true;});if(!ks.length)text(matches,T('No products found','Aucun article trouvé'));}catch(e){text(matches,e.message);}}
   button(picker,T('Search','Rechercher'),()=>void search());query.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();void search();}};void search();
  });
  for(const [kind,en,fr] of [['custom','Add custom product','Ajouter un article personnalisé'],['service','Add service','Ajouter un service']])button(tools,T(en,fr),()=>{if(rows.length<30)add({kind,quantity:1});});
  element('h3',form,{text:T('Delivery and pricing','Livraison et tarification')});
  const fields=element('div',form,{class:'fields'}),address={};
  for(const [key,en,fr] of [['line1','Venue / street','Lieu / adresse'],['city','City','Ville'],['province','Province','Province'],['postal','Postal code','Code postal'],['country','Country','Pays']])address[key]=field(fields,T(en,fr),{value:draft.address?.[key]||(key==='country'?'Canada':'')});
  const shipping=field(fields,T('Delivery / travel CAD','Livraison / déplacement CAD'),{value:moneyInput(draft.shippingCents),attrs:{type:'number',min:0,step:'.01'}});
  const discount=field(fields,T('Discount CAD','Rabais CAD'),{value:moneyInput(draft.discountCents),attrs:{type:'number',min:0,step:'.01'}});
  const description=field(form,T('Customer-facing summary','Résumé client'),{tag:'textarea',value:draft.description,attrs:{rows:2,maxlength:3000}});
  const advanced=element('details',form,{class:'panel detail-body'});
  element('summary',advanced,{text:T('Additional details and terms','Détails et modalités')});
  const details={company};
  for(const [key,en,fr] of [['duration','Duration','Durée'],['included','Included services','Services inclus'],['paymentTerms','Payment terms FR','Modalités FR'],['paymentTermsEn','Payment terms EN','Modalités EN'],['cancellations','Cancellation FR','Annulation FR'],['cancellationsEn','Cancellation EN','Annulation EN']])details[key]=field(advanced,T(en,fr),{value:draft.quoteDetails?.[key]});
  const note=field(advanced,T('Internal notes','Notes internes'),{tag:'textarea',value:draft.adminNote,attrs:{rows:2,maxlength:3000}});
  const total=element('strong',form),actions=element('div',form,{class:'actions'}),result=element('div',form,{role:'status',class:'stack'});
  function values(){return {version:draft.version,expectedUpdatedAt:updatedAt,language:quoteLanguage.value,...(requestFields.name&&{requestDetails:Object.fromEntries(Object.entries(requestFields).map(([key,node])=>[key,key==='guests'?Number(node.value):node.value]))}),description:description.value,adminNote:note.value,address:Object.fromEntries(Object.entries(address).map(([k,v])=>[k,v.value])),quoteDetails:{...draft.quoteDetails,...Object.fromEntries(Object.entries(details).map(([k,v])=>[k,v.value]))},shippingCents:cents(shipping.value)||0,discountCents:cents(discount.value)||0,lines:rows.map(r=>({kind:r.data.kind,name:r.name.value,en:r.en.value,quantity:Number(r.qty.value),unitCents:cents(r.price.value),spec:r.spec?.value||'',...(r.data.kind==='catalog'&&{kitId:r.data.kitId,configuration:r.config?.()||{},priceMode:r.mode?.value||'catalog'})}))};}
  function changed(){preview=null;send.disabled=true;const lines=values().lines;const amount=lines.reduce((s,x)=>s+(x.unitCents||0)*x.quantity,0)+(cents(shipping.value)||0)-(cents(discount.value)||0);text(total,T('Before taxes: ','Avant taxes : ')+money(amount/100)+(lines.some(x=>x.unitCents==null)?T(' · price to confirm',' · prix à confirmer'):''));}
  async function save(){if(!form.reportValidity()||rows.some(r=>r.ready===false))throw Error(T('Complete the product selections.','Complétez les choix de produits.'));const saved=await api('/api/crm/website/events/'+encodeURIComponent(record.id)+'/project','PUT',values());draft=saved.project;updatedAt=saved.updatedAt;draft.lines.forEach((x,i)=>rows[i].price.value=moneyInput(x.unitCents));changed();}
  async function run(fn){if(busy||issued)return;busy=true;for(const b of actions.querySelectorAll('button'))b.disabled=true;try{result.replaceChildren();text(result,T('Working…','En cours…'));await fn();}catch(e){text(result,e.message);preview=null;}finally{busy=false;for(const b of actions.querySelectorAll('button'))b.disabled=issued;send.disabled=issued||!preview;}}
  const path='/api/admin/event-requests/'+encodeURIComponent(record.id);
  button(actions,T('Save draft','Enregistrer le brouillon'),()=>void run(async()=>{await save();text(result,T('Draft saved. Issued quote unchanged.','Brouillon enregistré. Devis émis inchangé.'));}));
  button(actions,T('Preview quote','Aperçu du devis'),()=>void run(async()=>{await save();const input={projectVersion:draft.version,expectedUpdatedAt:updatedAt};const response=await api(path+'/quote-preview','POST',input);preview={input,signature:JSON.stringify(values())};result.replaceChildren();describe(result,[[T('Subtotal','Sous-total'),money(response.quoteSubtotal)],[T('Taxes','Taxes'),money(response.quoteTaxTotal)],[T('Total','Total'),money(response.quoteAmount)]]);if(response.proposal){const doc=element('details',result);element('summary',doc,{text:T('Customer proposal','Proposition client')});element('div',doc,{class:'quote-preview'}).innerHTML=response.proposal[quoteLanguage.value];doc.open=true;}}));
  const send=button(actions,record.quoteRevision?T('Publish revised quote','Émettre le devis révisé'):T('Issue quote','Émettre le devis'),()=>void run(async()=>{if(!preview||preview.signature!==JSON.stringify(values()))throw Error(T('Preview again.','Vérifiez à nouveau.'));if(!confirm(record.quoteRevision?T('Publish the revised quote and email the customer? Previously accepted or expired links may be replaced.','Émettre le devis révisé et l’envoyer au client? Les liens déjà acceptés ou expirés peuvent être remplacés.'):T('Issue this revision?','Émettre cette révision?')))return;const response=await api(path+'/payment-link','POST',preview.input);preview=null;issued=true;updatedAt=response.request?.updatedAt||updatedAt;result.replaceChildren();element('a',result,{href:response.paymentLink,target:'_blank',rel:'noopener noreferrer',text:T('Open issued quote','Ouvrir le devis émis')});element('p',result,{text:response.linkReused?T('The existing customer link now opens this revision.','Le lien existant du client ouvre maintenant cette révision.'):T('The new quote link is ready.','Le nouveau lien du devis est prêt.')});const delivery=element('p',result);
    const labels={queued:T('Quote published. Email queued…','Devis émis. Courriel en attente…'),sending:T('Sending email…','Envoi du courriel…'),sent:T('Quote email sent.','Courriel du devis envoyé.'),requires_review:T('Delivery needs review. Verify before sending again.','Livraison à vérifier avant un nouvel envoi.'),failed:T('Email failed. The quote is saved.','Échec du courriel. Le devis est enregistré.'),disabled:T('Email disabled.','Courriel désactivé.')};
    const show=status=>text(delivery,labels[status]||T('Email status: ','Statut du courriel : ')+status);
    show(response.emailStatus);
    if(['queued','sending'].includes(response.emailStatus)){
      let checks=0;
      const poll=async()=>{
        if(!delivery.isConnected)return;
        try{
          const current=await api('/api/crm/website/events/'+encodeURIComponent(record.id)+'/quote-delivery');
          if(!delivery.isConnected||current.revision!==response.request?.quoteRevision)return;
          show(current.status);
          if(['queued','sending'].includes(current.status)&&++checks<10)setTimeout(poll,3000);
        }catch{if(++checks<10)setTimeout(poll,5000);}
      };
      setTimeout(poll,2000);
    }element('p',result,{class:'dim',text:T('The customer account now shows the published request and quote.','Le compte client affiche maintenant la demande et le devis publiés.')});button(result,T('Return to request','Retour à la demande'),()=>openRecordRoute('events',String(record.id),{tab:'overview',replace:true}),{class:'button'});}),{class:'button primary'});
  send.disabled=true;form.onsubmit=e=>e.preventDefault();form.addEventListener('input',changed);quoteLanguage.addEventListener('change',changed);for(const x of draft.lines)add(x);changed();
 }
 window.ARTYProjectEditor={mount};
})();
