'use strict';

const { emailKey } = require('./crm-access');

const kinds = ['company', 'contact', 'lead', 'opportunity'];
const workKinds = ['lead', 'opportunity'];
const priorities = ['cold', 'warm', 'hot'];
const stages = ['new', 'qualified', 'negotiation', 'won', 'lost'];
const relationship = ['prospect', 'active', 'partner', 'inactive'];
const choices = {
  language: ['fr', 'en'], priority: priorities, stage: stages, relationship,
  potential: ['low', 'medium', 'high'], method: ['email', 'phone', 'meeting'],
  consent: ['unknown', 'opted_in', 'opted_out'],
};
const fields = {
  company: ['industry','category','website','address','phone','email','social','language','source','tags','relationship','potential','notes'],
  contact: ['firstName','lastName','title','decisionRole','email','phone','method','language','consent','consentOn','consentSource','doNotContact','source','notes'],
  lead: ['email','phone','interest','priority','stage','qualification','amountCents','closeOn','probability','nextAction','followUpOn','source','reason','notes','tags'],
  opportunity: ['interest','priority','stage','qualification','amountCents','closeOn','probability','nextAction','followUpOn','source','reason','notes','tags'],
};

class SalesError extends Error {
  constructor(status, en, fr) {
    super(en);
    this.status = status;
    this.fr = fr;
  }
}

function invalid() {
  throw new SalesError(400, 'Check the record fields and try again.', 'Vérifiez les champs du dossier et réessayez.');
}

function missing() {
  throw new SalesError(404, 'Record unavailable.', 'Dossier inaccessible.');
}

function conflict(en, fr) {
  throw new SalesError(409, en, fr);
}

function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value;
}

function text(value, max = 180) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) invalid();
  return value.trim();
}

function nameKey(value) {
  return String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function date(value) {
  if (!value) return '';
  const check = new Date(value + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(+check) || check.toISOString().slice(0, 10) !== value) invalid();
  return value;
}

function uuid(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) invalid();
  return value.toLowerCase();
}

function number(value, max) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) invalid();
  return value;
}

function url(value) {
  if (!value) return '';
  let parsed;
  try { parsed = new URL(value); }
  catch { invalid(); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) invalid();
  return parsed.href;
}

function validateField(key, value) {
  if (key === 'amountCents') return value === null ? null : number(value, 100000000000);
  if (key === 'probability') return value === null ? null : number(value, 100);
  if (key === 'doNotContact') {
    if (typeof value !== 'boolean') invalid();
    return value;
  }
  if (key === 'tags' || key === 'social') {
    if (!Array.isArray(value) || value.length > (key === 'tags' ? 20 : 5)) invalid();
    return [...new Set(value.map(item => key === 'tags' ? text(item, 50) : url(text(item, 500))).filter(Boolean))];
  }
  const clean = text(value, ['notes', 'qualification'].includes(key) ? 4000 : key === 'email' ? 240 : key === 'website' ? 500 : 180);
  if (Object.hasOwn(choices, key) && clean && !choices[key].includes(clean)) invalid();
  if (['closeOn','followUpOn','consentOn'].includes(key)) return date(clean);
  if (key === 'website') return url(clean);
  if (key === 'email') {
    if (clean && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) invalid();
    return emailKey(clean);
  }
  return clean;
}

function cleanRecord(kind, input, existing = {}) {
  if (!kinds.includes(kind)) invalid();
  const raw = Object.hasOwn(input, 'details') ? object(input.details) : {};
  const details = { ...existing.details };
  for (const key of fields[kind]) {
    if (Object.hasOwn(raw, key)) details[key] = validateField(key, raw[key]);
  }
  const name = kind === 'contact'
    ? [details.firstName, details.lastName].filter(Boolean).join(' ').trim()
    : Object.hasOwn(input, 'name') ? text(input.name) : existing.name;
  if (!name || name.length > 180) invalid();
  if (kind === 'company') details.relationship ||= 'prospect';
  if (kind === 'contact') {
    details.consent ||= 'unknown';
    if (details.consent === 'opted_in' && (!details.consentOn || !details.consentSource)) invalid();
    if (details.consent === 'opted_out') details.doNotContact = true;
  }
  if (workKinds.includes(kind)) {
    details.priority ||= 'warm';
    details.stage ||= 'new';
    if (['won', 'lost'].includes(details.stage) && !details.reason) {
      throw new SalesError(400, 'Enter a reason for closing this record.', 'Saisissez le motif de clôture de ce dossier.');
    }
    if (details.followUpOn && !details.nextAction) {
      throw new SalesError(400, 'Enter a next action for the follow-up date.', 'Indiquez une prochaine action pour cette date de suivi.');
    }
  }
  details.nameKey = nameKey(name);
  details.domainKey = details.website ? new URL(details.website).hostname.replace(/^www\./, '') : '';
  details.phoneKey = String(details.phone || '').replace(/\D/g, '');
  return { name, details };
}

function revision(input, row, key = 'revision') {
  if (number(input[key], 2147483647) !== row.revision) {
    conflict('This record changed. Reopen it and try again.', 'Ce dossier a changé. Rouvrez-le et réessayez.');
  }
}

function duplicate(a, b) {
  const x = a.details, y = b.details;
  const same = key => Boolean(x[key] && x[key] === y[key]);
  if (a.kind === 'company') return same('domainKey') || same('nameKey');
  if (a.kind === 'contact') return same('email') || (same('nameKey') && (same('phoneKey') || Boolean(a.company_id && a.company_id === b.company_id)));
  return same('nameKey') && (same('email') || (a.company_id && a.company_id === b.company_id) || (a.contact_id && a.contact_id === b.contact_id));
}

module.exports = { SalesError, kinds, workKinds, cleanRecord, duplicate, object, text, uuid, date, nameKey, number, revision, invalid, missing, conflict };
