'use strict';

const access = require('./crm-access');
const crm = require('./crm-core');
const f = require('./crm-sales-fields');
const { createTasks, recordWorkspace } = require('./crm-sales-tasks');
const draftAssist=require('./crm-draft-assist');

const base = '/api/admin/crm/sales';

function findById(items, id) {
  return (items || []).find(item => String(item.id) === String(id));
}

function legacySource(db, scope, kind, id, people) {
  if (!['manual', 'event'].includes(kind)) return null;
  const manual = kind === 'manual' ? findById(db.crmLeads, id) : null;
  const event = kind === 'event' ? findById(db.eventRequests, id) :
    manual?.convertedEventRequestId ? findById(db.eventRequests, manual.convertedEventRequestId) : null;
  const source = event || manual;
  if (!source || !scope.owns(source.crm || {})) return null;
  const original = event?.convertedFromLead;
  const canonicalKind = original?.kind === 'manual' ? 'manual' : kind;
  const canonicalId = original?.kind === 'manual' ? String(original.id) : id;
  const eventKind = event ? 'event' : 'manual';
  const meta = crm.crmMeta(source.crm || {});
  const owner = meta.ownerUserId != null ? people.get(String(meta.ownerUserId)) :
    [...people.values()].find(person => person.email === access.emailKey(meta.owner));
  return {
    kind: canonicalKind, id: canonicalId, ownerId: owner?.id,
    // Private service input only; never included in the public legacy display.
    customer:{name:String(source.name||'').slice(0,140),email:access.emailKey(source.email),phone:String(source.phone||'').slice(0,80)},
    display: {
      kind: eventKind, id: String(source.id), status: meta.status,
      archived: crm.hiddenCrmLeadKeys(db).has(eventKind + ':' + source.id),
      title: String(source.title || source.eventType || source.eventName || source.name || 'Private event').trim().slice(0, 180) || 'Private event',
      source: String(source.source || '').slice(0, 180),
      history: meta.activities.slice(0, 40).map(({ type, note, at, outcome, createdAt }) => ({ type, note, at: at || createdAt, outcome })),
    },
  };
}

function install(app, { adminOnly, readDb, mutateDb, resolveSession, quotePayments, customerAuth }) {
  const url = process.env.ARTY_CRM_SALES_DATABASE_URL;
  const name = process.env.ARTY_CRM_SALES_DATABASE_NAME;
  const pool = url && name ? require('./db/postgres').createPool(url) : null;
  if (pool) pool.on('error', error => console.error('CRM sales database connection failed', error.code || error.name));
  let prepared;

  function authorize(req) {
    const db = readDb();
    const session = (db.sessions || []).find(item => item.tokenHash === req.session.tokenHash);
    const actor = resolveSession(db, session);
    if (!access.has(actor, 'leads')) throw new f.SalesError(403, 'Sales access required.', 'Accès commercial requis.');
    const scope = access.forActor(db, actor);
    const actorId = String(actor.userId);
    const email = access.emailKey(actor.email);
    const people = new Map([[actorId, { id: actorId, email, name: actor.name || email, role: actor.role }]]);
    for (const person of scope.people) people.set(person.id, person);
    const ids = [...people.keys()].sort();
    const assignments = access.has(actor, 'customers') ? access.customerAssignments(db, scope) : {};
    const website = id => {
      if (!access.has(actor, 'customers')) return null;
      const user = findById(db.users, id);
      if (!user) return null;
      const key = access.emailKey(user.email);
      if (!scope.all && String(assignments[key]?.accountUserId ?? '') !== String(id)) return null;
      return { id: String(user.id), name: String(user.name || key), email: key, canOpenHistory: true };
    };
    return {
      actor, actorId, email, scope, ids, people, website,
      accessKey: JSON.stringify([actor.role, [...(actor.permissions || [])].sort(), ids, scope.canAssign]),
      legacy: (kind, id) => legacySource(db, scope, kind, id, people),
      websiteByEmail: value => {
        const user = (db.users || []).find(item => access.emailKey(item.email) === access.emailKey(value));
        return user ? website(user.id) : null;
      },
    };
  }

  const sales = pool && require('./crm-sales').createService(pool, authorize, readDb);
  const pipelines = pool && require('./crm-pipelines').createPipelines(pool,authorize,sales.change,readDb);
  const quotes = pool && require('./crm-quotes').createQuotes(pool,authorize,sales.change,readDb,quotePayments);
  const tasks = pool && createTasks(pool,authorize,sales.change);
  const automation = pool && require('./crm-sales-automation')(pool,authorize,sales.change,readDb);
  const reports = pool && require('./crm-sales-reports')(pool,authorize,sales.change,readDb);
  if (pool) app.locals.closeCrmSales = () => pool.end();

  async function ready() {
    if (!pool) throw new f.SalesError(503, 'The sales database is not enabled here.', 'La base commerciale n’est pas activée ici.');
    if (!prepared) {
      prepared = pool.query(`SELECT current_database() AS name, EXISTS(
        SELECT 1 FROM arty_crm.schema_migration WHERE name='011_workspace_communications.sql'
      ) AS migrated`)
        .then(({ rows: [db] }) => {
          if (db.name !== name || !db.migrated) throw new Error('Sales database setup is incomplete');
        }).catch(() => {
          prepared = null;
          throw new f.SalesError(503, 'The sales database is unavailable.', 'La base commerciale est indisponible.');
        });
    }
    await prepared;
  }
  app.locals.crmDatabaseReady=ready;
  // Both CRM and the storefront use this exact feed, including the same
  // permissions, top-50 limit and per-employee read receipts.
  app.locals.crmNotificationFeed=async req=>{
    const tokenHash=(req.crmActor||req.session)?.tokenHash;
    const current=db=>resolveSession(db,(db.sessions||[]).find(row=>row.tokenHash===tokenHash));
    const identity=actor=>JSON.stringify([String(actor?.userId),actor?.role,[...(actor?.permissions||[])].sort()]);
    const initial=current(readDb());
    if(!initial||!['admin','staff'].includes(initial.role))throw new f.SalesError(403,'Staff access required.','Accès employé requis.');
    const desk=require('./crm-desk-alerts');
    let salesItems=[],partial=false;
    if(pool&&access.has(initial,'leads')){
      try{
        const request={session:initial},ctx=authorize(request);
        await ready();
        salesItems=await desk.salesAlerts(pool,ctx,readDb());
        if(authorize(request).accessKey!==ctx.accessKey)f.missing();
      }catch(error){
        salesItems=[];partial=true;
        console.warn('CRM sales alerts unavailable:',error.code||error.name);
      }
    }
    const db=readDb(),actor=current(db);
    if(!actor||identity(actor)!==identity(initial))throw new f.SalesError(403,'Staff access changed.','Accès employé modifié.');
    return {items:desk.collect([...desk.websiteAlerts(db,actor),...salesItems]),
      read:db.crmAlertReads?.[String(actor.userId)]||[],partial};
  };
  // Owner-only analytics endpoint calls this read-only lookup after auth.
  // Keep using the existing pool and schema readiness guard.
  app.locals.crmAnalyticsQuoteOwners=async ids=>{
    const valid=[...new Set(ids.filter(id=>typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)))];
    if(!valid.length)return new Map();
    await ready();
    const {rows}=await pool.query("SELECT q.id::text AS quote_id,r.owner_user_id FROM arty_crm.sales_quote q JOIN arty_crm.sales_record r ON r.id=q.opportunity_id WHERE q.id::text=ANY($1::text[]) AND q.pipeline_id='product' AND r.kind='opportunity'",[valid]);
    return new Map(rows.map(row=>[String(row.quote_id),String(row.owner_user_id)]));
  };

  function handler(action, staff) {
    return async (req, res) => {
      res.set('Cache-Control', 'private, no-store');
      res.set('Referrer-Policy','no-referrer');
      try {
        if (staff) authorize(req);
        await ready();
        await action(req, res);
      } catch (error) {
        const known = error instanceof f.SalesError;
        const code = known ? error.status : 500;
        const message = req.locale === 'en'
          ? known ? error.message : 'Could not complete the sales request.'
          : known ? error.fr : 'Impossible de traiter la demande commerciale.';
        if (!known) console.error('CRM sales request failed', error.code || error.name);
        res.status(code).json({ error: message });
      }
    };
  }
  const route = (method,suffix,action) => app[method](base+suffix,adminOnly,handler(action,true));
  if(pool){
    let active=false;
    const tick=async()=>{
      if(active)return;
      active=true;
      try {await ready();await automation.scheduled();}
      catch(error){console.error('CRM task automations unavailable',error.code||error.name);}
      finally {active=false;}
    };
    app.locals.startCrmAutomationJobs=listener=>{
      if(process.env.ARTY_CRM_ENABLED!=='1'||process.env.ARTY_CRM_AUTOMATION_ENABLED!=='1')return;
      const timer=setInterval(tick,60000);
      timer.unref();
      listener.once('close',()=>clearInterval(timer));
      void tick();
    };
  }
  if(pool)require('./crm-workspace-routes').install(app,{pool,readDb,mutateDb,resolveSession,route});
  if(pool)require('./crm-phone-routes').install(app,{pool,readDb,route,authorize});
  const customer = (method,suffix,action) => app[method]('/api/sales-quote'+suffix,handler(async(req,res)=>{
    const token=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get('authorization')||'')?.[1];
    if (!token) f.missing();
    await action(req,res,token);
  },false));
  async function sendPdf(res,doc,revision,id,preview=false) {
    const { renderQuote }=require('./crm-quote-pdf');
    const buffer=await renderQuote(doc,revision,id);
    const name='Arty-'+id.split('-')[0]+'-v'+revision+'.pdf';
    if(preview)res.set('Content-Disposition','inline; filename="'+name+'"');
    else res.attachment(name);
    res.type('application/pdf').set('X-Content-Type-Options','nosniff').send(buffer);
  }

  route('get', '/team', (req, res) => {
    const latest = authorize(req);
    res.json({ canAssign: latest.scope.canAssign, canUnassign: latest.scope.all, people: [...latest.people.values()].map(({ name, email }) => ({ name, email })) });
  });
  route('get', '/website', (req, res) => {
    const match = authorize(req).websiteByEmail(f.text(req.query.email || '', 240));
    res.json({ match });
  });
  route('get','/website/:id/contacts',async(req,res)=>{
    const ctx=authorize(req), website=ctx.website(req.params.id);
    if(!website)f.missing();
    const {rows}=await pool.query(`SELECT id,name FROM arty_crm.sales_record WHERE kind='contact'
      AND website_user_id=$1 AND archived_at IS NULL AND ($2 OR owner_user_id=ANY($3::text[])) ORDER BY name,id LIMIT 25`,
    [website.id,ctx.scope.all,ctx.ids]);
    const latest=authorize(req);
    if(latest.accessKey!==ctx.accessKey||!latest.website(website.id))f.missing();
    return res.json(rows);
  });
  route('get','/overview',async(req,res)=>{
    const ctx=authorize(req);
    const scope=[ctx.scope.all,ctx.ids];
    const [tasks, quotes, agenda,waiting]=await Promise.all([
      pool.query(`SELECT id,kind,name,details->>'followUpOn' AS date,details->>'nextAction' AS title FROM arty_crm.sales_record
        WHERE ($1 OR owner_user_id=ANY($2::text[])) AND archived_at IS NULL AND kind IN ('lead','opportunity')
        AND details->>'stage' NOT IN ('won','lost') AND NULLIF(details->>'followUpOn','') IS NOT NULL
        ORDER BY details->>'followUpOn',id LIMIT 100`,scope),
      pool.query(`SELECT q.id,q.opportunity_id AS "opportunityId",v.snapshot->>'title' AS title,v.snapshot->>'expiresOn' AS date
        FROM arty_crm.sales_quote q JOIN arty_crm.sales_quote_version v ON v.quote_id=q.id AND v.revision=q.revision
        JOIN arty_crm.sales_record o ON o.id=q.opportunity_id WHERE ($1 OR o.owner_user_id=ANY($2::text[]))
        AND o.archived_at IS NULL AND q.pipeline_id<>'event' AND q.status='issued'
        AND v.snapshot->>'expiresOn'>=$3 ORDER BY v.snapshot->>'expiresOn',q.id LIMIT 25`,
      [...scope,require('./crm-workflow').clock().slice(0,10)]),
      pool.query(`SELECT m.id,m.title,m.starts_at AS date,m.opportunity_id AS "opportunityId",o.name FROM arty_crm.workspace_meeting m
        LEFT JOIN arty_crm.sales_record o ON o.id=m.opportunity_id WHERE (o.id IS NULL OR $1 OR o.owner_user_id=ANY($2::text[]))
        AND m.user_id=$3 AND m.status='active' AND o.archived_at IS NULL AND m.ends_at>=now()
        ORDER BY m.starts_at,m.id LIMIT 25`,[...scope,ctx.actorId]),
      pool.query(`SELECT o.id,o.kind,o.name,a.contacted_at AS date FROM arty_crm.sales_record o
        JOIN LATERAL (SELECT max(happened_at) AS contacted_at FROM arty_crm.sales_history
          WHERE record_id=o.id AND action IN ('call','email','workspaceMailSent')) a ON a.contacted_at IS NOT NULL
        WHERE o.owner_user_id=$1 AND o.kind='opportunity' AND o.archived_at IS NULL
          AND coalesce(o.details->>'stage','new') NOT IN ('won','lost')
          AND NOT EXISTS (SELECT 1 FROM arty_crm.sales_quote q WHERE q.opportunity_id=o.id AND q.status IN ('issued','accepted'))
          AND NOT EXISTS (SELECT 1 FROM arty_crm.workspace_watch w JOIN arty_crm.workspace_thread t ON t.user_id=w.user_id AND t.opportunity_id=w.opportunity_id
            JOIN arty_crm.workspace_message m ON m.user_id=t.user_id AND m.thread_id=t.provider_id
            WHERE w.user_id=$1 AND w.opportunity_id=o.id AND w.active AND m.direction='incoming'
            AND (m.headers->'from') ? w.contact_email AND m.provider_date>=a.contacted_at)
          ORDER BY a.contacted_at,o.id LIMIT 12`,[ctx.actorId]),
    ]);
    if(authorize(req).accessKey!==ctx.accessKey)f.missing();
    return res.json({tasks:tasks.rows,quotes:quotes.rows,agenda:agenda.rows,waiting:waiting.rows});
  });
  route('get', '/records', async (req, res) => res.json(await sales.list(req, req.query)));
  route('get','/tasks',async(req,res)=>res.json(await tasks.list(req,{
    recordId:req.query.record, mine:req.query.team!=='1', completed:req.query.completed==='1',
    allStates:req.query.completed==='all'&&Boolean(req.query.q),search:req.query.q,
  })));
  route('get','/alerts',async(req,res)=>{
    const ctx=authorize(req);
    const items=await require('./crm-desk-alerts').salesAlerts(pool,ctx,readDb());
    if(authorize(req).accessKey!==ctx.accessKey)f.missing();
    res.json({items});
  });
  route('put','/tasks/:id',async(req,res)=>res.json(await tasks.save(req,f.uuid(req.params.id),f.object(req.body))));
  route('get','/automation',async(req,res)=>res.json(await automation.list(req)));
  route('put','/automation/:trigger',async(req,res)=>res.json(await automation.save(req,req.params.trigger,f.object(req.body))));
  route('post','/automation/:trigger/run',async(req,res)=>res.json(await automation.run(req,req.params.trigger)));
  route('get','/draft-assist',(_req,res)=>res.json({enabled:Boolean(draftAssist.configuration())}));
  route('post','/draft-assist',async(req,res)=>{
    const ctx=authorize(req);
    const result=await draftAssist.draft(req.body);
    if(authorize(req).accessKey!==ctx.accessKey)f.missing();
    return res.json(result);
  });
  route('get','/reports',async(req,res)=>res.json(await reports.overview(req)));
  route('put','/reports/targets/:id',async(req,res)=>res.json(await reports.saveTarget(req,f.text(req.params.id,160),f.object(req.body))));
  route('get','/records/:id/workspace',async(req,res)=>res.json(await recordWorkspace(pool,authorize,req,f.uuid(req.params.id),readDb)));
  route('post', '/records', async (req, res) => res.status(201).json(await sales.create(req, f.object(req.body))));
  // Read-only resolution: opening a website inquiry never creates a duplicate sales record.
  route('get','/legacy/:kind/:id',async(req,res)=>{
    const ctx=authorize(req),source=ctx.legacy(f.text(req.params.kind,20),f.text(req.params.id,160));
    if(!source)f.missing();
    const {rows:[linked]}=await pool.query(`SELECT id FROM arty_crm.sales_record WHERE legacy_kind=$1 AND legacy_id=$2
      AND archived_at IS NULL AND ($3 OR owner_user_id=ANY($4::text[]))`,[source.kind,source.id,ctx.scope.all,ctx.ids]);
    const latest=authorize(req);
    if(latest.accessKey!==ctx.accessKey||!latest.legacy(source.kind,source.id))f.missing();
    res.json({opportunityId:linked?.id||null});
  });
  route('post', '/legacy', async (req, res) => res.json(await sales.legacyConvert(req, f.object(req.body))));
  route('get', '/records/:id', async (req, res) => res.json(await sales.detail(req, f.uuid(req.params.id), req.query)));
  route('patch', '/records/:id', async (req, res) => res.json(await sales.update(req, f.uuid(req.params.id), f.object(req.body))));
  route('patch', '/records/:id/archive', async (req, res) => res.json(await sales.archive(req, f.uuid(req.params.id), f.object(req.body))));
  route('post', '/records/:id/convert', async (req, res) => res.json(await sales.convert(req, f.uuid(req.params.id), f.object(req.body))));
  route('get', '/records/:id/duplicates', async (req, res) => res.json(await sales.duplicates(req, f.uuid(req.params.id))));
  route('post', '/records/:id/merge', async (req, res) => res.json(await sales.merge(req, f.uuid(req.params.id), f.object(req.body))));
  route('post', '/records/:id/history', async (req, res) => {
    await sales.communication(req, f.uuid(req.params.id), f.object(req.body));
    res.sendStatus(204);
  });
  route('post', '/records/:id/attachments', async (req, res) => {
    await sales.attach(req, f.uuid(req.params.id), f.object(req.body));
    res.sendStatus(204);
  });
  route('get', '/records/:id/attachments/:file', async (req, res) => {
    const file = await sales.download(req, req.params.id, req.params.file);
    res.attachment(file.name).type(file.content_type)
      .set('X-Content-Type-Options', 'nosniff')
      .set('Content-Security-Policy', "default-src 'none'; sandbox")
      .send(file.contents);
  });
  route('get','/pipelines',async(req,res)=>res.json(await pipelines.list(req)));
  route('put','/pipelines/:id',async(req,res)=>res.json(await pipelines.update(req,req.params.id,f.object(req.body))));
  route('get','/pipelines/:id/board',async(req,res)=>res.json(await pipelines.board(req,req.params.id,req.query)));
  route('patch','/records/:id/pipeline',async(req,res)=>res.json(await pipelines.move(req,f.uuid(req.params.id),f.object(req.body))));
  route('get','/records/:id/agreement',async(req,res)=>res.json(await pipelines.agreement(req,f.uuid(req.params.id))));
  route('post','/records/:id/agreement',async(req,res)=>res.status(201).json(await pipelines.saveAgreement(req,f.uuid(req.params.id),f.object(req.body))));
  route('get','/catalog',async(req,res)=>res.json(require('./crm-quote-data').catalog(readDb(),req.query.q,req.query.language==='fr'?'fr':req.query.language==='en'?'en':req.locale)));
  route('get','/quote-directory',async(req,res)=>res.json(await quotes.directory(req,req.query)));
  route('get','/agreement-directory',async(req,res)=>res.json(await quotes.directory(req,req.query,true)));
  route('get','/calendar-range',async(req,res)=>{
    const ctx=authorize(req);
    const {start,end,tz}=require('./crm-google-calendar-hub').rangeDates(req.query);
    const owner=f.text(req.query.owner||'',240);
    const selected=owner==='all'?null:owner&&owner!=='mine'?[...ctx.people.values()].find(row=>row.email===owner)?.id:ctx.actorId;
    if(owner!=='all'&&!selected)f.missing();
    const args=[ctx.scope.all,ctx.ids,selected,start,end,tz,ctx.actorId];
    const [meetings,tasks]=await Promise.all([
      pool.query(`SELECT m.id,m.kind,m.title,m.starts_at AS date,m.ends_at AS "endsAt",o.id AS "opportunityId",o.name,
        to_char(m.starts_at AT TIME ZONE $6,'YYYY-MM-DD') AS day,m.sync_state AS "syncState",m.user_id=$7 AS "canEdit",m.sync_enabled AS synced,
        CASE WHEN m.user_id=$7 THEN m.calendar_id ELSE NULL END AS "calendarId"
        FROM arty_crm.workspace_meeting m LEFT JOIN arty_crm.sales_record o ON o.id=m.opportunity_id
        WHERE (o.id IS NULL OR ($1 OR o.owner_user_id=ANY($2::text[]))) AND ($3::text IS NULL OR m.user_id=$3)
        AND ($1 OR m.user_id=ANY($2::text[])) AND m.status='active' AND o.archived_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM arty_crm.sales_task t WHERE t.id=m.id)
        AND m.starts_at<((($5::date+1)::timestamp) AT TIME ZONE $6) AND m.ends_at>=($4::date::timestamp AT TIME ZONE $6)
        ORDER BY m.starts_at,m.id LIMIT 300`,args),
      pool.query(`SELECT t.id,t.title,'task' AS kind,COALESCE(to_char(m.starts_at AT TIME ZONE $6,'YYYY-MM-DD'),t.due_on::text) AS day,
        r.id AS "recordId",r.kind AS "recordKind",r.name AS "recordName",t.assignee_user_id AS "assigneeId",
        m.starts_at AS date,m.ends_at AS "endsAt",m.id IS NULL AS "allDay",m.sync_state AS "syncState",
        t.assignee_user_id=$7 AS "mine"
        FROM arty_crm.sales_task t LEFT JOIN arty_crm.sales_record r ON r.id=t.record_id
        LEFT JOIN arty_crm.workspace_meeting m ON m.id=t.id AND m.kind='followup' AND m.user_id=t.assignee_user_id AND m.status='active'
        WHERE ($3::text IS NULL OR t.assignee_user_id=$3) AND ($1 OR t.assignee_user_id=ANY($2::text[])) AND t.completed_at IS NULL
        AND (r.id IS NULL OR (r.archived_at IS NULL AND ($1 OR r.owner_user_id=ANY($2::text[]))))
        AND COALESCE((m.starts_at AT TIME ZONE $6)::date,t.due_on) BETWEEN $4::date AND $5::date
        ORDER BY t.due_on,t.id LIMIT 300`,args),
    ]);
    if(authorize(req).accessKey!==ctx.accessKey)f.missing();
    res.json([...meetings.rows,...tasks.rows.map(row=>({...row,assignee:ctx.people.get(row.assigneeId)?.name||'',assigneeId:undefined}))]);
  });
  route('get','/records/:id/quotes',async(req,res)=>res.json(await quotes.list(req,f.uuid(req.params.id))));
  route('post','/records/:id/quotes',async(req,res)=>res.status(201).json(await quotes.create(req,f.uuid(req.params.id),f.object(req.body))));
  route('get','/quotes/:id',async(req,res)=>res.json(await quotes.detail(req,f.uuid(req.params.id))));
  route('patch','/quotes/:id',async(req,res)=>res.json(await quotes.revise(req,f.uuid(req.params.id),f.object(req.body))));
  route('post','/quotes/:id/issue',async(req,res)=>res.json(await quotes.issue(req,f.uuid(req.params.id),f.object(req.body))));
  route('get','/quotes/:id/version/:revision',async(req,res)=>res.json(await quotes.version(req,f.uuid(req.params.id),f.number(Number(req.params.revision),2147483647))));
  route('get','/quotes/:id/pdf',async(req,res)=>{
    const id=f.uuid(req.params.id),version=await quotes.version(req,id,f.number(Number(req.query.version||0),2147483647));
    await sendPdf(res,version.snapshot,version.revision,id,req.query.preview==='1');
  });
  customer('get','',async(req,res,token)=>res.json(await quotes.customer(token,true)));
  customer('post','/decision',async(req,res,token)=>res.json(await quotes.decide(token,f.object(req.body))));
  customer('post','/payment',async(req,res,token)=>res.json(await quotes.pay(token)));
  customer('get','/pdf',async(req,res,token)=>{
    const version=await quotes.customer(token);
    await sendPdf(res,version.document,version.revision,version.id);
  });
  if (pool) {
    const account = (method,suffix, action) => app[method]('/api/users/quotes'+suffix, customerAuth, handler(action, false));
    account('get','',async(req,res)=>res.json(await quotes.accountList(req.session.userId)));
    account('get','/:id',async(req,res)=>res.json(await quotes.accountQuote(req.session.userId, f.uuid(req.params.id))));
    account('post','/:id/decision',async(req,res)=>res.json(await quotes.decideAccount(req.session.userId,f.uuid(req.params.id),f.object(req.body))));
    account('post','/:id/payment',async(req,res)=>res.json(await quotes.payAccount(req.session.userId,f.uuid(req.params.id),f.object(req.body))));
    account('get','/:id/pdf',async(req,res)=>{
      const id = f.uuid(req.params.id);
      const quote = await quotes.accountQuote(req.session.userId, id, true);
      if (!quote.agreement) return sendPdf(res, quote.document, quote.revision, id);
      const bytes = await require('./agreement-documents').agreementPdf(quote.agreement, req.locale);
      return res.type('application/pdf').attachment('arty-agreement-'+id+'.pdf').send(bytes);
    });
  }
}

module.exports = { install };
