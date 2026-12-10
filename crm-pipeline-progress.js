'use strict';

const { confirmedPayment } = require('./stripe-reconciliation');

function group(rows, key) {
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row[key])) map.set(row[key], []);
    map.get(row[key]).push(row);
  }
  return map;
}

function add(facts, stage, reason, at) {
  if (at && Number.isFinite(+new Date(at))) facts.push({ stage, reason, at });
}

function paymentRecorded(order, includeTest) {
  return order?.paymentReference && !order.paymentResolution?.required &&
    (includeTest || (!order.isTest && order.paymentEnvironment !== 'test')) && confirmedPayment(order);
}

async function applyProgress(client, ctx, rows, db) {
  const active = rows.filter(row => row.pipeline_id && row.pipeline_auto && !row.archived_at && !row.merged_into_id);
  if (!active.length) return rows;
  const ids = active.map(row => row.id);
  const [stages, outreach, quotes, agreements, replies, meetings] = await Promise.all([
    client.query('SELECT * FROM arty_crm.sales_stage'),
    client.query(`SELECT record_id AS id,max(happened_at) AS at FROM arty_crm.sales_history
      WHERE record_id=ANY($1::uuid[]) AND action IN ('call','email','meeting','phoneSmsSent','phoneCallCompleted','phoneSmsReply') GROUP BY record_id
      UNION ALL SELECT d.opportunity_id,max(d.updated_at) FROM arty_crm.workspace_draft d
      JOIN arty_crm.sales_record r ON r.id=d.opportunity_id AND r.contact_id=d.contact_id
      WHERE d.opportunity_id=ANY($1::uuid[]) AND d.status='sent' AND (d.content->'to') ? d.contact_email
      GROUP BY d.opportunity_id
      UNION ALL SELECT t.opportunity_id,max(m.provider_date) FROM arty_crm.workspace_thread t
      JOIN arty_crm.workspace_message m ON m.user_id=t.user_id AND m.thread_id=t.provider_id
      JOIN arty_crm.sales_record r ON r.id=t.opportunity_id
      JOIN arty_crm.sales_record c ON c.id=r.contact_id AND c.archived_at IS NULL
      WHERE t.opportunity_id=ANY($1::uuid[]) AND m.direction='outgoing'
        AND ((m.headers->'to') ? (c.details->>'email') OR (m.headers->'cc') ? (c.details->>'email'))
      GROUP BY t.opportunity_id`, [ids]),
    client.query(`SELECT q.id,q.opportunity_id,q.status,q.decision_time,max(v.issued_at) AS issued_at,
      max(v.created_at) FILTER (WHERE v.change_request IS NOT NULL) AS changes_at
      FROM arty_crm.sales_quote q JOIN arty_crm.sales_quote_version v ON v.quote_id=q.id
      WHERE q.opportunity_id=ANY($1::uuid[]) GROUP BY q.id`, [ids]),
    client.query(`SELECT opportunity_id,max(signed_on)::text AS at FROM arty_crm.sales_agreement
      WHERE opportunity_id=ANY($1::uuid[]) AND status='signed' GROUP BY opportunity_id`, [ids]),
    client.query(`SELECT w.opportunity_id,max(m.provider_date) AS at FROM arty_crm.workspace_watch w
      JOIN arty_crm.workspace_thread t ON t.user_id=w.user_id AND t.opportunity_id=w.opportunity_id
      JOIN arty_crm.workspace_message m ON m.user_id=t.user_id AND m.thread_id=t.provider_id
      JOIN arty_crm.sales_record o ON o.id=w.opportunity_id AND o.contact_id=w.contact_id
      JOIN arty_crm.sales_record c ON c.id=w.contact_id AND c.archived_at IS NULL AND c.details->>'email'=w.contact_email
      WHERE w.opportunity_id=ANY($1::uuid[]) AND w.active AND m.direction='incoming' AND (m.headers->'from') ? w.contact_email
      GROUP BY w.opportunity_id`,[ids]),
    client.query(`SELECT opportunity_id,max(updated_at) AS at FROM arty_crm.workspace_meeting
      WHERE opportunity_id=ANY($1::uuid[]) AND kind='meeting' AND status='active' AND ends_at>=now()
      AND (NOT sync_enabled OR sync_state='synced') GROUP BY opportunity_id`,[ids]),
  ]);
  const stageByPipeline = group(stages.rows, 'pipeline_id');
  const activityById = group(outreach.rows, 'id');
  const quotesById = group(quotes.rows, 'opportunity_id');
  const agreementById = group(agreements.rows, 'opportunity_id');
  const replyById = group(replies.rows,'opportunity_id');
  const meetingById = group(meetings.rows,'opportunity_id');
  const orderById = new Map((db.orders || []).filter(row => row.crmQuoteId && row.id === 'ARTY-Q-' + row.crmQuoteId).map(row => [row.crmQuoteId,row]));
  const events = new Map((db.eventRequests || []).map(row => [String(row.id),row]));
  const includeTest = process.env.ARTY_CRM_SYNTHETIC_REVIEW === '1';
  const projected = new Map();
  for (const row of active) {
    const pipeline = row.pipeline_id;
    const stagesForRecord = stageByPipeline.get(pipeline) || [];
    const byId = new Map(stagesForRecord.map(stage => [stage.id,stage]));
    const current = byId.get(row.stage_id);
    if (!current || current.outcome !== 'open' || ['won','lost'].includes(row.details.stage)) continue;
    const facts = [];
    for (const contact of activityById.get(row.id) || []) add(facts,'contacted','contact',contact.at);
    for (const reply of replyById.get(row.id)||[]) add(facts,'contacted','reply',reply.at);
    if(pipeline==='partnership')for(const meeting of meetingById.get(row.id)||[])add(facts,'meeting','meeting',meeting.at);
    if (pipeline === 'event') {
      const source = row.legacy_id && ctx.legacy(row.legacy_kind,row.legacy_id);
      const event = source?.display.kind === 'event' && events.get(String(source.display.id));
      if (event) {
        for (const activity of (event.crm?.activities || [])) {
          if (['interaction','task_completed'].includes(activity.type) &&
            ['reached','email_sent','meeting_done'].includes(activity.outcome)) add(facts,'contacted','contact',activity.at);
        }
        add(facts,'quoted','quote',event.paymentLinkCreatedAt || event.quoteViewedAt || event.quoteSnapshot?.issuedAt);
        add(facts,'payment','acceptance',event.quoteAgreement?.acceptedAt);
        if (paymentRecorded({ ...event, paymentCapturedAt:event.quotePaidAt, paymentStatus:event.quotePaymentStatus },includeTest) && event.quotePaidAt) {
          add(facts,'payment','payment',event.quotePaidAt);
          add(facts,'booked',event.crmCompletedAt?'completion':'confirmation',event.crmCompletedAt||event.quoteConfirmedAt);
        }
      }
    } else {
      for (const quote of quotesById.get(row.id) || []) {
        add(facts,pipeline === 'product' ? 'quoted' : 'proposed','quote',quote.issued_at);
        add(facts,'negotiation','changes',quote.changes_at);
        if (pipeline !== 'product' || quote.status !== 'accepted') continue;
        add(facts,'payment','acceptance',quote.decision_time);
        const order = orderById.get(quote.id);
        if (paymentRecorded(order,includeTest)) add(facts,'won','payment',order.paymentCapturedAt || order.paidAt);
      }
      for (const agreement of agreementById.get(row.id) || []) add(facts,'signed','agreement',agreement.at);
    }
    let next;
    for (const fact of facts) {
      const target = byId.get(fact.stage);
      const expected = ['won','booked'].includes(fact.stage) ? 'won' : 'open';
      if (!target || target.outcome !== expected || target.position <= current.position) continue;
      if (next && (target.position < next.target.position ||
        (target.position === next.target.position && +new Date(fact.at) >= +new Date(next.fact.at)))) continue;
      next = { fact,target };
    }
    if (next) projected.set(row.id,{ ...row,manual_stage_id:row.stage_id,stage_id:next.target.id,outcome:next.target.outcome,
      stage_en:next.target.name_en,stage_fr:next.target.name_fr,progress:next.fact });
  }
  return rows.map(row => projected.get(row.id) || row);
}

module.exports = { applyProgress, paymentRecorded };
