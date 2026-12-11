'use strict';

const { randomUUID }=require('node:crypto');
const google=require('./google-workspace');
const access=require('./crm-access');
const signatures=require('./crm-email-signature');
const { isFullAdmin }=require('./admin-identity');
const { transaction }=require('./db/postgres');
const { SalesError,conflict,missing }=require('./crm-sales-fields');

const links='arty_crm.workspace_connection', states='arty_crm.workspace_oauth_state';
const cleanStatus=row=>row?{ status:row.status,email:row.email,features:row.features,updatedAt:row.updated_at }:
  { status:'disconnected',email:'',features:[] };
const denied=()=>new SalesError(403,'Access to this Workspace connection is unavailable.', 'L’accès à cette connexion Workspace est indisponible.');
const unavailable=()=>new SalesError(503,'Google Workspace setup is required.', 'La configuration de Google Workspace est requise.');

function connections(pool,readDb,resolveSession) {
  const cache=new Map(), refreshing=new Map();

  function member(id,sessionHash) {
    const db=readDb();
    const user=(db.users||[]).find(row=>String(row.id)===String(id));
    if (!user||user.accountDisabledAt||!access.verifiedAccount(user)) return null;
    const email=access.emailKey(user.email);
    if (sessionHash) {
      const session=(db.sessions||[]).find(row=>row.tokenHash===sessionHash);
      const actor=resolveSession(db,session);
      if (!access.has(actor,'leads')||String(actor.userId)!==String(id)) return null;
      return { id:String(id),email,name:user.name||email,signature:signatures.normalize(user.crmEmailSignature), scope:access.forActor(db,actor) };
    }
    const grant=access.activeStaffGrant(db,user);
    const isAdmin=isFullAdmin(db,user);
    if (!isAdmin&&!grant?.permissions?.includes('leads')) return null;
    const actor={ userId:user.id,email,role:isAdmin?'admin':'staff',permissions:grant?.permissions };
    return { id:String(id),email,name:user.name||email,signature:signatures.normalize(user.crmEmailSignature),scope:access.forActor(db,actor) };
  }

  function required(cfg=google.config()) { if (!cfg) throw unavailable(); return cfg; }
  function emailMatches(cfg,person) { return Boolean(person?.email.endsWith('@'+cfg.domain)); }
  function checkMember(id,token) {
    const person=member(id,token);
    if (!person) throw denied();
    return person;
  }
  async function lookup(id,client=pool) {
    return (await client.query(`SELECT * FROM ${links} WHERE user_id=$1`,[id])).rows[0];
  }
  async function status(id) {
    const cfg=google.config(), person=checkMember(id);
    const link=cleanStatus(await lookup(id));
    if(link.email&&person.email!==link.email&&link.status==='connected') link.status='reconnect';
    return { configured:Boolean(cfg),allowed:Boolean(cfg&&emailMatches(cfg,person)),syncAllowed:Boolean(cfg?.syncAllowed),
      sendEnabled:Boolean(cfg?.sendEnabled), ...link };
  }
  async function begin(id,sessionHash,features) {
    const cfg=required(), person=checkMember(id,sessionHash);
    if (!emailMatches(cfg,person)) throw denied();
    const requested=google.choose(cfg,features);
    const consent={state:google.random(),nonce:google.random(),verifier:google.random()};
    await transaction(pool,async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1), 4421)',[id]);
      const existing=await lookup(id,client);
      if(existing?.status==='revoking')conflict('Wait for Google disconnection to finish before reconnecting.', 'Attendez la fin de la déconnexion Google avant de vous reconnecter.');
      await client.query(`INSERT INTO ${states} (user_id,state_hash,session_hash,nonce_hash,verifier,features,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,now()+interval '8 minutes')
        ON CONFLICT (user_id) DO UPDATE SET state_hash=excluded.state_hash,session_hash=excluded.session_hash,
          nonce_hash=excluded.nonce_hash,verifier=excluded.verifier,features=excluded.features,expires_at=excluded.expires_at,used_at=NULL`,
      [id,google.hash(consent.state),sessionHash,google.hash(consent.nonce),google.seal(cfg,id,'pkce',consent.verifier),requested]);
    });
    return { url:google.authorization(cfg,requested,person.email,consent) };
  }
  async function finish(rawState,code) {
    const cfg=required();
    if (typeof rawState!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(rawState)||
        typeof code!=='string'||!code||code.length>2048) throw denied();
    const digest=google.hash(rawState);
    const { rows:[state] }=await pool.query(`UPDATE ${states} SET used_at=now()
      WHERE state_hash=$1 AND used_at IS NULL AND expires_at>now() RETURNING *`,[digest]);
    if (!state) throw denied();
    const person=checkMember(state.user_id,state.session_hash);
    if(!emailMatches(cfg,person))throw denied();
    const result=await google.exchange(cfg,state,code,person.email);
    try {
      await transaction(pool,async client=>{
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1), 4421)',[person.id]);
        const {rowCount}=await client.query(`DELETE FROM ${states} WHERE user_id=$1 AND state_hash=$2 AND expires_at>now()`,[person.id,digest]);
        const current=checkMember(state.user_id,state.session_hash);
        const existing=await lookup(person.id,client);
        if (!rowCount||current.email!==person.email||existing?.status==='revoking'||(existing&&existing.google_sub!==result.sub)) throw denied();
        await client.query(`INSERT INTO ${links} (user_id,google_sub,email,generation,features,credential,status)
          VALUES ($1,$2,$3,$4,$5,$6,'connected') ON CONFLICT(user_id) DO UPDATE SET
          email=excluded.email,generation=excluded.generation,features=excluded.features,credential=excluded.credential,
          status='connected',updated_at=now(),revoke_lease_until=NULL`,
        [person.id,result.sub,person.email,randomUUID(),state.features,result.credential]);
        if(!state.features.includes('send')) await cancelQueue(client,person.id);
      });
    } catch(error) { if(error.code==='23505')throw denied();throw error; }
    cache.delete(person.id);
    return {origin:cfg.origin};
  }
  async function cancelQueue(client,id) {
    await client.query(`UPDATE arty_crm.workspace_draft SET status='cancelled',updated_at=now()
      WHERE user_id=$1 AND status IN ('queued','failed')`,[id]);
  }
  async function disconnect(id) {
    await transaction(pool,async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1), 4421)',[id]);
      await client.query(`DELETE FROM ${states} WHERE user_id=$1`,[id]);
      await client.query(`UPDATE ${links} SET status='revoking',generation=$2,updated_at=now(),revoke_lease_until=NULL
        WHERE user_id=$1 AND status NOT IN ('revoking','disconnected')`,[id,randomUUID()]);
      await cancelQueue(client,id);
      await client.query(`UPDATE arty_crm.workspace_watch SET active=false,sync_state='paused',lease_until=NULL,lease_token=NULL WHERE user_id=$1`,[id]);
      await client.query('DELETE FROM arty_crm.workspace_message WHERE user_id=$1',[id]);
      await client.query('DELETE FROM arty_crm.workspace_thread WHERE user_id=$1',[id]);
      await client.query(`UPDATE arty_crm.workspace_meeting SET sync_state='paused',lease_until=NULL,lease_token=NULL WHERE user_id=$1 AND sync_state='pending'`,[id]);
      await client.query("UPDATE arty_crm.workspace_draft SET content=content-'forward' WHERE user_id=$1 AND content ? 'forward'",[id]);
    });
    cache.delete(id);
  }
  async function maintain() {
    const cfg=google.config();
    const {rows}=await pool.query(`SELECT user_id,email FROM ${links} WHERE status IN ('connected','reconnect')`);
    for(const row of rows) {
      const person=member(row.user_id);
      if (!person) await disconnect(row.user_id);
      else if(person.email!==row.email){
        // Freeze provider access until the same Google subject is reverified.
        // A legitimate rename must not erase the cached conversation history.
        await pool.query(`UPDATE ${links} SET status='reconnect',updated_at=now()
          WHERE user_id=$1 AND email=$2 AND status='connected'`,[row.user_id,row.email]);
        cache.delete(row.user_id);
      }
    }
    await pool.query(`DELETE FROM ${states} WHERE expires_at<=now()`);
    if (!cfg) return;
    const {rows:revocations}=await pool.query(`SELECT user_id FROM ${links}
      WHERE status='revoking' AND coalesce(revoke_lease_until,now())<=now() LIMIT 4`);
    for (const {user_id:id} of revocations) {
      const {rows:[link]}=await pool.query(`UPDATE ${links} SET revoke_lease_until=now()+interval '2 minutes'
        WHERE user_id=$1 AND status='revoking' AND coalesce(revoke_lease_until,now())<=now() RETURNING *`,[id]);
      if(!link)continue;
      try {
        await google.revoke(cfg,link);
      } catch(error) {
        if(error.statusCode!==400) continue;
      }
      await pool.query(`UPDATE ${links} SET credential=NULL,status='disconnected',updated_at=now(),revoke_lease_until=NULL
        WHERE user_id=$1 AND generation=$2`,[id,link.generation]);
    }
  }
  async function linked(id,feature,client=pool) {
    const cfg=required(), person=checkMember(id), row=await lookup(id,client);
    if (row?.status!=='connected'||!row.features.includes(feature)||person.email!==row.email||!emailMatches(cfg,person)||
        (feature==='sync'&&!cfg.syncAllowed)||(feature==='send'&&!cfg.sendEnabled)) throw denied();
    return {cfg,row,person};
  }
  async function credentials(cfg,row) {
    const saved=cache.get(row.user_id);
    if(saved?.generation===row.generation&&saved.validUntil>Date.now()) return saved.token;
    const key=row.user_id+':'+row.generation;
    if(!refreshing.has(key)) refreshing.set(key,(async()=>{
      try {
        const result=await google.refresh(cfg,row);
        if(typeof result.access_token!=='string'||!result.access_token) throw new google.ProviderError(401,'reconnect');
        // Preserve a refresh token already accepted by the same generation if Google rotates it.
        if(typeof result.refresh_token==='string'&&result.refresh_token) {
          const value=google.seal(cfg,row.user_id,'refresh:'+row.google_sub,result.refresh_token);
          await pool.query(`UPDATE ${links} SET credential=$3 WHERE user_id=$1 AND generation=$2 AND status='connected'`,[row.user_id,row.generation,value]);
        }
        cache.set(row.user_id,{generation:row.generation,token:result.access_token,validUntil:Date.now()+Math.max(0,Math.min(3600,Number(result.expires_in)||3600)-60)*1000});
        return result.access_token;
      } catch(error) {
        if(error.reason==='reconnect') await reconnect(row);
        // A refresh failure occurs before any requested send.
        error.beforeDispatch=true;
        throw error;
      } finally { refreshing.delete(key); }
    })());
    return refreshing.get(key);
  }
  async function reconnect(row) {
    cache.delete(row.user_id);
    await pool.query(`UPDATE ${links} SET status='reconnect',updated_at=now() WHERE user_id=$1 AND generation=$2 AND status='connected'`,[row.user_id,row.generation]);
  }
  async function request(id,feature,path,options={}) {
    const service=feature==='calendar'?'calendar':'gmail';
    for(let attempt=0;attempt<2;attempt++){
      let link;
      try { link=await linked(id,feature); }
      catch(error) { error.beforeDispatch=true; throw error; }
      const token=await credentials(link.cfg,link.row);
      try {
        const now=await linked(id,feature);
        if (now.row.generation!==link.row.generation) throw denied();
        if (options.guard) await options.guard(now.person);
        const current=await linked(id,feature);
        if (current.row.generation!==link.row.generation) throw denied();
      } catch(error) { error.beforeDispatch=true; throw error; }
      try {
          return await google.api(service,path,token,options.method,options.payload,{etag:options.etag});
      } catch(error) {
        if(error.statusCode!==401)throw error;
        cache.delete(id);
        if(attempt===1){await reconnect(link.row);throw error;}
      }
    }
  }
  return { member,checkMember,status,begin,finish,disconnect,maintain,linked,request };
}

module.exports={ connections };
