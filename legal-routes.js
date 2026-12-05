'use strict';
const { randomUUID }=require('node:crypto');
const legal=require('./legal-register');
const {publicGuide}=require('./legal-public-guides');
const {agreementPdf}=require('./agreement-documents');
const {I18n}=require('./localization');
const {e,t,text,validate,Validation}=legal;

const errorText={
  invalidEmail:['Courriel invalide.','Enter a valid email address.'],
  missingBusiness:['Confirmez les coordonnées légales et la personne responsable de la vie privée.','Confirm the legal business details and privacy officer before publishing.'],
  missingPublicationDetails:['Complétez les renseignements requis pour ce document.','Complete the required information for this document.'],
  staleBusiness:['Les renseignements d’entreprise ont changé. Rechargez et examinez le document.','Business information changed. Reload and review the document.'],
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

function layout(lang,title,main,baseURL,current,query='') {
  const site=lang==='en'?'/en/':'/';
  const other=lang==='en'?'fr':'en';
  const centreTitle=t(lang,'Politiques et confidentialité','Policies & privacy');
  const canonical='<link rel="canonical" href="'+e(baseURL()+routeLink(lang,current))+'">'+
    '<link rel="alternate" hreflang="fr-CA" href="'+e(baseURL()+routeLink('fr',current))+'">'+
    '<link rel="alternate" hreflang="en-CA" href="'+e(baseURL()+routeLink('en',current))+'">';
  return '<!doctype html><html lang="'+lang+'"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+e(title)+' | Arty Création</title>'+
    canonical+'<link rel="stylesheet" href="/styles.css?v=20261129-marketing-opt-in"><link rel="stylesheet" href="/legal-centre.css?v=20261205-publish"><script defer src="/legal-public.js?v=20261205-publish"></script></head>'+
    '<body class="legal-centre"><a class="lc-skip" href="#lcMain">'+t(lang,'Aller au contenu','Skip to content')+'</a>'+
    '<header class="lc-header"><a class="lc-brand" href="'+site+'"><img width="76" height="48" src="/logoarty.png" alt="Arty Création"></a>'+
    '<nav aria-label="'+t(lang,'Navigation du centre juridique','Policy centre navigation')+'"><a href="'+routeLink(lang)+'"'+
    (!current?' aria-current="page"':'')+'>'+e(centreTitle)+'</a><a class="lc-language" href="'+routeLink(other,current)+e(query)+'" lang="'+other+
    '" hreflang="'+other+'">'+t(lang,'English','Français')+'</a></nav></header><main id="lcMain" class="lc-main" tabindex="-1">'+main+
    '</main><footer class="lc-footer"><a href="'+site+'">'+t(lang,'Retour à la boutique Arty','Back to the Arty shop')+'</a>'+
    '<a href="'+(lang==='en'?'/en/contact':'/contact')+'">'+t(lang,'Nous joindre','Contact us')+'</a></footer></body></html>';
}

const policyGroups=[
  {name:['Achats et commandes','Shopping and orders'],keys:['sales','shipping','returns']},
  {name:['Événements et création','Events and creative services'],keys:['publicEvents','privateEvents','studio']},
  {name:['Renseignements personnels','Personal information'],keys:['privacy','cookies']}
];
const helpTypes={
  refund:{fr:'Demander un retour ou un remboursement',en:'Request a return or refund'},
  damaged:{fr:'Signaler un article endommagé ou incorrect',en:'Report a damaged or incorrect item'},
  cancel:{fr:'Demander une annulation d’événement',en:'Request an event cancellation'}
};
const relatedPolicies={
  sales:['shipping','returns','studio'],shipping:['sales','returns'],returns:['sales','shipping','publicEvents'],
  studio:['privacy','returns'],publicEvents:['returns','privateEvents'],privateEvents:['publicEvents','studio','returns'],
  privacy:['cookies','studio'],cookies:['privacy']
};
const privacyActions={
  access:['Demander l’accès','Request access'],correction:['Demander une correction','Request a correction'],
  deletion:['Demander la suppression','Request deletion'],withdrawal:['Retirer un consentement','Withdraw consent'],
  complaint:['Déposer une plainte','Submit a privacy complaint']
};

function customerActions(lang,key,findPolicy,supportEmail){
  const privacy=key==='privacy'||key==='cookies';
  const actions=privacy?
    Object.entries(privacyActions).map(([type,labels])=>'<a href="'+routeLink(lang,'privacy-request')+'?type='+type+'">'+t(lang,...labels)+'</a>').concat(
      '<button type="button" data-privacy-preferences>'+t(lang,'Modifier les préférences de confidentialité','Change privacy preferences')+'</button>'):
    (key==='publicEvents'||key==='privateEvents'?['cancel']:['refund','damaged']).map(kind=>
      '<a href="'+routeLink(lang,'help')+'?type='+kind+'">'+helpTypes[kind][lang]+'</a>');
  const related=(relatedPolicies[key]||[]).filter(findPolicy).map(other=>
    '<a href="'+routeLink(lang,legal.names[other])+'">'+e(findPolicy(other).locales[lang].title)+'</a>');
  return '<aside class="lc-resource"><div><h2>'+t(lang,'Obtenir de l’aide','Get help')+'</h2>'+actions.join('')+
    '<a href="'+(lang==='en'?'/en/contact':'/contact')+'">'+t(lang,'Service à la clientèle','Customer service')+'</a>'+
    '<a href="mailto:'+e(supportEmail)+'">'+e(supportEmail)+'</a></div><div><h2>'+
    t(lang,'Documents connexes','Related policies')+'</h2>'+related.join('')+'</div></aside>';
}

const searchable=value=>value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();

function policySearch(lang,query='') {
  return '<form class="lc-search" role="search" action="'+routeLink(lang)+'" method="get">'+
    '<label class="lc-visually-hidden" for="policySearch">'+t(lang,'Rechercher dans les politiques','Search policies')+'</label>'+
    '<input id="policySearch" type="search" name="q" value="'+e(query)+'" maxlength="120" placeholder="'+
    t(lang,'Rechercher une politique ou un sujet','Search a policy or topic')+'">'+
    '<button type="submit">'+t(lang,'Rechercher','Search')+'</button></form>';
}

function listPolicies(lang,groups) {
  return groups.filter(group=>group.records.length).map(group=>'<section class="lc-policy-group"><h2>'+
    t(lang,...group.name)+'</h2><ul class="lc-index">'+group.records.map(({key,version})=>{
      const copy=version.locales[lang],url=routeLink(lang,legal.names[key]);
      const topics=version.publicationAt?copy.sections.slice(0,3):copy.sections;
      return '<li><h3><a href="'+url+'">'+e(copy.title)+'<span aria-hidden="true">→</span></a></h3>'+
        '<div class="lc-topic-links">'+topics.map(({heading},i)=>'<a href="'+url+'#section-'+(i+1)+'">'+e(heading)+'</a>').join('')+'</div></li>';
    }).join('')+'</ul></section>').join('');
}

function searchPolicies(lang,groups,query) {
  const tokens=searchable(query).split(' ').filter(Boolean);
  function matches(value){
    const source=searchable(value);
    return tokens.length&&tokens.every(token=>source.includes(token));
  }
  const results=groups.flatMap(group=>group.records).flatMap(({key,version})=>{
    const copy=version.locales[lang],url=routeLink(lang,legal.names[key]);
    if(matches(copy.title))return [{url,title:copy.title,description:copy.sections.slice(0,5).map(section=>section.heading).join(' · ')}];
    return copy.sections.flatMap((section,i)=>matches(section.heading+' '+section.body)?[{
      url:url+'#section-'+(i+1),title:section.heading,category:copy.title,
      description:section.body.length>175?section.body.slice(0,172).trimEnd()+'…':section.body
    }]:[]);
  });
  const count=new Intl.NumberFormat(lang==='en'?'en-CA':'fr-CA').format(results.length);
  const label=results.length===1?t(lang,'résultat','result'):t(lang,'résultats','results');
  return '<section class="lc-policy-group lc-results"><div class="lc-results-head"><h2>'+count+' '+label+'</h2><a href="'+routeLink(lang)+'">'+
    t(lang,'Toutes les politiques','All policies')+'</a></div>'+
    (results.length?'<ul class="lc-index">'+results.map(result=>
      '<li>'+(result.category?'<small>'+e(result.category)+'</small>':'')+'<h3><a href="'+e(result.url)+'">'+e(result.title)+
      '<span aria-hidden="true">→</span></a></h3><p>'+e(result.description)+'</p></li>').join('')+'</ul>':
      '<p class="lc-empty">'+t(lang,'Essayez un autre sujet, comme la livraison, les remboursements ou les renseignements personnels.',
      'Try another topic, such as delivery, refunds, or personal information.')+'</p>')+'</section>';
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

function install(app,{readDB,writeDB,fullAdminOnly,optionalAuth,baseURL,legacyPublicPolicy,rateLimit,sendPrivacyReceipt,supportEmail,configuredContact}) {
  const findPolicy=(db,key)=>legal.activeVersion(db,key)||legacyPublicPolicy(key)||publicGuide(key);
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
    res.json({documents:legal.documents,...legal.adminRegister(db),configuredContact:configuredContact()});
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
  app.post('/api/privacy/requests',rateLimit,optionalAuth,async(req,res)=>{
    const body=req.body||{},db=readDB(),user=(db.users||[]).find(row=>row.id===req.session?.userId);
    const email=text(user?.email||body.email,180).toLowerCase();
    const message=text(body.message,1800),type=text(body.type,25);
    if(!legal.email(email)||!requestTypes.includes(type)||message.length<4)
      return res.status(400).json({error:t(req.locale,...errorText.invalidRequest)});
    const record={id:randomUUID(),type,email,message,userId:user?.id||null,at:time(),status:'open',
      assignedQueue:'privacy',emailStatus:'pending',history:[]};
    legal.state(db).requests.unshift(record);
    legal.audit(db,'privacy-request-created','customer',{request:record.id,type});
    writeDB(db);
    const receipt=await sendPrivacyReceipt(record,req.locale).catch(()=>({status:'failed'}));
    const latest=readDB(),saved=legal.state(latest).requests.find(item=>item.id===record.id);
    if(saved){saved.emailStatus=receipt.status;writeDB(latest);}
    privateHeaders(res).status(201).json({reference:record.id,emailStatus:receipt.status});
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
    const lang=langFrom(req.path),db=readDB(),title=t(lang,'Politiques et confidentialité','Policies & privacy');
    const query=text(req.query.q,120);
    const groups=policyGroups.map(group=>({...group,records:group.keys.flatMap(key=>{
      const version=findPolicy(db,key);
      return version?[{key,version}]:[];
    })}));
    const directory=query?searchPolicies(lang,groups,query):listPolicies(lang,groups);
    const hero='<div class="lc-hero"><h1>'+e(title)+'</h1><p>'+
      t(lang,'Retrouvez les conditions d’achat, les renseignements sur la livraison et les choix de confidentialité.',
      'Find purchase terms, delivery information, and your privacy choices.')+'</p>'+policySearch(lang,query)+'</div>';
    const privacyTools='<aside class="lc-utility"><h2>'+t(lang,'Vos choix de confidentialité','Your privacy choices')+'</h2>'+
      '<a href="'+routeLink(lang,'privacy-request')+'">'+t(lang,'Soumettre une demande de confidentialité','Submit a privacy request')+'</a>'+
      '<button type="button" data-privacy-preferences>'+t(lang,'Gérer les préférences de confidentialité','Manage privacy preferences')+'</button></aside>';
    res.send(layout(lang,title,hero+'<div class="lc-directory"><div>'+directory+'</div>'+privacyTools+'</div>',baseURL));
  });
  app.get(['/legal/help','/en/legal/help'],(req,res)=>{
    const lang=langFrom(req.path),requested=text(req.query.type,25);
    const kind=Object.hasOwn(helpTypes,requested)?requested:'refund';
    const title=helpTypes[kind][lang];
    const field=(name,label,max,type='text',required=true)=>'<label>'+label+'<input name="'+name+'" type="'+type+'" maxlength="'+max+'"'+(required?' required':'')+'></label>';
    const form='<h1>'+e(title)+'</h1><form data-legal-help data-kind="'+kind+'">'+
      field('name',t(lang,'Votre nom','Your name'),140)+field('email',t(lang,'Adresse courriel','Email address'),240,'email')+
      field('orderReference',kind==='cancel'?t(lang,'Référence du billet ou du devis','Ticket or proposal reference'):t(lang,'Référence de commande','Order reference'),80,'text',false)+
      (kind==='cancel'?field('eventDate',t(lang,'Date de l’événement','Event date'),10,'date',false):'')+
      '<label>'+t(lang,'Expliquez votre demande','Tell us about your request')+'<textarea name="message" rows="6" minlength="10" maxlength="3000" required></textarea></label>'+
      '<p>'+t(lang,'Gardez les pièces d’identité et renseignements de paiement hors du formulaire.','Keep identity documents and payment details out of this form.')+'</p>'+
      '<button type="submit">'+t(lang,'Envoyer la demande','Submit request')+'</button><p role="status"></p></form>';
    privateHeaders(res).send(layout(lang,title,form,baseURL,'help','?type='+kind));
  });
  app.get(['/legal/privacy-request','/en/legal/privacy-request'],(req,res)=>{
    const lang=langFrom(req.path),title=t(lang,'Demande de confidentialité','Privacy request');
    const labels=lang==='en'?['Access','Correction','Deletion','Withdrawal of consent','Complaint','Other']:['Accès','Correction','Suppression','Retrait du consentement','Plainte','Autre'];
    privateHeaders(res).send(layout(lang,title,'<h1>'+title+'</h1><form data-privacy-request><label>'+
      t(lang,'Adresse courriel','Email address')+'<input name="email" type="email" required maxlength="180"></label><label>'+
      t(lang,'Type de demande','Request type')+'<select name="type">'+requestTypes.map((value,i)=>'<option value="'+value+'"'+(req.query.type===value?' selected':'')+'>'+labels[i]+'</option>').join('')+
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
    const active=findPolicy(db,key);
    const requested=text(req.query.version,100);
    const legacy=legacyPublicPolicy(key);
    const version=requested&&requested!==active?.id?
      (requested===legacy?.id?legacy:(legal.state(db).versions[key]||[]).find(row=>
        row.id===requested&&row.effectiveDate<=new Date().toLocaleDateString('en-CA',{timeZone:'America/Toronto'}))):active;
    if(!version)return res.sendStatus(404);
    const copy=version.locales[lang];
    const effective=version.effectiveDate?'<p class="lc-date"><time datetime="'+e(version.effectiveDate)+'">'+
      e(new Intl.DateTimeFormat(lang==='en'?'en-CA':'fr-CA',{dateStyle:'long',timeZone:'UTC'}).format(new Date(version.effectiveDate+'T00:00Z')))+
      '</time> · '+t(lang,'Date d’entrée en vigueur','Effective date')+'</p>':'';
    const updated=(version.publicationAt||version.updatedAt||'').slice(0,10);
    const updateDate=updated?'<p class="lc-date">'+t(lang,'Dernière mise à jour','Last updated')+
      ' · <time datetime="'+e(updated)+'">'+e(updated)+'</time></p>':'';
    const heading='<header class="lc-document-heading"><a class="lc-back" href="'+routeLink(lang)+'">← '+
      t(lang,'Toutes les politiques','All policies')+'</a><h1>'+e(copy.title)+'</h1>'+effective+updateDate+'</header>';
    res.send(layout(lang,copy.title,heading+legal.formattedPolicy(copy,lang)+
      customerActions(lang,key,other=>findPolicy(db,other),supportEmail()),baseURL,req.params.slug,
      requested?'?version='+encodeURIComponent(requested):''));
  });
}

module.exports={install};
