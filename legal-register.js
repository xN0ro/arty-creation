'use strict';

const { createHash, randomUUID } = require('node:crypto');

const documents = {
  privacy:{fr:'Politique de confidentialité',en:'Privacy Policy'},
  sales:{fr:'Conditions générales de vente',en:'Terms and Conditions of Sale'},
  shipping:{fr:'Politique de livraison',en:'Shipping and Delivery Policy'},
  returns:{fr:'Retours, échanges et remboursements',en:'Returns, Exchanges and Refunds'},
  publicEvents:{fr:'Conditions des événements publics',en:'Public Event Terms'},
  privateEvents:{fr:'Conditions des événements privés et corporatifs',en:'Private and Corporate Event Terms'},
  cookies:{fr:'Politique relative aux témoins',en:'Cookie Policy'},
  studio:{fr:'Conditions du Studio Arty',en:'Arty Studio Terms'}
};
const names = {privacy:'privacy',sales:'sales',shipping:'shipping',returns:'returns',publicEvents:'public-events',privateEvents:'private-events',cookies:'cookies',studio:'studio'};
const merchantFields = ['legalName','address','email','phone','neq','gstHst','qst','privacyOfficerTitle','privacyEmail','shippingTimingFr','shippingTimingEn'];
const languages=['fr','en'];
const e = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const t = (lang,fr,en) => lang==='en' ? en : fr;
const text = (value,limit) => typeof value==='string' ? value.trim().slice(0,limit) : '';
const email = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const date = /^\d{4}-\d{2}-\d{2}$/;
const today = instant => new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(instant);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

class Validation extends Error {}
function validate(condition,rule){ if(!condition) throw new Validation(rule); }

function state(db) {
  return db.legal ??= {versions:{},drafts:{},audit:[],requests:[],incidents:[],business:{}};
}

function getBusiness(db) {
  return state(db).business || {};
}

function confirmedBusiness(db) {
  const stored=getBusiness(db);
  if (!stored.confirmation) return {};
  return Object.fromEntries(merchantFields.filter(key=>stored[key]).map(key=>[key,stored[key]]));
}

function saveBusiness(db,input,actor) {
  const values=Object.fromEntries(merchantFields.map(key=>[key,text(input[key],key==='address'?320:180)]));
  for (const key of ['email','privacyEmail']) validate(!values[key] || email(values[key]),'invalidEmail');
  if(input.confirm===true){
    validate(values.legalName && values.address && values.email && values.phone && values.privacyOfficerTitle && values.privacyEmail,'missingBusiness');
    const evidence=text(input.evidence,260);
    validate(evidence,'missingEvidence');
    values.confirmation={at:new Date().toISOString(),actor,evidence};
  }
  state(db).business=values;
  audit(db,'business-settings',actor,{confirmed:Boolean(values.confirmation)});
  return values;
}

function activeVersion(db,key,now=new Date()) {
  const versions=state(db).versions[key] || [];
  return versions.slice().reverse().find(record=>record.effectiveDate<=today(now));
}

function saveDraft(db,key,input,actor) {
  validate(Object.hasOwn(documents,key),'unknownDocument');
  const saved=state(db).drafts[key];
  validate((input.revision || null)===(saved?.revision || null),'stale');
  const locales={};
  for(const lang of languages) {
    const version=input.locales?.[lang];
    const sections=version?.sections;
    validate(Array.isArray(sections) && sections.length>0 && sections.length<=24,'invalidSections');
    const title=text(version.title,150);
    validate(title,'invalidSections');
    locales[lang]={title,sections:sections.map(section=>{
      const heading=text(section?.heading,130),body=text(section?.body,6200);
      validate(heading&&body,'invalidSections');
      return {heading,body};
    })};
  }
  const draft={locales,revision:randomUUID(),updatedAt:new Date().toISOString(),actor};
  state(db).drafts[key]=draft;
  audit(db,'draft-saved',actor,{document:key});
  return draft;
}

function publish(db,key,input,actor) {
  validate(Object.hasOwn(documents,key),'unknownDocument');
  const draft=state(db).drafts[key];
  validate(draft && draft.revision===input.revision,'stale');
  validate(input.approve===true && text(input.reviewReference,250),'missingReview');
  validate(getBusiness(db).confirmation,'missingBusiness');
  const now=new Date();
  const effectiveDate=text(input.effectiveDate,10);
  const candidate=new Date(effectiveDate+'T00:00:00Z');
  validate(date.test(effectiveDate) && !Number.isNaN(candidate.valueOf()) && candidate.toISOString().startsWith(effectiveDate) && effectiveDate>=today(now),'invalidDate');
  const versions=state(db).versions[key] ||= [];
  validate(!versions.length || effectiveDate>=versions.at(-1).effectiveDate,'invalidDate');
  const version={id:randomUUID(),document:key,publicationAt:now.toISOString(),effectiveDate,
    locales:draft.locales,actor,reviewReference:text(input.reviewReference,250)};
  versions.push(version);
  delete state(db).drafts[key];
  audit(db,'document-published',actor,{document:key,version:version.id});
  return version;
}

function audit(db,action,actor,context) {
  state(db).audit.push({id:randomUUID(),action,actor,at:new Date().toISOString(),...context});
}

function plainText(markup) {
  return markup.replace(/<!--[\s\S]*?-->/g,'').replace(/<[^>]*>/g,'')
    .replace(/&(amp|quot|lt|gt|apos|nbsp|#39);/g,(_,name)=>({amp:'&',quot:'"',lt:'<',gt:'>',apos:"'",nbsp:' ','#39':"'"})[name])
    .replace(/\s+/g,' ').trim();
}

function legacySales(index, I18n) {
  const markup=index.split('id="page-policies"')[1]?.split('id="page-profile"')[0] || '';
  const fallback={};
  for(const lang of languages) {
    const version=I18n.pageHTML(markup,lang);
    const sections=[...version.matchAll(/<div class="legal-mini-card"><h3>([\s\S]*?)<\/h3><p>([\s\S]*?)<\/p><\/div>/g)]
      .map(([,heading,body])=>({heading:plainText(heading),body:plainText(body)}));
    if (!sections.length) throw new Error('Published legacy sales policies could not be located');
    fallback[lang]={title:t(lang,"Politiques d’achat",'Purchase policies'),sections};
  }
  return {id:'legacy-'+digest(fallback).slice(0,24),document:'sales',locales:fallback};
}

function legacyPrivacy(index,I18n) {
  const markup=index.split('id="page-privacy"')[1]?.split('id="page-policies"')[0] || '';
  const notices={
    fr:{heading:'Mesure d’audience et publicité',body:'Arty utilise les outils facultatifs de mesure d’audience et de publicité seulement avec votre permission. Vous pouvez les refuser et continuer à utiliser le panier, la commande et le paiement.'},
    en:{heading:'Analytics and advertising',body:'Arty uses optional analytics and advertising only with your permission. You can refuse these technologies and still use the cart, checkout and payment.'}
  };
  const locales=Object.fromEntries(languages.map(lang=>{
    const translated=I18n.pageHTML(markup,lang);
    const sections=[...translated.matchAll(/<h3>([\s\S]*?)<\/h3>\s*<p>([\s\S]*?)<\/p>/g)]
      .map(([,heading,body])=>({heading:plainText(heading),body:plainText(body)}));
    if(!sections.length)throw new Error('Published legacy privacy policy could not be located');
    return [lang,{title:documents.privacy[lang],sections:[...sections,notices[lang]]}];
  }));
  return {id:'legacy-'+digest(locales).slice(0,24),document:'privacy',locales};
}

function policySet(db,keys,legacy) {
  return keys.flatMap(key=>{
    const version=activeVersion(db,key) || (key==='sales' ? legacy : null);
    return version ? [{
      id:version.id,document:version.document,effectiveDate:version.effectiveDate || '',
      locales:version.locales
    }] : [];
  });
}

function formattedPolicy(copy,language) {
  return '<div class="lc-reading"><nav class="lc-contents" aria-label="'+t(language,'Table des matières','Contents')+'"><h2>'+
    t(language,'Sur cette page','On this page')+'</h2><ol>'+
    copy.sections.map((section,i)=>'<li><a href="#section-'+(i+1)+'">'+e(section.heading)+'</a></li>').join('')+
    '</ol></nav><div class="lc-policy-text">'+copy.sections.map((section,i)=>'<section id="section-'+(i+1)+'"><h2>'+e(section.heading)+'</h2>'+
    section.body.split(/\n\s*\n/).map(line=>'<p>'+e(line).replace(/\n/g,'<br>')+'</p>').join('')+'</section>').join('')+'</div></div>';
}

module.exports={documents,names,merchantFields,state,confirmedBusiness,getBusiness,activeVersion,saveBusiness,saveDraft,publish,audit,legacySales,policySet,formattedPolicy,Validation,validate,text,email,e,t,digest,legacyPrivacy};
