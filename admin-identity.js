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

// Only explicit, forward, owner-approved transitions are allowed. Never grant
// administrator access based solely on the new email or a Workspace domain.
const OWNER_RENAME={from:'info@creationarty.com',to:'naira.berujanyan@creationarty.com'};
const OWNER_EMAIL='naira@creationarty.com';
const APPROVED_RENAMES=Object.freeze([
  Object.freeze({...OWNER_RENAME}),
  Object.freeze({from:OWNER_RENAME.to,to:OWNER_EMAIL}),
  Object.freeze({from:OWNER_RENAME.from,to:OWNER_EMAIL}),
]);
function approvedRename(from,to){return APPROVED_RENAMES.find(row=>row.from===normalizeEmail(from)&&row.to===normalizeEmail(to));}
function retiredOwnerEmails(rename){
  if(!rename||!approvedRename(rename.from,rename.to))return [];
  return rename.to===OWNER_EMAIL?[OWNER_RENAME.from,OWNER_RENAME.to]:[OWNER_RENAME.from];
}
function adminEmails(db){
  const values=[...(Array.isArray(db.adminEmails)?db.adminEmails:[]),...VERIFIED_ADMIN_EMAILS].map(normalizeEmail);
  const retired=new Set(retiredOwnerEmails(db.artyOwnerRename));
  return [...new Set(values.filter(email=>!retired.has(email)))];
}
// A renamed identity that has not yet been linked must not silently create
// another customer account or bypass an existing owner's migration.
function ownerRenameNeedsLink(db,email,user){
  const target=normalizeEmail(email);
  return (db.users||[]).some(row=>row!==user&&approvedRename(row.email,target)&&isFullAdmin(db,row));
}
function migrateOwner(db,user,claims,authenticated=false){
  const rename=approvedRename(user?.email,claims?.email);
  if(!user||!rename||
      claims.hostedDomain!=='creationarty.com'||!claims.authoritative||!claims.sub||user.accountDisabledAt||
      !ownsMailbox(user)||!isFullAdmin(db,user))return false;
  if(user.googleSubject?user.googleSubject!==claims.sub:!authenticated)return false;
  if(db.users.some(row=>row.id!==user.id&&(normalizeEmail(row.email)===rename.to||row.googleSubject===claims.sub)))return false;
  const now=new Date().toISOString();
  user.email=rename.to;user.name='Naira Berujanyan';user.role='admin';user.emailVerifiedAt=now;
  db.adminEmails=[...new Set([...(db.adminEmails||[]).map(normalizeEmail).filter(email=>!retiredOwnerEmails(rename).includes(email)),rename.to])];
  db.artyOwnerRename={...rename,userId:user.id,at:now};
  for(const row of [...(db.eventRequests||[]),...(db.crmLeads||[]),...(db.contactRequests||[])]){
    if(row.crm&&(String(row.crm.ownerUserId??'')===String(user.id)||(!row.crm.ownerUserId&&normalizeEmail(row.crm.owner)===rename.from))){
      row.crm.owner=rename.to;row.crm.ownerUserId=user.id;
    }
  }
  for(const row of Object.values(db.crmCustomerAssignments||{})){
    if(row&&(String(row.ownerUserId??'')===String(user.id)||(!row.ownerUserId&&normalizeEmail(row.owner)===rename.from))){
      row.owner=rename.to;row.ownerUserId=user.id;
    }
  }
  for(const ticket of db.supportRequests||[])if(normalizeEmail(ticket.assignedTo)===rename.from)ticket.assignedTo=rename.to;
  for(const grant of db.adminAccessGrants||[])if(normalizeEmail(grant.email)===rename.from&&String(grant.verifiedUserId)===String(user.id))grant.email=rename.to;
  db.passwordResetTokens=(db.passwordResetTokens||[]).filter(row=>String(row.userId)!==String(user.id));
  db.sessions=(db.sessions||[]).filter(row=>String(row.userId)!==String(user.id));
  return true;
}
module.exports = { VERIFIED_ADMIN_EMAILS, canPromoteAdmin, isFullAdmin, adminEmails, migrateOwner, ownerRenameNeedsLink, OWNER_RENAME, OWNER_EMAIL };
