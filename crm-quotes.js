'use strict';

const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { transaction } = require('./db/postgres');
const { clock } = require('./crm-workflow');
const { record, writeHistory } = require('./crm-sales');
const { revision } = require('./crm-pipelines');
const { buildSnapshot, publicSnapshot, validateIssue } = require('./crm-quote-data');
const f = require('./crm-sales-fields');

const q = 'arty_crm.sales_quote';
const v = 'arty_crm.sales_quote_version';
const hash = token => createHash('sha256').update(token).digest('hex');
const expired = snapshot => snapshot.expiresOn < clock().slice(0,10);

function createQuotes(pool, authorize, change, readDb, payments) {
  async function quote(client, id) {
    const { rows:[saved] } = await client.query(`SELECT q.*,v.snapshot FROM ${q} q JOIN ${v} v ON v.quote_id=q.id AND v.revision=q.revision
      WHERE q.id=$1`,[f.uuid(id)]);
    if (!saved) f.missing();
    return saved;
  }

  function eventReference(opportunity, ctx) {
    const event = opportunity.legacy_id ? ctx.legacy(opportunity.legacy_kind,opportunity.legacy_id) : null;
    return event?.display.kind==='event' ? event.display.id : '';
  }

  function publicContext(row) {
    const target = row.linked_event_id || '';
    return { quoteId:row.id,pipeline:row.pipeline_id,snapshot:row.snapshot,eventId:target };
  }

  function view(row, privateView=false) {
    const output = {
      id:row.id, revision:row.revision, pipeline:row.pipeline_id, status:expired(row.snapshot)&&row.status==='issued'?'expired':row.status,
      issuedAt:row.issue_time, decidedAt:row.decision_time, document:privateView?row.snapshot:publicSnapshot(row.snapshot),
    };
    if (privateView) {
      output.opportunityId=row.opportunity_id;
      output.payment=payments.status(publicContext(row));
    }
    return output;
  }

  async function list(req, id) {
    const ctx=authorize(req), opportunity=await record(pool,ctx,id);
    if (opportunity.kind!=='opportunity') f.invalid();
    const { rows } = await pool.query(`SELECT q.*,v.snapshot FROM ${q} q JOIN ${v} v ON v.quote_id=q.id AND v.revision=q.revision
      WHERE q.opportunity_id=$1 ORDER BY q.created_at DESC,q.id LIMIT 50`,[id]);
    await record(pool,authorize(req),id);
    return { quotes:rows.map(row=>({ id:row.id, revision:row.revision, status:view(row).status, title:row.snapshot.title,
      totalCents:row.snapshot.totalCents, createdAt:row.created_at })) };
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

  async function create(req,opportunityId,input) {
    return change(req,async(client,ctx)=>{
      const opportunity=await record(client,ctx,opportunityId,true);
      if (opportunity.kind!=='opportunity' || !opportunity.pipeline_id) f.conflict('Select a pipeline for the opportunity first.', 'Choisissez d’abord une filière pour cette opportunité.');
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
      revision(input.revision,row.revision);
      if (row.status==='accepted') f.conflict('An accepted quote is locked. Create another quote for new terms.', 'Un devis accepté est verrouillé. Créez un autre devis pour de nouvelles conditions.');
      const next=row.revision+1;
      const snapshot=buildSnapshot(readDb(),row.pipeline_id,input);
      const { rows:[saved] }=await client.query(`UPDATE ${q} SET revision=$2,status='draft',token_hash=NULL,issue_time=NULL,
        decision_time=NULL,decided_by=NULL,linked_event_id=NULL WHERE id=$1 RETURNING *`,[id,next]);
      await persistVersion(client,ctx,id,next,snapshot);
      await writeHistory(client,ctx,row.opportunity_id,'quoteRevised',id);
      return view({...saved,snapshot},true);
    });
  }

  async function issue(req,id,input) {
    return change(req,async(client,ctx)=>{
      const row=await quote(client,id), opportunity=await record(client,ctx,row.opportunity_id,true);
      revision(input.revision,row.revision);
      if (!['draft','issued'].includes(row.status) || expired(row.snapshot)) f.conflict('Revise this quote before sharing it.', 'Révisez ce devis avant de le partager.');
      validateIssue(readDb(),row.pipeline_id,row.snapshot);
      const eventId=eventReference(opportunity,ctx);
      const token=randomBytes(32).toString('base64url');
      const { rows:[saved] }=await client.query(`UPDATE ${q} SET status='issued',token_hash=$2,issue_time=now(),linked_event_id=$3 WHERE id=$1 RETURNING *`,[id,hash(token),eventId||null]);
      await client.query(`UPDATE ${v} SET issued_at=coalesce(issued_at,now()) WHERE quote_id=$1 AND revision=$2`,[id,row.revision]);
      await writeHistory(client,ctx,row.opportunity_id,'quoteIssued',id);
      return { ...view({...saved,snapshot:row.snapshot},true), sharePath:'/sales-quote.html#'+token };
    });
  }

  async function publicRow(client,token,lock=false) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token||'')) f.missing();
    const { rows:[row] }=await client.query(`SELECT q.*,v.snapshot FROM ${q} q JOIN ${v} v ON v.quote_id=q.id AND v.revision=q.revision
      JOIN arty_crm.sales_record o ON o.id=q.opportunity_id
      WHERE q.token_hash=$1 AND o.archived_at IS NULL ${lock?'FOR UPDATE OF q':''}`,[hash(token)]);
    if (!row) f.missing();
    return row;
  }

  async function customer(token) {
    const row=await publicRow(pool,token);
    const payment=payments.status(publicContext(row));
    return { ...view(row), payment:row.status==='accepted'?payment:{ state:'none' },
      payable:row.status==='accepted'&&!expired(row.snapshot)&&payments.canPay(publicContext(row)) };
  }

  async function decide(token,input) {
    return transaction(pool,async client=>{
      const row=await publicRow(client,token,true);
      const decision=f.text(input.decision,20), name=f.text(input.name,180);
      if (!['accepted','declined'].includes(decision)||!name) f.invalid();
      if (row.status===decision) return view(row);
      if (row.status!=='issued'||expired(row.snapshot)) f.conflict('This quote can no longer be changed.', 'Ce devis ne peut plus être modifié.');
      const { rows:[saved] }=await client.query(`UPDATE ${q} SET status=$2,decision_time=now(),decided_by=$3 WHERE id=$1 RETURNING *`,[row.id,decision,name]);
      await client.query(`UPDATE ${v} SET decision=$3,decided_at=$4,decided_by=$5 WHERE quote_id=$1 AND revision=$2`,
        [row.id,row.revision,decision,saved.decision_time,name]);
      await client.query(`INSERT INTO arty_crm.sales_history (record_id,actor_user_id,action,value)
        VALUES ($1,'customer',$2,$3)`,[row.opportunity_id,decision==='accepted'?'quoteAccepted':'quoteDeclined',row.id]);
      return view({...saved,snapshot:row.snapshot});
    });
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

  return { list,detail,create,revise,issue,customer,decide,pay,version };
}

module.exports = { createQuotes };
