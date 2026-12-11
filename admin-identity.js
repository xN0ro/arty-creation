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

// The exact owner-approved Workspace rename preserves the original account.
const OWNER_RENAME={from:'info@creationarty.com',to:'naira.berujanyan@creationarty.com'};
function adminEmails(db){
  const values=[...(Array.isArray(db.adminEmails)?db.adminEmails:[]),...VERIFIED_ADMIN_EMAILS].map(normalizeEmail);
  if(db.artyOwnerRename?.from===OWNER_RENAME.from&&db.artyOwnerRename?.to===OWNER_RENAME.to)
    return [...new Set(values.filter(email=>email!==OWNER_RENAME.from))];
  return [...new Set(values)];
}
function migrateOwner(db,user,claims,authenticated=false){
  if(!user||normalizeEmail(user.email)!==OWNER_RENAME.from||normalizeEmail(claims.email)!==OWNER_RENAME.to||
      claims.hostedDomain!=='creationarty.com'||!claims.authoritative||!claims.sub||user.accountDisabledAt||
      !ownsMailbox(user)||!isFullAdmin(db,user))return false;
  if(user.googleSubject?user.googleSubject!==claims.sub:!authenticated)return false;
  if(db.users.some(row=>row.id!==user.id&&(normalizeEmail(row.email)===OWNER_RENAME.to||row.googleSubject===claims.sub)))return false;
  const now=new Date().toISOString();
  user.email=OWNER_RENAME.to;user.name='Naira Berujanyan';user.role='admin';user.emailVerifiedAt=now;
  db.adminEmails=[...new Set([...(db.adminEmails||[]).map(normalizeEmail).filter(email=>email!==OWNER_RENAME.from),OWNER_RENAME.to])];
  db.artyOwnerRename={...OWNER_RENAME,userId:user.id,at:now};
  for(const row of [...(db.eventRequests||[]),...(db.crmLeads||[]),...(db.contactRequests||[])]){
    if(row.crm&&(String(row.crm.ownerUserId??'')===String(user.id)||(!row.crm.ownerUserId&&normalizeEmail(row.crm.owner)===OWNER_RENAME.from))){
      row.crm.owner=OWNER_RENAME.to;row.crm.ownerUserId=user.id;
    }
  }
  for(const row of Object.values(db.crmCustomerAssignments||{})){
    if(row&&(String(row.ownerUserId??'')===String(user.id)||(!row.ownerUserId&&normalizeEmail(row.owner)===OWNER_RENAME.from))){
      row.owner=OWNER_RENAME.to;row.ownerUserId=user.id;
    }
  }
  for(const ticket of db.supportRequests||[])if(normalizeEmail(ticket.assignedTo)===OWNER_RENAME.from)ticket.assignedTo=OWNER_RENAME.to;
  for(const grant of db.adminAccessGrants||[])if(normalizeEmail(grant.email)===OWNER_RENAME.from&&String(grant.verifiedUserId)===String(user.id))grant.email=OWNER_RENAME.to;
  db.passwordResetTokens=(db.passwordResetTokens||[]).filter(row=>String(row.userId)!==String(user.id));
  db.sessions=(db.sessions||[]).filter(row=>String(row.userId)!==String(user.id));
  return true;
}
module.exports = { VERIFIED_ADMIN_EMAILS, canPromoteAdmin, isFullAdmin, adminEmails, migrateOwner, OWNER_RENAME };
