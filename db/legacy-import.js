'use strict';

const { createHash } = require('node:crypto');
const { emailKey, normalizeTeamId, verifiedAccount } = require('../crm-access');
const { CRM_LEAD_STATUSES } = require('../crm-core');
const { due, tasks } = require('../crm-workflow');
const { transaction, lockNamespace } = require('./postgres');

const keyedCollections = [
  'users','adminAccessGrants','orders','refunds','bookings','events','eventRequests',
  'contactRequests','supportRequests','crmLeads','crmAuditEvents','kits','categories',
  'discounts','bundles','bundleDealRules','teamActivities','eventOptions','productTemplates',
];

function dictionary(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function id(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? String(value) : null;
  return typeof value === 'string' && value.trim() ? value : null;
}

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function hash(value) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

function cents(value) {
  if (value == null || value === '') return 0n;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'number' && Math.abs(value) < 0.001) return 0n;
  const match = /^([+-]?)(\d{1,16})(?:\.(\d{1,16}))?$/.exec(String(value).trim());
  if (!match || (typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER / 100)) return null;
  const fraction = (match[3] || '').padEnd(3, '0');
  const rounded = BigInt(match[2]) * 100n + BigInt(fraction.slice(0, 2)) + (Number(fraction[2]) >= 5 ? 1n : 0n);
  return match[1] === '-' ? -rounded : rounded;
}

function financialTotals(snapshot, issue) {
  const out = new Map();
  function add(collection, position, item, amounts) {
    const currency = String(item.currency || 'CAD').toUpperCase();
    const validCurrency = /^[A-Z]{3}$/.test(currency);
    if (!validCurrency) issue(collection, position, 'invalid_currency');
    const mode = item.isTest || item.livemode === false || item.stripeMode === 'test' ? 'test' : 'live';
    const key = (validCurrency ? currency : 'UNKNOWN') + '/' + mode;
    const totals = out.get(key) || {};
    for (const [name, value] of Object.entries(amounts)) {
      const amount = cents(value);
      if (amount === null) issue(collection, position, 'invalid_amount:' + name);
      else totals[name] = (totals[name] || 0n) + amount;
    }
    out.set(key, totals);
  }
  const rows = key => Array.isArray(snapshot[key]) ? snapshot[key] : [];
  rows('orders').forEach((raw, index) => {
    const row = dictionary(raw);
    const settled = ['paid','partial_refund','partially_refunded','refunded'].includes(row.paymentStatus) ||
      ['payée','préparation','expédiée','livrée','remboursée'].includes(row.status);
    add('orders', index, row, { order_total: row.total, order_captured: settled ? row.paymentAmountReceived ?? row.total : 0, order_refunded: row.refundedTotal });
  });
  rows('refunds').forEach((raw, index) => {
    const row = dictionary(raw);
    add('refunds', index, row, { refund_record_total: row.amount, refund_record_settled: (row.providerStatus || row.status) === 'succeeded' ? row.amount : 0 });
  });
  rows('eventRequests').forEach((raw, index) => {
    const row = dictionary(raw);
    add('eventRequests', index, row, { event_quote_total: row.quoteAmount, event_captured: row.paymentAmountReceived, event_refunded: row.quoteRefundedTotal });
  });
  rows('bookings').forEach((raw, index) => {
    const row = dictionary(raw);
    const manual = row.paymentMethod === 'e_transfer' && row.paymentStatus === 'paid' &&
      !row.sourceOrderId && !['annulée','remboursée','cancelled'].includes(row.status);
    if (manual) add('bookings', index, row, { manual_booking_captured: row.manualPayment?.amount ?? row.total });
  });
  return Object.fromEntries([...out].map(([key, values]) => [key, Object.fromEntries(
    Object.entries(values).map(([field, amount]) => [field, amount.toString()]),
  )]));
}

function summarize(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw new Error('Expected a legacy JSON object.');
  const collectionCounts = Object.create(null);
  const issues = new Map();
  const indexes = new Map();
  function issue(collection, position, code) {
    const key = JSON.stringify([collection, position, code]);
    issues.set(key, { collection, position, code });
  }
  for (const collection of keyedCollections) {
    const rows = snapshot[collection];
    if (rows !== undefined && !Array.isArray(rows)) issue(collection, -1, 'invalid_collection');
    const index = new Map();
    if (Array.isArray(rows)) rows.forEach((row, position) => {
      const key = id(row?.id);
      if (key === null) return issue(collection, position, 'missing_or_invalid_id');
      if (index.has(key)) issue(collection, position, 'duplicate_id');
      else index.set(key, row);
    });
    indexes.set(collection, index);
  }
  for (const [key, value] of Object.entries(snapshot)) {
    if (Array.isArray(value)) collectionCounts[key] = value.length;
  }
  for (const key of ['crmCustomers','crmCustomerAssignments','adminNotificationReads']) {
    if (Object.hasOwn(snapshot, key)) collectionCounts[key] = Object.keys(dictionary(snapshot[key])).length;
  }

  function reference(collection, position, target, value) {
    if (value != null && value !== '' && !indexes.get(target)?.has(id(value))) {
      issue(collection, position, 'unresolved_reference:' + target);
    }
  }
  const rows = collection => Array.isArray(snapshot[collection]) ? snapshot[collection] : [];
  const grants = new Map(rows('adminAccessGrants').map(grant => [emailKey(grant?.email), grant]));
  const admins = new Set(rows('adminEmails').map(emailKey));
  const staff = [...indexes.get('users')].flatMap(([user_id,user]) => {
    const email = emailKey(user.email), grant = grants.get(email);
    const admin = user.role === 'admin' || (verifiedAccount(user) && admins.has(email));
    if (!email || (!grant && !admin)) return [];
    return [{
      user_id, email, role:admin?'admin':'staff',
      active:!user.accountDisabledAt && (admin || (grant.active !== false && verifiedAccount(user) && (grant.userId == null || String(grant.userId) === user_id))),
      team_id:normalizeTeamId(grant?.crmTeamId) || null,
      permissions:[...new Set((Array.isArray(grant?.permissions) ? grant.permissions : []).filter(value => typeof value === 'string'))],
    }];
  });
  const staffIds = new Set(staff.map(person => person.user_id));
  const staffByEmail = new Map(staff.map(person => [person.email, person.user_id]));
  const archives = new Map(rows('crmHiddenLeads').filter(Boolean).map(value => typeof value === 'string' ? [value, {}] : [value.key, value]));
  const leads = [], activities = [], assignments = [], audit = [];
  for (const [kind, collection] of [['manual','crmLeads'],['event','eventRequests']]) {
    rows(collection).forEach((row, position) => {
      const legacy_id = id(row?.id);
      if (legacy_id === null || indexes.get(collection).get(legacy_id) !== row) return;
      const crm = dictionary(row.crm), archived = archives.get(kind + ':' + legacy_id), owner = emailKey(crm.owner);
      const ownerId = id(crm.ownerUserId) || staffByEmail.get(owner);
      if ((ownerId || owner) && !staffIds.has(ownerId)) issue(collection, position, 'unresolved_owner');
      reference(collection, position, 'eventRequests', row.convertedEventRequestId);
      if (row.convertedFromLead?.kind === 'manual') reference(collection, position, 'crmLeads', row.convertedFromLead.id);
      const revision = Number(crm.revision) || 0;
      leads.push({
        kind, legacy_id, owner_user_id:staffIds.has(ownerId)?ownerId:null, legacy_owner:owner||null,
        stage:CRM_LEAD_STATUSES.includes(crm.status)?crm.status:'new',
        revision:Number.isInteger(revision)&&revision>=0&&revision<=2147483647?revision:0,
        archived:Boolean(archived), archived_at:Number.isFinite(Date.parse(archived?.hiddenAt))?archived.hiddenAt:null,
        converted_event_id:id(row.convertedEventRequestId),
      });
      const taskSource = Array.isArray(crm.tasks) ? crm.tasks : tasks(crm);
      for (const [entry_type, entries] of [['task',taskSource],['activity',crm.activities]]) {
        if (!Array.isArray(entries)) continue;
        const seen = new Set();
        for (const entry of entries) {
          const entryId = id(entry?.id);
          if (entryId === null || seen.has(entryId)) {
            issue(collection, position, 'invalid_or_duplicate_' + entry_type + '_id');
            continue;
          }
          seen.add(entryId);
          let due_local = null;
          if (entry_type === 'task') {
            try { due_local = due(entry.dueAt) || null; }
            catch { issue(collection, position, 'invalid_local_due_date'); }
          }
          activities.push({lead_kind:kind,lead_id:legacy_id,entry_type,legacy_id:entryId,status:entry.status||null,due_local,payload:entry});
        }
      }
    });
  }
  for (const [position, [key, raw]] of Object.entries(dictionary(snapshot.crmCustomerAssignments)).entries()) {
    const account = id(raw?.accountUserId), owner = id(raw?.ownerUserId);
    reference('crmCustomerAssignments', position, 'users', raw?.accountUserId);
    if (!staffIds.has(owner) || !emailKey(key)) {
      issue('crmCustomerAssignments', position, 'unresolved_assignment');continue;
    }
    assignments.push({customer_key:emailKey(key),account_user_id:account,owner_user_id:owner});
  }
  for (const collection of ['orders','bookings','supportRequests','sessions','passwordResetTokens']) {
    rows(collection).forEach((row, position) => reference(collection, position, 'users', row?.userId));
  }
  rows('bookings').forEach((row, position) => {
    reference('bookings', position, 'events', row?.eventId);
    reference('bookings', position, 'orders', row?.sourceOrderId);
    const event = indexes.get('events').get(id(row?.eventId));
    if (row?.eventUid && event?.uid && row.eventUid !== event.uid) issue('bookings', position, 'event_uid_mismatch');
  });
  rows('refunds').forEach((row, position) => reference('refunds', position, 'orders', row?.orderId));
  for (const [position, row] of rows('crmAuditEvents').entries()) {
    const event_id = id(row?.id);
    if (!event_id || indexes.get('crmAuditEvents').get(event_id) !== row) continue;
    if (!Number.isFinite(Date.parse(row.at)) || typeof row.action !== 'string' || typeof row.target !== 'string') {
      issue('crmAuditEvents', position, 'invalid_audit_event');continue;
    }
    audit.push({event_id,occurred_at:row.at,actor_user_id:id(row.actorUserId),action:row.action,target:row.target,details:dictionary(row.details)});
  }
  const amounts = financialTotals(snapshot, issue);
  const findings = [...issues.values()];
  const issueCounts = Object.fromEntries([...new Set(findings.map(row=>row.code))].sort().map(code => [code, findings.filter(row=>row.code===code).length]));
  return {
    manifest:{
      sourceHash:hash(snapshot), collectionCounts, amounts, issueCounts,
      projected:{staff:staff.length,leads:leads.length,activities:activities.length,assignments:assignments.length,auditEvents:audit.length},
    },
    findings,staff,leads,activities,assignments,audit,
  };
}

// Table names and column layouts in this module are fixed. Snapshot data goes through bind parameters.
const layouts = {
  legacy_record:'collection text,position integer,legacy_id text,payload jsonb',
  import_issue:'collection text,position integer,code text',
  staff_principal:'user_id text,email text,role text,active boolean,team_id text,permissions text[]',
  lead:'kind text,legacy_id text,owner_user_id text,legacy_owner text,stage text,revision integer,archived boolean,archived_at timestamptz,converted_event_id text',
  lead_activity:'lead_kind text,lead_id text,entry_type text,legacy_id text,status text,due_local timestamp,payload jsonb',
  customer_assignment:'customer_key text,account_user_id text,owner_user_id text',
  audit_event:'event_id text,occurred_at timestamptz,actor_user_id text,action text,target text,details jsonb',
};

const projections = {
  staff_principal:'staff',lead:'leads',lead_activity:'activities',
  customer_assignment:'assignments',audit_event:'auditEvents',
};

async function insertRows(client, table, sourceHash, rows) {
  const layout = layouts[table];
  const columns = layout.split(',').map(field => field.split(' ')[0]).join(',');
  const selection = table === 'legacy_record' ? "collection,position,legacy_id,COALESCE(payload,'null'::jsonb)" : columns;
  for (let offset = 0; offset < rows.length; offset += 250) {
    await client.query(
      `INSERT INTO arty_crm.${table} (source_hash,${columns}) SELECT $1,${selection} FROM jsonb_to_recordset($2::jsonb) AS source(${layout})`,
      [sourceHash, JSON.stringify(rows.slice(offset, offset + 250))],
    );
  }
}

async function readSnapshot(client, sourceHash) {
  const { rows: [snapshot] } = await client.query('SELECT root_fields,manifest FROM arty_crm.legacy_snapshot WHERE source_hash=$1', [sourceHash]);
  if (!snapshot) throw new Error('The requested rehearsal snapshot is absent.');
  const { rows } = await client.query('SELECT collection,position,payload FROM arty_crm.legacy_record WHERE source_hash=$1 ORDER BY collection,position', [sourceHash]);
  const document = snapshot.root_fields;
  for (const {collection,position,payload} of rows) document[collection][position] = payload;
  return {document,manifest:snapshot.manifest};
}

async function verify(client, original) {
  const expected = summarize(original).manifest;
  const saved = await readSnapshot(client, expected.sourceHash);
  const actual = summarize(saved.document).manifest;
  if (canonical(expected) !== canonical(actual) || canonical(expected) !== canonical(saved.manifest)) {
    throw new Error('Snapshot data, record counts or financial totals did not reconcile.');
  }
  for (const [table, field] of Object.entries(projections)) {
    const {rows:[row]}=await client.query(`SELECT count(*)::int AS total FROM arty_crm.${table} WHERE source_hash=$1`,[expected.sourceHash]);
    if (row.total !== expected.projected[field]) throw new Error('Relational projection row counts did not reconcile.');
  }
  const {rows:issues}=await client.query('SELECT code,count(*)::int AS total FROM arty_crm.import_issue WHERE source_hash=$1 GROUP BY code',[expected.sourceHash]);
  if(canonical(expected.issueCounts)!==canonical(Object.fromEntries(issues.map(row=>[row.code,row.total])))){
    throw new Error('Relational projection row counts did not reconcile.');
  }
  return actual;
}

async function importSnapshot(pool, document) {
  const {manifest,findings,staff,leads,activities,assignments,audit} = summarize(document);
  const sourceHash = manifest.sourceHash;
  return transaction(pool, async client => {
    await client.query('SELECT pg_advisory_xact_lock($1, 2)', [lockNamespace]);
    const rootFields = Object.fromEntries(Object.entries(document).map(([key,value]) => [key,Array.isArray(value)?[]:value]));
    const inserted = await client.query(
      'INSERT INTO arty_crm.legacy_snapshot (source_hash,root_fields,manifest) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
      [sourceHash, JSON.stringify(rootFields), JSON.stringify(manifest)],
    );
    if (inserted.rowCount) {
      for (const [collection, entries] of Object.entries(document)) {
        if (!Array.isArray(entries)) continue;
        await insertRows(client,'legacy_record',sourceHash,entries.map((payload,position)=>({collection,position,legacy_id:id(payload?.id),payload})));
      }
      for (const [table, rows] of Object.entries({import_issue:findings,staff_principal:staff,lead:leads,lead_activity:activities,customer_assignment:assignments,audit_event:audit})) {
        await insertRows(client,table,sourceHash,rows);
      }
    }
    return { imported:Boolean(inserted.rowCount), manifest:await verify(client,document) };
  });
}

module.exports = { summarize, importSnapshot, verify };
