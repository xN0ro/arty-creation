'use strict';

const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { transaction } = require('./db/postgres');
const { clock } = require('./crm-workflow');
const { record, writeHistory } = require('./crm-sales');
const { revision } = require('./crm-pipelines');
const { buildSnapshot, publicSnapshot, validateIssue } = require('./crm-quote-data');
const agreements = require('./agreement-documents');
const { ownsMailbox } = require('./account-ownership');
const f = require('./crm-sales-fields');

const q = 'arty_crm.sales_quote';
const v = 'arty_crm.sales_quote_version';
const hash = token => createHash('sha256').update(token).digest('hex');
const expired = snapshot => snapshot.expiresOn < clock().slice(0,10);

function createQuotes(pool, authorize, change, readDb, payments) {
  async function quote(client, id, lock=false) {
    const { rows:[saved] } = await client.query(`SELECT q.*,v.snapshot,v.contract,v.agreement,v.change_request,o.archived_at AS opportunity_archived
      FROM ${q} q JOIN ${v} v ON v.quote_id=q.id AND v.revision=q.revision
      JOIN arty_crm.sales_record o ON o.id=q.opportunity_id WHERE q.id=$1 ${lock?'FOR UPDATE OF q':''}`,[f.uuid(id)]);
    if (!saved) f.missing();
    return saved;
  }

  function eventReference(opportunity, ctx) {
    const event = opportunity.legacy_id ? ctx.legacy(opportunity.legacy_kind,opportunity.legacy_id) : null;
    return event?.display.kind==='event' ? event.display.id : '';
  }

  function publicContext(row) {
    const target = row.linked_event_id || '';
    return { quoteId:row.id,pipeline:row.pipeline_id,snapshot:row.snapshot,eventId:target,agreement:row.agreement,userId:row.website_user_id };
  }

  function view(row, privateView=false) {
    const output = {
      id:row.id, revision:row.revision, pipeline:row.pipeline_id, status:expired(row.snapshot)&&row.status==='issued'?'expired':row.status,
      issuedAt:row.issue_time, decidedAt:row.decision_time, document:privateView?row.snapshot:publicSnapshot(row.snapshot),
    };
    if (privateView) {
      output.opportunityId=row.opportunity_id;
      output.accountLinked=Boolean(row.website_user_id);
      output.payment=payments.status(publicContext(row));
      output.changeRequest=row.change_request || '';
    }
    return output;
  }

  async function list(req, id) {
    const ctx=authorize(req), opportunity=await record(pool,ctx,id);
    if (opportunity.kind!=='opportunity') f.invalid();
    if (opportunity.pipeline_id==='event') {
      const eventId=eventReference(opportunity,ctx);
      return { quotes:[], eventId, payment:payments.status({ pipeline:'event', eventId }) };
    }
    const { rows } = await pool.query(`SELECT q.*,v.snapshot FROM ${q} q JOIN ${v} v ON v.quote_id=q.id AND v.revision=q.revision
      WHERE q.opportunity_id=$1 ORDER BY q.created_at DESC,q.id LIMIT 50`,[id]);
    await record(pool,authorize(req),id);
    return { quotes:rows.map(row=>({ id:row.id, revision:row.revision, status:view(row).status, title:row.snapshot.title,
      totalCents:row.snapshot.totalCents, createdAt:row.created_at })) };
  }

  async function directory(req, query, agreementList=false) {
    const ctx=authorize(req), term=f.text(query.q||'',100).toLowerCase();
    const page=f.number(Number(query.page||1),10000), status=f.text(query.status||'',24);
    if(!page||!Number.isInteger(page))f.invalid();
    const offset=(page-1)*40;
    if (agreementList) {
      const {rows}=await pool.query(`SELECT a.opportunity_id AS "opportunityId",a.title,a.status,a.renew_on::text AS "renewOn",
        a.created_at AS date,o.name AS customer FROM arty_crm.sales_agreement a
        JOIN arty_crm.sales_record o ON o.id=a.opportunity_id AND o.archived_at IS NULL
        WHERE ($1 OR o.owner_user_id=ANY($2::text[])) AND ($3='' OR strpos(lower(a.title||' '||o.name),$3)>0)
        AND ($5='' OR a.status=$5)
        AND a.revision=(SELECT max(revision) FROM arty_crm.sales_agreement WHERE opportunity_id=a.opportunity_id)
        ORDER BY a.created_at DESC,a.opportunity_id LIMIT 41 OFFSET $4`,[ctx.scope.all,ctx.ids,term,offset,status]);
      if(authorize(req).accessKey!==ctx.accessKey)f.missing();
      return {records:rows.slice(0,40),more:rows.length>40};
    }
    const db=readDb(), pipeline=f.text(query.pipeline||'',32);
    const {eventQuotes,verifiedQuotePayments}=require('./crm-quote-directory');
    const events=query.includeEvents==='1'&&(!pipeline||pipeline==='event')?eventQuotes(db,ctx.actor,term):[];
    const {rows}=await pool.query(`WITH payments AS (
      SELECT * FROM jsonb_to_recordset($6::jsonb) AS p(id text,payment text)
    ), proposals AS (
      SELECT q.id::text AS id,q.opportunity_id AS "opportunityId",q.pipeline_id AS pipeline,
        v.snapshot->>'title' AS title,coalesce(nullif(v.snapshot->>'recipient',''),o.name) AS customer,
        q.status,coalesce(p.payment,'') AS payment,coalesce(v.snapshot->>'expiresOn','') AS "expiresOn",
        false AS confirmed,(v.snapshot->>'totalCents')::numeric AS "totalCents",coalesce(q.issue_time,q.created_at) AS date,
        CASE WHEN p.payment IS NOT NULL THEN p.payment
          WHEN q.status IN ('declined','cancelled','draft','expired') THEN q.status
          WHEN v.change_request IS NOT NULL AND v.change_request<>'' THEN 'changes'
          WHEN q.status='accepted' AND q.pipeline_id='product' THEN 'pending'
          WHEN q.status='issued' AND v.snapshot->>'expiresOn'<$8 THEN 'expired'
          WHEN q.status='issued' AND v.viewed_at IS NOT NULL THEN 'viewed'
          ELSE q.status END AS state
      FROM ${q} q JOIN ${v} v ON v.quote_id=q.id AND v.revision=q.revision
      JOIN arty_crm.sales_record o ON o.id=q.opportunity_id AND o.archived_at IS NULL
      LEFT JOIN payments p ON p.id=q.id::text
      WHERE q.pipeline_id<>'event' AND ($1 OR o.owner_user_id=ANY($2::text[])) AND ($4='' OR q.pipeline_id=$4)
      AND ($3='' OR strpos(lower(concat_ws(' ',v.snapshot->>'title',v.snapshot->>'recipient',v.snapshot->>'company',
        v.snapshot->>'email',o.name,q.id)),$3)>0)
      UNION ALL SELECT e.id,NULL::uuid,e.pipeline,e.title,e.customer,e.status,e.payment,e."expiresOn",e.confirmed,e."totalCents",e.date,e.state
      FROM jsonb_to_recordset($7::jsonb) AS e(id text,pipeline text,title text,customer text,status text,payment text,
        "expiresOn" text,confirmed boolean,"totalCents" numeric,date timestamptz,state text)
    ) SELECT * FROM proposals WHERE $9='' OR state=$9
      OR ($9='issued' AND state IN ('sent','viewed','issued'))
      OR ($9='sent' AND state IN ('sent','viewed','issued','changes','accepted','pending','paid'))
      ORDER BY date DESC,pipeline,id LIMIT 41 OFFSET $5`,[ctx.scope.all,ctx.ids,term,pipeline,offset,JSON.stringify(verifiedQuotePayments(db)),
      JSON.stringify(events),clock().slice(0,10),status]);
    if(authorize(req).accessKey!==ctx.accessKey)f.missing();
    return {records:rows.slice(0,40).map(row=>({...row,totalCents:Number(row.totalCents)})),more:rows.length>40};
  }

  async function detail(req,id) {
    const ctx=authorize(req), row=await quote(pool,id);
    const opportunity=await record(pool,ctx,row.opportunity_id);
    const { rows } = await pool.query(`SELECT revision,created_at,issued_at,decision,decided_at,decided_by,snapshot->>'title' AS title
      FROM ${v} WHERE quote_id=$1 ORDER BY revision DESC`,[id]);
    await record(pool,authorize(req),opportunity.id);
    return { ...view(row,true), versions:rows };
  }

  async function persistVersion(client,ctx,id,version,snapshot) {
    await client.query(`INSERT INTO ${v} (quote_id,revision,snapshot,actor_user_id) VALUES ($1,$2,$3,$4)`,[id,version,snapshot,ctx.actorId]);
  }

  function requireSalesQuote(pipeline) {
    if (pipeline==='event') f.conflict('Use the linked event request to prepare its quote.', 'Préparez le devis depuis la demande d’événement liée.');
  }

  async function create(req,opportunityId,input) {
    return change(req,async(client,ctx)=>{
      const opportunity=await record(client,ctx,opportunityId,true);
      if (opportunity.kind!=='opportunity' || !opportunity.pipeline_id) f.conflict('Select a pipeline for the opportunity first.', 'Choisissez d’abord une filière pour cette opportunité.');
      requireSalesQuote(opportunity.pipeline_id);
      const id=randomUUID();
      const snapshot=buildSnapshot(readDb(),opportunity.pipeline_id,input);
      const { rows:[row] }=await client.query(`INSERT INTO ${q} (id,opportunity_id,pipeline_id) VALUES ($1,$2,$3) RETURNING *`,[id,opportunityId,opportunity.pipeline_id]);
      await persistVersion(client,ctx,id,1,snapshot);
      await writeHistory(client,ctx,opportunityId,'quoteCreated',id);
      return view({...row,snapshot},true);
    });
  }

  async function revise(req,id,input) {
    return change(req,async(client,ctx)=>{
      const row=await quote(client,id);
      await record(client,ctx,row.opportunity_id,true);
      requireSalesQuote(row.pipeline_id);
      revision(input.revision,row.revision);
      if (row.status==='accepted') f.conflict('An accepted quote is locked. Create another quote for new terms.', 'Un devis accepté est verrouillé. Créez un autre devis pour de nouvelles conditions.');
      const next=row.revision+1;
      const snapshot=buildSnapshot(readDb(),row.pipeline_id,input);
      const { rows:[saved] }=await client.query(`UPDATE ${q} SET revision=$2,status='draft',token_hash=NULL,issue_time=NULL,
        decision_time=NULL,decided_by=NULL,linked_event_id=NULL,website_user_id=NULL WHERE id=$1 RETURNING *`,[id,next]);
      await persistVersion(client,ctx,id,next,snapshot);
      await writeHistory(client,ctx,row.opportunity_id,'quoteRevised',id);
      return view({...saved,snapshot},true);
    });
  }

  async function issue(req,id,input) {
    return change(req,async(client,ctx)=>{
      const row=await quote(client,id), opportunity=await record(client,ctx,row.opportunity_id,true);
      requireSalesQuote(row.pipeline_id);
      revision(input.revision,row.revision);
      if (!['draft','issued'].includes(row.status) || expired(row.snapshot)) f.conflict('Revise this quote before sharing it.', 'Révisez ce devis avant de le partager.');
      validateIssue(readDb(),row.pipeline_id,row.snapshot);
      const contact = opportunity.contact_id && (await client.query(`SELECT website_user_id FROM arty_crm.sales_record
        WHERE id=$1 AND archived_at IS NULL AND ($2 OR owner_user_id=ANY($3::text[]))`,
      [opportunity.contact_id,ctx.scope.all,ctx.ids])).rows[0];
      const linked = contact?.website_user_id && ctx.website(contact.website_user_id);
      const websiteId = row.website_user_id || (linked && linked.email===row.snapshot.email ? linked.id : null);
      const contract = row.contract || payments.contract(readDb(),row.snapshot,row.pipeline_id);
      const token=randomBytes(32).toString('base64url');
      const { rows:[saved] }=await client.query(`UPDATE ${q} SET status='issued',token_hash=$2,issue_time=coalesce(issue_time,now()),website_user_id=$3 WHERE id=$1 RETURNING *`,[id,hash(token),websiteId]);
      await client.query(`UPDATE ${v} SET issued_at=coalesce(issued_at,now()),contract=$3 WHERE quote_id=$1 AND revision=$2`,[id,row.revision,contract]);
      await writeHistory(client,ctx,row.opportunity_id,'quoteIssued',id);
      return { ...view({...saved,snapshot:row.snapshot},true), sharePath:'/sales-quote.html#'+token };
    });
  }

  async function publicRow(client,token,lock=false) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token||'')) f.missing();
    const { rows:[row] }=await client.query(`SELECT q.*,v.snapshot,v.contract,v.agreement,v.change_request FROM ${q} q JOIN ${v} v ON v.quote_id=q.id AND v.revision=q.revision
      JOIN arty_crm.sales_record o ON o.id=q.opportunity_id
      WHERE q.token_hash=$1 AND o.archived_at IS NULL ${lock?'FOR UPDATE OF q':''}`,[hash(token)]);
    if (!row || row.pipeline_id==='event' || expired(row.snapshot)) f.missing();
    return row;
  }

  async function trackView(row){
    if(row.status!=='issued'||row.opportunity_archived||expired(row.snapshot))return;
    await pool.query(`UPDATE ${v} SET viewed_at=now() WHERE quote_id=$1 AND revision=$2 AND viewed_at IS NULL`,[row.id,row.revision]);
  }

  async function customer(token,track=false) {
    const row=await publicRow(pool,token);
    if(track)await trackView(row);
    return customerView(row);
  }

  function customerView(row) {
    const payment=payments.status(publicContext(row));
    const contract = row.agreement?.snapshot || row.contract;
    // The API returns the customer document without its private address or email.
    const visibleContract = contract && { ...contract, customer:{name:contract.customer.name,company:contract.customer.company}, address:{} };
    return { ...view(row), payment:row.status==='accepted'?payment:{ state:'none' },
      changeRequested:Boolean(row.change_request),
      ...(visibleContract && { terms:{fr:agreements.agreementBody(visibleContract,'fr',row.id),en:agreements.agreementBody(visibleContract,'en',row.id)} }),
      ...(row.status==='issued' && !row.opportunity_archived && !expired(row.snapshot) && contract && { offer:agreements.offer(contract) }),
      canDecide:row.status==='issued'&&!row.opportunity_archived&&!expired(row.snapshot),
      payable:row.status==='accepted'&&!row.opportunity_archived&&!expired(row.snapshot)&&payments.canPay(publicContext(row)) };
  }

  async function decideQuote(client,row,input) {
      const decision=f.text(input.decision,20), name=f.text(input.name,180);
      if (!['accepted','declined','request_change'].includes(decision)||!name) f.invalid();
      if (row.status===decision) return view(row);
      if (row.status!=='issued'||row.opportunity_archived||expired(row.snapshot)) f.conflict('This quote can no longer be changed.', 'Ce devis ne peut plus être modifié.');
      if (decision==='request_change') {
        const message=f.text(input.message || '',1400);
        if (!message) f.invalid();
        await client.query(`UPDATE ${v} SET change_request=$3 WHERE quote_id=$1 AND revision=$2`,[row.id,row.revision,message]);
        return customerView({...row,change_request:message});
      }
      let agreement = null;
      if (decision==='accepted') {
        const offer = row.contract && agreements.verify(input.token,row.contract);
        if (!offer || !agreements.acceptanceValid(input)) f.conflict('Review and accept the current terms.', 'Consultez et acceptez les conditions actuelles.');
        agreement = agreements.accept(input,row.contract,'ARTY-Q-'+row.id,{
          revision:row.revision, frenchDeliveredAt:new Date(offer.issuedAt).toISOString(), channel:'online', name,
        });
      }
      const { rows:[saved] }=await client.query(`UPDATE ${q} SET status=$2,decision_time=now(),decided_by=$3 WHERE id=$1 RETURNING *`,[row.id,decision,name]);
      await client.query(`UPDATE ${v} SET decision=$3,decided_at=$4,decided_by=$5,agreement=$6 WHERE quote_id=$1 AND revision=$2`,
        [row.id,row.revision,decision,saved.decision_time,name,agreement]);
      await client.query(`INSERT INTO arty_crm.sales_history (record_id,actor_user_id,action,value)
        VALUES ($1,'customer',$2,$3)`,[row.opportunity_id,decision==='accepted'?'quoteAccepted':'quoteDeclined',row.id]);
      return view({...saved,snapshot:row.snapshot});
  }

  async function decide(token,input) {
    return transaction(pool,async client=>decideQuote(client,await publicRow(client,token,true),input));
  }

  async function pay(token) {
    const row=await publicRow(pool,token);
    if (row.status!=='accepted'||expired(row.snapshot)) f.conflict('An accepted, active quote is required.', 'Un devis accepté et actif est requis.');
    return payments.pay(publicContext(row));
  }

  async function version(req,id,wanted) {
    const ctx=authorize(req), row=await quote(pool,id);
    await record(pool,ctx,row.opportunity_id);
    const history=await pool.query(`SELECT revision,snapshot,issued_at,decision,decided_at,decided_by FROM ${v} WHERE quote_id=$1 AND revision=$2`,[id,wanted || row.revision]);
    if (!history.rowCount) f.missing();
    await record(pool,authorize(req),row.opportunity_id);
    return history.rows[0];
  }

  function customerAccount(userId,db=readDb()) {
    const user=(db.users || []).find(item=>String(item.id)===String(userId));
    if (!user || user.accountDisabledAt || !ownsMailbox(user)) f.missing();
    return user;
  }

  async function accountList(userId) {
    const db=readDb(), user=customerAccount(userId,db);
    const {rows}=await pool.query(`SELECT q.*,v.snapshot,v.change_request FROM ${q} q JOIN ${v} v ON v.quote_id=q.id AND v.revision=q.revision
      WHERE q.website_user_id=$1 AND v.snapshot->>'email'=$2 AND q.pipeline_id<>'event' AND q.status<>'draft'
      ORDER BY q.issue_time DESC LIMIT 100`,[String(userId),user.email.toLowerCase()]);
    return rows.map(row=>({ id:row.id, status:view(row).status, title:row.snapshot.title, revision:row.revision,
      expiresOn:row.snapshot.expiresOn,expired:expired(row.snapshot),changeRequested:Boolean(row.change_request),
      totalCents:row.snapshot.totalCents,pipeline:row.pipeline_id,
      payment:payments.status(publicContext(row),db),order:payments.customerOrder(publicContext(row),db) }));
  }

  async function accountRow(client,userId,id,lock=false) {
    const row=await quote(client,id,lock);
    const user=customerAccount(userId);
    if (row.status==='draft'||row.pipeline_id==='event'||row.website_user_id!==String(userId)||row.snapshot.email!==user.email.toLowerCase()) f.missing();
    return row;
  }

  async function accountQuote(userId,id,includeAgreement=false) {
    const row=await accountRow(pool,userId,id);
    if(!includeAgreement)await trackView(row);
    return { ...customerView(row),order:payments.customerOrder(publicContext(row)), ...(includeAgreement && { agreement:row.agreement }) };
  }

  async function decideAccount(userId,id,input) {
    return transaction(pool,async client=>{
      const row=await accountRow(client,userId,id,true);
      revision(input.revision,row.revision);
      return decideQuote(client,row,input);
    });
  }

  async function payAccount(userId,id,input) {
    const row=await accountRow(pool,userId,id);
    revision(input.revision,row.revision);
    if (!customerView(row).payable) f.conflict('An accepted, active quote is required.', 'Un devis accepté et actif est requis.');
    return payments.pay(publicContext(row));
  }

  return { list,directory,detail,create,revise,issue,customer,decide,pay,version,accountList,accountQuote,decideAccount,payAccount };
}

module.exports = { createQuotes };
