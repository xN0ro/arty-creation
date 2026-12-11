'use strict';

const { transaction }=require('./db/postgres');
const { writeHistory }=require('./crm-sales');
const f=require('./crm-sales-fields');
const content=require('./crm-workspace-content');
const google=require('./google-workspace');

const table='arty_crm.workspace_draft', threads='arty_crm.workspace_thread', watches='arty_crm.workspace_watch', messages='arty_crm.workspace_message';
const busy=()=>f.conflict('This draft has changed. Reopen it and try again.', 'Ce brouillon a changé. Rouvrez-le et réessayez.');

const summary=row=>({
  id:row.id,status:row.status,revision:row.revision,subject:row.content.subject,sendAt:row.send_at,updatedAt:row.updated_at,
  providerId:row.provider_id,threadId:row.thread_id,error:row.error_code,
});

function mail(pool,connections) {
  async function row(id,draft,client=pool) {
    const {rows:[saved]}=await client.query(`SELECT * FROM ${table} WHERE user_id=$1 AND id=$2`,[id,f.uuid(draft)]);
    if(!saved)f.missing();
    return saved;
  }

  async function active(person,saved,client=pool) {
    const context=saved.opportunity_id?await content.salesContact(client,person,saved.opportunity_id):
      await content.directContact(client,person,saved.contact_id);
    if(context.contact.id!==saved.contact_id||context.email!==saved.contact_email) f.missing();
    return context;
  }

  function eligible(context) {
    if(context.contact.details.doNotContact||context.contact.details.consent==='opted_out')
      f.conflict('This contact is marked do not contact.', 'Ce contact est marqué comme ne pas contacter.');
  }

  async function fromMessage(client,person,context,anchor) {
    await connections.linked(person.id,'sync',client);
    const { rows:[message] }=await client.query('SELECT m.*,t.subject FROM '+messages+' m JOIN '+threads+' t ON t.user_id=m.user_id AND t.provider_id=m.thread_id JOIN '+watches+' w ON w.user_id=t.user_id AND w.opportunity_id=t.opportunity_id JOIN arty_crm.sales_record r ON r.id=w.opportunity_id WHERE m.user_id=$1 AND m.provider_id=$2 AND w.contact_id=$3 AND w.contact_email=$4 AND w.active AND r.archived_at IS NULL AND (r.id=$3 OR r.contact_id=$3) AND ($5 OR r.owner_user_id=ANY($6::text[]))',[person.id,anchor,context.contact.id,context.email,person.scope.all,[person.id,...person.scope.people.map(p=>p.id)]]);
    if(!message)f.missing();
    return message;
  }

  async function edit(person,id,input) {
    const draft=content.safeDraft(input), opportunityId=input.opportunityId?f.uuid(input.opportunityId):null, cfg=google.config();
    const contactId=opportunityId?null:f.uuid(input.contactId);
    if(!cfg)throw new f.SalesError(503,'Workspace is not configured.', 'Workspace n’est pas configuré.');
    return transaction(pool,async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1), 4422)',[person.id]);
      const current=connections.checkMember(person.id);
      // Snapshot the approved signature settings, not caller-supplied markup.
      draft.signature=require('./crm-email-signature').normalize(current.signature);
      const context=opportunityId?await content.salesContact(client,current,opportunityId):await content.directContact(client,current,contactId);
      const {rows:[existing]}=await client.query(`SELECT * FROM ${table} WHERE user_id=$1 AND id=$2`,[person.id,id]);
      if(existing&&(input.revision!==existing.revision||existing.status!=='draft'||existing.opportunity_id!==opportunityId||
        existing.contact_id!==context.contact.id||existing.contact_email!==context.email))busy();
      if(!existing&&input.revision!==0)busy();
      if(draft.mode!=='new'){
        const allowed=await fromMessage(client,current,context,draft.anchor);
        const h=allowed.headers;
        if(draft.mode==='forward'){
          const quote='<blockquote>'+content.escape(allowed.snippet).replace(/\n/g,'<br>')+'</blockquote>';
          draft.forward=quote;
        }else{
          if(!h.messageId) f.conflict('The original message has no usable reply header. Forward or start a new email.', 'Le message original ne contient pas d’en-tête de réponse utilisable. Transférez-le ou rédigez un nouveau courriel.');
          draft.subject=h.subject;
          draft.inReplyTo=h.messageId;
          draft.references=h.references.filter(ref=>ref!==h.messageId).join(' ');
          draft.threadId=allowed.thread_id;
          draft.to=[context.email];
          if(draft.mode==='reply_all') draft.cc=[...new Set([...h.from,...h.to,...h.cc,...draft.cc])].filter(email=>email!==current.email&&email!==context.email).slice(0,11);
        }
      }
      await content.files(client,opportunityId||contactId,draft.attachments);
      const {rows:[saved]}=await client.query(`INSERT INTO ${table} (user_id,id,opportunity_id,contact_id,contact_email,content,rfc_message_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(user_id,id) DO UPDATE SET content=excluded.content,revision=${table}.revision+1,updated_at=now()
        RETURNING *`,[person.id,id,opportunityId,context.contact.id,context.email,draft,'<arty-'+id+'@'+cfg.domain+'>']);
      return { ...summary(saved),content:saved.content };
    });
  }

  async function read(person,id) {
    const saved=await row(person.id,id);
    await active(person,saved);
    const {forward,...fields}=saved.content;
    return {...summary(saved),opportunityId:saved.opportunity_id,contactId:saved.contact_id,content:fields};
  }

  async function list(person,context) {
    const {rows}=await pool.query(`SELECT * FROM ${table} WHERE user_id=$1 AND opportunity_id IS NOT DISTINCT FROM $2::uuid AND contact_id=$3 AND contact_email=$4
      ORDER BY updated_at DESC,id LIMIT 50`,[person.id,context.opportunity?.id||null,context.contact.id,context.email]);
    return rows.map(summary);
  }

  async function queue(person,id,input,retry=false) {
    await connections.linked(person.id,'send');
    let sendAt=new Date();
    if(input.sendAt){
      const raw=f.text(input.sendAt,32), selected=new Date(raw);
      if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(raw)||!Number.isFinite(+selected)||
        +selected>Date.now()+90*86400000||+selected<Date.now()-60000)f.invalid();
      sendAt=selected;
    }
    return transaction(pool,async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1), 4422)',[person.id]);
      const saved=await row(person.id,id,client);
      const context=await active(connections.checkMember(person.id),saved,client);
      if(['queued','sending','sent'].includes(saved.status)) return summary(saved);
      if(saved.revision!==input.revision||saved.status!==(retry?'failed':'draft'))busy();
      eligible(context);
      const d=saved.content;
      const recipients=new Set([...d.to,...d.cc,...d.bcc]);
      if(!d.to.length||!d.subject||!content.plain(d.html)||(d.mode!=='forward'&&!d.to.includes(context.email))||recipients.size>12)
        f.conflict('Enter a subject, message, and valid To address for the linked contact.', 'Saisissez un objet, un message et une adresse pour le contact associé.');
      await content.files(client,saved.opportunity_id||saved.contact_id,d.attachments);
      const {rows:[next]}=await client.query(`UPDATE ${table} SET status='queued',send_at=$3,error_code=NULL,updated_at=now()
        WHERE user_id=$1 AND id=$2 RETURNING *`,[person.id,id,sendAt]);
      return summary(next);
    });
  }

  async function cancel(person,id) {
    const saved=await row(person.id,id);
    await active(person,saved);
    const {rows:[result]}=await pool.query(`UPDATE ${table} SET status='cancelled',updated_at=now()
      WHERE user_id=$1 AND id=$2 AND status IN ('queued','draft','failed','cancelled') RETURNING *`,[person.id,id]);
    if(!result)busy();
    return summary(result);
  }

  async function complete(saved,result) {
    if(!content.providerId.test(result.id||'')||!content.providerId.test(result.threadId||'')) throw new google.ProviderError(502,'invalid_receipt');
    await transaction(pool,async client=>{
      const {rowCount}=await client.query(`UPDATE ${table} SET status='sent',provider_id=$3,thread_id=$4,error_code=NULL,updated_at=now()
        WHERE user_id=$1 AND id=$2 AND status IN ('sending','uncertain')`,[saved.user_id,saved.id,result.id,result.threadId]);
      if(!rowCount)return;
      await writeHistory(client,{actorId:saved.user_id},saved.opportunity_id||saved.contact_id,'workspaceMailSent');
      const d=saved.content;
      if(d.mode!=='forward'||d.to.includes(saved.contact_email))await client.query(`INSERT INTO ${threads} (user_id,provider_id,opportunity_id,subject)
        SELECT user_id,$3,opportunity_id,$4 FROM ${watches} WHERE user_id=$1 AND opportunity_id IN ($2,$6) AND contact_id=$6 AND contact_email=$5 AND active
        ORDER BY (opportunity_id=$2) DESC LIMIT 1
        ON CONFLICT(user_id,provider_id) DO NOTHING`,[saved.user_id,saved.opportunity_id||saved.contact_id,result.threadId,d.subject,saved.contact_email,saved.contact_id]);
      await client.query(`UPDATE ${watches} SET next_sync_at=now() WHERE user_id=$1 AND opportunity_id=$2 AND contact_email=$3 AND active`,[saved.user_id,saved.contact_id,saved.contact_email]);
    });
  }

  async function process() {
    await pool.query(`UPDATE ${table} SET status='uncertain',error_code='receipt_missing',updated_at=now()
      WHERE status='sending' AND attempt_at<now()-interval '2 minutes'`);
    if(!google.config()?.sendEnabled)return;
    // Claim before sending. Interrupted or ambiguous sends are reconciled from Sent.
    const {rows:[saved]}=await pool.query(`WITH next AS (SELECT user_id,id FROM ${table}
      WHERE status='queued' AND send_at<=now() ORDER BY send_at FOR UPDATE SKIP LOCKED LIMIT 1)
      UPDATE ${table} d SET status='sending',attempt_at=now(),updated_at=now()
      FROM next WHERE d.user_id=next.user_id AND d.id=next.id RETURNING d.*`);
    if(!saved)return;
    let dispatched=false;
    try{
      const link=await connections.linked(saved.user_id,'send');
      eligible(await active(link.person,saved));
      const sources=await content.files(pool,saved.opportunity_id||saved.contact_id,saved.content.attachments,true);
      const draft=saved.content.forward?{...saved,content:{...saved.content,html:saved.content.html+saved.content.forward}}:saved;
      const raw=await content.mime(draft,link,sources);
      dispatched=true;
      const result=await connections.request(saved.user_id,'send','/messages/send',{method:'POST',payload:{
        raw,...(saved.content.threadId?{threadId:saved.content.threadId}:{}),
      },guard:async person=>{
        if(person.email!==link.row.email)f.missing();
        eligible(await active(person,saved));
      }});
      await complete(saved,result);
    }catch(error){
      const rejected=error.beforeDispatch||!dispatched||(([400,401,403,404,429].includes(error.statusCode))&&error.reason==='provider_rejected');
      const state=rejected?'failed':'uncertain';
      await pool.query(`UPDATE ${table} SET status=$3,error_code=$4,updated_at=now()
        WHERE user_id=$1 AND id=$2 AND status='sending'`,
      [saved.user_id,saved.id,state,rejected?'rejected':'receipt_missing']);
    }
  }

  async function reconcile(person,id) {
    const saved=await row(person.id,id);
    await active(person,saved);
    if(saved.status!=='uncertain')return summary(saved);
    const query='in:sent rfc822msgid:'+saved.rfc_message_id.slice(1,-1);
    const opts={guard:p=>active(p,saved)};
    const found=await connections.request(person.id,'sync','/messages?'+new URLSearchParams({q:query,maxResults:'5'}),opts);
    const matches=[];
    for (const item of (found.messages||[]).slice(0,5)) {
      if(!content.providerId.test(item.id||''))continue;
      const msg=await connections.request(person.id,'sync','/messages/'+item.id+'?format=metadata',opts);
      const meta=content.metadata(msg);
      if(meta?.labels.includes('SENT')&&meta.headers.messageId===saved.rfc_message_id&&meta.headers.from.includes(person.email))matches.push(msg);
    }
    if(matches.length===1&&!found.nextPageToken)await complete(saved,matches[0]);
    return summary(await row(person.id,id));
  }

  async function templates(person) {
    return (await pool.query('SELECT id,title,subject,html FROM arty_crm.workspace_template WHERE user_id=$1 ORDER BY updated_at DESC LIMIT 40',[person.id])).rows;
  }

  async function template(person,id,input) {
    const title=f.text(input.title,120), subject=content.header(f.text(input.subject||'',180),180), html=content.rich(input.html||'');
    if(!title)f.invalid();
    const {rows:[saved]}=await pool.query(`INSERT INTO arty_crm.workspace_template(user_id,id,title,subject,html) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT(user_id,id) DO UPDATE SET title=excluded.title,subject=excluded.subject,html=excluded.html,updated_at=now()
      RETURNING id,title,subject,html`,[person.id,id,title,subject,html]);
    return saved;
  }
  return { edit,read,list,queue,cancel,process,reconcile,templates,template };
}

module.exports={ mail };
