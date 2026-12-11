'use strict';

const f=require('./crm-sales-fields');
const google=require('./google-workspace');
const { connections }=require('./crm-workspace-connections');
const { mail }=require('./crm-workspace-mail');
const { sync }=require('./crm-workspace-sync');
const { meetings }=require('./crm-workspace-calendar');
const c=require('./crm-workspace-content');
const signatures=require('./crm-email-signature');

function install(app,{pool,readDb,mutateDb,resolveSession,route}) {
  if(!pool)return;
  const accounts=connections(pool,readDb,resolveSession);
  const drafts=mail(pool,accounts);
  const inbox=sync(pool,accounts);
  const departmentInbox=require('./crm-department-inbox').create({accounts,readDb,mutateDb});
  const googleCalendar=require('./crm-google-calendar-hub').hub(pool,accounts);
  const events=meetings(pool,accounts,googleCalendar);
  let installed, running=false, timer;

  async function ready() {
    if(!installed) installed=pool.query("SELECT to_regclass('arty_crm.workspace_connection') IS NOT NULL AS present")
      .then(({rows})=>{
        if(!rows[0].present)throw new f.SalesError(503,'Apply the Workspace database migration.', 'Appliquez la migration de la base Workspace.');
      }).catch(error=>{installed=null;throw error;});
    await installed;
  }

  const add=(method,path,fn)=>route(method,'/workspace'+path,async(req,res)=>{
    await ready();
    const person=accounts.checkMember(String(req.session.userId),req.session.tokenHash);
    try {await fn(req,res,person);}
    catch(error){
      if(error instanceof google.ProviderError)throw new f.SalesError(503,
        'Google is unavailable. Review the connection and try again.', 'Google est indisponible. Vérifiez la connexion et réessayez.');
      throw error;
    }
  });
  const id=req=>f.uuid(req.params.id), body=req=>f.object(req.body);

  add('get','/status',async(_req,res,person)=>{
    const status=await accounts.status(person.id);
    let unread=0;
    if(status.status==='connected'&&status.syncAllowed&&status.features.includes('sync')){
      const {rows}=await pool.query(`SELECT count(*)::int AS unread
        FROM arty_crm.workspace_thread t
        JOIN arty_crm.workspace_watch w ON w.user_id=t.user_id AND w.opportunity_id=t.opportunity_id
        JOIN arty_crm.sales_record o ON o.id=w.opportunity_id JOIN arty_crm.sales_record c ON c.id=w.contact_id
        LEFT JOIN arty_crm.workspace_thread_state s ON s.user_id=t.user_id AND s.provider_id=t.provider_id
        WHERE NOT coalesce(s.archived,false) AND EXISTS (SELECT 1 FROM arty_crm.workspace_message received WHERE received.user_id=t.user_id AND received.thread_id=t.provider_id AND received.direction='incoming')
          AND t.user_id=$1 AND t.unread AND w.active AND o.archived_at IS NULL AND c.archived_at IS NULL
          AND (o.contact_id=c.id OR (o.kind='contact' AND o.id=c.id)) AND c.details->>'email'=w.contact_email
          AND ($2 OR (o.owner_user_id=ANY($3::text[]) AND c.owner_user_id=ANY($3::text[])))`,
      [person.id,person.scope.all,[person.id,...person.scope.people.map(user=>user.id)]]);
      unread=rows[0].unread;
    }
    res.json({...status,unread});
  });
  add('post','/connect',async(req,res,person)=>res.json(await accounts.begin(person.id,req.session.tokenHash,body(req).features)));
  add('delete','/connection',async(_req,res,person)=>{
    await accounts.disconnect(person.id);
    res.json(await accounts.status(person.id));
  });

  app.get('/api/google-workspace/oauth/callback',async(req,res)=>{
    const lang=req.locale==='fr'?'fr':'en';
    let ok=false,origin=google.config()?.origin;
    try {await ready();({origin}=await accounts.finish(req.query.state,req.query.code));ok=true;}
    catch(error){ if(error.code&&!['23505'].includes(error.code))console.error('Workspace callback error',error.code); }
    const message=ok
      ? lang==='fr'?'Connexion Google Workspace terminée. Vous pouvez fermer cet onglet.':'Google Workspace is connected. You can close this tab.'
      : lang==='fr'?'Connexion impossible. Revenez au CRM et recommencez avec votre compte professionnel.':'Connection failed. Return to the CRM and try again with your work account.';
    const nonce=google.random();
    const script=origin?`<script nonce="${nonce}">if(window.opener)window.opener.postMessage({type:'ARTY_WORKSPACE_CHANGED'},${JSON.stringify(origin)});</script>`:'';
    res.status(ok?200:400).set('Cache-Control','no-store').set('Referrer-Policy','no-referrer')
      .set('Content-Security-Policy',`default-src 'none';script-src 'nonce-${nonce}';base-uri 'none';frame-ancestors 'none'`)
      .type('html').send(`<!doctype html><html lang="${lang}"><meta charset="utf-8"><title>Arty Workspace</title><main><p>${message}</p></main>${script}</html>`);
  });

  async function mailbox(req,res,person,direct=false){
    const context=direct?await c.directContact(pool,person,id(req)):await c.salesContact(pool,person,id(req));
    const [items,tracks,attachments]=await Promise.all([
      drafts.list(person,context),inbox.detail(person,direct?{...context,opportunity:context.contact}:context),
      pool.query('SELECT id,name,content_type AS type FROM arty_crm.sales_attachment WHERE record_id=$1 ORDER BY created_at,id',[context.opportunity?.id||context.contact.id]),
    ]);
    res.json({contact:{id:context.contact.id,email:context.email,name:context.contact.name,
      doNotContact:Boolean(context.contact.details.doNotContact||context.contact.details.consent==='opted_out')},
      drafts:items,attachments:attachments.rows,direct,...tracks});
  }
  add('get','/opportunities/:id/mail',(req,res,person)=>mailbox(req,res,person));
  add('get','/contacts/:id/mail',(req,res,person)=>mailbox(req,res,person,true));
  add('get','/inbox',async(req,res,person)=>{
    const status=await accounts.status(person.id);
    if(status.status!=='connected'||!status.syncAllowed||!status.features.includes('sync'))return res.json({enabled:false,threads:[]});
    const page=f.number(Number(req.query.page||1),10000),q=f.text(req.query.q||'',100).toLowerCase();
    if(page===0)f.invalid();
    const people=[person.id,...person.scope.people.map(user=>user.id)];
    const {rows}=await pool.query(`SELECT t.provider_id AS id,t.subject,t.unread,t.updated_at AS "updatedAt",
      CASE WHEN o.kind='opportunity' THEN o.id END AS "opportunityId",CASE WHEN o.kind='opportunity' THEN o.name END AS "opportunityName",
      c.name AS "contactName",c.id AS "contactId",coalesce(s.archived,false) AS archived
      FROM arty_crm.workspace_thread t JOIN arty_crm.workspace_watch w ON w.user_id=t.user_id AND w.opportunity_id=t.opportunity_id
      JOIN arty_crm.sales_record o ON o.id=w.opportunity_id JOIN arty_crm.sales_record c ON c.id=w.contact_id
      LEFT JOIN arty_crm.workspace_thread_state s ON s.user_id=t.user_id AND s.provider_id=t.provider_id
      WHERE t.user_id=$1 AND w.active AND o.archived_at IS NULL AND c.archived_at IS NULL
        AND (o.contact_id=c.id OR (o.kind='contact' AND o.id=c.id)) AND c.details->>'email'=w.contact_email
        AND ($2 OR (o.owner_user_id=ANY($3::text[]) AND c.owner_user_id=ANY($3::text[])))
        AND (NOT $4 OR t.unread) AND coalesce(s.archived,false)=$6
        AND (($6 AND NOT $4) OR EXISTS (SELECT 1 FROM arty_crm.workspace_message received WHERE received.user_id=t.user_id AND received.thread_id=t.provider_id AND received.direction='incoming'))
        AND ($7='' OR strpos(lower(concat_ws(' ',t.subject,c.name,o.name,w.contact_email)),$7)>0
          OR EXISTS(SELECT 1 FROM arty_crm.workspace_message m WHERE m.user_id=t.user_id AND m.thread_id=t.provider_id AND strpos(lower(m.snippet),$7)>0))
        ORDER BY t.updated_at DESC,t.provider_id LIMIT 41 OFFSET $5`,
    [person.id,person.scope.all,people,req.query.unread==='1',(page-1)*40,req.query.archived==='1',q]);
    const latest=accounts.checkMember(person.id,req.session.tokenHash);
    const fresh=await accounts.status(person.id);
    if(latest.scope.all!==person.scope.all || latest.scope.people.map(user=>user.id).sort().join()!==person.scope.people.map(user=>user.id).sort().join()||
      fresh.status!=='connected'||!fresh.syncAllowed||!fresh.features.includes('sync'))f.missing();
    return res.json({enabled:true,threads:rows.slice(0,40),more:rows.length>40});
  });
  add('get','/drafts/:id',async(req,res,person)=>res.json(await drafts.read(person,id(req))));
  add('get','/outbox',async(req,res,person)=>{
    const groups={drafts:['draft','failed','uncertain'],sent:['sent'],scheduled:['queued','sending']};
    const mode=req.query.view||'drafts';
    const page=f.number(Number(req.query.page||1),10000),q=f.text(req.query.q||'',100).toLowerCase();
    if(!page||!Object.hasOwn(groups,mode))f.invalid();
    const people=[person.id,...person.scope.people.map(user=>user.id)].sort();
    const {rows}=await pool.query(`SELECT d.id,d.status,d.send_at AS "sendAt",d.updated_at AS date,
      d.content->>'subject' AS title,o.id AS "opportunityId",o.name AS "opportunityName",c.name AS "contactName",c.id AS "contactId"
      FROM arty_crm.workspace_draft d LEFT JOIN arty_crm.sales_record o ON o.id=d.opportunity_id
      JOIN arty_crm.sales_record c ON c.id=d.contact_id AND (o.contact_id=c.id OR o.id IS NULL)
      WHERE d.user_id=$1 AND ($2 OR ((o.id IS NULL OR o.owner_user_id=ANY($3::text[])) AND c.owner_user_id=ANY($3::text[])))
      AND o.archived_at IS NULL AND c.archived_at IS NULL AND d.contact_email=c.details->>'email'
      AND d.status=ANY($4::text[]) AND ($6='' OR strpos(lower(concat_ws(' ',d.content->>'subject',c.name,o.name,d.content->>'html')),$6)>0)
      ORDER BY d.updated_at DESC,d.id LIMIT 41 OFFSET $5`,
    [person.id,person.scope.all,people,groups[mode],(page-1)*40,q]);
    const latest=accounts.checkMember(person.id,req.session.tokenHash);
    if(latest.scope.all!==person.scope.all||[latest.id,...latest.scope.people.map(user=>user.id)].sort().join()!==people.join())f.missing();
    res.json({messages:rows.slice(0,40),more:rows.length>40});
  });
  add('put','/drafts/:id',async(req,res,person)=>res.json(await drafts.edit(person,id(req),body(req))));
  add('post','/drafts/:id/send',async(req,res,person)=>res.status(202).json(await drafts.queue(person,id(req),body(req))));
  add('post','/drafts/:id/retry',async(req,res,person)=>res.status(202).json(await drafts.queue(person,id(req),body(req),true)));
  add('post','/drafts/:id/check-sent',async(req,res,person)=>res.json(await drafts.reconcile(person,id(req))));
  add('delete','/drafts/:id',async(req,res,person)=>res.json(await drafts.cancel(person,id(req))));
  add('get','/signature',async(_req,res,person)=>res.json(signatures.view(person)));
  add('put','/signature',async(req,res,person)=>{
    const prefs=signatures.validate(body(req));
    if(!mutateDb)throw new f.SalesError(503,'Signature settings are unavailable.','Les paramètres de signature sont indisponibles.');
    const saved=mutateDb(db=>{
      const session=(db.sessions||[]).find(row=>row.tokenHash===req.session.tokenHash);
      const actor=resolveSession(db,session);
      if(!actor||String(actor.userId)!==person.id||!require('./crm-access').has(actor,'leads'))throw new f.SalesError(403,'Access denied.','Accès refusé.');
      const user=(db.users||[]).find(row=>String(row.id)===person.id);
      if(!user)f.missing();
      user.crmEmailSignature=prefs;
      return signatures.view(person,prefs);
    });
    res.json(saved);
  });
  add('get','/templates',async(_req,res,person)=>res.json(await drafts.templates(person)));
  add('put','/templates/:id',async(req,res,person)=>res.json(await drafts.template(person,id(req),body(req))));
  add('put','/opportunities/:id/watch',async(req,res,person)=>res.json(await inbox.setWatch(person,id(req),body(req))));
  add('post','/opportunities/:id/sync',async(req,res,person)=>res.status(202).json(await inbox.runSoon(person,id(req))));
  add('get','/opportunities/:id/threads/:thread',async(req,res,person)=>res.json(await inbox.conversation(person,id(req),req.params.thread)));
  add('post','/opportunities/:id/threads/:thread/read',async(req,res,person)=>res.json(await inbox.conversation(person,id(req),req.params.thread,true)));
  add('put','/contacts/:id/watch',async(req,res,person)=>res.json(await inbox.setWatch(person,id(req),body(req))));
  add('post','/contacts/:id/sync',async(req,res,person)=>res.status(202).json(await inbox.runSoon(person,id(req))));
  add('get','/contacts/:id/threads/:thread',async(req,res,person)=>res.json(await inbox.conversation(person,id(req),req.params.thread)));
  add('post','/contacts/:id/threads/:thread/read',async(req,res,person)=>res.json(await inbox.conversation(person,id(req),req.params.thread,true)));
  for(const kind of ['opportunities','contacts'])add('put','/'+kind+'/:id/threads/:thread/archive',async(req,res,person)=>
    res.json(await inbox.archive(person,id(req),req.params.thread,body(req).archived)));
  add('get','/opportunities/:id/calendar',async(req,res,person)=>res.json(await events.list(person,id(req))));
  add('get','/google-calendar/calendars',async(req,res,person)=>res.json(await googleCalendar.list(person)));
  add('get','/google-calendar/range',async(req,res,person)=>res.json(await googleCalendar.range(person,req.query)));
  add('patch','/google-calendar/event',async(req,res,person)=>res.json(await googleCalendar.mutate(person,body(req))));
  add('delete','/google-calendar/event',async(req,res,person)=>res.json(await googleCalendar.mutate(person,body(req),true)));
  add('get','/calendar/:id',async(req,res,person)=>res.json(await events.get(person,id(req))));
  add('put','/calendar/:id',async(req,res,person)=>res.json(await events.save(person,id(req),body(req))));
  add('post','/calendar/:id/cancel',async(req,res,person)=>res.json(await events.change(person,id(req),body(req))));
  add('post','/calendar/:id/retry',async(req,res,person)=>res.json(await events.change(person,id(req),body(req),true)));

  const runJobs=async()=>{
    if(running||!google.config())return;
    running=true;
    try {
      await ready();
      await accounts.maintain();
      const results=await Promise.allSettled([drafts.process(),inbox.process(),events.process(),departmentInbox.process()]);
      for(const result of results)if(result.status==='rejected') console.error('Workspace job failed',result.reason.code||result.reason.name);
    } finally { running=false; }
  };
  const tick=()=>runJobs().catch(error=>console.error('Workspace scheduling unavailable',error.code||error.name));
  app.locals.runCrmWorkspaceJobs=runJobs;
  app.locals.startCrmWorkspaceJobs=server=>{
    if(timer||!google.config())return;
    timer=setInterval(tick,12000);
    timer.unref();
    server.once('close',()=>{clearInterval(timer);timer=null;});
    tick();
  };
  app.locals.offboardCrmWorkspace=id=>{
    if(!google.config())return;
    ready().then(()=>accounts.disconnect(id)).catch(error=>console.error('Workspace offboarding will be retried',error.code||error.name));
  };
}

module.exports={ install };
