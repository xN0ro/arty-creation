'use strict';
const {randomUUID}=require('node:crypto');
const mail=require('./crm-department-mail');
const c=require('./crm-workspace-content');
const {isFullAdmin}=require('./admin-identity');
const {ownsMailbox}=require('./account-ownership');
const own=(db,userId,email)=>db.users?.find(user=>String(user.id)===String(userId)&&!user.accountDisabledAt&&ownsMailbox(user)&&isFullAdmin(db,user)&&mail.emailKey(user.email)===email);
const now=()=>new Date().toISOString();
const lookback=900;
const validId=c.providerId;
const safeDate=value=>new Date(value).toISOString();
function headers(item){
  const values=new Map();
  for(const row of (item.payload?.headers||[]).slice(0,100)){
    const name=String(row.name||'').toLowerCase();
    values.set(name,[...(values.get(name)||[]),String(row.value||'').slice(0,12000)]);
  }
  return {get:key=>(values.get(key)||[]).join(', '),addresses:key=>c.readAddresses((values.get(key)||[]).join(', '))};
}
function envelope(item){
  const meta=c.metadata(item);
  if(!meta||!validId.test(item.threadId||'')||!Array.isArray(meta.labels)||meta.labels.some(label=>['SPAM','TRASH','DRAFT','SENT'].includes(label)))return null;
  const h=headers(item),from=meta.headers.from;
  if(from.length!==1||from[0].endsWith('@'+mail.domain())||/^(?:mailer-daemon|postmaster|no-?reply|bounce)[+@-]/i.test(from[0]))return null;
  if(h.get('auto-submitted')&&!/^no$/i.test(h.get('auto-submitted').trim()))return null;
  if(h.get('list-id')||/\b(?:bulk|junk|list)\b/i.test(h.get('precedence'))||h.get('return-path').trim()==='<>')return null;
  const aliases=mail.aliases(),to=[...new Set([...meta.headers.to,...meta.headers.cc])];
  const direct=to.filter(email=>aliases.has(email));
  // A Delivered-To header alone is not sufficient to expose a BCC or forwarded
  // message to a department; an administrator must review it first.
  const delivered=h.addresses('delivered-to').filter(email=>aliases.has(email));
  if(!direct.length&&!delivered.length)return null;
  const destinations=[...new Set([...direct,...delivered].map(email=>aliases.get(email)))];
  const ambiguous=destinations.length!==1||!direct.length||to.includes(mail.mailbox());
  const department=ambiguous?'review':mail.classify(destinations[0],meta.headers.subject);
  const preview=c.preview(item);
  const body=preview.snippet.trim()|| (preview.attachments.length?'[Attachments received; open the original email in Gmail.]':'[No text body available; open the original email in Gmail.]');
  return {id:meta.id,threadId:item.threadId,at:meta.date.toISOString(),from:from[0],subject:meta.headers.subject||'(No subject)',
    department,ambiguous,recipient:direct[0]||delivered[0],body,attachments:preview.attachments,
    rfcMessageId:meta.headers.messageId,references:[...meta.headers.references,c.messageId(h.get('in-reply-to'))].filter(Boolean)};
}
function existingMessages(ticket){
  if(Array.isArray(ticket.messages)&&ticket.messages.length)return ticket.messages;
  const items=[];
  if(ticket.message)items.push({id:ticket.id+'-customer-1',role:'customer',body:ticket.message,at:ticket.createdAt,by:ticket.customer?.email||''});
  if(ticket.adminReply)items.push({id:ticket.id+'-staff-legacy',role:'staff',body:ticket.adminReply,at:ticket.repliedAt||ticket.updatedAt||ticket.createdAt,by:ticket.assignedTo||'ARTY'});
  return items;
}
function ingest(db,userId,message){
  if(!message)return false;
  const tickets=db.supportRequests||(db.supportRequests=[]);
  const key=String(userId)+':'+message.id;
  if(tickets.some(ticket=>(ticket.messages||[]).some(row=>row.gmailKey===key)))return false;
  const codes=[...message.subject.matchAll(/\[ARTY-([a-f0-9]{24})\]/gi)].map(match=>match[1].toLowerCase());
  const sameSender=ticket=>mail.emailKey(ticket.customer?.email)===message.from;
  const linked=tickets.filter(ticket=>
    codes.includes(ticket.emailCorrelation)||
    (ticket.emailMailboxUserId===String(userId)&&(ticket.emailThreadIds||[]).includes(message.threadId))||
    (ticket.messages||[]).some(row=>row.rfcMessageId&&message.references.includes(row.rfcMessageId))||
    (/^SUP-[A-Za-z0-9-]{4,80}$/.test(String(ticket.id))&&new RegExp('(?:^|[^A-Za-z0-9-])'+ticket.id+'(?:$|[^A-Za-z0-9-])','i').test(message.subject))
  );
  // Never merge on subject or customer address alone. Correlation and the
  // original participant must both agree, otherwise preserve a separate case.
  let ticket=!message.ambiguous&&linked.length===1&&sameSender(linked[0])?linked[0]:null;
  const requiresReview=message.department==='review'||(linked.length>0&&!ticket)||(!linked.length&&codes.length>0);
  const stamp=now();
  const row={id:'MSG-'+randomUUID(),role:'customer',body:message.body,at:message.at,by:message.from,
    gmailKey:key,gmailThreadId:message.threadId,rfcMessageId:message.rfcMessageId,recipient:message.recipient,attachments:message.attachments};
  if(!ticket){
    const department=requiresReview?'review':message.department;
    ticket={id:'SUP-MAIL-'+randomUUID(),source:'gmail',department,channel:mail.canonical(department),
      topic:department,subject:message.subject.replace(/\s*\[ARTY-[a-f0-9]{24}\]/gi,'').slice(0,240),
      customer:{email:message.from,name:message.from},userId:null,orderId:'',status:'nouvelle',priority:'normal',
      assignedTo:'',createdAt:message.at,updatedAt:stamp,message:message.body,messages:[row],internalNotes:[],history:[],
      emailMailboxUserId:String(userId),emailThreadIds:[message.threadId],receivedVia:message.recipient,locale:'en'};
    mail.ensureReference(ticket);
    tickets.push(ticket);
  }else{
    ticket.messages=existingMessages(ticket);
    ticket.messages.push(row);
    ticket.messages.sort((a,b)=>String(a.at||'').localeCompare(String(b.at||'')));
    ticket.emailMailboxUserId=String(userId);
    ticket.emailThreadIds=[...new Set([...(ticket.emailThreadIds||[]),message.threadId])];
    mail.ensureReference(ticket);
    if(!ticket.updatedAt||Date.parse(message.at)>=Date.parse(ticket.repliedAt||ticket.createdAt||0)){
      ticket.status='nouvelle';ticket.closedAt='';
    }
    ticket.updatedAt=stamp;
  }
  ticket.history=Array.isArray(ticket.history)?ticket.history:[];
  ticket.history.push({type:'email_received',at:stamp,by:'gmail',messageId:row.id});
  return ticket.id;
}
function initialFrom(seconds){
  const requested=Date.parse(process.env.ARTY_DEPARTMENT_IMPORT_FROM||'');
  return Number.isFinite(requested)?Math.max(seconds-14*86400,Math.min(seconds,Math.floor(requested/1000))):seconds;
}
function create({accounts,readDb,mutateDb}){
  let running=false,nextRun=0;
  async function process(){
    if(running||!mail.ingestEnabled()||!mutateDb||Date.now()<nextRun)return;
    nextRun=Date.now()+60000;
    running=true;
    try{
      const email=mail.mailbox(),db=readDb();
      const users=(db.users||[]).filter(user=>own(db,user.id,email));
      if(users.length!==1)return;
      const id=String(users[0].id),status=await accounts.status(id);
      if(status.status!=='connected'||status.email!==email||!status.syncAllowed||!status.features.includes('sync'))return;
      const guard=person=>{
        if(!mail.ingestEnabled()||person.id!==id||person.email!==email||!own(readDb(),id,email))throw new Error('Department mailbox access revoked');
      };
      const seconds=Math.floor(Date.now()/1000);
      const state=mutateDb(data=>{
        if(!own(data,id,email))return null;
        let value=data.crmDepartmentInbox;
        if(value&&value.userId!==id)throw new Error('Department mailbox identity changed; review required');
        if(!value)value=data.crmDepartmentInbox={userId:id,watermark:initialFrom(seconds),floor:initialFrom(seconds),page:'',windowEnd:0};
        if(!value.windowEnd){
          value.windowStart=Math.max(value.floor,value.watermark-lookback);
          value.windowEnd=seconds+1;value.page='';
        }
        return {...value};
      });
      if(!state)return;
      const query=['-in:spam','-in:trash','-in:drafts','-in:sent','after:'+state.windowStart,'before:'+state.windowEnd,
        '{'+[...mail.aliases().keys()].flatMap(alias=>['to:'+alias,'cc:'+alias,'deliveredto:'+alias]).join(' ')+'}'].join(' ');
      const params=new URLSearchParams({q:query,maxResults:'15',includeSpamTrash:'false'});
      if(state.page)params.set('pageToken',state.page);
      let result;
      try{result=await accounts.request(id,'sync','/messages?'+params,{guard});}
      catch(error){
        // Gmail can expire a page token. Restart this same bounded window;
        // previously imported provider IDs prevent duplicate tickets.
        if(error.statusCode===400&&state.page)mutateDb(data=>{
          if(data.crmDepartmentInbox?.userId===id&&data.crmDepartmentInbox.page===state.page)data.crmDepartmentInbox.page='';
        });
        throw error;
      }
      for(const item of (result.messages||[]).slice(0,15)){
        if(!validId.test(item.id||''))continue;
        if(readDb().supportRequests?.some(ticket=>(ticket.messages||[]).some(row=>row.gmailKey===id+':'+item.id)))continue;
        let full;
        try{full=await accounts.request(id,'sync','/messages/'+item.id+'?format=full',{guard});}
        catch(error){if(error.statusCode===404)continue;throw error;}
        if(full.id!==item.id)continue;
        const message=envelope(full);
        if(!message)continue;
        const stamp=Math.floor(Date.parse(message.at)/1000);
        if(stamp<state.floor||stamp>state.windowEnd)continue;
        mutateDb(data=>{if(!own(data,id,email)||!mail.ingestEnabled())return false;return ingest(data,id,message);});
      }
      mutateDb(data=>{
        if(!own(data,id,email)||!mail.ingestEnabled())return false;
        const current=data.crmDepartmentInbox;
        if(!current||current.userId!==id||current.windowEnd!==state.windowEnd||current.page!==state.page)return false;
        if(result.nextPageToken){current.page=String(result.nextPageToken).slice(0,2000);}
        else{current.watermark=state.windowEnd;current.windowEnd=0;current.page='';current.lastSyncAt=now();}
        current.lastError='';
        return true;
      });
    }catch(error){
      // Do not log message text, sender addresses, credentials or provider URLs.
      mutateDb(db=>{if(db.crmDepartmentInbox)db.crmDepartmentInbox.lastError='attention';});
      console.error('Department mailbox import paused',error.code||error.name);
    }finally{running=false;}
  }
  return {process};
}
module.exports={create,envelope,ingest};