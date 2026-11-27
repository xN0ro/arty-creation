'use strict';

const access = require('./crm-access');
const crm = require('./crm-core');
const f = require('./crm-sales-fields');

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
    display: {
      kind: eventKind, id: String(source.id), status: meta.status,
      archived: crm.hiddenCrmLeadKeys(db).has(eventKind + ':' + source.id),
      title: String(source.title || source.eventType || source.eventName || source.name || 'Private event').trim().slice(0, 180) || 'Private event',
      source: String(source.source || '').slice(0, 180),
      history: meta.activities.slice(0, 40).map(({ type, note, at, outcome, createdAt }) => ({ type, note, at: at || createdAt, outcome })),
    },
  };
}

function install(app, { adminOnly, readDb, resolveSession, crmScopedDb, quotePayments }) {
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
      const customer = crm.customerDetail(crmScopedDb(db, { session: actor }), key);
      return { id: String(user.id), name: String(user.name || key), email: key, canOpenHistory: Boolean(customer) };
    };
    return {
      actorId, email, scope, ids, people, website,
      accessKey: JSON.stringify([actor.role, [...(actor.permissions || [])].sort(), ids, scope.canAssign]),
      legacy: (kind, id) => legacySource(db, scope, kind, id, people),
      websiteByEmail: value => {
        const user = (db.users || []).find(item => access.emailKey(item.email) === access.emailKey(value));
        return user ? website(user.id) : null;
      },
    };
  }

  const sales = pool && require('./crm-sales').createService(pool, authorize);
  const pipelines = pool && require('./crm-pipelines').createPipelines(pool,authorize,sales.change);
  const quotes = pool && require('./crm-quotes').createQuotes(pool,authorize,sales.change,readDb,quotePayments);
  if (pool) app.locals.closeCrmSales = () => pool.end();

  async function ready() {
    if (!pool) throw new f.SalesError(503, 'The sales database is not enabled here.', 'La base commerciale n’est pas activée ici.');
    if (!prepared) {
      prepared = pool.query("SELECT current_database() AS name, to_regclass('arty_crm.sales_quote') IS NOT NULL AS migrated")
        .then(({ rows: [db] }) => {
          if (db.name !== name || !db.migrated) throw new Error('Sales database setup is incomplete');
        }).catch(() => {
          prepared = null;
          throw new f.SalesError(503, 'The sales database is unavailable.', 'La base commerciale est indisponible.');
        });
    }
    await prepared;
  }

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
  if(pool)require('./crm-workspace-routes').install(app,{pool,readDb,resolveSession,route});
  const customer = (method,suffix,action) => app[method]('/api/sales-quote'+suffix,handler(async(req,res)=>{
    const token=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get('authorization')||'')?.[1];
    if (!token) f.missing();
    await action(req,res,token);
  },false));
  async function sendPdf(res,doc,revision,id) {
    const { renderQuote }=require('./crm-quote-pdf');
    const buffer=await renderQuote(doc,revision,id);
    res.attachment('Arty-'+id.split('-')[0]+'-v'+revision+'.pdf').type('application/pdf')
      .set('X-Content-Type-Options','nosniff').send(buffer);
  }

  route('get', '/team', (req, res) => {
    const latest = authorize(req);
    res.json({ canAssign: latest.scope.canAssign, canUnassign: latest.scope.all, people: [...latest.people.values()].map(({ name, email }) => ({ name, email })) });
  });
  route('get', '/website', (req, res) => {
    const match = authorize(req).websiteByEmail(f.text(req.query.email || '', 240));
    res.json({ match });
  });
  route('get', '/records', async (req, res) => res.json(await sales.list(req, req.query)));
  route('post', '/records', async (req, res) => res.status(201).json(await sales.create(req, f.object(req.body))));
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
  route('get','/records/:id/quotes',async(req,res)=>res.json(await quotes.list(req,f.uuid(req.params.id))));
  route('post','/records/:id/quotes',async(req,res)=>res.status(201).json(await quotes.create(req,f.uuid(req.params.id),f.object(req.body))));
  route('get','/quotes/:id',async(req,res)=>res.json(await quotes.detail(req,f.uuid(req.params.id))));
  route('patch','/quotes/:id',async(req,res)=>res.json(await quotes.revise(req,f.uuid(req.params.id),f.object(req.body))));
  route('post','/quotes/:id/issue',async(req,res)=>res.json(await quotes.issue(req,f.uuid(req.params.id),f.object(req.body))));
  route('get','/quotes/:id/version/:revision',async(req,res)=>res.json(await quotes.version(req,f.uuid(req.params.id),f.number(Number(req.params.revision),2147483647))));
  route('get','/quotes/:id/pdf',async(req,res)=>{
    const id=f.uuid(req.params.id),version=await quotes.version(req,id,f.number(Number(req.query.version||0),2147483647));
    await sendPdf(res,version.snapshot,version.revision,id);
  });
  customer('get','',async(req,res,token)=>res.json(await quotes.customer(token)));
  customer('post','/decision',async(req,res,token)=>res.json(await quotes.decide(token,f.object(req.body))));
  customer('post','/payment',async(req,res,token)=>res.json(await quotes.pay(token)));
  customer('get','/pdf',async(req,res,token)=>{
    const version=await quotes.customer(token);
    await sendPdf(res,version.document,version.revision,version.id);
  });
}

module.exports = { install };
