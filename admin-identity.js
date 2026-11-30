'use strict';

const { ownsMailbox } = require('./account-ownership');
const VERIFIED_ADMIN_EMAILS = ['info@creationarty.com'];
const normalizeEmail = email => String(email || '').trim().toLowerCase();

function canPromoteAdmin(db, user) {
  const email = normalizeEmail(user.email);
  if (!(db.adminEmails || []).some(value => normalizeEmail(value) === email)) return false;
  return user.role === 'admin' || ownsMailbox(user);
}

function isFullAdmin(db, user) {
  return Boolean(user && (user.role === 'admin' || canPromoteAdmin(db, user)));
}

module.exports = { VERIFIED_ADMIN_EMAILS, canPromoteAdmin, isFullAdmin };
