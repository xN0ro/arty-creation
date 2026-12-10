'use strict';

const {randomUUID}=require('node:crypto');
const {transaction}=require('./db/postgres');
const {record,writeHistory}=require('./crm-sales');
const f=require('./crm-sales-fields');
const twilio=require('./crm-twilio');

const conversations='arty_crm.phone_conversation';
const history='arty_crm.phone_activity';
const ledger='arty_crm.phone_consent';
const receipts='arty_crm.phone_read';
const intents='arty_crm.phone_call_intent';
const terminalSms=new Set(['delivered','undelivered','failed']);
const terminalCalls=new Set(['completed','missed','busy','failed','no-answer','canceled']);
const blocked=()=>new f.SalesError(403,'This contact has no active consent for that channel.','Le contact n’a pas de consentement actif pour ce canal.');
const unavailable=()=>new f.SalesError(503,'The phone integration is unavailable.','L’intégration téléphonique est indisponible.');
const conflict=()=>f.conflict('This conversation changed. Reload it and try again.','Cette conversation a changé. Rechargez-la et réessayez.');

function service(pool,authorize,readDb,provider=twilio){
  const latest=ctx=>[ctx.actorId,ctx.scope.all,ctx.ids,ctx.scope.canAssign];
  const owned=(ctx,row)=>ctx.scope.all||(row.owner_user_id?ctx.ids.includes(row.owner_user_id):
    ctx.scope.canAssign&&!row.record_id);
  const output=row=>({id:row.id,businessNumber:row.business_number,phone:row.remote_number,recordId:row.record_id,
    recordName:row.record_name,recordKind:row.record_kind,ownerId:row.owner_user_id,revision:row.revision,archived:Boolean(row.archived_at),
    date:row.updated_at,unread:Boolean(row.unread),summary:row.summary||'',kind:row.kind||''});
  const message=row=>({id:row.id,kind:row.kind,direction:row.direction,status:row.status,body:row.original_text||row.body||'',
    duration:row.duration_seconds,date:row.created_at,updatedAt:row.updated_at,playable:row.kind==='voicemail'&&row.status==='completed'});

  async function get(client,ctx,id,lock=false){
    const {rows:[row]}=await client.query(`SELECT p.*,r.name AS record_name,r.kind AS record_kind
      FROM ${conversations} p LEFT JOIN arty_crm.sales_record r ON r.id=p.record_id WHERE p.id=$1 ${lock?'FOR UPDATE OF p':''}`,[id]);
    if(!row||!owned(ctx,row))f.missing();
    if(row.record_id)await record(client,ctx,row.record_id,true);
    return row;
  }
  function confirmScope(req,ctx){
    if(authorize(req).accessKey!==ctx.accessKey)f.missing();
  }
  async function list(req,query){
    const ctx=authorize(req), q=f.text(query.q||'',100).toLowerCase();
    const page=f.number(Number(query.page||1),10000), kind=f.text(query.kind||'',10);
    if(!page||kind&&!['sms','call'].includes(kind))f.invalid();
    const {rows}=await pool.query(`SELECT p.*,r.name AS record_name,r.kind AS record_kind,a.kind,
      CASE WHEN a.kind='sms' THEN left(a.original_text,110) ELSE '' END AS summary,
      EXISTS(SELECT 1 FROM ${history} h WHERE h.conversation_id=p.id AND h.direction='incoming'
        AND h.updated_at>coalesce(s.read_through,'epoch')) AS unread
      FROM ${conversations} p LEFT JOIN arty_crm.sales_record r ON p.record_id=r.id
      LEFT JOIN ${receipts} s ON s.user_id=$1 AND s.conversation_id=p.id
      JOIN LATERAL (SELECT * FROM ${history} a WHERE a.conversation_id=p.id
        AND ($5='' OR a.kind=$5 OR ($5='call' AND a.kind='voicemail')) ORDER BY a.updated_at DESC,a.id DESC LIMIT 1) a ON true
      WHERE ($2 OR p.owner_user_id=ANY($3::text[]) OR ($4 AND p.owner_user_id IS NULL AND p.record_id IS NULL))
      AND (r.id IS NULL OR (r.archived_at IS NULL AND ($2 OR r.owner_user_id=ANY($3::text[]))))
      AND (p.archived_at IS NOT NULL)=$6
      AND ($7='' OR strpos(lower(concat_ws(' ',p.remote_number,r.name,a.original_text)),$7)>0 OR EXISTS (
        SELECT 1 FROM ${history} message WHERE message.conversation_id=p.id AND message.kind='sms'
        AND strpos(lower(coalesce(message.original_text,message.body)),$7)>0))
      AND (NOT $8 OR EXISTS(SELECT 1 FROM ${history} unread WHERE unread.conversation_id=p.id AND unread.direction='incoming'
        AND unread.updated_at>coalesce(s.read_through,'epoch')))
      ORDER BY p.updated_at DESC,p.id LIMIT 41 OFFSET $9`,[...latest(ctx),kind,query.archived==='1',q,query.unread==='1',(page-1)*40]);
    confirmScope(req,ctx);
    return {records:rows.slice(0,40).map(output),more:rows.length>40};
  }

  async function consent(client,phone,kind){
    const {rows:[choice]}=await client.query(`SELECT allowed,evidence,created_at FROM ${ledger}
      WHERE remote_number=$1 AND kind=$2 ORDER BY id DESC LIMIT 1`,[phone,kind]);
    return choice||null;
  }
  async function detail(req,id){
    const ctx=authorize(req), row=await get(pool,ctx,id);
    const page=f.number(Number(req.query?.messagesPage||1),10000);
    if(!page)f.invalid();
    const [sms,call,{rows}]=await Promise.all([
      consent(pool,row.remote_number,'sms'),consent(pool,row.remote_number,'call'),
      pool.query(`SELECT * FROM ${history} WHERE conversation_id=$1 ORDER BY created_at DESC,id DESC LIMIT 81 OFFSET $2`,[id,(page-1)*80]),
    ]);
    confirmScope(req,ctx);
    return {...output(row),consent:{sms,call},messages:rows.slice(0,80).reverse().map(message),older:rows.length>80};
  }
  async function read(req,id){
    const ctx=authorize(req);
    return transaction(pool,async client=>{
      await get(client,ctx,id,true);
      await client.query(`INSERT INTO ${receipts} VALUES ($1,$2,now())
        ON CONFLICT (user_id,conversation_id) DO UPDATE SET read_through=excluded.read_through`,[ctx.actorId,id]);
      return {};
    });
  }

  async function match(client,phone){
    const {rows}=await client.query(`SELECT id,owner_user_id FROM arty_crm.sales_record
      WHERE archived_at IS NULL AND kind IN ('contact','lead')
      AND details->>'phoneKey'=ANY($1::text[]) ORDER BY kind,id LIMIT 2`,[[phone.slice(1),phone.slice(2)]]);
    return rows.length===1?rows[0]:null;
  }
  async function inboundConversation(client,from,to){
    const linked=await match(client,from);
    const {rows:[row]}=await client.query(`INSERT INTO ${conversations} (business_number,remote_number,record_id,owner_user_id) VALUES ($1,$2,$3,$4)
      ON CONFLICT (business_number,remote_number) DO UPDATE SET remote_number=excluded.remote_number RETURNING *`,
    [to,from,linked?.id||null,linked?.owner_user_id||null]);
    return row;
  }
  async function begin(req,body){
    const ctx=authorize(req),cfg=provider.config();
    if(!cfg)throw unavailable();
    const source=await record(pool,ctx,f.uuid(body.recordId),true);
    const linked=source.kind==='opportunity'&&source.contact_id?await record(pool,ctx,source.contact_id,true):source;
    if(!['contact','lead'].includes(linked.kind))f.invalid();
    const phone=provider.number(linked.details.phone), business=provider.number(body.businessNumber||cfg.primary);
    if(!phone||!cfg.lines.includes(business)||phone===business)f.invalid();
    return transaction(pool,async client=>{
      confirmScope(req,ctx);
      const {rows:[row]}=await client.query(`INSERT INTO ${conversations} (business_number,remote_number,record_id,owner_user_id) VALUES ($1,$2,$3,$4)
        ON CONFLICT (business_number,remote_number) DO UPDATE SET remote_number=excluded.remote_number RETURNING *`,[business,phone,linked.id,linked.owner_user_id||ctx.actorId]);
      const visible=await get(client,ctx,row.id);
      return output(visible);
    });
  }
  async function settings(req,id,body){
    const ctx=authorize(req);
    return transaction(pool,async client=>{
      const row=await get(client,ctx,id,true);
      f.revision(body,row);
      let linked,owner=row.owner_user_id,archived=Boolean(row.archived_at);
      if(Object.hasOwn(body,'recordId')){
        if(!body.recordId)f.invalid();
        linked=await record(client,ctx,f.uuid(body.recordId),true);
        if(!['lead','contact'].includes(linked.kind))f.invalid();
        if(row.record_id&&linked.id!==row.record_id&&!ctx.scope.canAssign)f.missing();
        owner=linked.owner_user_id||owner||ctx.actorId;
      }
      if(Object.hasOwn(body,'owner')){
        if(!ctx.scope.canAssign)f.missing();
        const assignee=ctx.scope.assignee(f.text(body.owner||'',240));
        if(!assignee)f.invalid();
        const present=linked||row.record_id&&await record(client,ctx,row.record_id,true);
        if(present?.owner_user_id&&present.owner_user_id!==assignee.id)
          f.conflict('Assign the linked customer record first.','Réattribuez d’abord le dossier client associé.');
        owner=assignee.id;
      }
      if(Object.hasOwn(body,'archived')){
        if(typeof body.archived!=='boolean')f.invalid();
        archived=body.archived;
      }
      confirmScope(req,ctx);
      const {rows:[saved]}=await client.query(`UPDATE ${conversations} SET record_id=$2,owner_user_id=$3,
        archived_at=CASE WHEN $4 THEN coalesce(archived_at,now()) ELSE null END,revision=revision+1
        WHERE id=$1 RETURNING *`,[id,linked?.id||row.record_id,owner,archived]);
      return output({...saved,record_name:linked?.name||row.record_name});
    });
  }
  async function setConsent(req,id,body){
    const ctx=authorize(req),kind=f.text(body.kind,10),evidence=f.text(body.evidence||'',400);
    if(!['sms','call'].includes(kind)||typeof body.allowed!=='boolean'||!evidence)f.invalid();
    return transaction(pool,async client=>{
      const row=await get(client,ctx,id,true);
      if(!row.owner_user_id&&body.allowed)f.missing();
      await lockPhone(client,row.remote_number);
      await client.query(`INSERT INTO ${ledger} (remote_number,kind,allowed,evidence,actor_id) VALUES ($1,$2,$3,$4,$5)`,
        [row.remote_number,kind,body.allowed,evidence,ctx.actorId]);
      return {allowed:body.allowed};
    });
  }
  const lockPhone=(client,phone)=>client.query('SELECT pg_advisory_xact_lock(hashtext($1),4512)',[phone]);
  async function eligibility(client,ctx,row,kind){
    if(row.archived_at||!row.owner_user_id)throw blocked();
    const link=row.record_id&&await record(client,ctx,row.record_id,true);
    const state=await consent(client,row.remote_number,kind);
    if(!state?.allowed||link?.details.doNotContact||link?.details.consent==='opted_out')throw blocked();
  }

  async function recordEvidence(client,row,action,actor){
    if(!row.record_id)return;
    const {rows}=await client.query(`SELECT id FROM arty_crm.sales_record WHERE archived_at IS NULL
      AND kind='opportunity' AND owner_user_id IS NOT DISTINCT FROM $2
      AND (contact_id=$1 OR converted_from_id=$1)
      AND coalesce(details->>'stage','new') NOT IN ('won','lost') ORDER BY id LIMIT 2`,[row.record_id,row.owner_user_id]);
    const source={actorId:actor||'system:twilio'};
    await writeHistory(client,source,row.record_id,action);
    if(rows.length===1)await writeHistory(client,source,rows[0].id,action);
  }
  async function updateRecent(client,row,incoming=false){
    await client.query(`UPDATE ${conversations} SET updated_at=now(),
      archived_at=CASE WHEN $2 THEN NULL ELSE archived_at END WHERE id=$1`,[row.id,incoming]);
  }

  async function smsIn(body){
    const cfg=provider.config(),to=provider.number(body.To),from=provider.number(body.From);
    if(!cfg?.lines.includes(to)||!from||!provider.sid(body.MessageSid,'SM'))return;
    const words=String(body.Body||'').slice(0,1600);
    const optout=body.OptOutType==='STOP'||/^(stop|stopall|unsubscribe|cancel|end|quit|arrêt|arret|desabonner|désabonner)$/i.test(words.trim());
    await transaction(pool,async client=>{
      const row=await inboundConversation(client,from,to);
      const result=await client.query(`INSERT INTO ${history} (conversation_id,kind,direction,status,provider_id,original_text)
        VALUES ($1,'sms','incoming','received',$2,$3) ON CONFLICT (provider_id) DO NOTHING`,[row.id,body.MessageSid,words]);
      if(!result.rowCount)return;
      if(optout){
        await lockPhone(client,from);
        await client.query(`INSERT INTO ${ledger} (remote_number,kind,allowed,evidence,event_id)
          VALUES ($1,'sms',false,'Provider STOP',$2) ON CONFLICT (event_id) DO NOTHING`,[from,body.MessageSid]);
      }else await recordEvidence(client,row,'phoneSmsReply',null);
      await updateRecent(client,row,true);
    });
  }

  const smsRank={submitting:0,uncertain:0,accepted:1,queued:1,sending:2,sent:3,delivered:4,failed:4,undelivered:4};
  async function delivery(id,event){
    const status=event.status, providerId=event.sid;
    if(!Object.hasOwn(smsRank,status)||!provider.sid(providerId,'SM'))return null;
    return transaction(pool,async client=>{
      const {rows:[row]}=await client.query(`SELECT a.*,p.record_id,p.owner_user_id FROM ${history} a
        JOIN ${conversations} p ON p.id=a.conversation_id WHERE a.id=$1 AND a.kind='sms' AND a.direction='outgoing' FOR UPDATE OF a`,[id]);
      if(!row||row.provider_id&&row.provider_id!==providerId)return null;
      if(terminalSms.has(row.status)||smsRank[status]<smsRank[row.status])return message(row);
      const {rows:[saved]}=await client.query(`UPDATE ${history} SET provider_id=$2,status=$3,updated_at=now() WHERE id=$1 RETURNING *`,
        [id,providerId,status]);
      if(['sent','delivered'].includes(status)&&!['sent','delivered'].includes(row.status))
        await recordEvidence(client,row,'phoneSmsSent',row.actor_id);
      return message(saved);
    });
  }

  async function smsOut(req,id,body){
    const ctx=authorize(req),cfg=provider.config(),requestId=f.uuid(body.id),content=f.text(body.body,1300);
    if(!content)f.invalid();
    if(!cfg?.outbound||cfg.mode==='twilio'&&!cfg.identityLink)throw unavailable();
    const suffix=cfg.mode==='mock'?'Arty Création · STOP':'Arty Création · '+cfg.identityLink+' · STOP';
    const pending=await transaction(pool,async client=>{
      const row=await get(client,ctx,id,true);
      if(!cfg.lines.includes(row.business_number))throw unavailable();
      await lockPhone(client,row.remote_number);
      await eligibility(client,ctx,row,'sms');
      confirmScope(req,ctx);
      const {rows:[prior]}=await client.query(`SELECT * FROM ${history} WHERE id=$1`,[requestId]);
      if(prior){
        if(prior.conversation_id!==id||prior.actor_id!==ctx.actorId||prior.original_text!==content)conflict();
        return {prior};
      }
      await client.query(`INSERT INTO ${history} (id,conversation_id,kind,direction,status,actor_id,body,original_text)
        VALUES ($1,$2,'sms','outgoing','submitting',$3,$4,$5)`,[requestId,id,ctx.actorId,content+'\n'+suffix,content]);
      await updateRecent(client,row);
      return {to:row.remote_number,from:row.business_number};
    });
    if(pending.prior)return message(pending.prior);
    let result;
    try{result=await provider.send(cfg,{id:requestId,body:content+'\n'+suffix,...pending});}
    catch(error){
      const {rows:[row]}=await pool.query(`UPDATE ${history} SET status=$2,updated_at=now()
        WHERE id=$1 AND status='submitting' RETURNING *`,[requestId,error.definitive?'failed':'uncertain']);
      if(row)return message(row);
      const fallback=await pool.query(`SELECT * FROM ${history} WHERE id=$1`,[requestId]);
      return message(fallback.rows[0]);
    }
    return delivery(requestId,result);
  }

  async function voiceIntent(req,id){
    const ctx=authorize(req),cfg=provider.config();
    if(!cfg?.voice||!cfg.outbound)throw unavailable();
    return transaction(pool,async client=>{
      const row=await get(client,ctx,id,true);
      if(!cfg.lines.includes(row.business_number))throw unavailable();
      await lockPhone(client,row.remote_number);
      await eligibility(client,ctx,row,'call');
      confirmScope(req,ctx);
      await client.query(`DELETE FROM ${intents} WHERE expires_at<now()-interval '1 day'`);
      const {rows:[intent]}=await client.query(`INSERT INTO ${intents} (conversation_id,user_id) VALUES ($1,$2) RETURNING id`,[id,ctx.actorId]);
      return {intent: intent.id};
    });
  }

  async function routeOutbound(payload){
    const cfg=provider.config(),callSid=payload.CallSid;
    if(!cfg?.voice||!cfg.outbound||!provider.sid(callSid,'CA')||!/^\p{ASCII_Hex_Digit}{8}(?:-\p{ASCII_Hex_Digit}{4}){3}-\p{ASCII_Hex_Digit}{12}$/u.test(payload.Intent||''))return null;
    return transaction(pool,async client=>{
      const {rows:[result]}=await client.query(`SELECT i.*,p.business_number,p.remote_number,p.record_id,p.owner_user_id,p.archived_at
        FROM ${intents} i JOIN ${conversations} p ON p.id=i.conversation_id WHERE i.id=$1
        AND (i.provider_id=$2 OR (i.provider_id IS NULL AND i.expires_at>now())) FOR UPDATE OF i,p`,[payload.Intent,callSid]);
      if(!result||payload.From!=='client:'+provider.id(result.user_id))return null;
      const access=require('./crm-access'),db=readDb();
      const person=access.salesPeople(db).find(row=>row.id===result.user_id);
      if(!person||result.archived_at||!cfg.lines.includes(result.business_number))return null;
      await lockPhone(client,result.remote_number);
      const account=(db.users||[]).find(user=>String(user.id)===person.id);
      const permissions=access.activeStaffGrant(db,account)?.permissions||[];
      const scope=access.forActor(db,{userId:person.id,role:person.role,email:person.email,permissions});
      if(!scope.owns({ownerUserId:result.owner_user_id}))return null;
      try{await eligibility(client,{scope},result,'call');}catch{return null;}
      await client.query(`UPDATE ${intents} SET provider_id=$2 WHERE id=$1`,[result.id,callSid]);
      const {rowCount}=await client.query(`INSERT INTO ${history} (conversation_id,kind,direction,status,provider_id,actor_id)
        VALUES ($1,'call','outgoing','initiated',$2,$3) ON CONFLICT (provider_id) DO NOTHING`,[result.conversation_id,callSid,result.user_id]);
      if(rowCount)await updateRecent(client,{id:result.conversation_id});
      return {from:result.business_number,to:result.remote_number};
    });
  }
  async function routeInbound(payload){
    const cfg=provider.config(),to=provider.number(payload.To),from=provider.number(payload.From);
    if(!cfg?.lines.includes(to)||!from||!provider.sid(payload.CallSid,'CA'))return null;
    return transaction(pool,async client=>{
      const row=await inboundConversation(client,from,to);
      const {rowCount}=await client.query(`INSERT INTO ${history} (conversation_id,kind,direction,status,provider_id)
        VALUES ($1,'call','incoming','ringing',$2) ON CONFLICT (provider_id) DO NOTHING`,[row.id,payload.CallSid]);
      if(rowCount)await updateRecent(client,row,true);
      const user=row.owner_user_id||cfg.routing;
      const eligible=require('./crm-access').salesPeople(readDb()).some(person=>person.id===user);
      return {client:cfg.voice&&eligible?provider.id(user):'',voicemail:cfg.voicemail};
    });
  }
  async function callResult(callSid,status,duration){
    if(!provider.sid(callSid,'CA')||!terminalCalls.has(status))return null;
    return transaction(pool,async client=>{
      const {rows:[row]}=await client.query(`SELECT a.*,p.record_id,p.owner_user_id FROM ${history} a JOIN ${conversations} p ON p.id=a.conversation_id
        WHERE a.provider_id=$1 AND a.kind='call' FOR UPDATE OF a`,[callSid]);
      if(!row)return null;
      const safeStatus=row.direction==='incoming'&&(status!=='completed'||!duration)?'missed':status;
      if(!terminalCalls.has(row.status)){
        await client.query(`UPDATE ${history} SET status=$2,duration_seconds=$3,updated_at=now() WHERE id=$1`,[row.id,safeStatus,duration]);
        if(safeStatus==='completed'&&duration>0)await recordEvidence(client,row,'phoneCallCompleted',row.actor_id);
        await updateRecent(client,{id:row.conversation_id},safeStatus==='missed');
      }
      return {missed:row.direction==='incoming'&&(row.status==='missed'||safeStatus==='missed')};
    });
  }
  async function voicemail(payload){
    if(payload.RecordingStatus!=='completed'||!provider.sid(payload.RecordingSid,'RE')||!provider.sid(payload.CallSid,'CA'))return;
    await transaction(pool,async client=>{
      const {rows:[call]}=await client.query(`SELECT a.* FROM ${history} a WHERE provider_id=$1 AND kind='call'
        AND direction='incoming' AND status='missed'`,[payload.CallSid]);
      if(!call)return;
      const duration=Math.min(120,Math.max(0,parseInt(payload.RecordingDuration,10)||0));
      const result=await client.query(`INSERT INTO ${history} (conversation_id,kind,direction,status,provider_id,duration_seconds)
        VALUES ($1,'voicemail','incoming','completed',$2,$3) ON CONFLICT(provider_id) DO NOTHING`,[call.conversation_id,payload.RecordingSid,duration]);
      if(result.rowCount)await updateRecent(client,{id:call.conversation_id},true);
    });
  }
  async function playback(req,id){
    const ctx=authorize(req);
    const {rows:[row]}=await pool.query(`SELECT * FROM ${history} WHERE kind='voicemail' AND id=$1`,[id]);
    if(!row)f.missing();
    await get(pool,ctx,row.conversation_id);
    const buffer=await provider.recording(provider.config(),row.provider_id);
    confirmScope(req,ctx);
    return buffer;
  }
  return {list,detail,read,begin,settings,setConsent,smsIn,smsOut,delivery,voiceIntent,routeInbound,routeOutbound,callResult,voicemail,playback};
}
module.exports={service};
