'use strict';

const emailKey = email => String(email || '').trim().toLowerCase();

function ownsMailbox(user) {
  return Boolean(user?.emailVerifiedAt || (user?.googleLinkedAt && !user.googleSubject));
}

function revokeAccountAccess(db, user) {
  db.sessions = (db.sessions || []).filter(session => session.userId !== user.id);
  db.passwordResetTokens = (db.passwordResetTokens || []).filter(reset => reset.userId !== user.id);
}

function verifyMailbox(db, user, at = new Date().toISOString()) {
  if (!ownsMailbox(user) && user.role !== 'admin') {
    user.password = '';
    user.linkedProviders = [];
    delete user.googleSubject;
    delete user.googleLinkedAt;
    revokeAccountAccess(db, user);
  }
  user.emailVerifiedAt ||= at;
  for (const request of db.eventRequests || []) {
    if (!request.userId && emailKey(request.email) === emailKey(user.email)) {
      request.userId = user.id;
      request.emailClaimedAt = at;
    }
  }
}

function staffGrantFor(db, user) {
  if (!ownsMailbox(user) || user.accountDisabledAt) return null;
  return (db.adminAccessGrants || []).find(grant =>
    grant.active !== false && emailKey(grant.email) === emailKey(user.email) &&
    ((grant.acceptedAt && grant.verifiedUserId === user.id) || (grant.verifiedUserId === undefined && user.role === 'staff'))
  ) || null;
}

module.exports = { ownsMailbox, revokeAccountAccess, verifyMailbox, staffGrantFor };
