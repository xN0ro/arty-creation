'use strict';

const path = require('node:path');
const express = require('express');
const access = require('./crm-access');
const crm = require('./crm-core');
const workflow = require('./crm-workflow');
const audit = require('./crm-audit');
const { ownsMailbox } = require('./account-ownership');
const projects=require('./crm-projects');
const requests=require('./crm-request-board');
const departmentMail=require('./crm-department-mail');
const commerce=require('./crm-commerce-operations');

const cookie = 'arty_crm_session';
const directory = path.join(__dirname, 'crm-ui');
const sales = /^\/api\/admin\/crm\/sales(?:\/|$)/i;
const eventQuote = /^\/api\/admin\/event-requests\/[^/]+\/(?:quote-preview|payment-link|resend-quote)$/i;
const cookieRoute = /^\/api\/crm(?:\/|$)/i;
const webOperations = {
  PATCH: [/^\/api\/admin\/support-requests\/[^/]+$/i, /^\/api\/admin\/event-requests\/\d+$/i],
  PUT: [/^\/api\/admin\/orders\/[^/]+\/status$/i],
  POST: [/^\/api\/admin\/support-requests\/[^/]+\/(?:note|reply)$/i, /^\/api\/admin\/event-requests\/\d+\/agreement-confirmation$/i,
    /^\/api\/admin\/orders\/[^/]+\/(?:contact|refund)$/i, /^\/api\/admin\/event-requests\/\d+\/refund$/i],
};

function settings(req) {
  if (process.env.ARTY_CRM_ENABLED !== '1') return null;
  const host = req.get('host');
  const configured = process.env.ARTY_CRM_ORIGIN;
  try {
    const origin = new URL(configured || `http://${host}`);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
    if (origin.host.toLowerCase() !== host?.toLowerCase() || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) return null;
    if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && loopback && process.env.NODE_ENV !== 'production')) return null;
    if (!configured && !loopback) return null;
    return { origin: origin.origin, secure: origin.protocol === 'https:', dedicated: !loopback };
  } catch { return null; }
}

function legacyOperations(req){return process.env.ARTY_WEBSITE_ADMIN_LEGACY_OPERATIONS==='1'||!settings(req);}
function sameOrigin(req, config) {
  return req.get('origin') === config.origin;
}

function sessionToken(req) {
  const config = settings(req);
  if (!config || ![cookieRoute, sales, eventQuote, ...(webOperations[req.method] || [])].some(pattern => pattern.test(req.path))) return '';
  if (!['GET', 'HEAD'].includes(req.method) && !sameOrigin(req, config)) return '';
  return new RegExp(`(?:^|;\\s*)${cookie}=([a-f0-9]{64})(?:;|$)`).exec(req.get('cookie') || '')?.[1] || '';
}

function staffMember(actor) {
  return actor?.role === 'admin' || actor?.role === 'staff';
}

function eventAccess(db, actor, row) {
  return access.has(actor, 'events') || (access.has(actor, 'leads') && access.forActor(db, actor).owns(row.crm || {}));
}

function customerDb(db, actor, key, scope) {
  const assignment = (db.crmCustomerAssignments || {})[key];
  const user = (db.users || []).find(item => access.emailKey(item.email) === key);
  if (!scope.all && (!assignment || !scope.owns(assignment))) return null;
  const history = scope.all || access.has(actor, 'crm_purchase_history');
  const linked = scope.all || Boolean(user && String(assignment?.accountUserId) === String(user.id));
  const ownsEmail = item => access.emailKey(item.email) === key;
  return {
    users: linked && user ? [user] : [],
    crmCustomers: { [key]: db.crmCustomers?.[key] },
    crmCustomerAssignments: assignment ? { [key]: assignment } : {},
    crmLeads: (db.crmLeads || []).filter(item => ownsEmail(item) && scope.owns(item.crm || {})),
    eventRequests: (db.eventRequests || []).filter(item => ownsEmail(item) && eventAccess(db, actor, item)),
    orders: history && linked ? (db.orders || []).filter(item => (user && String(item.userId) === String(user.id)) ||
      access.emailKey(item.customer?.email || item.guestEmail) === key) : [],
    bookings: history && linked ? (db.bookings || []).filter(item => access.emailKey(item.email || item.customer?.email) === key) : [],
  };
}

function overview(db, actor, scope) {
  const today = workflow.clock().slice(0, 10);
  const leads = access.has(actor, 'leads') ? crm.buildLeads(db).filter(row => scope.owns(row)) : [];
  const tasks = leads.flatMap(row => (row.tasks || []).filter(task => task.status === 'open' && task.dueAt)
    .map(task => ({ id: row.id, kind: row.kind, name: row.name || row.title, date: task.dueAt, title: task.note || task.type })));
  const events = (db.eventRequests || []).filter(row => !row.crmProspectOnly && eventAccess(db, actor, row)).map(row => ({
    id: row.id, kind: 'event', name: row.name, title: row.eventType, date: row.preferredDate,
    status: row.status, quoteStatus: row.quoteStage || '', reference: row.reference,
  }));
  return {
    date:today,
    today: tasks.filter(row => row.date.slice(0, 10) === today),
    overdue: tasks.filter(row => row.date.slice(0, 10) < today),
    upcoming: tasks.filter(row => row.date.slice(0, 10) > today).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 30),
    leads: leads.filter(row => row.status === 'new').slice(0, 12).map(row => ({
      id: row.id, kind: row.kind, title: row.title, name: row.name, date: row.createdAt,
    })),
    events: events.filter(row => row.date && row.date >= today).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 12),
    quotes: events.filter(row => ['sent', 'viewed', 'accepted', 'payment_pending', 'modification_requested'].includes(row.quoteStatus)).slice(0, 12),
  };
}

function install(app, { readDb, writeDb, getSession, issue, hash, passwordLogin, publicUrl, supportMessages }) {
  function shell(req, res, next) {
    if (!settings(req)) return next();
    const phone=require('./crm-twilio').config();
    const voice=phone?.mode==='twilio'&&phone.voice;
    res.set({
      'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'"+
        (voice?"; connect-src 'self' wss://voice-js.roaming.twilio.com https://eventgw.twilio.com https://eventgw.us1.twilio.com https://sdk.twilio.com; media-src 'self' https://sdk.twilio.com blob:":''),
      ...(voice&&{'Permissions-Policy':'camera=(), microphone=(self), geolocation=()'}),
    }).sendFile(path.join(directory, 'index.html'));
  }
  // The storefront owns '/'. CRM must never replace the public homepage,
  // even when both applications share the exact same configured HTTPS host.
  app.get('/crm', shell);
  const assets = express.static(directory, { index: false, redirect: false });
  app.use('/crm-assets', (req, res, next) => settings(req) && req.path !== '/index.html' ? assets(req, res, next) : res.sendStatus(404));

  function context(req, res, next) {
    const config = settings(req);
    if (!config) return res.sendStatus(404);
    res.set('Cache-Control', 'private, no-store');
    if (!['GET', 'HEAD'].includes(req.method) && !sameOrigin(req, config)) return res.sendStatus(403);
    req.crmConfig = config;
    return next();
  }
  function member(req, res, next) {
    const actor = getSession(req);
    if (!actor || actor.audience !== 'crm') return res.sendStatus(401);
    if (!staffMember(actor)) return res.sendStatus(403);
    req.crmActor = actor;
    return next();
  }
  const publicActor = actor => ({ name: actor.name, email: actor.email, role: actor.role, permissions: actor.permissions });
  const cookieOptions = config => ({ httpOnly: true, secure: config.secure, sameSite: 'strict', path: '/api' });

  app.get('/api/crm/voice-sdk',context,member,(req,res)=>{
    const phone=require('./crm-twilio').config();
    if(!access.has(req.crmActor,'leads')||phone?.mode!=='twilio'||!phone.voice)return res.sendStatus(404);
    return res.type('application/javascript').sendFile(path.resolve(__dirname,'node_modules','@twilio','voice-sdk','dist','twilio.min.js'));
  });

  app.get('/api/crm/config', context, (req, res) => {
    const fallback = req.crmConfig.dedicated ? 'https://creationarty.com' : req.crmConfig.origin;
    let website = new URL(fallback);
    try {
      const configured = new URL(publicUrl());
      if (['https:', 'http:'].includes(configured.protocol) && !configured.username && !configured.password) website = configured;
    } catch { /* Use the local storefront or Arty's public site when a URL is unconfigured. */ }
    if (website.origin === req.crmConfig.origin) website.pathname = '/';
    website.search = '';
    website.hash = '';
    const websiteUrl=website.href;
    website.hash = '/forgot-password';
    const passwordRecoveryUrl = website.href;
    website.searchParams.set('staff', 'access');
    website.hash = '/admin';
    return res.json({ websiteUrl, passwordRecoveryUrl, staffAdminUrl:website.href });
  });

  // Exchange a current website staff session for a separate, short-lived CRM
  // cookie. The original token is never exposed in a URL or in the response.
  app.post('/api/crm/admin-entry', (req,res,next)=>{
    if(process.env.ARTY_CRM_ENABLED!=='1')return res.status(404).json({code:'CRM_DISABLED'});
    return next();
  }, context, (req,res) => {
    const actor=getSession(req);
    if(!actor||actor.audience==='crm')return res.sendStatus(401);
    if(!staffMember(actor)||!['crm_dashboard','leads','customers','orders','events',...departmentMail.permissions].some(permission=>access.has(actor,permission)))return res.sendStatus(403);
    const db=readDb();
    const parent=(db.sessions||[]).find(row=>row.tokenHash===actor.tokenHash&&row.audience!=='crm'&&String(row.userId)===String(actor.userId));
    const user=(db.users||[]).find(row=>String(row.id)===String(actor.userId));
    if(!parent||!user||user.accountDisabledAt)return res.sendStatus(401);
    // Rotate the CRM cookie and any previous child of this website session.
    const previous=sessionToken(req);
    db.sessions=db.sessions.filter(row=>row.audience!=='crm'||
      (row.parentSessionHash!==parent.tokenHash&&(!previous||row.tokenHash!==hash(previous))));
    const token=issue(db,user,'crm'),child=db.sessions.find(row=>row.tokenHash===hash(token));
    child.parentSessionHash=parent.tokenHash;
    if(parent.expiresAt&&Date.parse(parent.expiresAt)<Date.parse(child.expiresAt))child.expiresAt=parent.expiresAt;
    writeDb(db);
    return res.cookie(cookie,token,{...cookieOptions(req.crmConfig),maxAge:Math.max(0,Math.min(8*60*60*1000,Date.parse(child.expiresAt)-Date.now()))}).json({path:'/crm'});
  });

  app.post('/api/crm/login', context, async (req, res, next) => {
    try {
      const credentials = await passwordLogin(req.body);
      if (!credentials) return res.sendStatus(401);
      const { db, user, actor } = credentials;
      if (user.accountDisabledAt || !staffMember(actor)) return res.sendStatus(403);
      const previous = sessionToken(req);
      if (previous) db.sessions = db.sessions.filter(row => row.tokenHash !== hash(previous));
      const token = issue(db, user, 'crm');
      writeDb(db);
      return res.cookie(cookie, token, { ...cookieOptions(req.crmConfig), maxAge: 8 * 60 * 60 * 1000 }).json(publicActor(actor));
    } catch (error) { return next(error); }
  });
  app.get('/api/crm/session', context, member, (req, res) => res.json(publicActor(req.crmActor)));
  app.post('/api/crm/logout', context, (req, res) => {
    const token = sessionToken(req);
    if (token) {
      const db = readDb();
      const digest = hash(token);
      db.sessions = db.sessions.filter(row => row.audience !== 'crm' || row.tokenHash !== digest);
      writeDb(db);
    }
    res.clearCookie(cookie, cookieOptions(req.crmConfig)).sendStatus(204);
  });

  app.get('/api/crm/support/assignees',context,member,(req,res)=>{
    const actor=req.crmActor,department=String(req.query.department||'');
    if(actor.role!=='admin')return res.sendStatus(403);
    if(!departmentMail.departments.includes(department))return res.sendStatus(400);
    return res.json(departmentMail.assignees(readDb(),department));
  });
  app.get('/api/crm/email-routing',context,member,(req,res)=>{
    if(req.crmActor.role!=='admin')return res.sendStatus(403);
    const state=readDb().crmDepartmentInbox||{};
    res.json({...departmentMail.settings(),lastSyncAt:state.lastSyncAt||'',syncAttention:state.lastError==='attention'});
  });
  // Read canonical operational records without exposing Stripe references or ticket codes.
  for(const [name,handler,ownerOnly] of [['bookings','bookingDirectory',false],['finance','financeReport',true],['refunds','refundDirectory',true]]){
    app.get('/api/crm/business/'+name,context,member,(req,res)=>{
      if(ownerOnly?req.crmActor.role!=='admin':!access.has(req.crmActor,'orders'))return res.sendStatus(403);
      try{return res.json(require('./crm-business-workspace')[handler](readDb(),req.query,req.crmActor.role==='admin'));}catch(error){return res.status(400).json({error:error.message});}
    });
  }
  app.get('/api/crm/business/sales-analytics',context,member,async(req,res)=>{
    if(req.crmActor.role!=='admin')return res.sendStatus(403);
    const reporting=require('./crm-sales-analytics');
    try{reporting.filters(req.query);}catch(error){return res.status(400).json({error:req.locale==='en'?'Invalid report filters.':'Filtres de rapport invalides.'});}
    try{
      const db=readDb(),ids=(db.orders||[]).filter(row=>row.crmQuoteId&&require('./stripe-reconciliation').confirmedPayment(row)).map(row=>String(row.crmQuoteId));
      let attribution={available:true,quoteOwners:new Map()};
      if(ids.length){try{if(!app.locals.crmAnalyticsQuoteOwners)throw Error('Unavailable');attribution.quoteOwners=await app.locals.crmAnalyticsQuoteOwners(ids);}catch{attribution.available=false;}}
      const actor=getSession(req);
      if(!actor||actor.audience!=='crm'||actor.role!=='admin')return res.sendStatus(403);
      return res.json(reporting.analytics(db,req.query,attribution));
    }catch(error){console.error('CRM sales analytics:',error.name);return res.status(503).json({error:req.locale==='en'?'Sales analytics unavailable.':'Statistiques de vente indisponibles.'});}
  });
  app.get('/api/crm/overview', context, member, (req, res) => {
    const db = readDb();
    res.json(overview(db, req.crmActor, access.forActor(db, req.crmActor)));
  });

  app.get('/api/crm/alerts', context, member, async (req,res)=>{
    res.set('Cache-Control','private, no-store');
    try{return res.json(await app.locals.crmNotificationFeed(req));}
    catch(error){return res.sendStatus(error.status===403?403:503);}
  });
  app.put('/api/crm/alerts/read', context, member, (req,res)=>{
    const keys=req.body?.keys, {keyRule}=require('./crm-desk-alerts');
    if(!Array.isArray(keys)||keys.length>50||keys.some(key=>typeof key!=='string'||!keyRule.test(key)))return res.sendStatus(400);
    const db=readDb();
    require('./crm-desk-alerts').rememberReads(db,req.crmActor,keys);
    writeDb(db);
    return res.sendStatus(204);
  });

  app.get('/api/crm/readiness', context, member, async (req, res) => {
    if(req.crmActor.role!=='admin')return res.sendStatus(403);
    let database=false;
    try {if(app.locals.crmDatabaseReady){await app.locals.crmDatabaseReady();database=true;}} catch { /* Configuration details stay on the server. */ }
    if(getSession(req)?.role!=='admin')return res.sendStatus(403);
    res.json({database, origin:req.crmConfig.secure?'https':'loopback',
      crmMail:process.env.ARTY_CRM_MAIL_DISABLED!=='1'&&process.env.ARTY_CRM_TRANSACTIONAL_EMAIL==='1',
      testCheckout:require('./crm-payment-policy').paymentMode('test')==='test',
      liveCheckout:require('./crm-payment-policy').paymentMode('live')==='live',
      workspaceConfigured:Boolean(require('./google-workspace').config()),
      gmailSend:process.env.ARTY_WORKSPACE_SEND_ENABLED==='1', gmailSync:process.env.ARTY_WORKSPACE_ALLOW_GMAIL_SYNC==='1',
      taskRules:process.env.ARTY_CRM_AUTOMATION_ENABLED==='1',
    });
  });

  app.get('/api/crm/customer-owners', context, member, (req, res) => {
    const scope=access.forActor(readDb(),req.crmActor);
    if(!scope.all)return res.sendStatus(403);
    return res.json(scope.people.map(({id,name,email})=>({id,name,email})));
  });

  app.put('/api/crm/customers/:email/assignment', context, member, (req, res) => {
    const db=readDb(), actor=req.crmActor;
    const scope=access.forActor(db,actor);
    if(!scope.all)return res.sendStatus(403);
    const key=access.emailKey(req.params.email);
    const user=db.users.find(row=>access.emailKey(row.email)===key && ownsMailbox(row) && !row.accountDisabledAt);
    if(!user && !crm.customerDetail(db,key))return res.sendStatus(404);
    const assignee=scope.assignee(req.body?.owner);
    if(assignee===undefined)return res.sendStatus(400);
    db.crmCustomerAssignments ||= {};
    const previous=db.crmCustomerAssignments[key];
    const assignment=assignee ? {owner:assignee.email,ownerUserId:assignee.id,accountUserId:user?.id ?? null,updatedAt:new Date().toISOString()} : null;
    if(assignment)db.crmCustomerAssignments[key]=assignment;
    else delete db.crmCustomerAssignments[key];
    audit.assignmentChange(db,actor,user ? 'customer:'+user.id : 'customer-without-account',previous,assignment);
    writeDb(db);
    return res.json({assignment});
  });

  app.get('/api/crm/exports/leads.csv', context, member, (req, res) => {
    const actor=req.crmActor;
    if(!access.has(actor,'leads') || !access.has(actor,'crm_exports'))return res.sendStatus(403);
    const db=readDb(), scope=access.forActor(db,actor);
    const rows=crm.buildLeads(db).filter(row=>scope.owns(row));
    const csvCell=value=>{
      const raw=String(value??'');
      const safe=/^(?:[\t\r\n]|\s*[=+@-])/.test(raw)?"'"+raw:raw;
      return '"'+safe.replace(/"/g,'""')+'"';
    };
    const header=['ID','Type','Name','Email','Status','Owner','Created'];
    audit.record(db,actor,'leads.exported','crm',{count:rows.length});
    writeDb(db);
    return res.attachment('arty-leads.csv').type('text/csv').send([header,...rows.map(row=>[
      row.id,row.kind,row.name,row.email,row.status,row.owner,row.createdAt,
    ])].map(row=>row.map(csvCell).join(',')).join('\r\n'));
  });

  app.get('/api/crm/website/:kind', context, member, (req, res) => {
    const db = readDb();
    const actor = req.crmActor;
    const scope = access.forActor(db, actor);
    const kind = req.params.kind;
    let rows;
    if (kind === 'events' && (access.has(actor, 'events') || access.has(actor, 'leads'))) {
      if(req.query.requestBoard==='1'){
        try{
          const people=new Map(access.salesPeople(db).map(person=>[String(person.id),person.name]));
          return res.json(requests.board(db,row=>eventAccess(db,actor,row),req.query,owner=>people.get(String(owner.ownerUserId))||''));
        }catch(error){if(!error.status)throw error;return res.status(error.status).json({error:req.locale==='fr'?error.fr||error.message:error.message});}
      }
      const quotes = req.query.quotes==='1';
      if(quotes&&req.query.page!==undefined){
        const page=Number(req.query.page), term=String(req.query.q||'').trim().toLowerCase().slice(0,100);
        if(!Number.isSafeInteger(page)||page<1||page>10000)return res.sendStatus(400);
        const {eventQuotes,matchingState}=require('./crm-quote-directory');
        const result=eventQuotes(db,actor,term).filter(row=>matchingState(row.state,req.query.status))
          .sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
        return res.json({records:result.slice((page-1)*40,page*40),more:result.length>page*40});
      }
      const start = String(req.query.start||'');
      const end = String(req.query.end||'');
      rows = (db.eventRequests || []).filter(row => !row.crmProspectOnly && eventAccess(db, actor, row) &&
        (!start || String(row.preferredDate||'')>=start) && (!end || String(row.preferredDate||'')<=end) &&
        (!quotes || row.quoteRevision || row.quoteAmount || row.quoteSubtotal || row.quoteDescription)).map(row => ({
        id: row.id, name: row.name, title: row.eventType, date: row.preferredDate, status: row.status,eventTime:row.eventTime,
        ...(quotes&&{customer:row.name,pipeline:'event',status:row.quoteStage||'draft',payment:row.quotePaymentStatus||'',
          confirmed:Boolean(row.quoteConfirmedAt),totalCents:Math.round(Number(row.quoteAmount||0)*100),
          expiresOn:row.paymentLinkExpiresAt, date:row.paymentLinkCreatedAt||row.updatedAt||row.createdAt,reference:row.reference}),
      }));
    } else if (kind === 'customers' && access.has(actor, 'customers')) {
      rows = scope.all ? crm.buildCustomerIndex(db) : Object.entries(access.customerAssignments(db, scope)).map(([email]) => {
        const customer = crm.customerDetail(customerDb(db, actor, email, scope), email);
        return { email, name: customer?.summary?.name || customer?.account?.name || email };
      });
      rows = rows.map(row => ({ id: row.email, name: row.name, title: row.email }));
    } else if (kind === 'orders' && access.has(actor, 'orders')) {
      const state=String(req.query.status||'all');
      const states=['all','en attente de paiement','payée','préparation','expédiée','livrée','annulée','remboursée'];
      if(!states.includes(state))return res.sendStatus(400);
      const mode=String(req.query.mode||'all');if(!['all','live','test'].includes(mode))return res.sendStatus(400);
      rows = (db.orders || []).filter(row=>(state==='all'||row.status===state)&&(mode==='all'||require('./crm-business-workspace').isTest(row)===(mode==='test'))).map(row => ({ id: row.id, title: row.id,name:row.customer?.name||commerce.orderEmail(row),email:commerce.orderEmail(row),date:row.createdAt,status:row.status||row.paymentStatus,paymentStatus:row.paymentStatus,isTest:require('./crm-business-workspace').isTest(row),total:row.total,quantity:(row.items||[]).reduce((sum,item)=>sum+(Number(item.qty)||0),0) }));
    } else if (kind === 'support' && departmentMail.canEnter(actor)) {
      const selected=String(req.query.department||'');
      if(selected&&!departmentMail.departments.includes(selected))return res.sendStatus(400);
      const status=String(req.query.status||'all');
      if(!['open','all','nouvelle','en cours','répondue','fermée'].includes(status))return res.sendStatus(400);
      rows = (db.supportRequests || []).filter(row=>departmentMail.canSee(actor,row)&&(!selected||departmentMail.department(row)===selected)&&
        (status==='all'||(status==='open'?row.status!=='fermée':row.status===status))).map(row => ({
        id: row.id, title: row.subject || row.topic, name: row.customer?.name || row.name,date: row.updatedAt||row.createdAt,
        status: row.status,priority:row.priority,department:departmentMail.department(row),assignedTo:row.assignedTo||'' }));
    } else return res.sendStatus(403);
    const query = String(req.query.q || '').trim().toLowerCase().slice(0, 120);
    const result=rows.filter(row => !query || [row.id, row.name, row.title,row.reference,row.email].some(item => String(item || '').toLowerCase().includes(query)))
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    if (req.query.page===undefined) return res.json(result.slice(0,100));
    const page=Number(req.query.page);
    if(!Number.isSafeInteger(page)||page<1||page>10000)return res.sendStatus(400);
    return res.json({records:result.slice((page-1)*40,page*40),more:result.length>page*40});
  });

  // Staff-recorded inquiries use the same canonical request and quote workflow.
  // Recording a request does not send email or create a payment/contract.
  app.post('/api/crm/website/events',context,member,(req,res)=>{
    const db=readDb(),actor=req.crmActor;
    if(!access.has(actor,'events')&&!access.has(actor,'leads'))return res.sendStatus(403);
    try{
      const row=requests.create(db,req.body,actor,req.locale);
      db.eventRequests=Array.isArray(db.eventRequests)?db.eventRequests:[];
      db.eventRequests.push(row);
      audit.record(db,actor,'event.request.created','event:'+row.id,{source:'staff'});
      writeDb(db);
      return res.status(201).json({id:String(row.id),reference:row.reference});
    }catch(error){if(!error.status)throw error;return res.status(error.status).json({error:req.locale==='fr'?error.fr||error.message:error.message});}
  });
  app.patch('/api/crm/website/events/:id/prospect',context,member,(req,res)=>{
    const db=readDb(),actor=req.crmActor,row=(db.eventRequests||[]).find(x=>String(x.id)===req.params.id);
    if(!row||!access.has(actor,'leads')||!access.forActor(db,actor).owns(row.crm||{}))return res.sendStatus(404);
    if(!row.crmManualRequest||row.quoteRevision||row.quotePaidAt||row.paymentTokenHash||row.paymentReference||row.quotePaymentSetup)return res.sendStatus(409);
    const action=req.body?.action,key='event:'+row.id;
    if(!['archive','delete','restore','contacted','interested','lost','new'].includes(action))return res.sendStatus(400);
    if(['archive','delete','restore'].includes(action)){
      db.crmHiddenLeads=(db.crmHiddenLeads||[]).filter(entry=>(typeof entry==='string'?entry:entry.key)!==key);
      if(action!=='restore')db.crmHiddenLeads.push({key,hiddenAt:new Date().toISOString(),hiddenBy:actor.email,reason:action});
    }else{
      if(!row.crmProspectOnly)return res.sendStatus(409);
      row.crmProspectStage=action;
      if(action==='contacted')row.crmProspectContactedAt=new Date().toISOString();
    }
    audit.record(db,actor,'event.prospect.'+action,key,{});
    writeDb(db);return res.json({success:true});
  });
  app.get('/api/crm/catalog',context,member,(req,res)=>{
    if(!access.has(req.crmActor,'events')&&!access.has(req.crmActor,'leads'))return res.sendStatus(403);
    try{return res.json(projects.catalog(readDb(),String(req.query.q||''),String(req.query.id||'')));}
    catch(error){if(!error.status)throw error;return res.status(error.status).json({error:req.locale==='fr'?error.fr||error.message:error.message});}
  });
  app.get('/api/crm/website/events/:id/design/:file',context,member,(req,res)=>{
    const db=readDb(),row=(db.eventRequests||[]).find(x=>String(x.id)===req.params.id);
    if(!row||!eventAccess(db,req.crmActor,row)||!['paintedPreview','sourceImage','traceImage'].includes(req.params.file))return res.sendStatus(404);
    const value=row.customKit?.[req.params.file]||'';
    if(typeof value!=='string'||value.length>12000000)return res.sendStatus(404);
    const match=/^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(value);
    if(!match)return res.sendStatus(404);
    return res.set('X-Content-Type-Options','nosniff').type('image/'+(match[1].toLowerCase()==='jpg'?'jpeg':match[1].toLowerCase())).send(Buffer.from(match[2],'base64'));
  });
  app.put('/api/crm/website/events/:id/project',context,member,(req,res)=>{
    const db=readDb(),actor=req.crmActor,row=(db.eventRequests||[]).find(x=>String(x.id)===req.params.id);
    if(!row||!eventAccess(db,actor,row))return res.sendStatus(404);
    try{
      const draft=projects.normalize(db,row,req.body);
      if(Object.hasOwn(req.body,'requestDetails')){
        const details=projects.requestDetails(row,{...req.body.requestDetails,expectedUpdatedAt:req.body.expectedUpdatedAt});
        const changed=projects.saveRequestDetails(row,details);
        if(changed.length)audit.record(db,actor,row.crmRequestDetailsDraft?'event.details.drafted':'event.details.updated','event:'+row.id,{fields:changed});
      }
      draft.baseUpdatedAt=row.updatedAt||'';
      row.crmProjectDraft=draft;
      audit.record(db,actor,'event.project.saved','event:'+row.id,{version:draft.version,lineCount:draft.lines.length});
      writeDb(db);
      return res.json({project:draft,updatedAt:row.updatedAt||'',pendingRequestDetails:row.crmRequestDetailsDraft||null});
    }catch(error){if(!error.status)throw error;return res.status(error.status).json({error:req.locale==='fr'?error.fr||error.message:error.message});}
  });
  app.put('/api/crm/website/events/:id/details',context,member,(req,res)=>{
    const db=readDb(),actor=req.crmActor,row=(db.eventRequests||[]).find(x=>String(x.id)===req.params.id);
    if(!row||!eventAccess(db,actor,row))return res.sendStatus(404);
    try{
      const details=projects.requestDetails(row,req.body);
      // Validate quote preferences before writing any changes to this lead.
      if(Object.hasOwn(req.body,'language')&&!['en','fr'].includes(req.body.language))require('./crm-sales-fields').invalid();
      if(Object.hasOwn(req.body,'company'))require('./crm-sales-fields').text(req.body.company,500);
      const fields=require('./crm-sales-fields');
      let newEmail;
      if(Object.hasOwn(req.body,'email')&&!row.email&&row.crmManualRequest&&!row.quoteRevision&&!row.userId){
        newEmail=fields.text(req.body.email,240).toLowerCase();
        if(newEmail&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail))fields.invalid();
      }
      if(!(row.email||newEmail||details.phone))fields.invalid();
      const changed=projects.saveRequestDetails(row,details);
      if(newEmail){row.email=newEmail;row.updatedAt=new Date(Math.max(Date.now(),(Date.parse(row.updatedAt)||0)+1)).toISOString();changed.push('email');}
      changed.push(...projects.saveLeadQuotePreferences(db,row,req.body));
      if(changed.length){
        audit.record(db,actor,row.crmRequestDetailsDraft?'event.details.drafted':'event.details.updated','event:'+row.id,{fields:changed});
        writeDb(db);
      }
      return res.json({updatedAt:row.updatedAt||'',pendingRequestDetails:row.crmRequestDetailsDraft||null});
    }catch(error){if(!error.status)throw error;return res.status(error.status).json({error:req.locale==='fr'?error.fr||error.message:error.message});}
  });
  app.post('/api/crm/website/events/:id/complete',context,member,(req,res)=>{
    const db=readDb(),actor=req.crmActor;
    if(!access.has(actor,'events'))return res.sendStatus(403);
    const event=(db.eventRequests||[]).find(row=>String(row.id)===req.params.id);
    if(!event)return res.sendStatus(404);
    if(event.crmCompletedAt)return res.json({completedAt:event.crmCompletedAt});
    if(!event.quoteConfirmedAt||!/^\d{4}-\d{2}-\d{2}$/.test(event.preferredDate||'')||event.preferredDate>workflow.clock().slice(0,10))
      return res.status(409).json({error:req.locale==='fr'?'Terminez un événement confirmé à la date prévue ou après.':'Complete a confirmed event on or after its scheduled date.'});
    event.crmCompletedAt=new Date().toISOString();
    audit.record(db,actor,'event.completed','event:'+event.id);
    writeDb(db);
    return res.json({completedAt:event.crmCompletedAt});
  });

  app.get('/api/crm/website/events/:id/quote-delivery',context,member,(req,res)=>{
    const db=readDb(),row=(db.eventRequests||[]).find(x=>String(x.id)===req.params.id);
    if(!row||!eventAccess(db,req.crmActor,row))return res.sendStatus(404);
    const delivery=row.quoteEmailDelivery||{};
    return res.set('Cache-Control','private, no-store').json({revision:row.quoteRevision||0,status:delivery.status||'not_sent'});
  });
  app.get('/api/crm/website/:kind/:id', context, member, (req, res) => {
    const db = readDb();
    const actor = req.crmActor;
    const scope = access.forActor(db, actor);
    const { kind, id } = req.params;
    const byId = key => (db[key] || []).find(item => String(item.id) === id);
    if (kind === 'events') {
      const row = byId('eventRequests');
      if (!row || !eventAccess(db, actor, row)) return res.sendStatus(404);
      const { name, reference, eventType, preferredDate, eventTime, guests, location, status, quoteDescription, quoteSubtotal,
        quoteAmount, quoteShipping, quoteTaxTotal, quoteAddress, quoteDetails, quoteRevision, quoteStage, quotePaymentStatus,
        paymentLinkExpiresAt, quoteLines, quoteDiscount, adminNote, updatedAt, quoteConfirmedAt, crmCompletedAt } = row;
      const finances = access.has(actor, 'events') || access.has(actor, 'leads');
      return res.json({ id, name, reference, eventType, preferredDate, eventTime, guests, location, status, quoteDescription,
        updatedAt, quoteConfirmedAt, crmCompletedAt, hasAgreement:Boolean(row.quoteAgreement),requestStage:requests.stage(row),manualRequest:Boolean(row.crmManualRequest),prospectOnly:Boolean(row.crmProspectOnly),prospectStage:row.crmProspectStage||'',archived:crm.hiddenCrmLeadKeys(db).has('event:'+row.id),canArchive:Boolean(row.crmManualRequest&&!row.quoteRevision&&!row.quotePaidAt&&!row.paymentTokenHash&&!row.paymentReference&&!row.quotePaymentSetup&&access.has(actor,'leads')&&scope.owns(row.crm||{})),
        relatedRequests:(db.eventRequests||[]).filter(other=>String(other.id)!==String(row.id)&&row.email&&access.emailKey(other.email)===access.emailKey(row.email)&&eventAccess(db,actor,other)&&!crm.hiddenCrmLeadKeys(db).has('event:'+other.id))
          .sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||''))).slice(0,20).map(other=>({id:String(other.id),title:other.eventType||other.reference,reference:other.reference,status:requests.stage(other),date:other.createdAt||other.preferredDate})),
        email:row.email,phone:row.phone,locale:row.locale==='en'?'en':'fr',contactPreference:row.contactPreference,createdAt:row.createdAt,address:row.address||{},
        project:projects.draft(db,row),projectLocked:projects.locked(row),detailsLocked:projects.requestDetailsLocked(row),pendingRequestDetails:row.crmRequestDetailsDraft||null,issuedItems:projects.issuedItems(row,req.locale),
        originalRequest:{name:row.name,email:row.email,phone:row.phone,eventType:row.eventType,preferredDate:row.preferredDate,eventTime:row.eventTime,guests:row.guests,...row.crmOriginalRequestDetails,address:row.address||{},servicePath:row.servicePath,inventoryItems:(row.inventoryItems||[]).map(x=>({kitId:x.kitId,name:x.name,quantity:x.quantity,image:typeof x.image==='string'?x.image.slice(0,1200):''})),message:row.message||'',expertBrief:row.expertBrief||'',customKit:row.customKit?{productLabel:row.customKit.productLabel,sizeLabel:row.customKit.sizeLabel,quantity:row.customKit.quantity,notes:row.customKit.notes,designFiles:['paintedPreview','sourceImage','traceImage'].filter(key=>Boolean(row.customKit[key]))}:null},
        ...(finances && { quoteSubtotal, quoteAmount, quoteShipping, quoteTaxTotal, quoteAddress, quoteDetails, quoteRevision, quoteStage, quotePaymentStatus, paymentLinkExpiresAt, quoteLines, quoteDiscount, adminNote,quoteEmailStatus:row.quoteEmailDelivery?.status||'not_sent',refund:commerce.refundView(db,row,'event',actor) }) });
    }
    if (kind === 'customers' && access.has(actor, 'customers')) {
      const key = access.emailKey(id);
      const filtered = customerDb(db, actor, key, scope);
      const customer = filtered && crm.customerDetail(filtered, key);
      if (!customer) return res.sendStatus(404);
      const { account, orders, bookings, eventRequests, notes, tags } = customer;
      return res.json({ name: account?.name || customer.summary.name, accountId:account?.id, email: key, phone: customer.summary.phone, notes, tags:tags||customer.summary.tags,
        owner:db.crmCustomerAssignments?.[key]?.owner, timeline:customer.timeline.slice(0,100).map(({at,type,detail,status,label})=>({at,type,detail,status,label})),
        orders: (orders || []).map(({ id, status, total, paymentStatus, refundedTotal, createdAt }) => ({ id, status, total, paymentStatus, refundedTotal, createdAt })),
        bookings: (bookings || []).map(({ id, status, eventName, date }) => ({ id, status, eventName, date })),
        events: (eventRequests || []).map(({ id, status, eventType, preferredDate }) => ({ id, status, eventType, preferredDate })),
      });
    }
    if (kind === 'orders' && access.has(actor, 'orders')) {
      const row = byId('orders');
      if (row) return res.json(commerce.orderDetail(db,row,actor,supportMessages));
    }
    if (kind === 'support' && departmentMail.canEnter(actor)) {
      const row = byId('supportRequests');
      if (row&&departmentMail.canSee(actor,row)) {
        const { customer, name, subject, topic, status, createdAt, updatedAt, priority, internalNotes } = row;
        return res.json({ id, name: customer?.name || name,email:customer?.email||'', title: subject || topic, status, priority, createdAt, updatedAt,
          department:departmentMail.department(row),sender:departmentMail.address(departmentMail.channel(row)),assignedTo:row.assignedTo||'',
          canWork:departmentMail.canWork(actor,row),
          linkedOrder:(row.orderId&&departmentMail.department(row)!=='review'?(db.orders||[]).filter(order=>String(order.id)===String(row.orderId)&&commerce.orderEmail(order)===departmentMail.emailKey(customer?.email)).map(order=>({id:order.id,total:order.total,status:order.status,paymentStatus:order.paymentStatus,items:commerce.orderItems(order)}))[0]:null)||null,
          messages:supportMessages(row).slice(-80).map(({id,role,body,at,by,delivery,recipient,attachments})=>({id,role,body,at,by,delivery,recipient,attachments})),
          notes:(internalNotes||[]).slice(-50).map(({id,body,at,by})=>({id,body,at,by})) });
      }
    }
    if (kind === 'leads' && access.has(actor, 'leads')) {
      const row = crm.buildLeads(db).find(item => item.key === id && scope.owns(item));
      if (row&&!crm.hiddenCrmLeadKeys(db).has(row.key)) return res.json({ id: row.id, kind: row.kind, name: row.name, title: row.title, status: row.status,
        email:row.email,phone:row.phone,message:row.message,owner:row.owner,createdAt:row.createdAt,preferredDate:row.preferredDate,tasks:row.tasks,activities:row.activities });
    }
    return res.sendStatus(404);
  });
}

module.exports = { install, sessionToken, eventAccess, legacyOperations };
