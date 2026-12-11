'use strict';
const {randomBytes}=require('node:crypto');
const {isFullAdmin}=require('./admin-identity');
const {staffGrantFor,ownsMailbox}=require('./account-ownership');
const permissions=['support','support_technical','support_billing'];
const departments=['info','support','technical','billing','orders','events','review'];
const names={info:'Arty Information',support:'Arty Customer Service',billing:'Arty Billing',orders:'Arty Orders',events:'Arty Events',marketing:'Arty Marketing',noreply:'Arty Security'};
const emailKey=value=>String(value||'').trim().toLowerCase();
const validEmail=value=>typeof value==='string'&&/^[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,24}$/i.test(value);
const domain=()=>String(process.env.ARTY_DEPARTMENT_EMAIL_DOMAIN||'creationarty.com').trim().toLowerCase();
const mailbox=()=>emailKey(process.env.ARTY_DEPARTMENT_MAILBOX_EMAIL||'naira.berujanyan@creationarty.com');
const routingEnabled=()=>process.env.ARTY_DEPARTMENT_EMAIL_ENABLED==='1'||process.env.ARTY_CRM_SYNTHETIC_REVIEW==='1';
const ingestEnabled=()=>routingEnabled()&&process.env.ARTY_DEPARTMENT_INGEST_ENABLED==='1'&&process.env.ARTY_CRM_SYNTHETIC_REVIEW!=='1'&&process.env.ARTY_CRM_MAIL_DISABLED!=='1';
function canonical(value){
  if(value==='contact')return 'info';
  if(value==='technical')return 'support';
  return Object.hasOwn(names,value)?value:'info';
}
function address(value){
  const key=canonical(value),configured=emailKey(process.env['EMAIL_'+key.toUpperCase()]);
  return validEmail(configured)&&configured.split('@')[1]===domain()?configured:key+'@'+domain();
}
function department(ticket={}){
  if(departments.includes(ticket.department))return ticket.department;
  const topic=emailKey(ticket.topic);
  if(['technique','technical','it'].includes(topic))return 'technical';
  if(topic==='paiement'||ticket.channel==='billing'||ticket.requestKind==='refund')return 'billing';
  if(['commande','livraison'].includes(topic)||ticket.channel==='orders'||ticket.orderId)return 'orders';
  if(topic==='événement'||ticket.channel==='events')return 'events';
  if(topic==='autre'||['contact','info'].includes(ticket.channel))return 'info';
  return 'support';
}
const channel=ticket=>canonical(department(ticket));
const permission=dep=>dep==='review'?'owner':dep==='technical'?'support_technical':dep==='billing'?'support_billing':'support';
const canEnter=actor=>actor?.role==='admin'||actor?.role==='staff'&&permissions.some(p=>actor.permissions?.includes(p));
const canSee=(actor,ticket)=>actor?.role==='admin'||actor?.role==='staff'&&department(ticket)!=='review'&&(
  actor.permissions?.includes(permission(department(ticket)))||
  !routingEnabled()&&!ticket.department&&actor.permissions?.includes('support')
);
const canWork=(actor,ticket)=>canSee(actor,ticket)&&(actor.role==='admin'||!ticket.assignedTo||emailKey(ticket.assignedTo)===emailKey(actor.email));
function assignees(db,dep){
  if(!departments.includes(dep))return [];
  return (db.users||[]).filter(user=>!user.accountDisabledAt&&ownsMailbox(user)&&
    (isFullAdmin(db,user)||dep!=='review'&&(staffGrantFor(db,user)?.permissions?.includes(permission(dep))||!routingEnabled()&&staffGrantFor(db,user)?.permissions?.includes('support'))))
    .map(user=>({email:emailKey(user.email),name:user.name||user.email}));
}
function outbound({sender,replyTo='info',legacyFrom,legacyReplyTo}){
  if(!routingEnabled())return {from:legacyFrom,replyTo:legacyReplyTo};
  const key=canonical(sender||replyTo);
  const reply=validEmail(replyTo)?emailKey(replyTo):key==='billing'?address('billing'):key==='noreply'?address('support'):address(replyTo);
  return {from:names[key]+' <'+address(key)+'>',replyTo:reply};
}
function settings(){
  return {mailbox:mailbox(),enabled:routingEnabled(),ingest:ingestEnabled(),mailDisabled:process.env.ARTY_CRM_MAIL_DISABLED==='1',
    routes:departments.filter(dep=>dep!=='review').concat(['marketing','noreply']).map(purpose=>{
      const key=canonical(purpose),replyTo=key==='noreply'?'support':key==='marketing'?'info':key;
      return {purpose,from:address(key),replyTo:address(replyTo)};
    })};
}
function ensureReference(ticket){
  if(!/^[a-f0-9]{24}$/.test(ticket.emailCorrelation||''))ticket.emailCorrelation=randomBytes(12).toString('hex');
  return ticket.emailCorrelation;
}
function replySubject(ticket,subject){
  const text=String(subject||ticket.subject||'Customer service').replace(/[\r\n]/g,' ').slice(0,180);
  return (ticket.source==='gmail'&&!/^re:/i.test(text)?'Re: ':'')+text+' [ARTY-'+ensureReference(ticket)+']';
}
function replyHeaders(ticket){
  const message=(ticket.messages||[]).filter(row=>row.role==='customer'&&/^<[A-Za-z0-9._+%=-]{1,200}@[A-Za-z0-9.-]{1,200}>$/.test(row.rfcMessageId||'')).at(-1);
  return message?{'In-Reply-To':message.rfcMessageId,References:message.rfcMessageId}:undefined;
}
function aliases(){
  const map=new Map();
  for(const name of ['info','support','billing','orders','events','marketing','noreply'])map.set(address(name),name);
  // Preserve the previous public contact address if mail is still forwarded.
  map.set('contact@'+domain(),'info');
  return map;
}
function classify(recipient,subject){
  if(recipient==='marketing'||recipient==='noreply')return 'review';
  if(!['info','support'].includes(recipient))return recipient;
  const normalized=String(subject||'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
  const hints=[
    ['technical',/\b(?:technical|technique|login|connexion|password|mot de passe|bug|website error|site web|erreur informatique|account access)\b/],
    ['billing',/\b(?:invoice|facture|facturation|refund|remboursement|payment|paiement|billing|double charge)\b/],
    ['orders',/\b(?:order|commande|shipping|delivery|livraison|tracking|colis)\b/],
    ['events',/\b(?:event|evenement|atelier|workshop|team building)\b/],
  ].filter(([,rule])=>rule.test(normalized)).map(([key])=>key);
  return hints.length>1?'review':hints[0]||recipient;
}
module.exports={permissions,departments,routingEnabled,ingestEnabled,mailbox,address,department,channel,permission,canEnter,canSee,canWork,assignees,outbound,settings,ensureReference,replySubject,replyHeaders,canonical,domain,validEmail,emailKey,aliases,classify};