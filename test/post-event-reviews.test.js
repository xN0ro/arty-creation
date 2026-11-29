'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { createStore, createPostEventReviews, configFromEnv } = require('../post-event-reviews');

const end = Date.parse('2026-11-28T20:00:00Z');
const hour = 3_600_000;
const secret = 'feature-test-secret-only-do-not-use-live';
const event = { id: 17, uid: 'workshop-17', title: 'Atelier Aquarelle', translations: { en: { title: 'Watercolour Workshop' } },
  date: '2026-11-28', time: '13:00', duration: '2 heures', timeZone: 'America/Toronto', status: 'published' };

function booking(id, email, more = {}) {
  return { id, email, name: 'Camille Test', eventId: 17, eventUid: 'workshop-17', locale: 'fr',
    paymentStatus: 'paid', total: 40, bookedAt: '2026-11-20T10:00:00Z', status: 'présente',
    tickets: [{ id: id + '-checked', status: 'checked_in' }], ...more };
}

function setup(t, { time = end + 2 * hour, send, db = {} } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'arty-review-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, 'state.json');
  const store = createStore(filename);
  const database = { events: [{ ...event }], bookings: [booking('a', 'camille@example.test')], ...db };
  const calls = [];
  let clock = time;
  const build = () => createPostEventReviews({
    store, config: { secret, mode: 'live', testMode: 'live', testRecipients: new Set(['mailbox@example.test']),
      site: 'https://example.test', address: '1 Sample Street, Ottawa, ON', contact: 'events@example.test', socials: [] },
    readDb: () => database, bookingBelongsToEvent: (row, ev) => row.eventId === ev.id && row.eventUid === ev.uid,
    now: () => clock, deliver: async message => { calls.push(message); return send ? send(message, calls.length) : { status: 'sent', id: 'fake-provider' }; },
    onError: (_message, error) => assert.fail(error)
  });
  return { calls, store, filename, db: database, build, service: build(), advance: time => { clock += time; } };
}

function tokens(message) {
  return [...message.text.matchAll(/token=([a-f0-9]{40}\.[A-Za-z0-9_-]{43})/g)].map(result => result[1]);
}

function manual(service) {
  const preview = service.selection(17, null, 'preview');
  assert.equal(preview.result, 'preview');
  return service.selection(17, preview.fingerprint, 'queue');
}

test('automatic scheduling survives restart and honors Toronto time, delay and current preferences', async t => {
  const { service, build, advance, calls, db, store } = setup(t, { time: end - 2 * hour });
  service.settings(true, 24, 'owner@example.test');
  await service.tick();
  assert.deepEqual(store.read().jobs, {});
  advance(3 * hour);
  await service.tick();
  assert.equal(Object.values(store.read().jobs)[0].status, 'pending');
  advance(23 * hour - 1);
  await build().tick();
  assert.equal(calls.length, 0);
  db.crmCustomers = { 'camille@example.test': { preferredLanguage: 'en' } };
  advance(1);
  await Promise.all([build().tick(), service.tick()]);
  assert.equal(calls.length, 1);
  assert.match(calls[0].subject, /Thank you.*Watercolour Workshop/);
  assert.match(calls[0].html, /rating=1/);
  assert.equal(Object.values(store.read().jobs)[0].status, 'sent');
  assert.equal(manual(service).count, 0);
});

test('review recipients include checked-in guests regardless of marketing consent and exclude test orders and no-shows', async t => {
  const db = {
    bookings: [
      booking('a', 'Camille@example.test'),
      booking('b', 'camille@example.test', { status: 'arrivée partielle' }),
      booking('c', 'cancel@example.test', { status: 'annulée' }),
      booking('d', 'noshow@example.test', { tickets: [{ status: 'valid' }] }),
      booking('e', 'optout@example.test'),
      booking('f', 'unpaid@example.test', { total: 0, paymentStatus: 'pending', sourceOrderId: 'unpaid' }),
      booking('g', 'paid-old@example.test', { bookedAt: '2024-11-21T10:00:00Z' }),
      booking('h', 'test@example.test', { sourceOrderId: 'test' }),
      booking('i', 'wrong-event@example.test', { eventUid: 'another-event' }),
      booking('j', 'free@example.test', { total: 0 }),
      booking('k', 'cancelled-order@example.test', { sourceOrderId: 'cancelled-order' }),
      booking('l', 'reopened@example.test', { sourceOrderId: 'unknown-order' })
    ],
    crmCustomers: {
      'optout@example.test': { marketingConsent: false },
      'free@example.test': { marketingConsent: true, marketingConsentAt: '2025-05-01T10:00:00Z', preferredLanguage: 'en' }
    },
    orders: [
      { id: 'test', isTest: true, paymentStatus: 'paid' },
      { id: 'unpaid', paymentStatus: 'pending' },
      { id: 'cancelled-order', paymentStatus: 'paid', status: 'cancelled' }
    ]
  };
  const { service, calls } = setup(t, { db });
  const preview = service.selection(17, null, 'preview');
  assert.deepEqual(preview.rows.map(row => row.email), ['camille@example.test', 'free@example.test', 'optout@example.test', 'paid-old@example.test']);
  db.bookings.find(row => row.id === 'j').tickets[0].status = 'cancelled';
  assert.equal(service.selection(17, preview.fingerprint, 'queue').result, 'changed');
  assert.equal(manual(service).count, 3);
  await service.tick();
  assert.deepEqual(calls.map(call => call.to), ['camille@example.test', 'optout@example.test', 'paid-old@example.test']);
  assert.equal(manual(service).count, 0);
});

test('automation pauses, recalculates delay and rechecks check-in, opt-out and cancellation before sending', async t => {
  const { service, calls, advance, db, store } = setup(t, { time: end - hour });
  service.settings(true, 24, 'owner');
  advance(2 * hour);
  await service.tick();
  service.settings(false, 24, 'owner');
  advance(hour);
  await service.tick();
  assert.equal(calls.length, 0);
  service.settings(true, 3, 'owner');
  await service.tick();
  assert.equal(Object.values(store.read().jobs)[0].dueAt, end + 3 * hour);
  db.bookings[0].tickets[0].status = 'valid';
  advance(hour);
  await service.tick();
  assert.equal(Object.values(store.read().jobs)[0].status, 'skipped');
  db.bookings[0].tickets[0].status = 'checked_in';
  assert.equal(manual(service).count, 1);
  const state = store.read();
  state.reviewOptOut[createHash('sha256').update('camille@example.test').digest('hex')] = end + 3 * hour;
  store.write(state);
  await service.tick();
  assert.equal(calls.length, 0);
  assert.equal(Object.values(store.read().jobs)[0].status, 'skipped');
});

test('provider retry reuses its key and payload across a restart and locks early enough to prevent duplicates', async t => {
  const { service, build, advance, calls, store } = setup(t, {
    send: (_message, call) => call === 1 ? { status: 'failed', deliveryUncertain: true } : { status: 'sent', id: 'existing-message' }
  });
  manual(service);
  await service.tick();
  advance(6 * 60_000);
  await build().tick();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  const job = Object.values(store.read().jobs)[0];
  assert.equal(job.providerId, 'existing-message');
  assert.equal(service.retry(job.id), 'unavailable');

  const stalled = setup(t, { send: () => ({ status: 'failed', deliveryUncertain: true }) });
  manual(stalled.service);
  await stalled.service.tick();
  stalled.advance(24 * hour);
  await stalled.build().tick();
  const pending = Object.values(stalled.store.read().jobs)[0];
  assert.equal(pending.status, 'failed');
  assert.equal(pending.error, 'delivery_unknown');
  assert.equal(stalled.service.retry(pending.id), 'unavailable');
  assert.equal(stalled.calls.length, 1);
});

test('a definite rejection supports manual retry with a new request key and persistent attempt history', async t => {
  const { service, advance, calls, store } = setup(t, { send: (_message, call) => call === 1 ?
    { status: 'failed', deliveryUncertain: false, retryable: false, providerStatus: 422 } : { status: 'sent', id: 'fake' } });
  manual(service);
  await service.tick();
  const job = Object.values(store.read().jobs)[0];
  assert.equal(job.status, 'failed');
  advance(25 * hour);
  assert.equal(service.retry(job.id), 'queued');
  await service.tick();
  assert.notEqual(calls[0].idempotencyKey, calls[1].idempotencyKey);
  assert.deepEqual(store.read().jobs[job.id].attemptHistory.map(row => row.status), ['failed', 'sent']);
});

test('all ratings are accepted once; moderation requires consent; public data omits identity', async t => {
  const db = { bookings: [1, 2, 3, 4, 5].map(rating => booking(String(rating), `guest${rating}@example.test`)) };
  const { service, build, calls, store } = setup(t, { db });
  assert.equal(manual(service).count, 5);
  await service.tick();
  for (const [index, message] of calls.entries()) {
    const invitations = tokens(message);
    const token = invitations[0], otherPurpose = invitations.at(-1);
    assert.equal(service.review(otherPurpose).result, 'invalid');
    assert.equal(service.review(token + 'a').result, 'invalid');
    assert.equal(service.review(token).result, 'open');
    assert.equal(service.review(token, { rating: 6 }).result, 'fields');
    assert.equal(service.review(token, { rating: index + 1, comment: '<b>test</b>', permission: index % 2 === 0 }).result, 'saved');
    assert.equal(build().review(token, { rating: 5 }).result, 'complete');
  }
  const reviews = Object.values(store.read().reviews);
  for (const review of reviews) assert.equal(service.approve(review.id, true, 'owner'), review.permission);
  assert.equal(service.approve('__proto__', false, 'owner'), false);
  assert.deepEqual(service.dashboard({}, 'en').summary, { count: 5, average: 3, distribution: [1, 1, 1, 1, 1] });
  const publicRows = service.publicReviews('en').rows;
  assert.equal(publicRows.length, 3);
  assert.deepEqual(Object.keys(publicRows[0]).sort(), ['comment', 'rating', 'title']);
  assert.equal(service.dashboard({ rating: '1', q: 'test' }, 'en').reviews.total, 1);
  assert.equal(service.approve(reviews[0].id, false, 'owner'), true);
});

test('unsubscribing suppresses later invites and remains available after the review link expires', async t => {
  const { service, advance, calls, db } = setup(t, { db: {
    crmCustomers: { 'camille@example.test': { marketingConsent: true, marketingConsentAt: '2026-11-25T10:00:00Z' } }
  } });
  manual(service);
  await service.tick();
  const invitations = tokens(calls[0]);
  assert.equal(service.unsubscribe(invitations[0]), null);
  advance(100 * 24 * hour);
  assert.equal(service.review(invitations[0]).result, 'invalid');
  assert.deepEqual(service.unsubscribe(invitations.at(-1)), { email: 'camille@example.test', locale: 'fr', marketing: false });
  db.events.push({ ...event, id: 18, uid: 'workshop-18' });
  db.bookings.push(booking('second', 'camille@example.test', { eventId: 18, eventUid: 'workshop-18' }));
  // The production booking identity callback permits multiple event IDs.
  assert.equal(service.selection(17, null, 'preview').rows.length, 0);
  const draft = service.saveCampaign(null, { name: 'News', audience: 'subscribers', language: 'fr', copy: { fr: {
    subject: 'Nouvelles', heading: 'Nouvelles', greeting: '', body: 'Nouvelles ARTY', ctaLabel: '', ctaUrl: '' } } }, 'owner');
  assert.deepEqual(service.campaignSelection(draft.id, 1, '', 'preview').recipients.rows.map(row => row.email), ['camille@example.test']);
});

test('live gates and test allowlist fail closed', async t => {
  const opts = { publicUrl: 'https://example.test', contact: 'events@example.test', storageSafe: true, mailConfigured: true };
  const env = { ARTY_POST_EVENT_DELIVERY: 'live', ARTY_POST_EVENT_SECRET: secret, ARTY_POST_EVENT_MAILING_ADDRESS: 'Test address',
    ARTY_POST_EVENT_TEST_DELIVERY: 'enabled', ARTY_POST_EVENT_TEST_RECIPIENTS: 'test@example.test' };
  assert.equal(configFromEnv({}, opts).mode, 'off');
  assert.equal(configFromEnv(env, opts).mode, 'live');
  assert.equal(configFromEnv({ ...env, ARTY_POST_EVENT_SECRET: '' }, opts).mode, 'off');
  assert.deepEqual(configFromEnv(env, opts).socials, []);
  assert.deepEqual(configFromEnv({ ...env, ARTY_POST_EVENT_INSTAGRAM_URL: 'https://www.instagram.com/testpage/' }, opts).socials,
    [{ label: 'Instagram', url: 'https://www.instagram.com/testpage/' }]);
  assert.equal(configFromEnv(env, { ...opts, storageSafe: false }).mode, 'off');
  assert.equal(configFromEnv({ ...env, ARTY_EMAIL_MODE: 'log' }, opts).mode, 'off');
  assert.equal(configFromEnv({ ...env, ARTY_EMAIL_MODE: 'log', ARTY_POST_EVENT_DELIVERY: 'simulate' }, opts).mode, 'simulate');
  const { service, calls } = setup(t);
  assert.equal(await service.sendTest('en', 'customer@example.test'), 'disabled');
  assert.equal(await service.sendTest('en', 'mailbox@example.test'), 'sent');
  assert.match(calls[0].subject, /^\[TEST\]/);
  assert.match(calls[0].html, /preview=1/);
  assert.doesNotMatch(calls[0].html, /token=/);
});

test('corrupt persisted outbox fails closed', t => {
  const { filename, store } = setup(t);
  writeFileSync(filename, '{"settings":{}}');
  assert.throws(() => store.read(), /Invalid post-event data/);
});

test('saved bilingual copy is used by automation and stays fixed through uncertain retries', async t => {
  const { service, build, advance, calls } = setup(t, {
    time: end - hour,
    send: (_message, number) => number === 1 ? { status: 'failed', deliveryUncertain: true } : { status: 'sent' }
  });
  const initial = service.dashboard({}, 'fr');
  const copy = structuredClone(initial.templateCopy);
  copy.fr.subject = 'Invitation {{eventName}} pour {{firstName}}';
  copy.fr.heading = 'Merci pour votre créativité !';
  copy.fr.body = 'Bonjour <Camille>';

  const withLink = structuredClone(copy);
  withLink.fr.body = 'Voir https://example.test/events.';
  assert.equal(service.saveTemplates({ revision: 0, copy: withLink }, 'owner').result, 'fields');
  assert.equal(service.saveTemplates({ revision: 0, copy }, 'owner').result, 'saved');
  assert.equal(service.saveTemplates({ revision: 0, copy }, 'owner').result, 'changed');
  assert.match(build().preview('fr', 'https://example.test').html, /Merci pour votre créativité/);
  assert.doesNotMatch(build().preview('en', 'https://example.test').html, /Merci pour votre créativité/);
  service.settings(true, 24, 'owner');
  advance(25 * hour);
  await service.tick();
  assert.match(calls[0].subject, /Invitation Atelier Aquarelle pour Camille/);
  assert.match(calls[0].html, /Bonjour &lt;Camille&gt;/);
  assert.doesNotMatch(calls[0].html, /\/open\//);
  copy.fr.heading = 'Un nouveau titre';
  assert.equal(build().saveTemplates({ revision: 1, copy }, 'owner').result, 'saved');
  assert.match(service.preview('fr', 'https://example.test').html, /Un nouveau titre/);
  advance(6 * 60_000);
  await build().tick();
  assert.deepEqual(calls[0], calls[1]);
});

test('targeted campaigns snapshot approved copy, require express consent and recheck eligibility before each send', async t => {
  const { service, db, calls, build } = setup(t, {
    db: { bookings: [booking('a', 'camille@example.test'), booking('b', 'other@example.test'), booking('c', 'third@example.test')],
      crmCustomers: {
        'camille@example.test': { marketingConsent: true, marketingConsentAt: '2026-10-01T00:00:00Z', preferredLanguage: 'en' },
        'third@example.test': { marketingConsent: true, marketingConsentAt: '2026-10-01T00:00:00Z', preferredLanguage: 'en' }
      } }
  });
  const copy = { subject: 'A new event after {{eventName}}', heading: 'New dates',
    greeting: 'Hi {{firstName}}', body: 'Here are our upcoming workshops.', ctaLabel: 'See events', ctaUrl: 'https://example.test/events' };
  const draft = { name: 'Past workshop audience', audience: 'event', eventId: '17', language: 'en', copy: { en: copy } };
  assert.equal(service.saveCampaign(null, { ...draft, audience: 'subscribers' }, 'owner').result, 'fields');
  assert.equal(service.saveCampaign(null, { ...draft, copy: { en: { ...copy, ctaUrl: 'javascript:alert(1)' } } }, 'owner').result, 'fields');
  const { id } = service.saveCampaign(null, draft, 'owner');
  const old = service.campaignSelection(id, 1, '', 'preview');
  assert.deepEqual(old.recipients.rows.map(row => row.email), ['camille@example.test', 'third@example.test']);
  draft.copy.en.heading = 'New dates and workshops';
  assert.equal(build().saveCampaign(id, { ...draft, revision: 1 }, 'owner').result, 'saved');
  assert.equal(service.saveCampaign(id, { ...draft, revision: 1 }, 'owner').result, 'changed');
  assert.equal(service.campaignSelection(id, 1, old.fingerprint, 'queue', 'owner').result, 'changed');
  const reviewed = service.campaignSelection(id, 1, '', 'preview');
  assert.equal(service.campaignSelection(id, 1, reviewed.fingerprint, 'queue', 'owner').count, 2);
  assert.equal(service.campaignSelection(id, 1, reviewed.fingerprint, 'queue', 'owner').result, 'changed');
  db.crmCustomers['third@example.test'].marketingConsent = false;
  await build().tick();
  assert.deepEqual(calls.map(call => call.to), ['camille@example.test']);
  assert.match(calls[0].html, /New dates and workshops/);
  assert.doesNotMatch(calls[0].html, /rating=/);
  assert.match(calls[0].subject, /Watercolour Workshop/);
  assert.equal(service.dashboard({ channel: 'campaign' }, 'en').campaigns[0].counts.skipped, 1);
  assert.equal(service.dashboard({ channel: 'follow-up' }, 'en').deliveries.total, 0);
});

test('tracking permission controls both signals and can be withdrawn without breaking review links', async t => {
  const { service, db, calls } = setup(t, { db: {
    crmCustomers: { 'camille@example.test': { emailEngagementConsent: true, emailEngagementConsentAt: '2026-11-25T10:00:00Z' } }
  } });
  manual(service);
  await service.tick();
  const reviewToken = tokens(calls[0])[0];
  const pixelToken = calls[0].html.match(/\/open\/([a-f0-9]{40}\.[A-Za-z0-9_-]{43})\.gif/)[1];
  service.observeOpen(reviewToken);
  assert.equal(service.dashboard({}, 'en').deliveries.rows[0].emailOpenedAt, undefined);
  db.crmCustomers['camille@example.test'].emailEngagementConsent = false;
  service.observeOpen(pixelToken);
  assert.equal(service.review(reviewToken).result, 'open');
  assert.equal(service.review(reviewToken, { rating: 4 }).result, 'saved');
  const row = service.dashboard({}, 'en').deliveries.rows[0];
  assert.equal(row.emailOpenedAt, undefined);
  assert.equal(row.reviewOpenedAt, undefined);
  assert.equal(row.reviewSubmitted, true);
});
