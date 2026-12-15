'use strict';

const f=require('./crm-sales-fields');
const options=require('./product-options');
const products=require('./public/product-storefront');
const {resolveProductConfiguration}=require('./product-configuration');
const {catalog:localize}=require('./localization');
const cents=n=>Math.round(Number(n||0)*100);
const clean=(v,n)=>f.text(v??'',n);
const active=k=>k.visible!==false&&k.active!==false&&k.enabled!==false&&!k.deletedAt&&!k.archivedAt;
const en=(row,key)=>localize(row,'en')[key]||row[key]||'';
function catalog(db,term='',id=''){
  const q=clean(term,100).toLowerCase();
  return (db.kits||[]).filter(k=>active(k)&&(!id||String(k.id)===id)&&(!q||[k.id,k.name,k.translations?.en?.name].some(v=>String(v||'').toLowerCase().includes(q))))
    .slice(0,40).map(raw=>{
      const k=options.resolveKit(db,raw);
      return {id:k.id,name:k.name,en:en(k,'name'),unitCents:cents(k.price),
        sizes:products.variants(k).map(x=>({id:String(x.id),label:x.label,en:en(x,'label'),priceCents:cents(x.priceDelta),tracing:products.tracingChoices(k,x)})),
        defaultSizeId:products.defaultVariant(k)?.id||'',
        addOns:(k.addOns||[]).filter(x=>x.active!==false).map(x=>({id:String(x.id),label:x.label,en:en(x,'label'),priceCents:cents(x.priceDelta)})),
        available:k.inStock!==false&&(k.stockQty==null||Number(k.stockQty)>0)};
    });
}
function configured(db,id,raw={},defaults=false){
  const kit=(db.kits||[]).find(k=>String(k.id)===String(id)&&active(k));
  if(!kit)throw new f.SalesError(400,'Catalog item unavailable.','Article du catalogue indisponible.');
  const k=options.resolveKit(db,kit);f.object(raw);
  const config={sizeId:clean(raw.sizeId,80),addOnIds:raw.addOnIds??[]};
  if(defaults&&!config.sizeId)config.sizeId=products.defaultVariant(k)?.id||'';
  if(config.addOnIds.length>40)f.invalid();
  if(raw.canvasTracing)config.canvasTracing=raw.canvasTracing;
  const result=resolveProductConfiguration(k,{customData:config});
  if(result.error)throw new f.SalesError(400,result.error,result.error);
  const price=Number(k.price)+result.extraPrice;
  if(!Number.isFinite(price)||price<0)f.invalid();
  return {kitId:k.id,name:clean(k.name,160),en:clean(en(k,'name'),160),configuration:result.customData||{},unitCents:f.number(cents(price),1000000)};
}
const locked=row=>Boolean(row.quotePaidAt||row.crmCompletedAt||row.quoteConfirmedAt)||['paid','processing','pending','refund_pending','refunded'].includes(row.quotePaymentStatus)||row.status==='fermée';
const languageOf=(value,fallback)=>{if(value!==undefined&&!['en','fr'].includes(value))f.invalid();return value||(fallback==='en'?'en':'fr');};
const detailKeys=['company','duration','facilitation','included','conditions','conditionsEn','experience','experienceEn','paymentTerms','paymentTermsEn','cancellations','cancellationsEn','responsibilities','responsibilitiesEn'];
function draft(db,row){
  if(row.crmProjectDraft)return {...row.crmProjectDraft,language:languageOf(row.crmProjectDraft.language,row.locale)};
  const lines=row.quoteProject?.lines?structuredClone(row.quoteProject.lines):
    row.quoteLines?.length?row.quoteLines.map(x=>({kind:'service',name:x.name,en:x.en||'',quantity:x.qty,unitCents:cents(x.unitPrice)})):
    row.inventoryItems?.length?row.inventoryItems.map(x=>{
      try{return {...configured(db,x.kitId,{},true),kind:'catalog',quantity:x.quantity||1,priceMode:'catalog'};}
      catch{return {kind:'custom',name:x.name||'Kit',en:'',quantity:x.quantity||1,unitCents:null};}
    }):row.customKit?[{kind:'custom',name:row.customKit.productLabel||'Création personnalisée',en:'',quantity:row.customKit.quantity||row.guests||1,unitCents:null,
      spec:[row.customKit.sizeLabel,row.customKit.orientation,row.customKit.notes].filter(Boolean).join(' · ').slice(0,500)}]:[];
  return {version:0,language:languageOf(undefined,row.locale),lines,description:row.quoteDescription||'',adminNote:row.adminNote||'',quoteDetails:row.quoteDetails||{},
    address:row.quoteAddress||row.address||{line1:row.location||'',country:'Canada'},shippingCents:cents(row.quoteShipping),discountCents:cents(row.quoteDiscount)};
}
function normalize(db,row,input){
  f.object(input);
  if(locked(row)||input.version!==(row.crmProjectDraft?.version||0)||input.expectedUpdatedAt!==(row.updatedAt||''))
    f.conflict('Project locked or changed. Reopen the record.','Projet verrouillé ou modifié. Rouvrez le dossier.');
  if(!Array.isArray(input.lines)||input.lines.length>30)f.invalid();
  const lines=input.lines.map(x=>{
    f.object(x);
    const quantity=f.number(x.quantity,1000);
    if(!quantity||!['catalog','custom','service'].includes(x.kind))f.invalid();
    const unitCents=x.unitCents==null?null:f.number(x.unitCents,1000000);
    if(x.kind==='catalog'){
      const k=configured(db,x.kitId,x.configuration||{});
      const priceMode=x.priceMode==='manual'?'manual':'catalog';
      return {...k,kind:x.kind,quantity,priceMode,unitCents:priceMode==='manual'?unitCents:k.unitCents};
    }
    const name=clean(x.name,160);if(!name)f.invalid();
    return {kind:x.kind,name,en:clean(x.en,160),quantity,unitCents,spec:clean(x.spec,500)};
  });
  const quoteDetails={};
  for(const k of detailKeys)quoteDetails[k]=clean(input.quoteDetails?.[k],/^(conditions|paymentTerms|cancellations|responsibilities)/.test(k)?2800:500);
  const a=f.object(input.address||{}),address=Object.fromEntries([['line1',240],['city',120],['province',80],['postal',30],['country',80]].map(([k,n])=>[k,clean(a[k],n)]));
  address.country||='Canada';
  return {version:(row.crmProjectDraft?.version||0)+1,savedAt:new Date().toISOString(),baseUpdatedAt:row.updatedAt||'',
    language:languageOf(input.language,draft(db,row).language),lines,description:clean(input.description,3000),adminNote:clean(input.adminNote,3000),quoteDetails,address,
    shippingCents:f.number(input.shippingCents??0,1000000),discountCents:f.number(input.discountCents??0,99999999)};
}
// The published record and its agreement stay unchanged until a revision is issued.
// No editing of payment attempts, paid, confirmed, completed or closed events.
const requestDetailsLocked=row=>locked(row)||Boolean(row.paymentReference||row.quotePaymentSetup);
const requestFields=['name','phone','eventType','preferredDate','eventTime','guests'];
const issued=row=>Boolean(row.quoteRevision||row.quoteSnapshot||row.quoteAgreement||row.paymentTokenHash);
const currentDetails=row=>Object.fromEntries(requestFields.map(k=>[k,k==='guests'?(row.guests??null):row[k]??'']));
function effectiveRequestDetails(row){
  return {...currentDetails(row),...(row.crmRequestDetailsDraft||{})};
}
function rememberOriginal(row){
  if(!row.crmOriginalRequestDetails)row.crmOriginalRequestDetails=currentDetails(row);
}
function saveRequestDetails(row,details){
  const existing=effectiveRequestDetails(row);
  const changed=requestFields.filter(k=>details[k]!==existing[k]);
  if(!changed.length)return changed;
  if(issued(row)){
    if(requestFields.every(k=>details[k]===currentDetails(row)[k]))delete row.crmRequestDetailsDraft;
    else row.crmRequestDetailsDraft={...details};
  }else{
    rememberOriginal(row);
    Object.assign(row,details);
    if(row.crmProspectOnly&&details.eventType&&details.guests)row.crmProspectOnly=false;
  }
  row.updatedAt=new Date(Math.max(Date.now(),(Date.parse(row.updatedAt)||0)+1)).toISOString();
  return changed;
}
function publishRequestDetails(row){
  if(!row.crmRequestDetailsDraft)return false;
  if(requestDetailsLocked(row))f.conflict('Resolve the payment or event status before revising the details.','Résolvez le paiement ou le statut avant de réviser les détails.');
  rememberOriginal(row);
  Object.assign(row,row.crmRequestDetailsDraft);
  delete row.crmRequestDetailsDraft;
  return true;
}
function requestDetails(row,input){
  f.object(input);
  if(requestDetailsLocked(row)||input.expectedUpdatedAt!==(row.updatedAt||''))
    f.conflict('Request changed or payment/event status prevents editing. Reopen the request.','Demande modifiée ou paiement/statut empêchant la modification. Rouvrez la demande.');
  const name=f.text(input.name,140),eventType=f.text(input.eventType,180);
  const phone=f.text(input.phone||'',80),preferredDate=f.date(input.preferredDate||'');
  const eventTime=f.text(input.eventTime||'',5),guests=input.guests==null?null:f.number(input.guests,1000);
  if(!name||(!eventType&&!row.crmProspectOnly)||(!guests&&!row.crmProspectOnly)||(eventTime&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(eventTime)))f.invalid();
  return {name,phone,eventType,preferredDate,eventTime,guests};
}
// A lead-level edit updates the next quote, never an already issued revision.
function saveLeadQuotePreferences(db,row,input){
  const current=draft(db,row);
  const company=Object.hasOwn(input,'company')?clean(input.company,500):current.quoteDetails?.company||'';
  const language=languageOf(input.language,current.language);
  const changed=[];
  if(company!==(current.quoteDetails?.company||''))changed.push('company');
  if(language!==current.language)changed.push('language');
  if(!changed.length)return changed;
  if(requestDetailsLocked(row))f.conflict('Request details are locked.','Les détails de la demande sont verrouillés.');
  row.updatedAt=new Date(Math.max(Date.now(),(Date.parse(row.updatedAt)||0)+1)).toISOString();
  if(!issued(row)){
    row.quoteDetails={...row.quoteDetails,company};
    row.locale=language;
  }
  if(issued(row)||row.crmProjectDraft){
    row.crmProjectDraft={...current,language,quoteDetails:{...current.quoteDetails,company},
      version:current.version+1,savedAt:row.updatedAt,baseUpdatedAt:row.updatedAt};
  }
  return changed;
}
function lineName(x,lang){
  const cfg=x.configuration||{};
  return [lang==='en'?x.en||x.name:x.name,x.kind==='catalog'?(lang==='en'?cfg.translations?.en?.selectionLabel||cfg.selectionLabel:cfg.selectionLabel):x.spec].filter(Boolean).join(' · ').slice(0,250);
}
function quoteInput(row,input){
  const p=row.crmProjectDraft;
  if(row.crmProspectOnly)f.conflict('Add the requested product or service title before issuing a quote.','Ajoutez le titre du produit ou du service demandé avant d’émettre un devis.');
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email||''))f.conflict('Add a customer email before issuing a quote.','Ajoutez le courriel du client avant d’émettre un devis.');
  if(locked(row)||!p||input.projectVersion!==p.version||p.baseUpdatedAt!==(row.updatedAt||'')||input.expectedUpdatedAt!==(row.updatedAt||''))
    f.conflict('Project locked or changed. Save a new draft and preview it.','Projet verrouillé ou modifié. Enregistrez un nouveau brouillon et vérifiez le devis.');
  if(row.crmRequestDetailsDraft&&requestDetailsLocked(row))f.conflict('Resolve the payment or event status before revising the details.','Résolvez le paiement ou le statut avant de réviser les détails.');
  if(!p.lines.length||p.lines.some(x=>x.unitCents==null))throw new f.SalesError(400,'Add items and confirm every price.','Ajoutez des articles et confirmez tous les prix.');
  const subtotal=p.lines.reduce((sum,x)=>sum+x.quantity*x.unitCents,0);
  if(subtotal>99999999||p.discountCents>subtotal)f.invalid();
  return {quoteLanguage:languageOf(p.language,row.locale),requestDetails:row.crmRequestDetailsDraft||null,quoteDescription:p.description,adminNote:p.adminNote,quoteDetails:p.quoteDetails,quoteAddress:p.address,
    quoteShipping:p.shippingCents/100,quoteDiscount:p.discountCents/100,
    quoteLines:p.lines.map(x=>({description:lineName(x,'fr'),descriptionEn:lineName(x,'en'),quantity:x.quantity,unitPrice:x.unitCents/100}))};
}
function issuedItems(row,lang){return row.quoteProject?.lines.map(x=>({name:lineName(x,lang),quantity:x.quantity,image:''}))||null;}
module.exports={catalog,configured,draft,normalize,locked,quoteInput,issuedItems,requestDetails,requestDetailsLocked,effectiveRequestDetails,saveRequestDetails,publishRequestDetails,saveLeadQuotePreferences};
