'use strict';

const { randomUUID } = require('node:crypto');

function record(db, actor, action, target, details = {}) {
  db.crmAuditEvents ||= [];
  const event = {
    id: randomUUID(),
    at: new Date().toISOString(),
    actorUserId: actor?.userId == null ? null : String(actor.userId),
    action,
    target,
    details,
  };
  db.crmAuditEvents.push(event);
  return event;
}

function grantState(grant) {
  return {
    active: grant.active !== false,
    permissions: [...(grant.permissions || [])].sort(),
    crmTeamId: grant.crmTeamId || '',
  };
}

function assignmentChange(db, actor, target, previous, next) {
  const from = previous?.ownerUserId == null ? null : String(previous.ownerUserId);
  const to = next?.ownerUserId == null ? null : String(next.ownerUserId);
  // Legacy records may have an owner email without a stable user ID.
  const fromEmail = previous?.owner || '';
  const toEmail = next?.owner || '';
  if (from === to && fromEmail === toEmail) return;
  record(db, actor, 'assignment.changed', target, { from, to, fromEmail: from ? undefined : fromEmail, toEmail: to ? undefined : toEmail });
}

module.exports = { record, grantState, assignmentChange };
