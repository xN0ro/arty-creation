'use strict';

const access=require('./crm-access');
const f=require('./crm-sales-fields');
const { ensureScope }=require('./crm-sales-tasks');
const { clock, zone }=require('./crm-workflow');
const { confirmedPayment }=require('./stripe-reconciliation');
const { applyProgress }=require('./crm-pipeline-progress');

const targets='arty_crm.sales_target';
const cents=value=>{
  const number=Math.round(Number(value||0)*100);
  return Number.isSafeInteger(number)&&number>0?number:0;
};

function reportPeriod(value) {
  const month=f.text(value||clock().slice(0,7),7);
  if(!/^[0-9]{4}-(0[1-9]|1[012])$/.test(month))f.invalid();
  const start=f.date(month+'-01');
  const next=new Date(start+'T00:00:00Z');
  next.setUTCMonth(next.getUTCMonth()+1);
  return {month,start,end:next.toISOString().slice(0,10)};
}

function addPayment(totals,refunds,charge,inPeriod) {
  if(inPeriod(charge.at)) {
    totals.capturedCents+=cents(charge.amount);
    totals.captures++;
  }
  const seen=new Set();
  for(const refund of refunds||[]){
    const id=refund.providerId||refund.stripeRefundId||refund.id;
    if(id&&seen.has(id))continue;
    if(id)seen.add(id);
    if((refund.providerStatus||refund.status)!=='succeeded'||!inPeriod(refund.completedAt||refund.createdAt))continue;
    totals.refundedCents+=cents(refund.amount);
    totals.refunds++;
  }
}

function reportPayments(db,ctx,opportunityScope,quoteMap,month,mode) {
  const totals={capturedCents:0,refundedCents:0,captures:0,refunds:0};
  const employees=new Map();
  const allowOrders=access.has(ctx.actor,'orders'),allowEvents=access.has(ctx.actor,'events');
  if(!allowOrders&&!allowEvents)return null;
  const format=new Intl.DateTimeFormat('fr-CA',{timeZone:zone(),year:'numeric',month:'2-digit'});
  const inPeriod=value=>{
    const date=new Date(value||'');
    if(!Number.isFinite(+date))return false;
    const parts=format.formatToParts(date);
    return parts.find(part=>part.type==='year').value+'-'+parts.find(part=>part.type==='month').value===month;
  };
  const inMode=row=>(row.isTest===true||row.paymentEnvironment==='test')===(mode==='test');
  const recordPayment=(owner,refunds,charge)=>{
    const amounts={capturedCents:0,refundedCents:0,captures:0,refunds:0};
    addPayment(amounts,refunds,charge,inPeriod);
    for(const key of Object.keys(totals))totals[key]+=amounts[key];
    employees.set(owner,(employees.get(owner)||0)+amounts.capturedCents-amounts.refundedCents);
  };
  if(allowOrders){
    const used=new Set();
    for(const row of db.orders||[]){
      const opportunity=quoteMap.get(row.crmQuoteId);
      if(!opportunityScope.has(opportunity)||!row.id||used.has(row.id)||!inMode(row)||!confirmedPayment(row)||!row.paymentReference)continue;
      used.add(row.id);
      recordPayment(opportunityScope.get(opportunity).owner_user_id,row.refunds,
        {at:row.paymentCapturedAt||row.paidAt,amount:row.stripe?.amountReceived??row.total});
    }
  }
  if(allowEvents){
    const eventIds=new Map();
    for(const item of opportunityScope.values()){
      const legacy=item.legacy_id&&ctx.legacy(item.legacy_kind,item.legacy_id);
      if(legacy?.display.kind==='event')eventIds.set(String(legacy.display.id),item.owner_user_id);
    }
    for(const row of db.eventRequests||[]){
      const id=String(row.id);
      if(!eventIds.has(id)||!row.quotePaidAt||!row.paymentReference||!inMode(row))continue;
      recordPayment(eventIds.get(id),row.quoteRefunds,{at:row.quotePaidAt,amount:row.paymentAmountReceived??row.quoteAmount});
      eventIds.delete(id);
    }
  }
  return {totals:{...totals,netCents:totals.capturedCents-totals.refundedCents,includes:{orders:allowOrders,events:allowEvents}},employees};
}

function reports(pool,authorize,change,readDb) {
  function permit(req) {
    const ctx=authorize(req);
    if(!access.has(ctx.actor,'crm_dashboard'))throw new f.SalesError(403,'Reporting access is required.','L’accès aux rapports est requis.');
    return ctx;
  }

  async function overview(req) {
    const ctx=permit(req);
    const period=reportPeriod(req.query.month);
    const mode=req.query.mode||'live';
    if(!['live','test'].includes(mode))f.invalid();
    const team=req.query.team==='1';
    const ids=team&&ctx.scope.canAssign?ctx.ids:[ctx.actorId];
    const [pipeline,lead,goals]=await Promise.all([
      pool.query(
        "SELECT r.id,r.owner_user_id,r.details,r.legacy_kind,r.legacy_id,r.pipeline_id,r.stage_id,r.pipeline_auto,r.archived_at," +
        "p.name_en AS pipeline_en,p.name_fr AS pipeline_fr,s.name_en AS stage_en,s.name_fr AS stage_fr," +
        "coalesce(s.outcome,CASE WHEN r.details->>'stage' IN ('won','lost') THEN r.details->>'stage' ELSE 'open' END) AS outcome," +
        "to_char(coalesce(h.happened_at,r.created_at) AT TIME ZONE $2,'YYYY-MM') AS transition_month," +
        "(SELECT array_agg(q.id) FROM arty_crm.sales_quote q WHERE q.opportunity_id=r.id AND q.pipeline_id='product') AS quote_ids " +
        "FROM arty_crm.sales_record r LEFT JOIN arty_crm.sales_pipeline p ON p.id=r.pipeline_id " +
        "LEFT JOIN arty_crm.sales_stage s ON s.pipeline_id=r.pipeline_id AND s.id=r.stage_id " +
        "LEFT JOIN LATERAL (SELECT happened_at FROM arty_crm.sales_history WHERE record_id=r.id AND action IN ('pipelineStage','stage') ORDER BY id DESC LIMIT 1) h ON true " +
        "WHERE r.kind='opportunity' AND r.merged_into_id IS NULL AND r.owner_user_id=ANY($1::text[]) " +
        "AND (r.archived_at IS NULL OR s.outcome IN ('won','lost') OR r.details->>'stage' IN ('won','lost')) LIMIT 20001",
        [ids,zone()]
      ),
      pool.query(
        "SELECT count(*)::int AS created,count(*) FILTER (WHERE EXISTS (SELECT 1 FROM arty_crm.sales_record o " +
        "WHERE o.converted_from_id=l.id AND o.merged_into_id IS NULL AND o.owner_user_id=ANY($1::text[])))::int AS converted " +
        "FROM arty_crm.sales_record l WHERE l.kind='lead' AND l.owner_user_id=ANY($1::text[]) AND l.merged_into_id IS NULL " +
        "AND l.created_at>=($2::date::timestamp AT TIME ZONE $4) AND l.created_at<($3::date::timestamp AT TIME ZONE $4)",
        [ids,period.start,period.end,zone()]
      ),
      pool.query("SELECT user_id,target_cents AS \"targetCents\",revision FROM "+targets+" WHERE user_id=ANY($1::text[]) AND period=$2",[ids,period.start]),
    ]);
    if(pipeline.rows.length>20000)throw new f.SalesError(503,'The selected scope is too large for this report. Choose your own records.','Cette sélection est trop grande. Choisissez vos propres dossiers.');
    const website=readDb();
    const progress=await applyProgress(pool,ctx,pipeline.rows,website);
    const byPerson=new Map(ids.map(id=>[id,{
      id,name:ctx.people.get(id)?.name||'', email:ctx.people.get(id)?.email||'',
      targetCents:null,revision:0,open:0,forecastCents:0,weightedCents:0,probabilityCount:0,won:0,lost:0,
    }]));
    for(const row of goals.rows)Object.assign(byPerson.get(row.user_id),{targetCents:row.targetCents==null?null:Number(row.targetCents),revision:row.revision});
    const byStage=new Map();
    const quoteMap=new Map();
    const opportunities=new Map();
    for(const row of progress){
      const owner=byPerson.get(row.owner_user_id);
      const transitionMonth=row.progress?clock(new Date(row.progress.at)).slice(0,7):row.transition_month;
      if(row.outcome==='open'){
        owner.open++;
        if(row.details.closeOn>=period.start&&row.details.closeOn<period.end){
          const estimate=Number(row.details.amountCents)||0;
          owner.forecastCents+=estimate;
          if(row.details.probability!=null){
            owner.weightedCents+=Math.round(estimate*row.details.probability/100);
            owner.probabilityCount++;
          }
        }
      } else if(transitionMonth===period.month) owner[row.outcome]++;
      if(row.outcome==='open'||transitionMonth===period.month){
        const key=(row.pipeline_id||'')+'/'+(row.stage_id||row.outcome);
        const stage=byStage.get(key)||{ pipeline:row.pipeline_en?{en:row.pipeline_en,fr:row.pipeline_fr}:null,
          label:row.stage_en?{en:row.stage_en,fr:row.stage_fr}:null,outcome:row.outcome,count:0 };
        stage.count++;
        byStage.set(key,stage);
      }
      opportunities.set(row.id,row);
      for(const id of row.quote_ids||[])quoteMap.set(id,row.id);
    }
    const latest=permit(req);
    ensureScope(ctx,latest);
    const people=[...byPerson.values()];
    const totals=people.reduce((acc,person)=>{
      for(const key of ['open','forecastCents','weightedCents','probabilityCount','won','lost'])acc[key]+=person[key];
      return acc;
    },{open:0,forecastCents:0,weightedCents:0,probabilityCount:0,won:0,lost:0});
    const configured=people.filter(person=>person.targetCents!=null);
    const payment=reportPayments(readDb(),latest,opportunities,quoteMap,period.month,mode);
    if(payment)for(const person of people)person.netCents=payment.employees.get(person.id)||0;
    return { period:period.month,mode,people,totals,stages:[...byStage.values()],leads:lead.rows[0],payment:payment?.totals||null,
      targetCents:configured.length?configured.reduce((sum,row)=>sum+row.targetCents,0):null,
      canManageTargets:latest.scope.canAssign,team:team&&latest.scope.canAssign };
  }

  async function saveTarget(req,personId,input) {
    permit(req);
    const period=reportPeriod(input.month);
    const amount=f.number(input.targetCents,10000000000);
    const revision=f.number(input.revision,2147483647);
    return change(req,async(client,ctx)=>{
      if(!ctx.scope.canAssign||!ctx.people.has(personId)||!access.has(ctx.actor,'crm_dashboard'))f.missing();
      const {rows:[saved]}=await client.query(
        "INSERT INTO "+targets+" (user_id,period,target_cents,updated_by) SELECT $1,$2,$3,$4 " +
        "WHERE $5=0 OR EXISTS(SELECT 1 FROM "+targets+" WHERE user_id=$1 AND period=$2) " +
        "ON CONFLICT (user_id,period) DO UPDATE SET target_cents=excluded.target_cents,updated_by=excluded.updated_by," +
        "updated_at=now(),revision=sales_target.revision+1 WHERE sales_target.revision=$5 RETURNING target_cents AS \"targetCents\",revision",
        [personId,period.start,amount||null,ctx.actorId,revision]
      );
      if(!saved)f.conflict('The target has changed. Reload the report.','L’objectif a changé. Rechargez le rapport.');
      return {...saved,targetCents:saved.targetCents==null?null:Number(saved.targetCents)};
    });
  }

  return { overview,saveTarget };
}

module.exports=reports;
