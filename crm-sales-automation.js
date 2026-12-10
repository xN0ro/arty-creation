'use strict';

const { transaction, lockNamespace } = require('./db/postgres');
const access = require('./crm-access');
const f = require('./crm-sales-fields');
const { clock } = require('./crm-workflow');

const rules='arty_crm.sales_task_rule';
const runs='arty_crm.sales_task_rule_run';
const candidates={
  new_inquiry:{
    en:'Contact the new lead',fr:'Contacter le nouveau prospect',
    sql:"SELECT r.id AS record_id,greatest(to_char(r.created_at AT TIME ZONE 'America/Toronto','YYYY-MM-DD'),$2) AS due_on,r.id::text AS source_id " +
      "FROM arty_crm.sales_record r WHERE r.owner_user_id=$1 AND r.archived_at IS NULL AND r.kind='lead' " +
      "AND r.created_at>=now()-interval '7 days' AND coalesce(r.details->>'stage','new')='new' " +
      "AND NOT EXISTS (SELECT 1 FROM arty_crm.sales_history h WHERE h.record_id=r.id AND h.action IN ('email','call','meeting'))",
    once:true,
  },
  customer_reply:{
    en:'Reply to the customer',fr:'Répondre au client',
    sql:"SELECT DISTINCT ON (t.opportunity_id) t.opportunity_id AS record_id,$2 AS due_on,m.provider_id AS source_id " +
      "FROM arty_crm.workspace_thread t JOIN arty_crm.workspace_message m ON m.user_id=t.user_id AND m.thread_id=t.provider_id " +
      "JOIN arty_crm.workspace_watch w ON w.user_id=t.user_id AND w.opportunity_id=t.opportunity_id AND w.active " +
      "JOIN arty_crm.workspace_connection a ON a.user_id=t.user_id AND a.status='connected' AND 'sync'=ANY(a.features) " +
      "JOIN arty_crm.sales_record r ON r.id=t.opportunity_id AND r.contact_id=w.contact_id AND r.archived_at IS NULL " +
      "JOIN arty_crm.sales_record c ON c.id=w.contact_id AND c.archived_at IS NULL AND c.details->>'email'=w.contact_email " +
      "WHERE t.user_id=$1 AND t.unread AND r.owner_user_id=$1 AND c.owner_user_id=$1 AND m.direction='incoming' " +
      "AND (m.headers->'from') ? w.contact_email AND m.provider_date>=now()-interval '7 days' " +
      "AND NOT EXISTS (SELECT 1 FROM arty_crm.workspace_message sent WHERE sent.user_id=t.user_id AND sent.thread_id=t.provider_id " +
      "AND sent.direction='outgoing' AND sent.provider_date>m.provider_date) ORDER BY t.opportunity_id,m.provider_date DESC,m.provider_id",
    once:true,
  },
  followup_due:{
    en:'Follow up with the customer',fr:'Faire un suivi avec le client',
    sql:"SELECT r.id AS record_id,r.details->>'followUpOn' AS due_on,r.id::text AS source_id " +
      "FROM arty_crm.sales_record r WHERE r.owner_user_id=$1 AND r.archived_at IS NULL " +
      "AND r.kind IN ('lead','opportunity') AND r.details->>'stage' NOT IN ('won','lost')",
  },
  quote_expiring:{
    en:'Review the expiring quote',fr:'Vérifier le devis qui arrive à échéance',
    sql:"SELECT r.id AS record_id,v.snapshot->>'expiresOn' AS due_on,q.id::text||':'||q.revision::text AS source_id " +
      "FROM arty_crm.sales_quote q JOIN arty_crm.sales_record r ON r.id=q.opportunity_id " +
      "JOIN arty_crm.sales_quote_version v ON v.quote_id=q.id AND v.revision=q.revision " +
      "WHERE r.owner_user_id=$1 AND r.archived_at IS NULL AND q.status='issued' AND q.pipeline_id<>'event'",
  },
  agreement_renewal:{
    en:'Review the partnership renewal',fr:'Examiner le renouvellement du partenariat',
    sql:"SELECT r.id AS record_id,a.renew_on::text AS due_on,r.id::text AS source_id " +
      "FROM arty_crm.sales_record r JOIN LATERAL (SELECT status,renew_on FROM arty_crm.sales_agreement " +
      "WHERE opportunity_id=r.id ORDER BY revision DESC LIMIT 1) a ON true " +
      "WHERE r.owner_user_id=$1 AND r.archived_at IS NULL AND a.status='signed'",
  },
};

function triggerName(value) {
  if (!Object.hasOwn(candidates,value)) f.invalid();
  return value;
}

function automation(pool, authorize, change, readDb) {
  async function list(req) {
    const ctx=authorize(req);
    const [settings,history]=await Promise.all([
      pool.query("SELECT trigger,enabled,lead_days AS \"leadDays\",revision,last_run_on::text AS \"lastRunOn\" FROM "+rules+" WHERE user_id=$1",[ctx.actorId]),
      pool.query("SELECT id,trigger,started_at AS \"startedAt\",mode,tasks_created AS \"tasksCreated\" FROM "+runs+" WHERE user_id=$1 ORDER BY id DESC LIMIT 30",[ctx.actorId]),
    ]);
    if(authorize(req).accessKey!==ctx.accessKey)f.missing();
    return { rules:Object.keys(candidates).map(trigger=>settings.rows.find(row=>row.trigger===trigger)||
      { trigger,enabled:false,leadDays:3,revision:0,lastRunOn:null }),history:history.rows };
  }

  async function save(req, trigger, input) {
    triggerName(trigger);
    if(typeof input.enabled!=='boolean')f.invalid();
    const leadDays=f.number(input.leadDays,30);
    const revision=f.number(input.revision,2147483647);
    return change(req,async(client,ctx)=>{
      const {rows:[saved]}=await client.query(
        "INSERT INTO "+rules+" (user_id,trigger,enabled,lead_days) SELECT $1,$2,$3,$4 " +
        "WHERE $5=0 OR EXISTS(SELECT 1 FROM "+rules+" WHERE user_id=$1 AND trigger=$2) " +
        "ON CONFLICT (user_id,trigger) DO UPDATE SET enabled=excluded.enabled,lead_days=excluded.lead_days," +
        "revision=sales_task_rule.revision+1,updated_at=now() WHERE sales_task_rule.revision=$5 " +
        "RETURNING trigger,enabled,lead_days AS \"leadDays\",revision,last_run_on::text AS \"lastRunOn\"",
        [ctx.actorId,trigger,input.enabled,leadDays,revision]
      );
      if(!saved)f.conflict('This rule has changed. Reload your rules.','Cette règle a changé. Rechargez les règles.');
      return saved;
    });
  }

  async function execute(client,userId,trigger,language,mode) {
    const recipe=candidates[trigger];
    const today=clock().slice(0,10);
    const {rows:[rule]}=await client.query("SELECT *,last_run_on::text AS run_date FROM "+rules+" WHERE user_id=$1 AND trigger=$2 FOR UPDATE",[userId,trigger]);
    if(!rule?.enabled)return {trigger,tasksCreated:0,enabled:false};
    if(mode==='scheduled'&&rule.run_date===today)return {trigger,tasksCreated:0,enabled:true};
    const source="$1||':'||$4||':'||"+(recipe.once?'source_id':"source_id||':'||due_on");
    const {rowCount}=await client.query(
      "WITH due AS ("+recipe.sql+") INSERT INTO arty_crm.sales_task (id,record_id,assignee_user_id,created_by,title,due_on,source_key) " +
      "SELECT gen_random_uuid(),record_id,$1,$1,$5,due_on::date,"+source+" " +
      "FROM due WHERE due_on BETWEEN $2 AND (($2::date+$3::int)::text) AND NOT EXISTS (SELECT 1 FROM arty_crm.sales_task t " +
      "WHERE t.source_key="+source+") " +
      "ORDER BY due_on,record_id LIMIT 100 ON CONFLICT (source_key) DO NOTHING",
      [userId,today,rule.lead_days,trigger,recipe[language==='fr'?'fr':'en']]
    );
    await client.query("INSERT INTO "+runs+" (user_id,trigger,mode,tasks_created) VALUES ($1,$2,$3,$4)",[userId,trigger,mode,rowCount]);
    await client.query("UPDATE "+rules+" SET last_run_on=$3 WHERE user_id=$1 AND trigger=$2",[userId,trigger,today]);
    return {trigger,tasksCreated:rowCount,enabled:true};
  }

  async function run(req,trigger) {
    return change(req,(client,ctx)=>execute(client,ctx.actorId,triggerName(trigger),req.locale,'manual'));
  }

  async function scheduled() {
    const members=access.salesPeople(readDb());
    if(!members.length)return;
    const {rows}=await pool.query("SELECT user_id,trigger FROM "+rules+
      " WHERE enabled AND user_id=ANY($1::text[]) AND last_run_on IS DISTINCT FROM $2::date ORDER BY updated_at,user_id,trigger LIMIT 20",
      [members.map(person=>person.id),clock().slice(0,10)]);
    for(const rule of rows){
      const eligible=()=>access.salesPeople(readDb()).some(person=>person.id===rule.user_id);
      if(!eligible())continue;
      try {
        await transaction(pool,async client=>{
          await client.query('SELECT pg_advisory_xact_lock($1, 2)',[lockNamespace]);
          if(!eligible())return;
          const user=readDb().users.find(person=>String(person.id)===rule.user_id);
          await execute(client,rule.user_id,rule.trigger,user?.locale,'scheduled');
          if(!eligible())throw new Error('Staff access changed');
        });
      } catch(error) {console.error('CRM task rule skipped',error.code||error.name);}
    }
  }

  return { list,save,run,scheduled };
}

module.exports=automation;
