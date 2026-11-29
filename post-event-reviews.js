'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { replaceDataFile } = require('./database-write');
const { eventEndMs } = require('./event-lifecycle');
const { catalog } = require('./localization');
const { renderEmail, sampleEvent, templates, normalizeCopy } = require('./post-event-email');
const { campaignInput } = require('./post-event-campaigns');

const HOUR = 3_600_000;
const RETRY_WINDOW = 23 * HOUR; // Resend remembers request keys for 24 hours.
const REVIEW_WINDOW = 90 * 24 * HOUR;
const iso = ms => new Date(ms).toISOString();
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const emailKey = value => String(value ?? '').trim().toLowerCase();
const safeEmail = email => email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email);
const language = value => /^en(?:[-_]|$)/i.test(String(value || '')) ? 'en' : 'fr';
const cancelled = value => /^(cancel|annul|refund|rembours|void|expir)/i.test(String(value || '').trim());
const sanitize = (value, max) => String(value ?? '').trim().slice(0, max);
const titleFor = (event, locale) => catalog(event, locale)?.title || (locale === 'en' ? 'Arty workshop' : 'Atelier Arty');

function createStore(filename) {
  function read() {
    try {
      const state = JSON.parse(fs.readFileSync(filename, 'utf8'));
      if (state.version !== 1 || !state.settings || !state.jobs || !state.reviews || !state.optOut) {
        throw new Error('Invalid post-event data');
      }
      state.campaigns ??= {};
      state.reviewOptOut ??= {};
      return state;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return { version: 1, settings: { enabled: false, delayHours: 24, enabledAt: 0 }, jobs: {}, reviews: {}, optOut: {}, reviewOptOut: {}, campaigns: {} };
    }
  }

  function write(state) {
    const tmp = `${filename}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const file = fs.openSync(tmp, 'wx', 0o600);
    try {
      try {
        fs.writeFileSync(file, JSON.stringify(state));
        fs.fsyncSync(file);
      } finally {
        fs.closeSync(file);
      }
      replaceDataFile(tmp, filename);
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
  }

  return { read, write };
}

function configFromEnv(env, { publicUrl, contact, storageSafe, mailConfigured }) {
  function url(value) {
    try {
      const parsed = new URL(value);
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) return parsed;
    } catch {}
    return null;
  }
  const address = sanitize(env.ARTY_POST_EVENT_MAILING_ADDRESS, 400);
  const secret = String(env.ARTY_POST_EVENT_SECRET || '');
  const socials = [
    ['Instagram', env.ARTY_POST_EVENT_INSTAGRAM_URL, ['instagram.com', 'www.instagram.com']],
    ['Facebook', env.ARTY_POST_EVENT_FACEBOOK_URL, ['facebook.com', 'www.facebook.com', 'fb.com']]
  ].flatMap(([label, value, domains]) => {
    const parsed = url(value);
    return parsed && domains.includes(parsed.hostname) ? [{ label, url: parsed.href }] : [];
  });
  const testRecipients = new Set(String(env.ARTY_POST_EVENT_TEST_RECIPIENTS || '').split(',').map(emailKey).filter(safeEmail));
  const site = url(publicUrl);
  const realConfigured = Boolean(storageSafe && mailConfigured && address && secret.length >= 32 && site &&
    site.pathname === '/' && !site.search && !site.hash && socials.length === 2);
  let mode = 'off';
  if (env.ARTY_EMAIL_MODE === 'log' && env.ARTY_POST_EVENT_DELIVERY === 'simulate' && secret.length >= 32) mode = 'simulate';
  if (env.ARTY_EMAIL_MODE !== 'log' && env.ARTY_POST_EVENT_DELIVERY === 'live' && realConfigured) mode = 'live';
  const testMode = mode === 'simulate' ? 'simulate' : (
    env.ARTY_EMAIL_MODE !== 'log' && env.ARTY_POST_EVENT_TEST_DELIVERY === 'enabled' && realConfigured && testRecipients.size ? 'live' : 'off'
  );
  return { mode, testMode, testRecipients, site: publicUrl, secret, address, contact, socials };
}

function prefer(db, email, booking) {
  const meta = db.crmCustomers?.[email] || {};
  const user = (db.users || []).find(row => emailKey(row.email) === email);
  return { meta, user, locale: language(meta.preferredLanguage || user?.locale || booking?.locale || meta.marketingConsentLocale) };
}

function createPostEventReviews({ store, readDb, bookingBelongsToEvent, config, deliver, pace = async () => {}, now = Date.now, onError = console.error }) {
  let processing = false;
  let timer;

  function attendance(db, event, time, onlyEmail = '') {
    const end = eventEndMs(event);
    if (!event || cancelled(event.status) || !Number.isFinite(end) || end > time) return [];
    const orders = new Map((db.orders || []).map(order => [String(order.id), order]));
    return (db.bookings || []).flatMap(booking => {
      if (onlyEmail && emailKey(booking.email) !== onlyEmail) return [];
      if (!bookingBelongsToEvent(booking, event) || !booking.id || cancelled(booking.status) || cancelled(booking.paymentStatus) || booking.isTest) return [];
      const order = orders.get(String(booking.sourceOrderId || ''));
      if (booking.sourceOrderId && (!order || order.isTest || order.paymentStatus !== 'paid' || cancelled(order.status))) return [];
      const ticket = booking.tickets?.find(row => row.status === 'checked_in');
      const email = emailKey(booking.email);
      return ticket && safeEmail(email) ? [{ booking, email, ticketId: ticket.id }] : [];
    });
  }

  function marketingConsent(state, db, email, booking, time) {
    const { meta, user } = prefer(db, email, booking);
    const optedOutAt = state.optOut[hash(email)] || 0;
    const consentAt = Date.parse(meta.marketingConsentAt || '');
    if (user?.accountDisabledAt || user?.disabled || user?.disabledAt || booking.marketingConsent === false || meta.marketingConsent === false ||
        (optedOutAt && !(meta.marketingConsent === true && consentAt > optedOutAt))) return null;
    if (meta.marketingConsent === true && Number.isFinite(consentAt) && consentAt <= time) {
      return { basis: 'express', at: iso(consentAt), source: meta.marketingConsentSource || 'account' };
    }
    return null;
  }

  function eligible(state, db, event, time, onlyEmail = '') {
    const rows = new Map();
    const eventKey = String(event.uid || event.id);
    for (const attendee of attendance(db, event, time, onlyEmail)) {
      const { user, locale } = prefer(db, attendee.email, attendee.booking);
      if (state.reviewOptOut[hash(attendee.email)] || user?.accountDisabledAt || user?.disabled || user?.disabledAt) continue;
      const id = hash(JSON.stringify([eventKey, attendee.email])).slice(0, 40);
      if (rows.has(id)) continue;
      rows.set(id, {
        id, eventKey, eventId: String(event.id), title: titleFor(event, 'fr'), titleEn: titleFor(event, 'en'),
        email: attendee.email, name: sanitize(attendee.booking.name, 120), bookingId: String(attendee.booking.id),
        ticketId: String(attendee.ticketId || ''), locale
      });
    }
    return rows;
  }

  function queue(state, row, source, dueAt, time) {
    state.jobs[row.id] = { ...row, source, dueAt, createdAt: time, nextAt: dueAt,
      status: 'pending', attempts: 0, attemptHistory: [], generation: 0 };
  }

  function sign(purpose, value) {
    return crypto.createHmac('sha256', config.secret).update(`${purpose}:${value}`).digest('base64url');
  }

  function linkToken(id, purpose) {
    return `${id}.${sign(purpose, id)}`;
  }

  function checkToken(token, purpose) {
    if (config.secret.length < 32 || typeof token !== 'string' || !/^[a-f0-9]{40}\.[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const id = token.slice(0, 40);
    return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(linkToken(id, purpose))) ? id : null;
  }

  function engagementAllowed(state, db, job, time) {
    const meta = db.crmCustomers?.[job.email];
    const optOut = job.campaignId ? state.optOut : state.reviewOptOut;
    const consentAt = Date.parse(meta?.emailEngagementConsentAt || '');
    return meta?.emailEngagementConsent === true && Number.isFinite(consentAt) && consentAt <= time &&
      consentAt >= (optOut[hash(job.email)] || 0);
  }

  function message(row, { preview = false, test = false, previewSite = config.site, copy = row.copy } = {}) {
    const campaign = Boolean(row.campaignId);
    const site = previewSite;
    const path = `${site}/avis?lang=${row.locale}#`;
    const openUrl = !preview && row.trackEngagement ? site + '/api/event-reviews/open/' + linkToken(row.id, 'email-open') + '.gif' : '';
    const reviewUrl = path + (preview ? 'preview=1' : 'token=' + linkToken(row.id, 'review'));
    const unsubscribePurpose = campaign ? 'unsubscribe' : 'review-unsubscribe';
    const unsubscribeUrl = path + (campaign ? 'unsubscribe=1&' : 'unsubscribe=review&') +
      (preview ? 'preview=1' : 'token=' + linkToken(row.id, unsubscribePurpose));
    return renderEmail({
      locale: row.locale, name: row.name.split(/\s+/)[0], eventTitle: row.locale === 'en' ? row.titleEn : row.title,
      site, contact: config.contact, socials: config.socials,
      address: config.address || (row.locale === 'en' ? 'Business mailing address' : 'Adresse postale de l’entreprise'),
      reviewUrl, unsubscribeUrl, openUrl, copy, campaign, test
    });
  }

  function followUpCopy(state) {
    return { fr: normalizeCopy(state.templates?.fr) || templates.fr, en: normalizeCopy(state.templates?.en) || templates.en };
  }

  function preview(locale, site, test = false, custom) {
    const copy = custom === undefined ? followUpCopy(store.read())[locale] : normalizeCopy(custom);
    if (!copy) return null;
    return message({ locale, name: 'Camille', title: sampleEvent.title, titleEn: titleFor(sampleEvent, 'en') },
      { preview: true, test, previewSite: site, copy });
  }

  function saveTemplates(input, actor) {
    const state = store.read();
    if (input?.revision !== (state.templatesRevision || 0)) return { result: 'changed' };
    const fr = normalizeCopy(input.copy?.fr), en = normalizeCopy(input.copy?.en);
    if (!fr || !en) return { result: 'fields' };
    state.templates = { fr, en };
    state.templatesRevision = (state.templatesRevision || 0) + 1;
    state.templatesUpdatedBy = actor;
    store.write(state);
    return { result: 'saved' };
  }

  function endedEvent(db, id, time) {
    return (db.events || []).find(event => String(event.id) === String(id) && !cancelled(event.status) && eventEndMs(event) <= time);
  }

  function campaignRecipient(state, db, campaign, time, email, event, booking) {
    if (!safeEmail(email)) return null;
    const { user, locale } = prefer(db, email, booking);
    const consent = marketingConsent(state, db, email, booking || {}, time);
    if (consent?.basis !== 'express' || !campaign.copy[locale]) return null;
    return {
      id: hash(JSON.stringify(['campaign', campaign.id, email])).slice(0, 40),
      campaignId: campaign.id, campaignName: campaign.name, eventId: campaign.eventId,
      title: event ? titleFor(event, 'fr') : '', titleEn: event ? titleFor(event, 'en') : '',
      email, locale, consent, name: sanitize(booking?.name || user?.name || db.crmCustomers?.[email]?.marketingConsentName, 120)
    };
  }

  function campaignRecipients(state, db, campaign, time, email = '') {
    if (campaign.audience === 'event') {
      const event = endedEvent(db, campaign.eventId, time);
      if (!event) return [];
      const rows = new Map();
      for (const attendee of attendance(db, event, time, email)) {
        if (rows.has(attendee.email)) continue;
        const row = campaignRecipient(state, db, campaign, time, attendee.email, event, attendee.booking);
        if (row) rows.set(attendee.email, row);
      }
      return [...rows.values()];
    }
    return (email ? [email] : Object.keys(db.crmCustomers || {}).filter(key => db.crmCustomers[key]?.marketingConsent === true))
      .map(key => campaignRecipient(state, db, campaign, time, key, null, null)).filter(Boolean);
  }

  function campaignById(state, id) {
    return /^[a-f0-9-]{36}$/.test(String(id)) ? state.campaigns[id] : null;
  }

  function saveCampaign(id, input, actor) {
    const state = store.read();
    const previous = id ? campaignById(state, id) : null;
    if (id && (!previous || previous.status !== 'draft' || previous.revision !== input?.revision)) return { result: 'changed' };
    const draft = campaignInput(input);
    const time = now();
    if (!draft || (draft.audience === 'event' && !endedEvent(readDb(), draft.eventId, time))) return { result: 'fields' };
    const campaign = { ...draft, id: previous?.id || crypto.randomUUID(), revision: (previous?.revision || 0) + 1,
      status: 'draft', changedBy: actor, updatedAt: time };
    state.campaigns[campaign.id] = campaign;
    store.write(state);
    return { result: 'saved', id: campaign.id };
  }

  function campaignPreview(id, locale, site, test = false) {
    const campaign = campaignById(store.read(), id);
    if (!campaign?.copy[locale]) return null;
    const event = campaign.eventId ? endedEvent(readDb(), campaign.eventId, now()) : null;
    return message({ campaignId: campaign.id, locale, name: 'Camille',
      title: event ? titleFor(event, 'fr') : '', titleEn: event ? titleFor(event, 'en') : '' },
    { preview: true, test, previewSite: site, copy: campaign.copy[locale] });
  }

  function campaignSelection(id, requestedPage, ticket, method, actor) {
    const state = store.read(), campaign = campaignById(state, id);
    if (!campaign || campaign.status !== 'draft') return { result: 'changed' };
    const db = readDb(), time = now();
    if (campaign.eventId && !endedEvent(db, campaign.eventId, time)) return { result: 'event' };
    const rows = campaignRecipients(state, db, campaign, time).sort((a, b) => a.email.localeCompare(b.email));
    const fingerprint = sign('campaign-recipients', JSON.stringify([campaign.id, campaign.revision,
      rows.map(row => [row.id, row.locale, row.name, row.consent, row.title, row.titleEn])]));
    if (method === 'queue') {
      if (config.mode === 'off') return { result: 'disabled' };
      if (!rows.length || !ticket || ticket !== fingerprint) return { result: 'changed' };
      for (const row of rows) queue(state, row, 'campaign', time, time);
      Object.assign(campaign, { status: 'queued', queuedAt: time, queuedBy: actor, recipientCount: rows.length });
      store.write(state);
      return { result: 'queued', count: rows.length };
    }
    return { result: 'preview', fingerprint, count: rows.length,
      recipients: page(rows.map(({ name, email, locale }) => ({ name, email, locale })), requestedPage, 50) };
  }

  function manualRecipients(state, db, event, time) {
    return [...eligible(state, db, event, time).values()].map(row => {
      const job = state.jobs[row.id];
      const canQueue = !job || (job.status === 'pending' && !job.attempts) || (job.status === 'skipped' && !job.attempts);
      return { ...row, status: job?.status || 'new', canQueue };
    }).sort((a, b) => a.email.localeCompare(b.email));
  }

  function selection(id, ticket, method) {
    const state = store.read(), db = readDb(), time = now();
    const event = endedEvent(db, id, time);
    if (!event) return { result: 'event' };
    const rows = manualRecipients(state, db, event, time);
    const sendable = rows.filter(row => row.canQueue);
    const fingerprint = sign('recipients', JSON.stringify(sendable.map(row => [row.id, row.locale, row.name, row.bookingId, row.ticketId])));
    if (method === 'queue') {
      if (config.mode === 'off') return { result: 'disabled' };
      if (!ticket || ticket !== fingerprint) return { result: 'changed' };
      for (const row of sendable) {
        const { canQueue, status, ...recipient } = row;
        queue(state, recipient, 'manual', time, time);
      }
      if (sendable.length) store.write(state);
      return { result: 'queued', count: sendable.length };
    }
    return {
      result: 'preview', fingerprint, count: sendable.length,
      rows: rows.map(({ name, email, locale, status, canQueue }) => ({ name, email, locale, status, canQueue }))
    };
  }

  function schedule(state, db, time) {
    if (!state.settings.enabled || config.mode === 'off') return false;
    let changed = false;
    for (const event of db.events || []) {
      const end = eventEndMs(event);
      const due = end + state.settings.delayHours * HOUR;
      if (!Number.isFinite(end) || end > time || due < state.settings.enabledAt) continue;
      for (const row of eligible(state, db, event, time).values()) {
        const job = state.jobs[row.id];
        if (!job || (job.status === 'skipped' && !job.attempts)) {
          queue(state, row, 'auto', due, time);
          changed = true;
        } else if (job.source === 'auto' && job.status === 'pending' && !job.attempts && job.dueAt !== due) {
          Object.assign(job, { dueAt: due, nextAt: due });
          changed = true;
        }
      }
    }
    return changed;
  }

  function refreshJob(state, db, job, time) {
    if (job.campaignId) {
      const campaign = campaignById(state, job.campaignId);
      return campaign && campaignRecipients(state, db, campaign, time, job.email)[0];
    }
    const event = endedEvent(db, job.eventId, time);
    if (!event) return null;
    return eligible(state, db, event, time, job.email).get(job.id);
  }

  function retry(id) {
    if (config.mode === 'off') return 'disabled';
    const state = store.read(), job = state.jobs[id], time = now();
    if (!job || job.status !== 'failed' || job.locked || !canRetry(job, time) || !refreshJob(state, readDb(), job, time)) return 'unavailable';
    if (!job.uncertain) {
      job.firstAttemptAt = null;
      job.requestHash = null;
      job.generation++;
    }
    Object.assign(job, { source: 'manual', status: 'pending', nextAt: time, failures: 0 });
    store.write(state);
    return 'queued';
  }

  function canRetry(job, time) {
    return !job.uncertain || time - job.firstAttemptAt < RETRY_WINDOW;
  }

  async function tick() {
    if (processing || config.mode === 'off') return;
    processing = true;
    try {
      let state = store.read();
      if (schedule(state, readDb(), now())) store.write(state);
      for (let count = 0; count < 30; count++) {
        state = store.read();
        const time = now();
        const job = Object.values(state.jobs)
          .filter(row => ['pending', 'sending'].includes(row.status) && row.nextAt <= time &&
            (row.source !== 'auto' || state.settings.enabled))
          .sort((a, b) => a.nextAt - b.nextAt)[0];
        if (!job) break;
        const row = refreshJob(state, readDb(), job, time);
        if (!row) {
          job.status = job.uncertain ? 'failed' : 'skipped';
          job.error = job.uncertain ? 'eligibility_changed_uncertain' : 'ineligible';
          store.write(state);
          continue;
        }
        if (job.source === 'auto' && !job.attempts) {
          const event = endedEvent(readDb(), job.eventId, time);
          const due = eventEndMs(event) + state.settings.delayHours * HOUR;
          if (due < state.settings.enabledAt) {
            Object.assign(job, { status: 'skipped', error: 'before_automation' });
            store.write(state);
            continue;
          }
          if (time < due) {
            Object.assign(job, { dueAt: due, nextAt: due });
            store.write(state);
            continue;
          }
        }
        if (job.firstAttemptAt == null) {
          Object.assign(job, row);
          job.copy = job.campaignId ? state.campaigns[job.campaignId].copy[job.locale] : followUpCopy(state)[job.locale];
          job.trackEngagement = config.mode === 'live' && engagementAllowed(state, readDb(), job, time);
        }
        if (job.trackEngagement && !engagementAllowed(state, readDb(), job, time) && job.firstAttemptAt != null) {
          Object.assign(job, { status: 'failed', error: 'delivery_unknown', locked: true });
          store.write(state);
          continue;
        }
        const mail = message(job);
        const requestHash = hash(JSON.stringify(mail));
        if (!canRetry(job, time) || (job.uncertain && job.requestHash !== requestHash)) {
          Object.assign(job, { status: 'failed', error: 'delivery_unknown', locked: true });
          store.write(state);
          continue;
        }
        job.firstAttemptAt ??= time;
        job.requestHash = requestHash;
        job.status = 'sending';
        job.nextAt = time + 60_000;
        job.uncertain = true;
        job.attempts++;
        job.lastAttemptAt = time;
        const key = `arty-post-event/${job.id}/${job.generation}`;
        job.attemptHistory.push({ at: time, status: 'sending' });
        store.write(state);
        let result;
        try {
          result = config.mode === 'simulate' ? { status: 'sent', id: 'simulated', simulated: true } :
            await deliver({ ...mail, to: job.email, idempotencyKey: key });
        } catch {
          result = { status: 'failed', deliveryUncertain: true };
        }
        state = store.read();
        const saved = state.jobs[job.id];
        const attempt = saved.attemptHistory.at(-1);
        attempt.status = result.status === 'sent' ? 'sent' : 'failed';
        attempt.completedAt = now();
        if (result.status === 'sent') {
          Object.assign(saved, { status: 'sent', sentAt: now(), providerId: result.id || '', uncertain: false,
            simulated: result.simulated === true, error: '' });
        } else {
          saved.failures = (saved.failures || 0) + 1;
          const priorUncertain = saved.attemptHistory.slice(0, -1).some(attempt => attempt.uncertain || attempt.status === 'sending');
          attempt.uncertain = result.deliveryUncertain !== false;
          saved.uncertain = priorUncertain || attempt.uncertain;
          saved.error = saved.uncertain ? 'delivery_uncertain' : 'provider_rejected';
          if (Number.isInteger(result.providerStatus)) attempt.providerStatus = result.providerStatus;
          saved.nextAt = now() + (2 ** (saved.failures - 1)) * 5 * 60_000;
          saved.status = saved.failures < 3 && result.retryable !== false && canRetry(saved, saved.nextAt) ? 'pending' : 'failed';
        }
        store.write(state);
        if (saved.campaignId && config.mode === 'live') await pace();
      }
    } catch (error) {
      onError('Arty post-event worker:', error.message);
    } finally {
      processing = false;
    }
  }

  function start() {
    if (timer || config.mode === 'off') return;
    timer = setInterval(() => void tick(), 60_000);
    timer.unref();
    void tick();
  }

  function settings(enabled, delayHours, changedBy) {
    const state = store.read();
    if (typeof enabled !== 'boolean' || !Number.isSafeInteger(delayHours) || delayHours < 1 || delayHours > 720) return null;
    if (enabled && config.mode === 'off') return null;
    state.settings = { enabled, delayHours, enabledAt: enabled && !state.settings.enabled ? now() : state.settings.enabledAt,
      updatedAt: now(), changedBy };
    store.write(state);
    return state.settings;
  }

  function linkedReview(state, token) {
    const id = checkToken(token, 'review');
    const job = id && state.jobs[id];
    if (!job || job.campaignId || !job.attempts || now() >= (job.sentAt ?? job.firstAttemptAt) + REVIEW_WINDOW) return null;
    if (!state.reviews[id]) {
      const db = readDb(), event = endedEvent(db, job.eventId, now());
      if (!attendance(db, event, now()).some(attendee => attendee.email === job.email) ||
          String(event.uid || event.id) !== job.eventKey) return null;
    }
    return job;
  }

  function observe(state, job, field) {
    const time = now();
    if (!job?.trackEngagement || job[field] || !job.attempts ||
        time >= (job.sentAt ?? job.firstAttemptAt) + REVIEW_WINDOW ||
        !engagementAllowed(state, readDb(), job, time)) return;
    job[field] = time;
    return true;
  }

  function observeOpen(token) {
    const id = checkToken(token, 'email-open');
    if (!id) return;
    const state = store.read();
    if (observe(state, state.jobs[id], 'emailOpenedAt')) store.write(state);
  }

  function review(token, input) {
    const state = store.read(), job = linkedReview(state, token);
    if (!job) return { result: 'invalid' };
    const details = { title: job.locale === 'en' ? job.titleEn : job.title, locale: job.locale };
    if (input === undefined && observe(state, job, 'reviewOpenedAt')) store.write(state);
    if (state.reviews[job.id]) return { result: 'complete', ...details };
    if (input === undefined) return { result: 'open', ...details };
    const { rating, comment, permission } = input;
    if (!Number.isSafeInteger(rating) || rating < 1 || rating > 5 ||
        (comment !== undefined && (typeof comment !== 'string' || comment.length > 1000)) ||
        (permission !== undefined && typeof permission !== 'boolean')) return { result: 'fields' };
    observe(state, job, 'reviewOpenedAt');
    state.reviews[job.id] = { id: job.id, rating, comment: (comment || '').trim(), permission: permission === true,
      approved: false, submittedAt: now() };
    store.write(state);
    return { result: 'saved', ...details };
  }

  function unsubscribe(token) {
    const reviewId = checkToken(token, 'review-unsubscribe');
    const id = reviewId || checkToken(token, 'unsubscribe');
    const state = store.read(), job = id && state.jobs[id];
    if (!job || !job.attempts || (reviewId && job.campaignId)) return null;
    const key = hash(job.email), time = now();
    // Old follow-up emails used the marketing unsubscribe link. Honour either preference for those links.
    if (!job.campaignId) state.reviewOptOut[key] = time;
    if (!reviewId) state.optOut[key] = time;
    store.write(state);
    return { email: job.email, locale: job.locale, marketing: !reviewId };
  }

  function approve(id, approved, actor) {
    if (!/^[a-f0-9]{40}$/.test(id)) return false;
    const state = store.read(), row = state.reviews[id];
    if (typeof approved !== 'boolean' || !row || (approved && !row.permission)) return false;
    Object.assign(row, { approved, moderatedAt: now(), moderatedBy: actor });
    store.write(state);
    return true;
  }

  function summaries(rows) {
    const distribution = [0, 0, 0, 0, 0];
    for (const row of rows) distribution[row.rating - 1]++;
    const count = rows.length;
    return { count, average: count ? rows.reduce((sum, row) => sum + row.rating, 0) / count : null, distribution };
  }

  function page(rows, requestedPage, size) {
    const pages = Math.max(1, Math.ceil(rows.length / size));
    const number = Math.max(1, Math.min(pages, Number.parseInt(requestedPage, 10) || 1));
    return { rows: rows.slice((number - 1) * size, number * size), page: number, pages, total: rows.length };
  }

  function dashboard(query, locale) {
    const state = store.read(), db = readDb(), time = now();
    const events = (db.events || []).filter(event => endedEvent({ events: [event] }, event.id, time)).map(event => ({
      id: String(event.id), title: titleFor(event, locale), date: event.date
    })).sort((a, b) => b.date.localeCompare(a.date));
    const eventTitles = new Map(events.map(event => [event.id, event.title]));
    const needle = sanitize(query.q, 180).toLocaleLowerCase();
    const jobs = Object.values(state.jobs).map(job => ({
      id: job.id, eventId: job.eventId, title: job.campaignName || (locale === 'en' ? job.titleEn : job.title), email: job.email, name: job.name,
      campaignId: job.campaignId, tracking: job.trackEngagement === true, emailOpenedAt: job.emailOpenedAt, reviewOpenedAt: job.reviewOpenedAt,
      reviewSubmitted: Boolean(state.reviews[job.id]),
      locale: job.locale, source: job.source, status: job.status, attempts: job.attempts, dueAt: job.dueAt, sentAt: job.sentAt,
      lastAttemptAt: job.lastAttemptAt, simulated: job.simulated === true, canRetry: job.status === 'failed' && !job.locked && canRetry(job, time),
      error: job.error, providerId: job.providerId, attemptHistory: job.attemptHistory
    }));
    const filterEvents = [...events];
    for (const job of jobs) {
      if (!job.eventId || job.campaignId || eventTitles.has(job.eventId)) continue;
      eventTitles.set(job.eventId, job.title);
      filterEvents.push({ id: job.eventId, title: job.title, date: '' });
    }
    const jobMap = new Map(jobs.map(job => [job.id, job]));
    const reviews = Object.values(state.reviews).map(row => {
      const job = jobMap.get(row.id);
      return { ...row, title: job.title, eventId: job.eventId, name: job.name, email: job.email };
    });
    const eventMatches = row => !query.event || row.eventId === query.event;
    const matches = (row, extra = '') => !needle || [row.title, row.name, row.email, extra].join(' ').toLocaleLowerCase().includes(needle);
    const reviewRows = reviews.filter(row => eventMatches(row) && matches(row, row.comment) &&
      (!query.rating || String(row.rating) === query.rating) &&
      (!query.moderation || (row.approved ? 'approved' : row.permission ? 'consented' : 'private') === query.moderation));
    const deliveryRows = jobs.filter(row => eventMatches(row) && matches(row) &&
      (!query.campaign || row.campaignId === query.campaign) &&
      (!query.channel || (row.campaignId ? 'campaign' : 'follow-up') === query.channel) &&
      (!query.status || (row.status === 'sending' ? 'pending' : row.status) === query.status));
    const groups = new Map();
    for (const row of reviews) {
      const group = groups.get(row.eventId) || [];
      group.push(row);
      groups.set(row.eventId, group);
    }
    const counts = new Map();
    for (const job of jobs) {
      if (!job.campaignId) continue;
      const count = counts.get(job.campaignId) || { sent: 0, failed: 0, pending: 0, skipped: 0, opened: 0 };
      const status = job.status === 'sending' ? 'pending' : job.status;
      count[status]++;
      if (job.emailOpenedAt) count.opened++;
      counts.set(job.campaignId, count);
    }
    return {
      campaign: campaignById(state, query.draft) || null,
      campaigns: Object.values(state.campaigns).sort((a, b) => b.updatedAt - a.updatedAt)
        .map(({ id, name, status, updatedAt, recipientCount }) => ({ id, name, status, updatedAt, recipientCount, counts: counts.get(id) })),
      templateCopy: followUpCopy(state), templateRevision: state.templatesRevision || 0,
      settings: state.settings, mode: config.mode, testMode: config.testMode, events, filterEvents, summary: summaries(reviews.filter(eventMatches)),
      byEvent: [...groups].map(([id, rows]) => ({ id, title: eventTitles.get(id), ...summaries(rows) })).sort((a, b) => b.count - a.count),
      reviews: page(reviewRows.sort((a, b) => b.submittedAt - a.submittedAt), query.page, 20),
      deliveries: page(deliveryRows.sort((a, b) => (b.lastAttemptAt || b.dueAt) - (a.lastAttemptAt || a.dueAt)), query.page, 20)
    };
  }

  function publicReviews(locale, requestedPage) {
    const state = store.read();
    const rows = Object.values(state.reviews).filter(row => row.approved && row.permission).sort((a, b) => b.submittedAt - a.submittedAt)
      .map(({ id, rating, comment }) => {
        const job = state.jobs[id];
        return { rating, comment, title: locale === 'en' ? job.titleEn : job.title };
      });
    return page(rows, requestedPage, 15);
  }

  return {
    start, tick, settings, selection, retry, review, unsubscribe, approve, dashboard, publicReviews, preview, config,
    observeOpen, saveTemplates, saveCampaign, campaignSelection, campaignPreview,
    async sendTest(locale, email, campaignId) {
      if (config.testMode === 'off' || !config.testRecipients.has(email)) return 'disabled';
      const mail = campaignId ? campaignPreview(campaignId, locale, config.site, true) : preview(locale, config.site, true);
      if (!mail) return 'invalid';
      if (config.testMode === 'simulate') return 'simulated';
      const result = await deliver({ ...mail, to: email, idempotencyKey: `arty-post-event-test/${crypto.randomUUID()}` });
      return result.status === 'sent' ? 'sent' : 'failed';
    }
  };
}

module.exports = { createStore, createPostEventReviews, configFromEnv, emailKey, language };
