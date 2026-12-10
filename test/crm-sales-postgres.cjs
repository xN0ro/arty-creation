'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createPool, migrate } = require('../db/postgres');

const url = new URL(process.env.ARTY_TEST_DATABASE_URL || 'http://invalid.test');
assert(url.protocol === 'postgresql:' && ['127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname.endsWith('_rehearsal'));
const pool = createPool(url.href);
process.env.ARTY_DATA_DIR = mkdtempSync(join(tmpdir(), 'arty-crm-sales-'));
process.env.ARTY_CRM_SALES_DATABASE_URL = url.href;
process.env.ARTY_CRM_SALES_DATABASE_NAME = url.pathname.slice(1);
const app = require('../server');
const people = [
  [1, 'admin', '', ['leads']],
  [2, 'rep', 'studio', ['leads', 'customers']],
  [3, 'manager', 'studio', ['leads', 'customers', 'crm_manager']],
  [4, 'other', 'events', ['leads', 'customers']],
  [5, 'client', '', []],
  [6, 'support', '', ['support']],
];
const prefix = randomUUID().slice(0, 8);
const keys = new Map(people.map(([,name]) => [name, randomUUID()]));
const email = name => name + '@example.test';
const verified = '2026-01-01T00:00:00Z';
const sourceId = 'MANUAL-' + prefix;
let listener, origin;
before(async () => {
  await migrate(pool);
  app.writeDB({
    adminEmails: [email('admin')],
    users: people.map(([id,name]) => ({ id, name, email: email(name), emailVerifiedAt: verified,
      provider: 'local', role: id === 1 ? 'admin' : 'user' })),
    adminAccessGrants: people.filter(([, , team], i) => team || i === 5).map(([id,name,crmTeamId,permissions]) => ({
      id: 'GRANT-' + id, verifiedUserId:id,acceptedAt:'2026-01-01T00:00:00Z', active: true, name, email: email(name), crmTeamId, permissions, emailVerifiedAt: verified,
    })),
    sessions: people.map(([userId,name]) => ({
      userId, email: email(name), expiresAt: '2099-01-01T00:00:00Z', tokenHash: createHash('sha256').update(keys.get(name)).digest('hex'),
    })),
    crmCustomerAssignments: {}, crmLeads: [{ id: sourceId, title: 'Fixture inquiry', crm: { ownerUserId: '2', owner: email('rep'), status: 'qualified' },
      convertedEventRequestId: 8001 }],
    eventRequests: [{ id: 8001, eventType: 'Team painting', paymentLinkUrl: 'https://payments.example.test/private',
      convertedFromLead: { kind: 'manual', id: sourceId }, crm: { ownerUserId: '2', owner: email('rep'), status: 'qualified' } }],
  });
  await new Promise(resolve => { listener = app.app.listen(0, '127.0.0.1', resolve); });
  origin = 'http://127.0.0.1:' + listener.address().port;
});
after(async () => {
  if (listener) await new Promise(resolve => listener.close(resolve));
  await app.app.locals.closeCrmSales();
  await pool.end();
});

async function request(actor, path, body, method = body ? 'POST' : 'GET', expected = 200) {
  const response = await fetch(origin + '/api/admin/crm/sales' + path, {
    method, headers: { 'Content-Type': 'application/json', 'Accept-Language': 'en', ...(actor ? { Authorization: 'Bearer ' + keys.get(actor) } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = response.headers.get('content-type')?.includes('application/json')
    ? await response.json() : Buffer.from(await response.arrayBuffer());
  assert.equal(response.status, expected, JSON.stringify(result));
  return { result, response };
}

async function create(actor, kind, input) {
  return (await request(actor, '/records', { kind, ...input }, 'POST', 201)).result;
}

const recordPath = r => '/records/' + r.id;

test('record authorization, partial qualification, sort and reassignment work through the real app', async () => {
  await request(null, '/records', null, 'GET', 401);
  await request('support', '/records', null, 'GET', 403);
  const company = await create('rep', 'company', { name: 'Élan ' + prefix, details: { industry: 'Art', website: 'https://studio.example.test' } });
  const hidden = await create('other', 'company', { name: 'Hidden ' + prefix });
  const leads = await create('rep', 'lead', { name: 'Incomplete ' + prefix, companyId: company.id, details: {
    stage: 'qualified', priority: 'hot', amountCents: 25000, probability: 75, nextAction: 'Check dates', followUpOn: '2000-01-01',
  } });
  await request('other', recordPath(company), null, 'GET', 404);
  await request('rep', '/records', { kind: 'lead', name: 'Invalid link', companyId: hidden.id }, 'POST', 404);
  await request('rep', recordPath(leads), { revision: leads.revision, owner: email('manager') }, 'PATCH', 403);
  const companies = (await request('manager', '/records?kind=company&q=' + prefix + '&sort=name')).result.records;
  assert.deepEqual(companies.map(row => row.id), [company.id]);
  const due = (await request('manager', '/records?kind=lead&due=1&priority=hot&stage=qualified&sort=value')).result.records;
  assert(due.some(row => row.id === leads.id));
  await request('manager', recordPath(leads), { revision: leads.revision, owner: email('manager') }, 'PATCH');
  await request('rep', recordPath(leads), null, 'GET', 404);
  await request('manager', recordPath(leads), { revision: leads.revision, name: 'Stale' }, 'PATCH', 409);
  const { result: lead } = await request('manager', recordPath(leads));
  const converts = await Promise.all([1, 2].map(() => request('manager', recordPath(lead) + '/convert', { revision: lead.revision })));
  assert.equal(converts[0].result.id, converts[1].result.id);
  const { result: archived } = await request('manager', recordPath(lead));
  assert.equal(archived.archived, true);
  assert.equal(archived.related.find(row => row.kind === 'opportunity').id, converts[0].result.id);
  await request('manager', recordPath(archived) + '/archive', { archived: false, revision: archived.revision }, 'PATCH', 409);
});

test('contact merging retains dependents, consent, communication and private attachments', async () => {
  const company = await create('rep', 'company', { name: 'Company ' + prefix });
  const input = { companyId: company.id, details: { firstName: 'Sam', lastName: 'Fixture', email: prefix + '@example.test' } };
  const target = await create('rep', 'contact', { ...input, details: { ...input.details, phone: '' } });
  const source = await create('rep', 'contact', { ...input, details: { ...input.details, phone: '555-0100', consent: 'opted_out', notes: 'Asked us to stop' } });
  const opp = await create('rep', 'opportunity', { name: 'A second opportunity', companyId: company.id, contactId: source.id });
  await request('rep', recordPath(source) + '/history', { method: 'call', body: 'Confirmed they prefer no follow-up.' }, 'POST', 204);
  await request('rep', recordPath(source) + '/attachments', { name: 'invalid.svg', base64: 'PHN2Zz4=' }, 'POST', 400);
  const pdf = Buffer.from('%PDF-1.4\nsynthetic');
  await request('rep', recordPath(source) + '/attachments', { name: 'Fixture.pdf', base64: pdf.toString('base64') }, 'POST', 204);
  const { result: matches } = await request('rep', recordPath(target) + '/duplicates');
  assert(matches.some(row => row.id === source.id));
  await request('rep', recordPath(target) + '/merge', { revision: target.revision, sourceId: source.id, sourceRevision: source.revision });
  const { result: merged } = await request('rep', recordPath(target));
  assert.equal(merged.details.doNotContact, true);
  assert.equal(merged.details.phone, '555-0100');
  assert(merged.history.some(event => event.action === 'call'));
  assert(merged.history.some(event => event.action === 'mergedNote'));
  assert.equal((await request('rep', recordPath(opp))).result.contactId, target.id);
  const file = recordPath(merged) + '/attachments/' + merged.attachments[0].id;
  await request('other', file, null, 'GET', 404);
  const download = await request('rep', file);
  assert.deepEqual(download.result, pdf);
  assert.match(download.response.headers.get('content-disposition'), /^attachment/);
  assert.match(download.response.headers.get('cache-control'), /no-store/);
  const archived = (await request('rep', recordPath(merged) + '/archive', { revision: merged.revision, archived: true }, 'PATCH')).result;
  await request('rep', recordPath(archived) + '/archive', { revision: archived.revision, archived: false }, 'PATCH');
  const blocked = (await request('rep', recordPath(source))).result;
  assert.equal(blocked.merged, true);
  await request('rep', recordPath(source) + '/archive', { revision: blocked.revision, archived: false }, 'PATCH', 409);
});

test('legacy conversion keeps one opportunity and website links respect customer scope', async () => {
  await request('other', '/legacy', { kind: 'event', id: '8001' }, 'POST', 404);
  const [manual, event] = await Promise.all([
    request('rep', '/legacy', { kind: 'manual', id: sourceId }),
    request('rep', '/legacy', { kind: 'event', id: '8001' }),
  ]);
  assert.equal(manual.result.id, event.result.id);
  const { result: linked } = await request('rep', recordPath(event.result));
  assert.equal(linked.legacy.id, '8001');
  const {result:resolved}=await request('rep','/legacy/event/8001');
  assert.equal(resolved.opportunityId,event.result.id);
  await request('other','/legacy/event/8001',undefined,'GET',404);
  assert(!JSON.stringify(linked).includes('https://payments.example.test'));
  assert.equal(app.readDB().eventRequests.find(item => item.id === 8001).paymentLinkUrl, 'https://payments.example.test/private');
  await request('rep', '/records', { kind: 'contact', websiteUserId: '5', details: { firstName: 'Client' } }, 'POST', 404);
  const db = app.readDB();
  db.crmCustomerAssignments[email('client')] = { accountUserId: '5', ownerUserId: '2' };
  app.writeDB(db);
  const customer = await create('rep', 'contact', { websiteUserId: '5', details: { firstName: 'Client' } });
  assert.equal((await request('rep', recordPath(customer))).result.website.id, '5');
  await request('other', recordPath(customer), null, 'GET', 404);
  db.adminAccessGrants.find(grant => grant.verifiedUserId === 2).active = false;
  app.writeDB(db);
  await request('rep', recordPath(customer), null, 'GET', 403);
  assert.equal((await request('admin', recordPath(customer))).result.website.id, '5');
});
