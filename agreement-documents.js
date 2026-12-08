'use strict';

const crypto=require('node:crypto');
const PDFDocument=require('pdfkit');
const {t,e,digest}=require('./legal-register');
const key=process.env.ARTY_AGREEMENT_KEY || crypto.randomBytes(32);
const sign=value=>crypto.createHmac('sha256',key).update(value).digest('base64url');
const label=(language,fr,en)=>t(language,fr,en);
const currency=(value,language)=>new Intl.NumberFormat(language==='en'?'en-CA':'fr-CA',{style:'currency',currency:'CAD'}).format(Number(value)||0) + ' CAD';

function itemSnapshot(item) {
  const custom=item.customData||{};
  return {
    name:item.name||'',en:item.translations?.en?.name||'',qty:Number(item.qty)||1,unitPrice:Number(item.unitPrice??item.price)||0,
    lineTotal:Number(item.lineTotal??(item.unitPrice??item.price)*item.qty)||0,
    size:custom.sizeLabel||custom.size||'',sizeEn:custom.translations?.en?.sizeLabel||'',
    tracing:custom.canvasTracing||'',addOns:custom.addOnLabels||[],addOnsEn:custom.translations?.en?.addOnLabels||[],
    date:custom.eventDate||'',time:custom.eventTime||'',venue:custom.eventLocation||'',
    personalized:item.type==='custom-studio'||item.type==='custom-photo'||item.type==='custom-bag',
    details:Array.isArray(custom.items)?custom.items.map(row=>({name:row.name,qty:Number(row.qty)||1})):[],
    option:custom.ticketOptionLabel||custom.productLabel||custom.orientation||''
  };
}

function makeOrderSnapshot({pricing,identity,address,business,policies,provider}) {
  return {
    kind:'order',merchant:business,customer:identity,address,paymentMethod:provider,currency:'CAD',
    items:pricing.items.map(itemSnapshot),subtotal:pricing.subtotal,discount:pricing.discountTotal,
    shipping:pricing.shippingTotal,taxes:pricing.taxLines,total:pricing.total,promo:pricing.promoCode||'',
    deliveryRequired:pricing.needsShipping,policies
  };
}

function offer(snapshot){
  const issuedAt=Date.now();
  const info={id:crypto.randomUUID(),issuedAt,exp:issuedAt+20*60*1000,hash:digest(snapshot)};
  const value=Buffer.from(JSON.stringify(info)).toString('base64url');
  return {token:value+'.'+sign(value),expiresAt:new Date(info.exp).toISOString()};
}

function verify(token,snapshot){
  const [value,signature]=String(token||'').split('.');
  if(!/^[a-z0-9_-]{30,700}$/i.test(value)||!/^[a-z0-9_-]{43}$/i.test(signature||'')) return null;
  if(!crypto.timingSafeEqual(Buffer.from(sign(value)),Buffer.from(signature)))return null;
  try{
    const data=JSON.parse(Buffer.from(value,'base64url'));
    return data.exp>Date.now()&&data.hash===digest(snapshot)?data:null;
  }catch{return null;}
}

function acceptanceValid(body){
  return body?.accepted===true && body.frenchVersionPresented===true &&
    (body.language==='fr'||(body.language==='en'&&body.englishChoice===true));
}

function accept(body,snapshot,reference,metadata={}){
  return {
    reference,acceptedAt:new Date().toISOString(),language:body.language,
    frenchVersionPresented:true,englishChoice:body.language==='en'&&body.englishChoice===true,
    documents:snapshot.policies.map(policy=>({document:policy.document,version:policy.id})),
    snapshot:structuredClone(snapshot),...metadata
  };
}

function locationLine(value) {
  return [value?.line1,value?.city,value?.province,value?.postal,value?.country].filter(Boolean).join(', ');
}

function customerLines(snapshot){
  return [snapshot.customer?.name,snapshot.customer?.company,snapshot.customer?.email,snapshot.customer?.phone].filter(Boolean);
}

function productName(item,language) { return language==='en' ? item.en||item.name : item.name; }
function productOptions(item,language) {
  const trace=item.tracing==='pretraced' ? t(language,'Toile avec dessin prétracé','Pre-traced canvas') :
    item.tracing==='untraced'?t(language,'Toile sans dessin prétracé','Untraced canvas'):'';
  return [language==='en'?item.sizeEn||item.size:item.size,trace,...(language==='en'&&item.addOnsEn?.length?item.addOnsEn:item.addOns||[]),
    item.option,item.date,item.time,item.venue,...(item.details||[]).map(row=>row.name+' × '+row.qty),
    item.personalized?t(language,'Produit personnalisé','Personalized product'):''
  ].filter(Boolean).join(' · ');
}

function rows(snapshot,language) {
  return [
    [label(language,'Sous-total','Subtotal'),snapshot.subtotal],
    [label(language,'Rabais','Discounts'),-Math.abs(snapshot.discount||0)],
    [label(language,'Livraison et déplacement','Delivery and transportation'),snapshot.shipping],
    ...(snapshot.taxes||[]).map(tax=>[tax.label,tax.amount]),
    [label(language,'Total','Total'),snapshot.total]
  ].filter(([,amount])=>amount!==undefined && amount!==null);
}

function proposalDate(value,language) {
  if(!value)return '';
  const raw=String(value);
  const dateOnly=/^\d{4}-\d{2}-\d{2}$/.test(raw);
  const date=new Date(dateOnly?raw+'T12:00:00Z':raw);
  if(!Number.isFinite(date.getTime()))return raw;
  return new Intl.DateTimeFormat(language==='en'?'en-CA':'fr-CA',{
    dateStyle:'long',...(dateOnly?{}:{timeStyle:'short'}),timeZone:dateOnly?'UTC':'America/Toronto'
  }).format(date);
}
function quoteFacts(snapshot,language) {
  const event=snapshot.event;
  if(!event)return [];
  return [
    [t(language,'Événement','Event'),event.name],
    [t(language,'Expérience','Experience'),language==='en'?event.experienceEn||event.experience:event.experience],
    [t(language,'Date et heure','Date and time'),[proposalDate(event.date,language),event.time].filter(Boolean).join(' · ')],
    [t(language,'Durée','Duration'),event.duration],
    [t(language,'Lieu','Venue'),event.venue],
    [t(language,'Participants','Participants'),event.participants],
    [t(language,'Animation','Facilitation'),event.facilitation],
    [t(language,'Compris','Included'),event.included],
    [t(language,'Modalités de paiement','Payment terms'),language==='en'?event.paymentTermsEn||event.paymentTerms:event.paymentTerms],
    [t(language,'Annulation et report','Cancellation and rescheduling'),language==='en'?event.cancellationsEn||event.cancellations:event.cancellations],
    [t(language,'Responsabilités','Responsibilities'),language==='en'?event.responsibilitiesEn||event.responsibilities:event.responsibilities],
    [t(language,'Conditions additionnelles','Additional conditions'),language==='en'?event.conditionsEn||event.conditions:event.conditions],
    [t(language,'Date d’émission','Issue date'),proposalDate(snapshot.issuedAt,language)],
    [t(language,'Expiration','Expires'),proposalDate(snapshot.expiresAt,language)]
  ].filter(([,value])=>value);
}

function agreementBody(snapshot,language,reference='') {
  const terms=snapshot.policies.map(policy=>{
    const copy=policy.locales[language];
    return '<section><h3>'+e(copy.title)+'</h3><small>'+e(policy.id)+(policy.effectiveDate?' · '+e(policy.effectiveDate):'')+
      '</small>'+copy.sections.map(section=>'<h4>'+e(section.heading)+'</h4><p>'+e(section.body).replace(/\n/g,'<br>')+'</p>').join('')+'</section>';
  }).join('');
  const quote=snapshot.kind==='event';
  const currencyCell=value=>e(currency(value,language));
  return '<article class="agreement-record" lang="'+language+'"><h2>'+e(quote?t(language,'Proposition événementielle','Event proposal'):
    t(language,'Sommaire de la commande','Order summary'))+'</h2>'+
    (reference?'<p>'+e(reference)+(snapshot.revision?' · '+e(t(language,'Révision','Revision'))+' '+e(snapshot.revision):'')+'</p>':'')+
    '<div class="agreement-addresses"><div><strong>'+e(snapshot.merchant.legalName||snapshot.merchant.brand||'Arty Création')+'</strong>'+
    [snapshot.merchant.address,snapshot.merchant.email,snapshot.merchant.phone].filter(Boolean).map(value=>'<p>'+e(value)+'</p>').join('')+
    '</div><div><strong>'+e(customerLines(snapshot)[0]||'')+'</strong>'+customerLines(snapshot).slice(1).map(value=>'<p>'+e(value)+'</p>').join('')+
    (locationLine(snapshot.address)?'<p>'+e(locationLine(snapshot.address))+'</p>':'')+'</div></div>'+
    (snapshot.deliveryRequired&&snapshot.deliveryTiming?'<p>'+e(snapshot.deliveryTiming[language]||'')+'</p>':'')+
    (quoteFacts(snapshot,language).length?'<dl>'+quoteFacts(snapshot,language).map(([key,value])=>'<dt>'+e(key)+'</dt><dd>'+e(value)+'</dd>').join('')+'</dl>':'')+
    '<table><thead><tr><th>'+t(language,'Article','Item')+'</th><th>'+t(language,'Qté','Qty')+'</th><th>'+t(language,'Unité','Unit')+'</th><th>'+t(language,'Montant','Amount')+'</th></tr></thead><tbody>'+
    snapshot.items.map(item=>'<tr><td>'+e(productName(item,language))+(productOptions(item,language)?'<small>'+e(productOptions(item,language))+'</small>':'')+
      '</td><td>'+e(item.qty)+'</td><td>'+currencyCell(item.unitPrice)+'</td><td>'+currencyCell(item.lineTotal)+'</td></tr>').join('')+'</tbody></table>'+
    '<dl>'+rows(snapshot,language).map(([name,value])=>'<dt>'+e(name)+'</dt><dd>'+currencyCell(value)+'</dd>').join('')+'</dl>'+
    (snapshot.paymentMethod?'<p>'+e(t(language,'Paiement','Payment'))+' · '+e(snapshot.paymentMethod)+'</p>':'')+
    (quote&&terms?'<details class="quote-contract-terms" data-quote-terms><summary>'+e(t(language,'Consulter les conditions applicables','Read the applicable terms'))+'</summary><div class="quote-contract-terms-body">'+terms+'</div></details>':terms)+'</article>';
}

async function agreementPdf(agreement,language=agreement.language||'fr'){
  const doc=new PDFDocument({size:'LETTER',margin:55,info:{Title:'Arty Creation · '+(agreement.reference||t(language,'Contrat','Agreement'))}});
  const bytes=[];
  const output=new Promise((resolve,reject)=>{doc.on('data',chunk=>bytes.push(chunk));doc.once('end',()=>resolve(Buffer.concat(bytes)));doc.once('error',reject);});
  const policy=agreement.document;
  const s=agreement.snapshot || {kind:'policy',merchant:{brand:'Arty Création'},customer:{},items:[],policies:[]};
  doc.rect(55,44,458,5).fill('#1b9aaa');
  doc.rect(513,44,44,5).fill('#ef8a42');
  doc.y=69;
  doc.font('Helvetica-Bold').fontSize(13).fillColor('#166271').text('ARTY CRÉATION');
  doc.moveDown(.6).fontSize(25).fillColor('#2c2418').text(policy?.locales[language].title ||
    (s.kind==='event'?t(language,'Proposition événementielle','Event proposal'):t(language,'Sommaire de la commande','Order summary')));
  if(agreement.reference)doc.moveDown(.5).font('Helvetica').fontSize(11).text(agreement.reference+(s.revision?'  ·  '+t(language,'Révision','Revision')+' '+s.revision:''));
  if(agreement.acceptedAt)doc.text(t(language,'Accepté le','Accepted on')+' '+agreement.acceptedAt);
  if(agreement.paidAt)doc.text(t(language,'Paiement confirmé le','Payment confirmed on')+' '+agreement.paidAt);
  function heading(value){ doc.moveDown(.9).font('Helvetica-Bold').fontSize(13).fillColor('#166271').text(value);doc.moveDown(.32).font('Helvetica').fontSize(10).fillColor('#2c2418'); }
  if(policy){
    doc.font('Helvetica').fontSize(10).text(t(language,'Entrée en vigueur','Effective')+' · '+policy.effectiveDate);
    for(const section of policy.locales[language].sections){heading(section.heading);doc.text(section.body,{lineGap:3});}
    doc.end();return output;
  }
  heading(t(language,'Commerçant','Merchant'));
  for(const value of [s.merchant.legalName||s.merchant.brand,s.merchant.address,s.merchant.email,s.merchant.phone,s.merchant.gstHst&&'GST/HST · '+s.merchant.gstHst,s.merchant.qst&&'TVQ/QST · '+s.merchant.qst].filter(Boolean))doc.text(value);
  heading(t(language,'Client','Customer'));
  for(const value of [...customerLines(s),locationLine(s.address)].filter(Boolean))doc.text(value);
  if(s.deliveryRequired&&s.deliveryTiming?.[language])doc.text(s.deliveryTiming[language]);
  for(const [name,value] of quoteFacts(s,language))doc.text(name+' · '+value);
  heading(t(language,'Articles et services','Items and services'));
  for(const item of s.items){
    doc.font('Helvetica-Bold').text(item.qty+' × '+productName(item,language)+'   '+currency(item.lineTotal,language));
    doc.font('Helvetica').text(t(language,'Prix unitaire','Unit price')+' · '+currency(item.unitPrice,language));
    const detail=productOptions(item,language);if(detail)doc.text(detail);
    doc.moveDown(.35);
  }
  heading(t(language,'Totaux en dollars canadiens','Totals in Canadian dollars'));
  for(const [name,amount] of rows(s,language))doc.text(name+'  '+currency(amount,language));
  if(s.paymentMethod)doc.text(t(language,'Paiement','Payment')+' · '+s.paymentMethod);
  if(agreement.eventPaymentSummary){
    const payment=agreement.eventPaymentSummary;
    heading(t(language,'Historique de paiement','Payment confirmation'));
    doc.text(t(language,'Montant reçu','Amount received')+'  '+currency(payment.received,language));
    if(payment.refunded>0)doc.text(t(language,'Remboursé','Refunded')+'  '+currency(payment.refunded,language));
    if(payment.pending>0)doc.text(t(language,'Remboursement en cours','Refund pending')+'  '+currency(payment.pending,language));
    doc.text(t(language,'Montant net reçu','Net amount received')+'  '+currency(payment.net,language));
  }
  for(const policy of s.policies){
    const version=policy.locales[language];heading(version.title);
    doc.fontSize(8).text(policy.id+(policy.effectiveDate?' · '+policy.effectiveDate:'')).moveDown(.5).fontSize(10);
    for(const section of version.sections){
      doc.font('Helvetica-Bold').text(section.heading).font('Helvetica').text(section.body,{lineGap:2}).moveDown(.6);
    }
  }
  doc.end();
  return output;
}
module.exports={makeOrderSnapshot,offer,verify,acceptanceValid,accept,agreementBody,agreementPdf};
