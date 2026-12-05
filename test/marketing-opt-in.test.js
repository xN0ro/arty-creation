'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const https = require('node:https');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');

test('optional account and checkout opt-ins reach campaigns through the regular purchase and registration routes', { timeout: 20_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'arty-email-opt-in-'));
  Object.assign(process.env, {
    ARTY_DATA_DIR: dir, ARTY_DB_PATH: join(dir, 'db.json'), RENDER: '',
    RESEND_API_KEY: 'intercepted-test-token', EMAIL_FROM: 'ARTY <sender@example.test>', EMAIL_EVENTS: 'events@example.test',
    ARTY_PUBLIC_URL: 'https://arty.example.test', ARTY_EMAIL_MODE: '',
    ARTY_POST_EVENT_DELIVERY: 'off', ARTY_POST_EVENT_MAILING_ADDRESS: '1 Example Street, Ottawa, ON',
    PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_live_intercepted_test', STRIPE_PUBLISHABLE_KEY: 'pk_live_intercepted_test',
    STRIPE_WEBHOOK_SECRET: 'whsec_intercepted_test', GOOGLE_CLIENT_ID: 'integration.apps.googleusercontent.com'
  });

  const confirmations = [];
  const attempts = new Map();
  let duringStripeRead;
  t.mock.method(https, 'request', (config, cb) => {
    const req = new EventEmitter();
    let body = '';
    req.setTimeout = () => req;
    req.write = chunk => { body += chunk; };
    req.end = () => queueMicrotask(() => {
      const response = new EventEmitter();
      response.statusCode = 200;
      let result;
      if (config.hostname === 'api.resend.com') {
        const mail = JSON.parse(body);
        assert.ok(mail.to.every(email => email.endsWith('@example.test')));
        confirmations.push(mail);
        result = { id: 'test-mail-' + confirmations.length };
      } else {
        assert.equal(config.hostname, 'api.stripe.com');
        if (config.method === 'POST') {
          const payload = new URLSearchParams(body);
          const orderId = payload.get('metadata[orderId]');
          const id = 'pi_test_' + (attempts.size + 1);
          result = { id, status:'requires_payment_method',client_secret:'fake',metadata:{orderId},amount:Number(payload.get('amount')),currency:payload.get('currency'),livemode:process.env.STRIPE_SECRET_KEY.startsWith('sk_live_') };
          attempts.set(id,result);
        } else {
          const id = config.path.split('/').at(-1);
          assert.ok(attempts.has(id));
          duringStripeRead?.();
          duringStripeRead = undefined;
          result = { ...attempts.get(id), status:'succeeded', amount_received:attempts.get(id).amount };
        }
      }
      cb(response);
      response.emit('data', JSON.stringify(result));
      response.emit('end');
    });
    return req;
  });
  t.mock.method(https, 'get', (url, cb) => {
    assert.equal(new URL(url).hostname, 'oauth2.googleapis.com');
    queueMicrotask(() => {
      const response = new EventEmitter();
      cb(response);
      response.emit('data', JSON.stringify({ aud: process.env.GOOGLE_CLIENT_ID, email_verified: 'true',
        email:'google@example.test',name:'Google Example',sub:'marketing-google-user',iss:'accounts.google.com',exp:Math.floor(Date.now()/1000)+300 }));
      response.emit('end');
    });
    return new EventEmitter();
  });

  const app = require('../server');
  const listener = app.app.listen(0, '127.0.0.1');
  await new Promise(resolve => listener.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => listener.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });
  app.writeDB({
    events: [{ id: 17, status: 'published', title: 'Winter painting', price: 45, maxSpots: 40, bookedSpots: 0,
      date: new Date(Date.now() + 28 * 86_400_000).toISOString().slice(0, 10), time: '14:00', duration: '2 hours' }],
    users: [], orders: [], crmCustomers: {}
  });

  const origin = `http://127.0.0.1:${listener.address().port}`;
  async function send(route, body, expected = 200, session = '') {
    const response = await fetch(origin + '/api' + route, {
      signal: AbortSignal.timeout(5000), method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Arty-Language': 'en', ...(session ? { Authorization: 'Bearer ' + session } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }

  const config = await send('/config');
  assert.deepEqual(config.marketingSignup, { version: '1', address: '1 Example Street, Ottawa, ON', contact: 'info@creationarty.com' });
  const optIn = { marketingConsent: true, marketingConsentVersion: config.marketingSignup.version };
  const saved = email => app.readDB().crmCustomers[email];
  const user = email => ({ email, name: 'Local Example', password: 'local-testing-password' });
  const findMail = address => confirmations.find(mail => mail.to.includes(address));

  await send('/users/register', { ...user('local@example.test'), ...optIn });
  assert.equal(saved('local@example.test').marketingConsent, true);
  assert.equal(saved('local@example.test').marketingConsentEvidence.source, 'registration');
  assert.equal(saved('local@example.test').marketingConsentEvidence.address, '1 Example Street, Ottawa, ON');
  assert.match(findMail('local@example.test').html, /Your subscription to Arty Création emails is confirmed/);
  await send('/users/register', { ...user('plain@example.test'), marketingConsent: false });
  await send('/users/register', { ...user('forged@example.test'), ...optIn, marketingConsent: 'true' });
  assert.equal(saved('plain@example.test'), undefined);
  assert.equal(saved('forged@example.test'), undefined);
  assert.doesNotMatch(findMail('plain@example.test').html, /subscription to Arty Création emails is confirmed/);

  await send('/users/google', { credential: 'test-fixture', ...optIn });
  assert.equal(saved('google@example.test').marketingConsentSource, 'google-registration');
  const googleTime = saved('google@example.test').marketingConsentAt;
  await send('/users/google', { credential: 'test-fixture', ...optIn });
  assert.equal(saved('google@example.test').marketingConsentAt, googleTime);

  const checkout = async (email, consent) => {
    const body={
      items: [{ id: 'event-ticket-17', type: 'event-ticket', qty: 1, eventId: 17, customData: { eventId: 17 } }],
      customer: { name: 'Checkout Example', email }, checkoutMode: 'guest', ...consent
    };
    const review=await send('/checkout/agreement',body);
    return send('/orders',{...body,agreement:{token:review.token,accepted:true,frenchVersionPresented:true,language:'en',englishChoice:true}});
  };
  const confirm = result => send('/stripe/confirm-order', { orderId: result.order.id, paymentIntentId: result.payment.paymentIntentId });

  const abandoned = await checkout('abandoned@example.test', optIn);
  assert.ok(abandoned.payment.clientSecret);
  assert.equal(saved('abandoned@example.test'), undefined);
  const opted = await checkout('checkout@example.test', optIn);
  assert.equal(saved('checkout@example.test'), undefined);
  assert.equal(opted.order.marketingOptIn, undefined);
  const result = await confirm(opted);
  assert.equal(result.order.paymentStatus, 'paid');
  assert.equal(saved('checkout@example.test').marketingConsent, true);
  assert.equal(saved('checkout@example.test').marketingConsentEvidence.reference, opted.order.id);
  assert.equal(saved('checkout@example.test').marketingConsentSource, 'checkout');
  assert.match(findMail('checkout@example.test').html, /subscription to Arty Création emails is confirmed/);
  const processedTime = saved('checkout@example.test').marketingConsentAt;
  await confirm(opted);
  assert.equal(saved('checkout@example.test').marketingConsentAt, processedTime);

  const unchecked = await checkout('checkout@example.test', { marketingConsent: false });
  await confirm(unchecked);
  assert.equal(saved('checkout@example.test').marketingConsentAt, processedTime);
  const stale = await checkout('stale@example.test', optIn);
  duringStripeRead = () => {
    const db = app.readDB();
    const at = new Date(Date.now() + 1000).toISOString();
    db.crmCustomers['stale@example.test'] = { marketingConsent: false, marketingConsentAt: at };
    app.writeDB(db);
  };
  await confirm(stale);
  assert.equal(saved('stale@example.test').marketingConsent, false);
  process.env.STRIPE_SECRET_KEY = 'sk_test_intercepted';
  process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_intercepted';
  const testOrder = await checkout('test-order@example.test', optIn);
  await confirm(testOrder);
  assert.equal(saved('test-order@example.test'), undefined);
  assert.equal(saved('abandoned@example.test'), undefined);

  const db = app.readDB(), owner = { id: 100, email: 'owner@example.test', role: 'admin' };
  const session = 'fixture-owner-session';
  db.users.push(owner);
  db.sessions.push({ userId: owner.id, email: owner.email, expiresAt: '2100-01-01T00:00:00.000Z',
    tokenHash: createHash('sha256').update(session).digest('hex') });
  app.writeDB(db);
  const draft = await send('/admin/post-event/campaigns', { name: 'Subscriber test', audience: 'subscribers', language: 'en',
    copy: { en: { subject: 'News', heading: 'News', greeting: '', body: 'News', ctaLabel: '', ctaUrl: '' } } }, 201, session);
  const preview = await send('/admin/post-event/campaigns/' + draft.id + '/recipients', null, 200, session);
  assert.deepEqual(preview.recipients.rows.map(row => row.email), ['checkout@example.test', 'google@example.test', 'local@example.test']);
});
