'use strict';

const crypto=require('crypto');
const commerceCore=require('./commerce-core');
const marketingCore=require('./marketing-core');
const marketingInsights=require('./marketing-insights');
const crmCore=require('./crm-core');
const googleCalendar=require('./google-calendar');
const crmWorkflow=require('./crm-workflow');
const crmCalendar=require('./crm-calendar-sync');
const access=require('./crm-access');
const audit=require('./crm-audit');

const DEFAULT_STUDIO_CONFIG={
  version:1,
  products:[
    {id:'canvas',type:'canvas',active:true,nameFr:'Toile rectangulaire',nameEn:'Rectangular canvas',descriptionFr:'Un canevas personnalisé à tracer et à peindre.',descriptionEn:'A custom canvas to trace and paint.',templateImage:'',basePrice:69.99,extraImagePrice:0,sizes:[{id:'petit',labelFr:'11 x 14',labelEn:'11 x 14',price:49.99},{id:'moyen',labelFr:'16 x 20',labelEn:'16 x 20',price:69.99},{id:'grand',labelFr:'18 x 24',labelEn:'18 x 24',price:89.99}],options:[],printArea:{x:3,y:3,w:94,h:94}},
    {id:'bag',type:'bag',active:true,nameFr:'Sac en toile',nameEn:'Canvas tote bag',descriptionFr:'Un sac réutilisable avec votre création à peindre.',descriptionEn:'A reusable tote bag with your custom design to paint.',templateImage:'',basePrice:34.99,extraImagePrice:6,sizes:[{id:'standard',labelFr:'Format standard',labelEn:'Standard size',price:34.99}],options:[],printArea:{x:10,y:13,w:80,h:81}}
  ]
};

function text(value,max=160){return String(value??'').replace(/\s+/g,' ').trim().slice(0,max)}
function crmError(req,fr,en){return requestLanguage(req)==='en'?en:fr}
function csvCell(value){const raw=String(value??'');const s=/^(?:[\t\r\n]|\s*[=+@-])/.test(raw)?"'"+raw:raw;return /[",\n\r]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s}
function csv(rows,columns){return [columns.map(c=>csvCell(c.label)).join(','),...rows.map(row=>columns.map(c=>csvCell(typeof c.value==='function'?c.value(row):row[c.value])).join(','))].join('\r\n')}
function crmSessionEmail(req){return access.emailKey(req.session?.email)}

function crmLeadRows(db,req){
  const scope=access.forActor(db,req.session);
  return crmCore.buildLeads(db).filter(lead=>scope.owns(lead));
}

function crmCustomerRows(db,req){
  return crmCore.buildCustomerIndex(crmScopedDb(db,req));
}

function crmScopedDb(db,req){
  const actor=req.session,scope=access.forActor(db,actor);
  if(scope.all)return db;
  const assignments=access.has(actor,'customers')?access.customerAssignments(db,scope):{};
  const users=(db.users||[]).filter(user=>{
    const accountId=assignments[access.emailKey(user.email)]?.accountUserId;
    return accountId!=null&&String(accountId)===String(user.id);
  });
  const userIds=new Set(users.map(user=>String(user.id)));
  const history=access.has(actor,'crm_customer_history');
  const canReadPurchase=(item,email)=>history&&(item.userId!=null&&item.userId!==''?userIds.has(String(item.userId)):Object.hasOwn(assignments,access.emailKey(email)));
  const owned=item=>access.has(actor,'leads')&&scope.owns(item.crm||{});
  return {
    ...db,
    users:history||access.has(actor,'account_management')?users:[],
    orders:(db.orders||[]).filter(order=>canReadPurchase(order,order.customer?.email||order.guestEmail)),
    bookings:(db.bookings||[]).filter(booking=>canReadPurchase(booking,booking.email||booking.customer?.email)),
    crmCustomerAssignments:assignments,
    crmCustomers:Object.fromEntries(Object.entries(db.crmCustomers||{}).filter(([key])=>Object.hasOwn(assignments,key))),
    supportRequests:[],
    contactRequests:[],
    eventRequests:(db.eventRequests||[]).filter(owned),
    crmLeads:(db.crmLeads||[]).filter(owned),
  };
}

function crmCanEditCustomer(db,email,req){
  const scope=access.forActor(db,req.session);
  return scope.all||Object.hasOwn(access.customerAssignments(db,scope),access.emailKey(email));
}

function crmCanAccessLead(db,kind,id,req){
  const lead=crmCore.buildLeads(db).find(item=>item.kind===kind&&String(item.id)===String(id));
  return Boolean(lead&&access.forActor(db,req.session).owns(lead));
}

function crmRawLeadItem(db,kind,id){
  const collection=kind==='event'?(db.eventRequests||[]):kind==='contact'?(db.contactRequests||[]):kind==='manual'?(db.crmLeads||[]):[];
  return collection.find(item=>String(item.id)===String(id))||null;
}
function googleCalendarIntegration(db){
  return db.crmIntegrations?.googleCalendar||{};
}
function crmFailure(req,res,error){return res.status(error.status||500).json({error:requestLanguage(req)==='fr'?(error.fr||'Impossible d’enregistrer la modification'):(error.status?error.message:'Could not save the change')})}

function num(value,fallback=0,min=0,max=100000){const n=Number(value);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):fallback}
function slug(value,fallback=`product-${Date.now()}`){const cleaned=String(value||'').toLowerCase().trim().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,60);return cleaned||fallback}
function normalizeSizes(raw,basePrice){const list=Array.isArray(raw)?raw:[];const out=list.slice(0,20).map((size,index)=>({id:slug(size.id||size.labelFr||size.labelEn,`size-${index+1}`),labelFr:text(size.labelFr||size.label||`Format ${index+1}`,80),labelEn:text(size.labelEn||size.labelFr||size.label||`Size ${index+1}`,80),price:num(size.price,basePrice,0,100000)})).filter(size=>size.labelFr||size.labelEn);return out.length?out:[{id:'standard',labelFr:'Format standard',labelEn:'Standard size',price:basePrice}]}
function normalizeOptions(raw){return(Array.isArray(raw)?raw:[]).slice(0,30).map((option,index)=>({id:slug(option.id||option.labelFr||option.labelEn,`option-${index+1}`),labelFr:text(option.labelFr||option.label||`Option ${index+1}`,100),labelEn:text(option.labelEn||option.labelFr||option.label||`Option ${index+1}`,100),priceDelta:num(option.priceDelta,0,0,100000),active:option.active!==false})).filter(option=>option.labelFr||option.labelEn)}
function normalizePrintArea(raw={}){const x=num(raw.x,20,0,95),y=num(raw.y,20,0,95),w=num(raw.w,60,5,100-x),h=num(raw.h,60,5,100-y);return{x,y,w,h}}
function normalizeStudioProduct(raw={},index=0){const type=['canvas','bag','template'].includes(raw.type)?raw.type:'template',id=slug(raw.id||raw.nameFr||raw.nameEn,`product-${index+1}`),basePrice=num(raw.basePrice,type==='bag'?34.99:49.99,0,100000);return{id,type,active:raw.active!==false,nameFr:text(raw.nameFr||raw.name||id,100),nameEn:text(raw.nameEn||raw.nameFr||raw.name||id,100),descriptionFr:text(raw.descriptionFr||raw.description||'',260),descriptionEn:text(raw.descriptionEn||raw.descriptionFr||raw.description||'',260),templateImage:text(raw.templateImage||'',500),basePrice,extraImagePrice:num(raw.extraImagePrice,0,0,10000),sizes:normalizeSizes(raw.sizes,basePrice),options:normalizeOptions(raw.options),printArea:normalizePrintArea(raw.printArea)}}
function normalizeStudioConfig(raw){const source=raw&&typeof raw==='object'?raw:DEFAULT_STUDIO_CONFIG;let products=(Array.isArray(source.products)?source.products:[]).slice(0,40).map(normalizeStudioProduct);if(!products.length)products=DEFAULT_STUDIO_CONFIG.products.map(normalizeStudioProduct);const ids=new Set();products=products.map((product,index)=>{let id=product.id;if(ids.has(id))id=`${id}-${index+1}`;ids.add(id);return{...product,id}});return{version:1,products}}
function escapeHtml(value){return String(value??'').replace(/[&<>\"]/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[char]))}
function requestLanguage(req){return req.locale==='en'?'en':'fr'}

function installExtensionRoutes(app,{readDb,writeDb,adminOnly,resolveSession,hashToken,quotePayments}){
  require('./crm-sales-routes').install(app,{readDb,adminOnly,resolveSession,crmScopedDb,quotePayments});
  const getStudioConfig=()=>normalizeStudioConfig(readDb().studioConfig||DEFAULT_STUDIO_CONFIG);
  const getCommerceConfig=()=>commerceCore.normalizeCommerceConfig(readDb().commerceConfig||commerceCore.DEFAULT_COMMERCE_CONFIG);
  const getMarketingConfig=()=>marketingCore.normalizeMarketingConfig(readDb().marketingConfig||marketingCore.DEFAULT_MARKETING_CONFIG);

  function currentActor(db,req){
    return resolveSession(db,(db.sessions||[]).find(session=>session.tokenHash===req.session.tokenHash));
  }

  function syncCrmCalendar(lead,req){
    return crmCalendar.sync({
      kind:lead.kind,id:lead.id,read:readDb,write:writeDb,
      authorize(db,current){
        const actor=currentActor(db,req);
        return access.has(actor,'leads')&&access.forActor(db,actor).owns(current);
      }
    });
  }

  function currentLead(req,kind,id){
    const db=readDb(),actor=currentActor(db,req);
    if(!access.has(actor,'leads'))return null;
    const lead=crmCore.buildLeads(db).find(lead=>lead.kind===kind&&String(lead.id)===String(id));
    return lead&&access.forActor(db,actor).owns(lead)?lead:null;
  }

  function assignmentPatch(db,req,existing){
    const actor=req.session,scope=access.forActor(db,actor),requested=req.body?.owner;
    if(!scope.canAssign){
      const owner=existing?.owner||crmSessionEmail(req);
      if(requested!==undefined&&requested!==''&&access.emailKey(requested)!==access.emailKey(owner)){
        const error=new Error('You cannot reassign this lead');
        error.fr='Vous ne pouvez pas réattribuer ce prospect';error.status=403;throw error;
      }
      return {owner,ownerUserId:existing?existing.ownerUserId:String(actor.userId)};
    }
    if(requested===undefined)return existing?{}:{owner:crmSessionEmail(req),ownerUserId:String(actor.userId)};
    const person=scope.assignee(requested);
    if(person===undefined)crmWorkflow.invalid('Responsable actif invalide','Select an active owner in your team');
    return {owner:person?.email||'',ownerUserId:person?.id??null};
  }

  function setLeadVisibility(req,res,kind,hidden){
    const db=readDb(),id=String(req.params.id||''),key=kind+':'+id;
    if(!['event','manual'].includes(kind)||typeof hidden!=='boolean')return res.status(400).json({error:crmError(req,'Demande invalide','Invalid request')});
    const item=crmRawLeadItem(db,kind,id);
    if(!item)return res.status(404).json({error:crmError(req,'Prospect introuvable','Lead not found')});
    if(item.convertedEventRequestId)return res.status(409).json({error:crmError(req,'Le prospect a été converti','The lead has been converted')});
    if(!access.forActor(db,req.session).owns(item.crm||{}))return res.status(403).json({error:crmError(req,'Ce prospect ne vous est pas assigné','This lead is not assigned to you')});
    db.crmHiddenLeads=Array.isArray(db.crmHiddenLeads)?db.crmHiddenLeads:[];
    if(crmCore.hiddenCrmLeadKeys(db).has(key)!==hidden){
      db.crmHiddenLeads=db.crmHiddenLeads.filter(entry=>(typeof entry==='string'?entry:entry?.key)!==key);
      if(hidden)db.crmHiddenLeads.push({key,hiddenAt:new Date().toISOString(),hiddenBy:crmSessionEmail(req)});
      audit.record(db,req.session,hidden?'lead.archived':'lead.restored',key);
      writeDb(db);
    }
    return res.json({success:true,id,key,hidden});
  }

  marketingInsights.install(app,{adminOnly,readDb});
  app.get('/api/studio-config',(req,res)=>res.json(getStudioConfig()));
  app.get('/api/admin/studio-config',adminOnly,(req,res)=>res.json(getStudioConfig()));
  app.put('/api/admin/studio-config',adminOnly,(req,res)=>{const db=readDb(),config=normalizeStudioConfig(req.body||{});db.studioConfig=config;writeDb(db);res.json({success:true,config})});
  app.get('/api/commerce-config',(req,res)=>res.json(getCommerceConfig()));
  app.get('/api/admin/commerce-config',adminOnly,(req,res)=>res.json(getCommerceConfig()));
  app.put('/api/admin/commerce-config',adminOnly,(req,res)=>{const db=readDb(),config=commerceCore.normalizeCommerceConfig(req.body||{});db.commerceConfig=config;writeDb(db);res.json({success:true,config})});
  app.get('/api/marketing-config',(req,res)=>res.json(getMarketingConfig()));
  app.get('/api/admin/marketing-config',adminOnly,(req,res)=>res.json(getMarketingConfig()));
  app.put('/api/admin/marketing-config',adminOnly,(req,res)=>{const db=readDb(),config=marketingCore.normalizeMarketingConfig(req.body||{});db.marketingConfig=config;writeDb(db);res.json({success:true,config})});
  app.get('/api/admin/crm/google-calendar/status',adminOnly,(req,res)=>{
    if(req.session?.role!=='admin')return res.status(403).json({error:crmError(req,'Accès propriétaire requis','Owner access required')});
    res.json(googleCalendar.status(googleCalendarIntegration(readDb())));
  });
  app.post('/api/admin/crm/google-calendar/connect',adminOnly,(req,res)=>{
    if(req.session?.role!=='admin')return res.status(403).json({error:crmError(req,'Accès propriétaire requis','Owner access required')});
    if(!googleCalendar.oauthReady())return res.status(503).json({error:crmError(req,'Google Calendar OAuth doit être configuré dans Render','Google Calendar OAuth must be configured in Render')});
    const db=readDb(),rawState=crypto.randomBytes(32).toString('hex'),stateHash=hashToken(rawState),now=Date.now();
    db.googleCalendarOAuthStates=(db.googleCalendarOAuthStates||[]).filter(item=>Number(item.expiresAt||0)>now);
    db.googleCalendarOAuthStates.push({stateHash,sessionHash:req.session.tokenHash,connectionVersion:db.crmCalendarConnectionVersion||'',createdAt:now,expiresAt:now+10*60*1000});
    writeDb(db);
    res.json({url:googleCalendar.authorizationUrl(rawState)});
  });
  app.post('/api/admin/crm/google-calendar/disconnect',adminOnly,(req,res)=>{
    if(req.session?.role!=='admin')return res.status(403).json({error:crmError(req,'Accès propriétaire requis','Owner access required')});
    const db=readDb();
    db.crmIntegrations=db.crmIntegrations||{};
    delete db.crmIntegrations.googleCalendar;
    db.googleCalendarOAuthStates=[];
    db.crmCalendarConnectionVersion=crypto.randomUUID();
    writeDb(db);res.json({success:true});
  });
  app.get('/api/google-calendar/oauth/callback',async(req,res)=>{
    try{
      const state=String(req.query?.state||''),code=String(req.query?.code||''),db=readDb(),now=Date.now(),stateHash=hashToken(state);
      const found=(db.googleCalendarOAuthStates||[]).find(item=>item.stateHash===stateHash&&Number(item.expiresAt||0)>now);
      const activeOwner=current=>found?.sessionHash&&resolveSession(current,(current.sessions||[]).find(item=>item.tokenHash===found.sessionHash));
      if(!code||activeOwner(db)?.role!=='admin')throw new Error('Invalid Google Calendar authorization');
      db.googleCalendarOAuthStates=db.googleCalendarOAuthStates.filter(item=>item.stateHash!==stateHash&&Number(item.expiresAt||0)>now);
      writeDb(db);
      const integration=await googleCalendar.exchangeCode(code);
      const latest=readDb(),actor=activeOwner(latest);
      if(actor?.role!=='admin'||(latest.crmCalendarConnectionVersion||'')!==found.connectionVersion)throw new Error('Connection changed');
      latest.crmIntegrations=latest.crmIntegrations||{};
      latest.crmIntegrations.googleCalendar={...integration,connectedBy:actor.email,updatedAt:new Date().toISOString()};
      latest.crmCalendarConnectionVersion=crypto.randomUUID();
      writeDb(latest);
      res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><title>ARTY Google Calendar</title></head><body style="font-family:Arial,sans-serif;padding:40px;text-align:center"><h2>Google Calendar connected</h2><p>You can close this window and return to ARTY.</p><script>try{window.opener&&window.opener.postMessage({type:'ARTY_GOOGLE_CALENDAR_CONNECTED'},location.origin);setTimeout(()=>window.close(),1200)}catch(e){}</script></body></html>`);
    }catch(error){
      res.status(400).type('html').send(`<!doctype html><html><head><meta charset="utf-8"><title>ARTY Google Calendar</title></head><body style="font-family:Arial,sans-serif;padding:40px;text-align:center"><h2>Google Calendar connection failed</h2><p>${escapeHtml(error.message||'Unknown error')}</p></body></html>`);
    }
  });
  app.post('/api/admin/crm/quote-preview',adminOnly,(req,res)=>{
    const db=readDb(),body=req.body||{},subtotal=Math.max(0,Number(body.subtotal)||0),shipping=Math.max(0,Number(body.shipping)||0);
    const address=body.address&&typeof body.address==='object'?body.address:{};
    if(subtotal<0.5)return res.status(400).json({error:crmError(req,'Entrez un montant valide','Enter a valid amount')});
    if(commerceCore.isCanada(address.country||'Canada')&&!commerceCore.normalizeProvince(address.province))return res.status(400).json({error:crmError(req,'Province canadienne valide requise','A valid Canadian province is required')});
    const taxes=commerceCore.calculateTaxes(db.commerceConfig,subtotal+shipping,address);
    res.json({subtotal:commerceCore.money(subtotal),shipping:commerceCore.money(shipping),taxTotal:commerceCore.money(taxes.taxTotal||0),taxLines:taxes.taxLines||[],taxProvince:taxes.taxProvince||'',total:commerceCore.money(subtotal+shipping+Number(taxes.taxTotal||0))});
  });
  app.get('/api/admin/crm/summary',adminOnly,(req,res)=>res.json(crmCore.crmSummary(crmScopedDb(readDb(),req))));
  app.get('/api/admin/crm/action-center',adminOnly,(req,res)=>{
    const db=readDb(),data=crmCore.crmActionCenter(crmScopedDb(db,req)),permissions=new Set(req.session?.permissions||[]);
    if(req.session?.role!=='admin'&&!permissions.has('orders')){data.recentOrders=[];data.paymentPending=data.eventPaymentsPending;data.orderPaymentsPending=0}
    if(req.session?.role!=='admin'&&!permissions.has('inventory'))data.lowInventory=[];
    res.json(data);
  });
  app.get('/api/admin/crm/reporting',adminOnly,(req,res)=>res.json(crmCore.crmReporting(crmScopedDb(readDb(),req))));
  app.get('/api/admin/crm/team',adminOnly,(req,res)=>{
    const scope=access.forActor(readDb(),req.session),email=crmSessionEmail(req);
    const team=scope.canAssign?scope.people:[{email,name:email,role:'staff'}];
    res.json(team.map(({email,name,role})=>({email,name,role})).sort((a,b)=>a.name.localeCompare(b.name)));
  });
  app.get('/api/admin/crm/customers',adminOnly,(req,res)=>res.json(crmCustomerRows(readDb(),req)));
  app.get('/api/admin/crm/customers/:email',adminOnly,(req,res)=>{
    const db=readDb(),email=access.emailKey(req.params.email),scope=access.forActor(db,req.session);
    const detail=crmCore.customerDetail(crmScopedDb(db,req),email);
    if(!detail)return res.status(scope.all?404:403).json({error:crmError(req,'Dossier client inaccessible','Customer profile unavailable')});
    detail.canEdit=crmCanEditCustomer(db,email,req);
    detail.canManageAccount=access.canManageCustomerAccount(db,req.session,email);
    detail.assignedOwner=detail.canEdit?db.crmCustomerAssignments[email]?.owner||'':'';
    detail.canAssign=scope.canAssign&&detail.canEdit;
    if(!scope.all){
      if(detail.account){
        const {id,name,email,phone,createdAt,lastLoginAt,accountDisabledAt}=detail.account;
        detail.account={id,name,email,phone,createdAt,lastLoginAt,accountDisabledAt};
      }
      detail.orders=detail.orders.map(({id,status,total,paymentStatus,createdAt})=>({id,status,total,paymentStatus,createdAt}));
      detail.bookings=detail.bookings.map(({id,eventId,status,bookedAt})=>({id,eventId,status,bookedAt}));
      detail.eventRequests=detail.eventRequests.map(({id,reference,status,quoteAmount})=>({id,reference,status,quoteAmount}));
    }
    res.json(detail);
  });
  app.put('/api/admin/crm/customers/:email/assignment',adminOnly,(req,res)=>{
    const db=readDb(),email=access.emailKey(req.params.email),scope=access.forActor(db,req.session);
    if(!scope.canAssign||!crmCanEditCustomer(db,email,req))return res.status(403).json({error:crmError(req,'Attribution non autorisée','Assignment is not authorized')});
    const account=db.users.find(user=>access.emailKey(user.email)===email);
    if(!account&&!crmCore.buildCustomerIndex(db).some(row=>row.email===email))return res.status(404).json({error:crmError(req,'Client introuvable','Customer not found')});
    const person=scope.assignee(req.body?.owner);
    if(person===undefined)return res.status(400).json({error:crmError(req,'Responsable actif invalide','Select an active owner in your team')});
    const previous=db.crmCustomerAssignments[email];
    const next=person?{owner:person.email,ownerUserId:person.id,accountUserId:account?String(account.id):null}:null;
    if(next)db.crmCustomerAssignments[email]=next;
    else delete db.crmCustomerAssignments[email];
    audit.assignmentChange(db,req.session,'customer:'+email,previous,next);
    writeDb(db);
    res.json({success:true,owner:next?.owner||''});
  });
  app.put('/api/admin/crm/customers/:email/tags',adminOnly,(req,res)=>{
    const db=readDb();if(!crmCanEditCustomer(db,req.params.email,req))return res.status(403).json({error:crmError(req,'Ce client ne vous est pas assigné','This customer is not assigned to you')});
    const meta=crmCore.updateCustomerTags(db,req.params.email,req.body?.tags);if(!meta)return res.status(400).json({error:crmError(req,'Client invalide','Invalid customer')});writeDb(db);res.json({success:true,tags:meta.tags||[]});
  });
  app.post('/api/admin/crm/customers/:email/notes',adminOnly,(req,res)=>{
    const db=readDb();if(!crmCanEditCustomer(db,req.params.email,req))return res.status(403).json({error:crmError(req,'Ce client ne vous est pas assigné','This customer is not assigned to you')});
    const note=crmCore.addCustomerNote(db,req.params.email,req.body?.note,crmSessionEmail(req)||'admin');if(!note)return res.status(400).json({error:crmError(req,'Une note est requise','A note is required')});writeDb(db);res.json({success:true,note});
  });
  app.put('/api/admin/crm/customers/:email/preferences',adminOnly,(req,res)=>{
    const db=readDb();if(!crmCanEditCustomer(db,req.params.email,req))return res.status(403).json({error:crmError(req,'Ce client ne vous est pas assigné','This customer is not assigned to you')});
    if(req.body?.marketingConsent!==undefined)return res.status(400).json({error:crmError(req,'Le consentement marketing est modifié par le client depuis son compte','Marketing consent is changed by the customer from their account')});
    const preferences=crmCore.updateCustomerPreferences(db,req.params.email,req.body||{},crmSessionEmail(req)||'admin');if(!preferences)return res.status(400).json({error:crmError(req,'Client invalide','Invalid customer')});writeDb(db);res.json({success:true,preferences});
  });
  app.get('/api/admin/crm/leads',adminOnly,(req,res)=>res.json(crmLeadRows(readDb(),req)));
  app.get('/api/admin/crm/hidden-leads',adminOnly,(req,res)=>{
    const db=readDb(),hidden=(db.crmHiddenLeads||[]),rows=[],scope=access.forActor(db,req.session);
    for(const item of hidden){
      const key=typeof item==='string'?item:String(item?.key||''),match=/^(event|manual):(.+)$/.exec(key);if(!match)continue;
      const [kind,id]=match.slice(1),raw=crmRawLeadItem(db,kind,id);
      if(!raw)continue;
      if(!scope.owns(raw.crm||{}))continue;
      rows.push({kind,id,key,name:raw.name||'',title:raw.eventType||raw.title||'',email:raw.email||'',hiddenAt:item.hiddenAt||'',hiddenBy:item.hiddenBy||''});
    }
    res.json(rows.sort((a,b)=>String(b.hiddenAt).localeCompare(String(a.hiddenAt))));
  });
  app.patch('/api/admin/crm/leads/:kind/:id/visibility',adminOnly,(req,res)=>setLeadVisibility(req,res,req.params.kind,req.body?.hidden));
  app.post('/api/admin/crm/leads',adminOnly,async(req,res)=>{
    try{
    const db=readDb(),body={...(req.body||{}),...assignmentPatch(db,req)};
    const lead=crmCore.createManualLead(db,body,crmSessionEmail(req)||'admin');if(!lead)return res.status(400).json({error:crmError(req,'Nom et courriel requis','Name and email are required')});
    audit.record(db,req.session,'lead.created',lead.key);
    audit.assignmentChange(db,req.session,lead.key,null,lead);
    writeDb(db);
    const calendarSync=await syncCrmCalendar(lead,req),latest=currentLead(req,lead.kind,lead.id);
    if(!latest)return res.status(403).json({error:crmError(req,'Prospect inaccessible','Lead unavailable')});
    res.json({success:true,lead:latest,calendarSync});
    }catch(error){crmFailure(req,res,error)}
  });
  app.post('/api/admin/crm/leads/:kind/:id/convert-event',adminOnly,(req,res)=>{
    const db=readDb(),kind=String(req.params.kind||''),id=String(req.params.id||'');
    if(!['manual','event'].includes(kind))return res.status(400).json({error:crmError(req,'Type de prospect invalide','Invalid lead type')});
    const source=crmRawLeadItem(db,kind,id),scope=access.forActor(db,req.session);
    if(!source||!scope.owns(source.crm||{})||crmCore.hiddenCrmLeadKeys(db).has(kind+':'+id))return res.status(403).json({error:crmError(req,'Ce prospect ne vous est pas assigné','This lead is not assigned to you')});
    if(source.convertedEventRequestId){
      const existing=crmCore.buildLeads(db).find(lead=>lead.kind==='event'&&String(lead.id)===String(source.convertedEventRequestId));
      if(!existing||!scope.owns(existing))return res.status(403).json({error:crmError(req,'Événement inaccessible','Event unavailable')});
      return res.json({success:true,lead:existing,converted:false});
    }
    const currentLead=crmCore.buildLeads(db).find(lead=>lead.kind===kind&&String(lead.id)===id);
    if(!currentLead)return res.status(404).json({error:crmError(req,'Prospect introuvable','Lead not found')});
    if(kind==='event')return res.json({success:true,lead:currentLead,converted:false});
    if(crmCalendar.isSyncing(kind,id))return res.status(409).json({error:crmError(req,'La synchronisation est en cours. Réessayez dans un instant.','Calendar sync is in progress. Try again in a moment.')});
    let eventId=Date.now();while((db.eventRequests||[]).some(item=>String(item.id)===String(eventId)))eventId++;
    const body=req.body||{},now=new Date().toISOString(),rawAddress=body.address&&typeof body.address==='object'?body.address:{},location=text(rawAddress.line1||body.location||'',240),crm=crmCore.crmMeta(source.crm||{});
    const eventType=text(body.eventType||currentLead.eventType||currentLead.title||'ARTY event',180)||'ARTY event';
    const address={line1:location,city:text(rawAddress.city||'',120),province:text(rawAddress.province||'',80),postal:text(rawAddress.postal||'',30),country:text(rawAddress.country||'Canada',80)||'Canada'};
    const request={
      id:eventId,reference:`EVT-${eventId.toString(36).toUpperCase()}`,locale:source.locale||requestLanguage(req),
      name:currentLead.name||source.name||'',email:currentLead.email||source.email||'',phone:currentLead.phone||source.phone||'',
      eventType,preferredDate:text(body.preferredDate||currentLead.preferredDate||'',20),eventTime:'',
      guests:Math.max(1,Math.min(1000,parseInt(body.guests)||1)),
      address,location:[address.line1,address.city,address.province,address.postal].filter(Boolean).join(', '),
      servicePath:'expert',inventoryItems:[],customKit:null,
      expertBrief:text(body.brief||currentLead.message||source.message||currentLead.title||'',3000),
      message:text(source.message||currentLead.message||'',3000),contactPreference:'email',
      marketingAttribution:source.marketingAttribution||{},
      status:'contactée',adminNote:crm.adminNote||'',quoteAmount:0,quoteDescription:'',quotePaymentStatus:'not_created',
      createdAt:source.createdAt||now,updatedAt:now,
      convertedFromLead:{kind,id},
      crm:{...crm,status:crm.status==='new'?'contacted':crm.status,updatedBy:crmSessionEmail(req)||'admin',updatedAt:now}
    };
    db.eventRequests=Array.isArray(db.eventRequests)?db.eventRequests:[];
    db.eventRequests.push(request);
    source.convertedEventRequestId=eventId;source.convertedAt=now;source.updatedAt=now;
    audit.record(db,req.session,'lead.converted',kind+':'+id,{eventId:String(eventId)});
    writeDb(db);
    const lead=crmCore.buildLeads(db).find(item=>item.kind==='event'&&String(item.id)===String(eventId));
    res.json({success:true,lead,converted:true});
  });
  app.patch('/api/admin/crm/leads/:kind/:id',adminOnly,async(req,res)=>{
    try{
      const db=readDb(),{kind,id}=req.params,item=crmRawLeadItem(db,kind,id);
      if(!item||!crmCanAccessLead(db,kind,id,req))return res.status(403).json({error:crmError(req,'Ce prospect ne vous est pas assigné','This lead is not assigned to you')});
      const before=crmCore.crmMeta(item.crm||{}),body={...(req.body||{})};
      delete body.ownerUserId;
      Object.assign(body,assignmentPatch(db,req,before));
      const lead=crmCore.updateLead(db,kind,id,body,crmSessionEmail(req)||'admin');
      if(!lead)return res.status(404).json({error:crmError(req,'Prospect introuvable','Lead not found')});
      audit.assignmentChange(db,req.session,lead.key,before,lead);
      if(before.status!==lead.status)audit.record(db,req.session,'lead.stageChanged',lead.key,{from:before.status,to:lead.status});
      writeDb(db);
      const calendarSync=await syncCrmCalendar(lead,req),latest=currentLead(req,kind,id);
      if(!latest)return res.status(403).json({error:crmError(req,'Prospect inaccessible','Lead unavailable')});
      res.json({success:true,lead:latest,calendarSync});
    }catch(error){crmFailure(req,res,error)}
  });
  for(const [method,path,operation] of [
    ['post','/api/admin/crm/leads/:kind/:id/tasks','create'],
    ['patch','/api/admin/crm/leads/:kind/:id/tasks/:taskId','update'],
    ['post','/api/admin/crm/leads/:kind/:id/activities','activity']
  ])app[method](path,adminOnly,async(req,res)=>{
    try{
      const db=readDb(),{kind,id}=req.params,actor=crmSessionEmail(req);
      if(!crmCanAccessLead(db,kind,id,req))return res.status(403).json({error:crmError(req,'Ce prospect ne vous est pas assigné','This lead is not assigned to you')});
      const item=crmRawLeadItem(db,kind,id);if(!item||item.convertedEventRequestId)return res.status(404).json({error:crmError(req,'Prospect introuvable','Lead not found')});
      const meta=crmCore.crmMeta(item.crm),body=req.body||{};
      if(body.expectedRevision!==undefined&&Number(body.expectedRevision)!==meta.revision)return res.status(409).json({error:crmError(req,'Ce prospect a changé. Actualisez-le avant de sauvegarder.','This lead changed. Refresh it before saving.')});
      if(body.nextTask)crmWorkflow.due(body.nextTask.dueAt);
      let result;
      if(operation==='create')result=crmWorkflow.createTask(meta,body,actor);
      else if(operation==='update')result=crmWorkflow.updateTask(meta,req.params.taskId,body,actor);
      else result=crmWorkflow.logActivity(meta,body,actor);
      if(!result)return res.status(404).json({error:crmError(req,'Suivi introuvable','Task not found')});
      if(body.nextTask)crmWorkflow.createTask(meta,{...body.nextTask,requestKey:'next:'+result.id},actor);
      meta.updatedAt=new Date().toISOString();meta.updatedBy=actor;meta.revision++;item.crm=meta;item.updatedAt=meta.updatedAt;
      audit.record(db,req.session,operation==='activity'?'activity.logged':operation==='create'?'task.created':'task.updated',kind+':'+id,{recordId:result.id});
      writeDb(db);
      const calendarSync=operation==='activity'&&!body.nextTask?{action:'none'}:await syncCrmCalendar({kind,id},req);
      const lead=currentLead(req,kind,id);
      if(!lead)return res.status(403).json({error:crmError(req,'Prospect inaccessible','Lead unavailable')});
      res.json({success:true,result,calendarSync,lead});
    }catch(error){crmFailure(req,res,error)}
  });
  app.post('/api/admin/crm/leads/:kind/:id/calendar-sync',adminOnly,async(req,res)=>{
    try{if(!crmCanAccessLead(readDb(),req.params.kind,req.params.id,req))return res.status(403).json({error:crmError(req,'Ce prospect ne vous est pas assigné','This lead is not assigned to you')});
       const calendarSync=await syncCrmCalendar(req.params,req);
       if(!currentLead(req,req.params.kind,req.params.id))return res.status(403).json({error:crmError(req,'Prospect inaccessible','Lead unavailable')});
       res.json({success:true,calendarSync});
    }catch(error){crmFailure(req,res,error)}
  });
  app.delete('/api/admin/crm/leads/:kind/:id',adminOnly,(req,res)=>setLeadVisibility(req,res,req.params.kind,true));
  app.delete('/api/admin/crm/leads/manual/:id/purge',adminOnly,(req,res)=>{
    if(req.session.role!=='admin')return res.status(403).json({error:crmError(req,'Accès propriétaire requis','Owner access required')});
    const retention=process.env.ARTY_CRM_PURGE_MIN_AGE_DAYS;
    if(!/^\d{1,5}$/.test(retention||''))return res.status(409).json({error:crmError(req,'La purge exige une politique de conservation','Purge requires a retention policy')});
    const id=String(req.params.id),db=readDb(),key='manual:'+id;
    const reason=typeof req.body?.reason==='string'?text(req.body.reason,160):'';
    if(!reason)return res.status(400).json({error:crmError(req,'Motif requis','A reason is required')});
    const lead=crmRawLeadItem(db,'manual',id);
    if(!lead)return res.status(404).json({error:crmError(req,'Prospect introuvable','Lead not found')});
    const archive=(db.crmHiddenLeads||[]).find(entry=>entry?.key===key);
    const archivedAt=Date.parse(archive?.hiddenAt);
    const linked=lead.convertedEventRequestId||db.eventRequests.some(item=>item.convertedFromLead?.kind==='manual'&&String(item.convertedFromLead.id)===id);
    if(!(archivedAt<=Date.now()-Number(retention)*86400000)||linked||crmCalendar.isSyncing('manual',id)||crmWorkflow.tasks(lead.crm).some(task=>task.status==='open'||task.calendar?.eventId)){
      return res.status(409).json({error:crmError(req,'Ce prospect ne peut pas être purgé','This lead is ineligible for purge')});
    }
    db.crmLeads=db.crmLeads.filter(item=>String(item.id)!==id);
    db.crmHiddenLeads=db.crmHiddenLeads.filter(entry=>(typeof entry==='string'?entry:entry?.key)!==key);
    audit.record(db,req.session,'lead.purged',key,{reason});writeDb(db);
    return res.json({success:true,id});
  });
  app.get('/api/admin/crm/export/customers.csv',adminOnly,(req,res)=>{
    if(!access.has(req.session,'crm_export'))return res.status(403).json({error:crmError(req,'Exportation non autorisée','Export is not authorized')});
    const db=readDb(),rows=crmCustomerRows(db,req),body=csv(rows,[
      {label:'Name',value:'name'},{label:'Email',value:'email'},{label:'Phone',value:'phone'},{label:'Account',value:r=>r.hasAccount?'yes':'no'},
      {label:'Disabled',value:r=>r.disabled?'yes':'no'},{label:'Orders',value:'orderCount'},{label:'Paid orders',value:'paidOrderCount'},
      {label:'Lifetime spend',value:'lifetimeSpend'},{label:'Events',value:'eventRequestCount'},{label:'Last activity',value:'lastActivity'},
      {label:'Tags',value:r=>(r.tags||[]).join('|')},{label:'Preferred language',value:'preferredLanguage'},{label:'Marketing consent',value:r=>r.marketingConsent?'yes':'no'}
    ]);
    audit.record(db,req.session,'export.customers','crm',{rows:rows.length});writeDb(db);
    res.set('Cache-Control','private, no-store').set('Content-Type','text/csv; charset=utf-8').set('Content-Disposition','attachment; filename="arty-customers.csv"').send('\uFEFF'+body);
  });
  app.get('/api/admin/crm/export/leads.csv',adminOnly,(req,res)=>{
    if(!access.has(req.session,'crm_export'))return res.status(403).json({error:crmError(req,'Exportation non autorisée','Export is not authorized')});
    const db=readDb(),rows=crmLeadRows(db,req),body=csv(rows,[
      {label:'Reference',value:'reference'},{label:'Name',value:'name'},{label:'Email',value:'email'},{label:'Phone',value:'phone'},
      {label:'Title',value:'title'},{label:'Status',value:'status'},{label:'Owner',value:'owner'},{label:'Expected value',value:'expectedValue'},
      {label:'Final value',value:'finalValue'},{label:'Source',value:'source'},{label:'Campaign',value:'campaign'},{label:'Next follow-up',value:'nextFollowUp'},
      {label:'Lost reason',value:'lostReason'},{label:'Created',value:'createdAt'},{label:'Won at',value:'wonAt'},{label:'Tags',value:r=>(r.tags||[]).join('|')}
    ]);
    audit.record(db,req.session,'export.leads','crm',{rows:rows.length});writeDb(db);
    res.set('Cache-Control','private, no-store').set('Content-Type','text/csv; charset=utf-8').set('Content-Disposition','attachment; filename="arty-leads.csv"').send('\uFEFF'+body);
  });
  app.get('/api/admin/crm/export/backup.json',adminOnly,(req,res)=>{
    if(req.session?.role!=='admin')return res.status(403).json({error:crmError(req,'Accès propriétaire requis','Owner access required')});
    const db=readDb();
    const leads=crmCore.buildLeads(db).map(({paymentLinkUrl,...lead})=>lead);
    const eventRequests=db.eventRequests.map(({paymentTokenHash,paymentLinkUrl,...request})=>request);
    const backup={version:3,exportedAt:new Date().toISOString(),customers:crmCore.buildCustomerIndex(db),leads,crmCustomers:db.crmCustomers||{},crmLeads:db.crmLeads||[],eventRequests,contactRequests:db.contactRequests||[]};
    audit.record(db,req.session,'export.crmSnapshot','crm',{leads:leads.length,eventRequests:eventRequests.length});writeDb(db);
    res.set('Cache-Control','private, no-store').set('Content-Type','application/json; charset=utf-8').set('Content-Disposition','attachment; filename="arty-crm-backup.json"').send(JSON.stringify(backup,null,2));
  });
}

module.exports = { installExtensionRoutes };
