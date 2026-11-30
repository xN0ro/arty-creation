'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const https = require('node:https');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');

test('the production routes use ticket check-in, the Resend transport, owner permissions and public moderation', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'arty-post-event-http-'));
  Object.assign(process.env, {
    ARTY_DATA_DIR: directory, ARTY_DB_PATH: join(directory, 'db.json'), RENDER: '',
    ARTY_EMAIL_MODE: '', RESEND_API_KEY: 'fake-test-key', EMAIL_FROM: 'ARTY <from@example.test>',
    ARTY_PUBLIC_URL: 'https://workshop.example.test', ARTY_POST_EVENT_DELIVERY: 'live',
    ARTY_POST_EVENT_MAILING_ADDRESS: '1 Test Street, Ottawa ON', ARTY_POST_EVENT_SECRET: 'isolated-test-secret-at-least-32-characters',
    ARTY_POST_EVENT_INSTAGRAM_URL: 'https://www.instagram.com/testpage/', ARTY_POST_EVENT_FACEBOOK_URL: 'https://www.facebook.com/testpage',
    ARTY_POST_EVENT_TEST_DELIVERY: 'enabled', ARTY_POST_EVENT_TEST_RECIPIENTS: 'mailbox@example.test'
  });
  const sends = [];
  t.mock.method(https, 'request', (options, callback) => {
    assert.equal(options.hostname, 'api.resend.com');
    const request = new EventEmitter();
    let body = '';
    request.setTimeout = () => request;
    request.write = chunk => { body += chunk; };
    request.end = () => {
      sends.push({ body: JSON.parse(body), key: options.headers['Idempotency-Key'] });
      const response = new EventEmitter();
      response.statusCode = 200;
      callback(response);
      setImmediate(() => {
        response.emit('data', '{"id":"mock-email"}');
        response.emit('end');
      });
    };
    return request;
  });

  const app = require('../server');
  const listener = app.app.listen(0, '127.0.0.1');
  await new Promise(resolve => listener.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => listener.close(resolve));
    rmSync(directory, { recursive: true, force: true });
  });

  const yesterday = new Date(Date.now() - 30 * 3_600_000).toISOString().slice(0, 10);
  const booked = new Date(Date.now() - 7 * 24 * 3_600_000).toISOString();
  const users = [{ id: 1, email: 'owner@example.test', role: 'admin' }, { id: 2, email: 'staff@example.test', role: 'staff', emailVerifiedAt:booked },
    { id: 3, email: 'camille@example.test', role: 'user', locale: 'en' }];
  const sessions = users.map(user => ({
    userId: user.id, email: user.email,
    tokenHash: createHash('sha256').update(user.role).digest('hex'), expiresAt: '2100-01-01T00:00:00Z'
  }));
  app.writeDB({
    users, sessions, crmCustomers: { 'subscriber@example.test': { marketingConsent: true, marketingConsentAt: booked, preferredLanguage: 'en' } },
    adminAccessGrants: [{ email: 'staff@example.test', permissions: ['events', 'settings'], active: true, emailVerifiedAt: booked }],
    events: [{ id: 17, date: yesterday, time: '08:00', duration: '2 hours', title: 'Atelier peinture', translations: { en: { title: 'Painting Workshop' } }, status: 'published' }],
    bookings: [{ id: 'BKG-1', eventId: 17, name: 'Camille Test', email: 'camille@example.test', bookedAt: booked, locale: 'en',
      guests: 1, status: 'confirmée', total: 40, paymentStatus: 'paid', tickets: [{ id: 'TKT-1', code: 'ARTY-17-TEST', status: 'valid' }] }]
  });
  const origin = `http://127.0.0.1:${listener.address().port}`;
  async function request(path, { method = 'GET', token, body } = {}) {
    const response = await fetch(origin + path, {
      method, headers: { 'Content-Type': 'application/json', 'X-Arty-Language': 'en', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const result = response.headers.get('Content-Type')?.includes('application/json') ? await response.json() : await response.text();
    return { status: response.status, headers: response.headers, result };
  }
  const adminBase = '/api/admin/post-event';
  const admin = (path, method, body) => request(adminBase + path, { token: 'admin', method, body });
  const publicApi = (path, body) => request('/api/event-reviews/' + path, { method: 'POST', body });

  assert.equal((await request(adminBase)).status, 401);
  assert.equal((await request(adminBase, { token: 'staff' })).status, 403);
  const preferencePath = '/api/users/marketing-preferences';
  assert.equal((await request(preferencePath, { token: 'user' })).result.emailEngagementConsent, false);
  assert.equal((await request(preferencePath, { token: 'user', method: 'PUT', body: { emailEngagementConsent: true } })).result.emailEngagementConsent, true);
  assert.equal((await admin('/events/17/recipients')).result.count, 0);
  assert.equal((await request('/api/admin/tickets/check-in', { token: 'staff', method: 'POST', body: { code: 'ARTY-17-TEST' } })).status, 200);
  const recipients = await admin('/events/17/recipients');
  assert.deepEqual(recipients.result.rows.map(row => [row.email, row.locale]), [['camille@example.test', 'en']]);
  assert.equal((await admin('/events/17/queue', 'POST', { fingerprint: 'wrong' })).status, 409);
  assert.equal((await admin('/events/17/queue', 'POST', { fingerprint: recipients.result.fingerprint })).status, 202);
  let history;
  for (let i = 0; i < 10; i++) {
    history = (await admin('')).result.deliveries.rows[0];
    if (history?.status === 'sent') break;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.equal(history.status, 'sent');
  assert.match(sends[0].key, /^arty-post-event\//);
  assert.deepEqual(sends[0].body.to, ['camille@example.test']);
  assert.match(sends[0].body.subject, /Thank you for creating.*Painting Workshop/);
  assert.match(sends[0].body.html, /rating=5/);
  assert.doesNotMatch(sends[0].body.html, /\/events\b|facebook\.com|instagram\.com/i);
  assert.equal((await admin('/events/17/recipients')).result.count, 0);
  assert.equal((await admin(`/deliveries/${history.id}/retry`, 'POST', {})).status, 409);

  const link = sends[0].body.text.match(/https:\/\/workshop\.example\.test\/avis\?lang=en#token=[^&\s]+&rating=1/)[0];
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get('token');
  const landing = await request('/avis?lang=en');
  assert.match(landing.headers.get('Cache-Control'), /no-store/);
  assert.equal(landing.headers.get('Referrer-Policy'), 'no-referrer');
  assert.match(landing.result, /Tell us how it went/);
  assert.doesNotMatch(landing.result, /Upcoming events/);
  const pixel = new URL(sends[0].body.html.match(/https:\/\/workshop\.example\.test\/api\/event-reviews\/open\/[^\s"<]+\.gif/)[0]);
  assert.equal((await request(pixel.pathname, { method: 'HEAD' })).status, 200);
  assert.equal((await admin('')).result.deliveries.rows[0].emailOpenedAt, undefined);
  const image = await request(pixel.pathname);
  assert.equal(image.headers.get('Content-Type'), 'image/gif');
  assert.match(image.headers.get('Cache-Control'), /no-store/);
  const recordedOpen = (await admin('')).result.deliveries.rows[0];
  assert.ok(recordedOpen.emailOpenedAt);
  assert.equal(recordedOpen.reviewOpenedAt, undefined);
  assert.equal((await publicApi('link', { token })).result.result, 'open');
  await request(pixel.pathname);
  const recordedVisit = (await admin('')).result.deliveries.rows[0];
  assert.equal(recordedVisit.emailOpenedAt, recordedOpen.emailOpenedAt);
  assert.ok(recordedVisit.reviewOpenedAt);
  assert.equal((await publicApi('submit', { token, rating: 0 })).status, 400);
  assert.equal((await publicApi('submit', { token, rating: 1, comment: '<script>review comment</script>', permission: true })).status, 201);
  assert.equal((await publicApi('submit', { token, rating: 5 })).status, 409);
  assert.doesNotMatch((await request('/avis-publics?lang=en')).result, /review comment/);
  assert.equal((await admin('/reviews/' + history.id, 'PATCH', { approved: true })).status, 200);
  const published = (await request('/avis-publics?lang=en')).result;
  assert.match(published, /&lt;script&gt;review comment&lt;\/script&gt;/);
  assert.doesNotMatch(published, /camille@example|Camille Test/);
  assert.equal((await admin('/reviews/' + history.id, 'PATCH', { approved: false })).status, 200);
  assert.doesNotMatch((await request('/avis-publics?lang=en')).result, /review comment/);

  const unsubscribe = sends[0].body.text.match(/unsubscribe=review&token=([^\s]+)/)[1];
  assert.equal((await publicApi('unsubscribe', { token: unsubscribe })).result.result, 'unsubscribed');
  assert.equal(app.readDB().crmCustomers['camille@example.test'].marketingConsent, undefined);
  assert.equal((await admin('/test', 'POST', { locale: 'en', email: 'camille@example.test' })).status, 403);
  assert.equal((await admin('/test', 'POST', { locale: 'fr', email: 'mailbox@example.test' })).result.result, 'sent');
  assert.match(sends[1].body.subject, /^\[ESSAI\]/);
  assert.match((await admin('/email-preview?lang=fr')).result.html, /Merci d’avoir/);
  assert.match((await admin('/email-preview?lang=en')).result.html, /Thank you for/);
  assert.equal(sends.length, 2);
  const draft = { name: 'Summer announcement', audience: 'subscribers', language: 'en', copy: { en: {
    subject: 'New workshops', heading: 'New dates', greeting: '', body: 'The summer calendar is open.',
    ctaLabel: 'See dates', ctaUrl: 'https://workshop.example.test/events' } } };
  assert.equal((await request(adminBase + '/campaigns', { token: 'staff', method: 'POST', body: draft })).status, 403);
  const campaign = await admin('/campaigns', 'POST', draft);
  assert.equal(campaign.status, 201);
  const campaignPath = '/campaigns/' + campaign.result.id;
  const recipientsForCampaign = (await admin(campaignPath + '/recipients')).result;
  assert.deepEqual(recipientsForCampaign.recipients.rows.map(row => row.email), ['subscriber@example.test']);
  assert.match((await admin(campaignPath + '/preview?lang=en')).result.html, /New dates/);
  assert.equal((await admin(campaignPath + '/queue', 'POST', { fingerprint: recipientsForCampaign.fingerprint })).status, 202);
  assert.equal((await admin(campaignPath + '/queue', 'POST', { fingerprint: recipientsForCampaign.fingerprint })).status, 409);
  assert.match(sends[2].body.html, /The summer calendar is open/);
  assert.doesNotMatch(sends[2].body.html, /rating=|\/open\//);
  assert.deepEqual(sends[2].body.to, ['subscriber@example.test']);
  assert.equal((await admin('?channel=campaign')).result.deliveries.total, 1);
  const marketingToken = sends[2].body.text.match(/unsubscribe=1&token=([^\s]+)/)[1];
  assert.equal((await publicApi('unsubscribe', { token: marketingToken })).result.result, 'unsubscribed');
  assert.equal(app.readDB().crmCustomers['subscriber@example.test'].marketingConsent, false);
  for (let i = 0; i < 9; i++) await publicApi('submit', { token, rating: 3 });
  assert.equal((await publicApi('submit', { token, rating: 3 })).status, 429);
});
