'use strict';

const VERIFIED_ADMIN_EMAILS = ['info@creationarty.com'];
const normalizeEmail = email => String(email || '').trim().toLowerCase();

function canPromoteAdmin(db, user) {
  const email = normalizeEmail(user.email);
  if (!(db.adminEmails || []).some(value => normalizeEmail(value) === email)) return false;
  return !VERIFIED_ADMIN_EMAILS.includes(email) || user.role === 'admin' ||
    Boolean(user.emailVerifiedAt || user.googleLinkedAt || user.provider === 'google');
}

function isFullAdmin(db, user) {
  return Boolean(user && (user.role === 'admin' || canPromoteAdmin(db, user)));
}

module.exports = { VERIFIED_ADMIN_EMAILS, canPromoteAdmin, isFullAdmin };
