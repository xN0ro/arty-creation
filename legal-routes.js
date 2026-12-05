'use strict';
const { randomUUID }=require('node:crypto');
const legal=require('./legal-register');
const {agreementPdf}=require('./agreement-documents');
const {I18n}=require('./localization');
const {e,t,text,validate,Validation}=legal;

const errorText={
  invalidEmail:['Courriel invalide.','Enter a valid email address.'],
  missingBusiness:['Confirmez les coordonnées légales et la personne responsable de la vie privée.','Confirm the legal business details and privacy officer before publishing.'],
  missingEvidence:['Indiquez une référence de vérification.','Enter the verification reference.'],
  unknownDocument:['Document introuvable.','Unknown document.'],
  stale:['Ce document a changé. Rechargez-le.','This document changed. Reload it.'],
  invalidSections:['Remplissez les titres et les sections dans les deux langues.','Complete the headings and sections in both languages.'],
  missingReview:['Confirmez l’approbation et indiquez sa référence.','Confirm approval and enter its reference.'],
  invalidDate:['La date d’entrée en vigueur est invalide.','Choose a valid effective date.'],
  missingRequest:['Demande introuvable.','Request not found.'],
  invalidRequest:['Vérifiez les champs de la demande.','Review the request fields.'],
  invalidStatus:['Vérifiez le statut et sa justification.','Review the status and its supporting evidence.'],
  notVerified:['Vérifiez l’identité de la personne avant de préparer un export.','Verify the person’s identity before preparing a review export.']
};
const requestTypes=['access','correction','deletion','withdrawal','complaint','other'];
const statuses=['open','review','verified','closed','retention-review'];
const time=()=>new Date().toISOString();
const privateHeaders=res=>res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
const routeLink=(lang,key='')=>(lang==='en'?'/en':'')+'/legal'+(key?'/'+key:'');
const slugKey=slug=>Object.keys(legal.names).find(key=>legal.names[key]===slug);
const langFrom=path=>path.startsWith('/en/')||path==='/en/legal'?'en':'fr';

function layout(lang,title,main,baseURL,current) {
  const site=lang==='en'?'/en/':'/';
  const other=lang==='en'?'fr':'en';
  const canonical=current ? '<link rel="canonical" href="'+e(baseURL()+routeLink(lang,current))+'"><link rel="alternate" hreflang="fr-CA" href="'+e(baseURL()+routeLink('fr',current))+'"><link rel="alternate" hreflang="en-CA" href="'+e(baseURL()+routeLink('en',current))+'">' : '';
  return '<!doctype html><html lang="'+lang+'"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+e(title)+' | Arty Création</title>'+
    canonical+'<link rel="stylesheet" href="/styles.css?v=20261129-marketing-opt-in"><link rel="stylesheet" href="/legal-centre.css?v=20261204-2"><script defer src="/legal-public.js?v=20261204"></script></head><body class="legal-centre">'+
    '<a class="lc-skip" href="#lcMain">'+t(lang,'Aller au contenu','Skip to content')+'</a><header class="lc-header"><a href="'+site+'" aria-label="Arty"><img width="84" height="55" src="/logoarty.png" alt="Arty Création"></a>'+
    '<nav aria-label="'+t(lang,'Navigation','Navigation')+'"><a href="'+routeLink(lang)+'">'+t(lang,'Centre juridique','Legal centre')+'</a><a href="'+(lang==='en'?'/en/contact':'/contact')+'">'+t(lang,'Contact','Contact')+'</a>'+
    '<a href="'+routeLink(other,current||'')+'" lang="'+other+'">'+other.toUpperCase()+'</a></nav></header><main id="lcMain" class="lc-main">'+main+
    '</main><footer class="lc-footer"><a href="'+site+'">'+t(lang,'Retour à l’accueil','Back to Arty')+'</a><a href="'+routeLink(lang,'privacy-request')+'">'+t(lang,'Demande de confidentialité','Privacy request')+'</a></footer></body></html>';
}

function exportCandidate(db,email) {
  const same=value=>String(value || '').trim().toLowerCase()===email;
  const users=(db.users || []).filter(user=>same(user.email)).map(user=>({
    id:user.id,email:user.email,name:user.name,phone:user.phone,defaultAddress:user.defaultAddress,createdAt:user.createdAt,
    emailVerifiedAt:user.emailVerifiedAt,locale:user.locale
  }));
  const ids=new Set(users.map(user=>user.id));
  const orders=(db.orders || []).filter(order=>ids.has(order.userId)||same(order.customer?.email)||same(order.guestEmail))
    .map(order=>({id:order.id,createdAt:order.createdAt,status:order.status,paymentStatus:order.paymentStatus,total:order.total,
      shipping:order.shippingTotal,taxes:order.taxLines,refundStatus:order.refundStatus,
      items:(order.items || []).map(({id,name,qty,price,unitPrice})=>({id,name,qty,price,unitPrice}))}));
  const events=(db.eventRequests || []).filter(request=>same(request.email)).map(request=>({
    reference:request.reference,createdAt:request.createdAt,name:request.name,preferredDate:request.preferredDate,
    guests:request.guests,quoteAmount:request.quoteAmount,quoteStage:request.quoteStage,quotePaymentStatus:request.quotePaymentStatus
  }));
  return {email,users,orders,events,reviewRequired:true,generatedAt:time()};
}

function install(app,{readDB,writeDB,fullAdminOnly,optionalAuth,baseURL,rateLimit}) {
  function owner(action) {
    return (req,res)=>{
      privateHeaders(res);
      try { return action(req,res); }
      catch (error) {
        if (!(error instanceof Validation)) throw error;
        const [fr,en]=errorText[error.message]||errorText.invalidRequest;
        return res.status(error.message==='stale'?409:400).json({error:t(req.locale,fr,en),code:error.message});
      }
    };
  }
  const actor=req=>req.session.email;
  app.get('/api/admin/legal',fullAdminOnly,owner((req,res)=>{
    const db=readDB();
    res.json({documents:legal.documents,...legal.state(db)});
  }));
  app.put('/api/admin/legal/business',fullAdminOnly,owner((req,res)=>{
    const db=readDB(),record=legal.saveBusiness(db,req.body || {},actor(req));
    writeDB(db);res.json(record);
  }));
  app.put('/api/admin/legal/drafts/:key',fullAdminOnly,owner((req,res)=>{
    const db=readDB(),draft=legal.saveDraft(db,req.params.key,req.body || {},actor(req));
    writeDB(db);res.json(draft);
  }));
  app.post('/api/admin/legal/publish/:key',fullAdminOnly,owner((req,res)=>{
    const db=readDB(),version=legal.publish(db,req.params.key,req.body || {},actor(req));
    writeDB(db);res.json(version);
  }));
  app.get('/api/admin/legal/agreements',fullAdminOnly,owner((req,res)=>{
    const db=readDB();
    const orderRows=(db.orders || []).filter(order=>order.agreement).map(order=>({
      id:order.id,type:'order',reference:order.id,acceptedAt:order.agreement.acceptedAt,language:order.agreement.language
    }));
    const eventRows=(db.eventRequests || []).flatMap(request=>[
      ...(request.quoteAgreement?[{agreement:request.quoteAgreement,revision:request.quoteRevision}]:[]),...(request.quoteHistory||[])
    ].filter(item=>item.agreement).map(({agreement,revision})=>({
      id:request.id,type:'event',reference:request.reference,revision,acceptedAt:agreement.acceptedAt,language:agreement.language
    })));
    res.json([...orderRows,...eventRows].sort((a,b)=>b.acceptedAt.localeCompare(a.acceptedAt)).slice(0,200));
  }));
  app.get('/api/admin/legal/agreements/:kind/:id',fullAdminOnly,async(req,res)=>{
    const db=readDB();
    const event=(db.eventRequests||[]).find(row=>String(row.id)===req.params.id);
    if(!['order','event'].includes(req.params.kind))return res.sendStatus(404);
    const agreement=req.params.kind==='order'?(db.orders||[]).find(row=>row.id===req.params.id)?.agreement:
      (event?.quoteHistory||[]).find(row=>String(row.revision)===String(req.query.revision))?.agreement ||
      (event && (!req.query.revision || String(event.quoteRevision)===String(req.query.revision)) ? event.quoteAgreement : null);
    if(!agreement)return res.sendStatus(404);
    try{
      const pdf=await agreementPdf(agreement);
      privateHeaders(res).type('application/pdf').attachment('arty-agreement.pdf').send(pdf);
    }catch{res.sendStatus(500);}
  });
  app.post('/api/privacy/requests',rateLimit,optionalAuth,(req,res)=>{
    const body=req.body||{},db=readDB(),user=(db.users||[]).find(row=>row.id===req.session?.userId);
    const email=text(user?.email||body.email,180).toLowerCase();
    const message=text(body.message,1800),type=text(body.type,25);
    if(!legal.email(email)||!requestTypes.includes(type)||message.length<4)
      return res.status(400).json({error:t(req.locale,...errorText.invalidRequest)});
    const record={id:randomUUID(),type,email,message,userId:user?.id||null,at:time(),status:'open',history:[]};
    legal.state(db).requests.unshift(record);
    legal.audit(db,'privacy-request-created','customer',{request:record.id,type});
    writeDB(db);
    privateHeaders(res).status(201).json({reference:record.id});
  });
  app.patch('/api/admin/legal/requests/:id',fullAdminOnly,owner((req,res)=>{
    const db=readDB(),record=legal.state(db).requests.find(item=>item.id===req.params.id);
    validate(record,'missingRequest');
    const status=text(req.body.status,30),note=text(req.body.note,1000);
    validate(statuses.includes(status)&&note,'invalidStatus');
    record.status=status;
    if(status==='verified')record.identityVerifiedAt=time();
    if(status==='open')delete record.identityVerifiedAt;
    record.history.push({status,note,actor:actor(req),at:time()});
    legal.audit(db,'privacy-request-updated',actor(req),{request:record.id,status});
    writeDB(db);res.json(record);
  }));
  app.post('/api/admin/legal/requests/:id/export',fullAdminOnly,owner((req,res)=>{
    const db=readDB(),record=legal.state(db).requests.find(item=>item.id===req.params.id);
    validate(record,'missingRequest');
    validate(record.identityVerifiedAt,'notVerified');
    const review=exportCandidate(db,record.email);
    legal.audit(db,'privacy-review-export',actor(req),{request:record.id});
    writeDB(db);res.attachment('arty-privacy-review.json').json(review);
  }));
  app.post('/api/admin/legal/incidents',fullAdminOnly,owner((req,res)=>{
    const db=readDB(),summary=text(req.body.summary,1800),scope=text(req.body.scope,700);
    validate(summary&&scope,'invalidRequest');
    const record={id:randomUUID(),summary,scope,discoveredAt:text(req.body.discoveredAt,30)||time(),at:time(),history:[]};
    legal.state(db).incidents.unshift(record);
    legal.audit(db,'incident-opened',actor(req),{incident:record.id});
    writeDB(db);res.status(201).json(record);
  }));
  app.patch('/api/admin/legal/incidents/:id',fullAdminOnly,owner((req,res)=>{
    const db=readDB(),record=legal.state(db).incidents.find(item=>item.id===req.params.id);
    validate(record,'missingRequest');
    const evidence=text(req.body.note,1400),action=text(req.body.action,45);
    validate(evidence&&['containment','risk-assessment','notice','reported','closed'].includes(action),'invalidStatus');
    record.history.push({action,evidence,actor:actor(req),at:time()});
    legal.audit(db,'incident-updated',actor(req),{incident:record.id,actionTaken:action});
    writeDB(db);res.json(record);
  }));
  app.get(['/legal','/en/legal'],(req,res)=>{
    const lang=langFrom(req.path),db=readDB(),title=t(lang,'Centre juridique','Legal centre');
    const list=Object.keys(legal.documents).flatMap(key=>{
      const version=legal.activeVersion(db,key);
      if(version)return ['<li><a href="'+routeLink(lang,legal.names[key])+'">'+e(version.locales[lang].title)+'</a></li>'];
      if(key==='privacy'||key==='sales'){
        const hash=key==='privacy'?'#/privacy':'#/policies';
        return ['<li><a href="'+(lang==='en'?'/en/':'/')+hash+'">'+e(legal.documents[key][lang])+'</a></li>'];
      }
      return [];
    }).join('');
    res.send(layout(lang,title,'<h1>'+title+'</h1><ul class="lc-index">'+list+'</ul><div class="lc-actions"><a href="'+routeLink(lang,'privacy-request')+'">'+t(lang,'Soumettre une demande de confidentialité','Submit a privacy request')+'</a><button type="button" data-privacy-preferences>'+t(lang,'Préférences de confidentialité','Privacy preferences')+'</button></div>',baseURL));
  });
  app.get(['/legal/privacy-request','/en/legal/privacy-request'],(req,res)=>{
    const lang=langFrom(req.path),title=t(lang,'Demande de confidentialité','Privacy request');
    const labels=lang==='en'?['Access','Correction','Deletion','Withdrawal of consent','Complaint','Other']:['Accès','Correction','Suppression','Retrait du consentement','Plainte','Autre'];
    privateHeaders(res).send(layout(lang,title,'<h1>'+title+'</h1><form data-privacy-request><label>'+
      t(lang,'Adresse courriel','Email address')+'<input name="email" type="email" required maxlength="180"></label><label>'+
      t(lang,'Type de demande','Request type')+'<select name="type">'+requestTypes.map((value,i)=>'<option value="'+value+'">'+labels[i]+'</option>').join('')+
      '</select></label><label>'+t(lang,'Votre demande','Your request')+'<textarea name="message" rows="6" required maxlength="1800"></textarea></label><p>'+
      t(lang,'Évitez d’inclure des pièces d’identité ou des renseignements de paiement.','Keep identity documents and payment details out of this form.')+
      '</p><button type="submit">'+t(lang,'Envoyer la demande','Submit request')+'</button><p role="status"></p></form>',baseURL,'privacy-request'));
  });
  app.get(['/legal/:slug/pdf','/en/legal/:slug/pdf'],async(req,res)=>{
    const lang=langFrom(req.path),key=slugKey(req.params.slug),db=readDB();
    const current=legal.activeVersion(db,key);
    const chosen=req.query.version?(legal.state(db).versions[key]||[]).find(item=>item.id===req.query.version&&item.effectiveDate<=new Date().toLocaleDateString('en-CA',{timeZone:'America/Toronto'})):current;
    if(!chosen)return res.sendStatus(404);
    try{
      const payload=await agreementPdf({document:chosen,language:lang,reference:chosen.id});
      res.type('application/pdf').attachment('arty-'+req.params.slug+'-'+lang+'.pdf').send(payload);
    }catch{res.sendStatus(500);}
  });
  app.get(['/legal/:slug','/en/legal/:slug'],(req,res)=>{
    const lang=langFrom(req.path),key=slugKey(req.params.slug),db=readDB();
    const version=legal.activeVersion(db,key);
    if(!version&&['privacy','sales'].includes(key))
      return res.redirect(302,(lang==='en'?'/en/':'/')+(key==='privacy'?'#/privacy':'#/policies'));
    if(!version)return res.sendStatus(404);
    const copy=version.locales[lang];
    const meta='<p class="lc-date">'+t(lang,'Version','Version')+' · '+e(version.id)+'<br>'+
      t(lang,'Publication','Published')+' · '+e(version.publicationAt.slice(0,10))+'<br>'+
      t(lang,'Entrée en vigueur','Effective')+' · '+e(version.effectiveDate)+'</p>';
    const actions='<div class="lc-actions"><button type="button" data-legal-print>'+t(lang,'Imprimer','Print')+'</button><a href="'+
      routeLink(lang,req.params.slug+'/pdf')+'?version='+version.id+'">'+t(lang,'Télécharger le PDF','Download PDF')+'</a></div>';
    res.send(layout(lang,copy.title,legal.formattedPolicy(copy,lang).replace('</h1>','</h1>'+meta+actions),baseURL,req.params.slug));
  });
}

module.exports={install};
