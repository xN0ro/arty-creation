'use strict';

const { updateCustomerPreferences } = require('./crm-core');

const VERSION = '1';
const emailKey = value => String(value || '').trim().toLowerCase();

function disclosure(address, contact) {
  const mailingAddress = String(address || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  return mailingAddress && contact ? { version: VERSION, address: mailingAddress, contact } : null;
}

function capture(input, shownDisclosure, source, locale, name, reference) {
  if (input?.marketingConsent !== true || !shownDisclosure || input.marketingConsentVersion !== shownDisclosure.version) return null;
  return { ...shownDisclosure, source, locale, name: String(name || '').trim().slice(0, 120),
    reference: String(reference), at: new Date().toISOString() };
}

function record(db, rawEmail, evidence) {
  if (!evidence) return false;
  const email = emailKey(rawEmail);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return false;
  const previous = db.crmCustomers?.[email];
  if (Date.parse(previous?.marketingConsentAt) >= Date.parse(evidence.at)) return false;

  updateCustomerPreferences(db, email, { marketingConsent: true, marketingConsentSource: evidence.source }, email);
  Object.assign(db.crmCustomers[email], {
    marketingConsentAt: evidence.at,
    marketingConsentName: evidence.name,
    marketingConsentLocale: evidence.locale,
    marketingConsentEvidence: evidence
  });
  return true;
}

function completeOrder(db, order) {
  if (order.isTest || order.paymentStatus !== 'paid' || !order.marketingOptIn || order.marketingOptInProcessedAt) return;
  order.marketingOptInRecorded = record(db, order.customer?.email || order.guestEmail, order.marketingOptIn);
  order.marketingOptInProcessedAt = new Date().toISOString();
}

module.exports = { disclosure, capture, record, completeOrder };
