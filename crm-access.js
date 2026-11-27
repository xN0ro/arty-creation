'use strict';

function emailKey(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeTeamId(value) {
  if (typeof value !== 'string') return null;
  const id = value.trim().toLowerCase();
  return id === '' || /^[a-z0-9][a-z0-9_-]{0,47}$/.test(id) ? id : null;
}

function verifiedAccount(user) {
  return Boolean(user?.emailVerifiedAt || user?.googleLinkedAt || user?.provider === 'google');
}

function findActiveGrant(db, email) {
  const key = emailKey(email);
  return key ? (db.adminAccessGrants || []).find(grant => grant.active !== false && emailKey(grant.email) === key) || null : null;
}

function activeStaffGrant(db, user) {
  if (!user || user.accountDisabledAt || !verifiedAccount(user)) return null;
  const grant = findActiveGrant(db, user.email);
  if (grant?.userId != null && String(grant.userId) !== String(user.id)) return null;
  return grant;
}

function has(actor, permission) {
  return actor?.role === 'admin' || (actor?.role === 'staff' && actor.permissions?.includes(permission));
}

function salesPeople(db) {
  const rows = [];
  for (const user of db.users || []) {
    if (user.id == null || !emailKey(user.email) || user.accountDisabledAt) continue;
    const administrator = user.role === 'admin' || (verifiedAccount(user) && (db.adminEmails || []).includes(emailKey(user.email)));
    if (administrator) {
      rows.push({ id: String(user.id), email: emailKey(user.email), name: user.name || user.email, role: 'admin', teamId: '' });
      continue;
    }
    const grant = activeStaffGrant(db, user);
    if (grant?.permissions?.includes('leads')) {
      rows.push({ id: String(user.id), email: emailKey(user.email), name: grant.name || user.name || user.email, role: 'staff', teamId: normalizeTeamId(grant.crmTeamId) || '' });
    }
  }
  return rows;
}

function forActor(db, actor) {
  const all = actor?.role === 'admin';
  const staff = actor?.role === 'staff';
  const ownId = String(actor?.userId ?? '');
  const ownEmail = emailKey(actor?.email);
  const user = staff ? (db.users || []).find(item => String(item.id) === ownId) : null;
  const grant = user ? activeStaffGrant(db, user) : null;
  const teamId = grant?.permissions?.includes('crm_manager') ? normalizeTeamId(grant.crmTeamId) || '' : '';
  const people = all || teamId ? salesPeople(db).filter(person => all || person.teamId === teamId) : [];
  const ids = new Set(people.map(person => person.id));
  const emails = new Set(people.map(person => person.email));
  if (staff && ownId) ids.add(ownId);
  if (staff && ownEmail) emails.add(ownEmail);

  return {
    all,
    canAssign: all || Boolean(teamId),
    people,
    owns(record = {}) {
      if (all) return true;
      if (record.ownerUserId != null && record.ownerUserId !== '') return ids.has(String(record.ownerUserId));
      return emails.has(emailKey(record.owner));
    },
    assignee(value) {
      if (typeof value !== 'string') return undefined;
      const email = emailKey(value);
      return email ? people.find(person => person.email === email) : all ? null : undefined;
    },
  };
}

function customerAssignments(db, scope) {
  return Object.fromEntries(Object.entries(db.crmCustomerAssignments || {}).filter(([, assignment]) =>
    assignment && assignment.ownerUserId != null && assignment.ownerUserId !== '' && scope.owns(assignment)));
}

function canManageCustomerAccount(db, actor, email) {
  const scope = forActor(db, actor);
  if (scope.all) return true;
  const key = emailKey(email), assignment = customerAssignments(db, scope)[key];
  return Boolean(assignment?.accountUserId != null && has(actor, 'account_management') &&
    (db.users || []).some(user => String(user.id) === String(assignment.accountUserId) && emailKey(user.email) === key));
}

module.exports = { emailKey, normalizeTeamId, verifiedAccount, findActiveGrant, activeStaffGrant, has, forActor, salesPeople, customerAssignments, canManageCustomerAccount };
