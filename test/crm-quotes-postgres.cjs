'use strict';

const { test,before,after }=require('node:test');
const assert=require('node:assert/strict');
const { createHash,createHmac,randomUUID }=require('node:crypto');
const { mkdtempSync }=require('node:fs');
const { tmpdir }=require('node:os');
const { join }=require('node:path');
const { EventEmitter }=require('node:events');
const https=require('node:https');
const { createPool,migrate }=require('../db/postgres');
const { PDFDocument }=require('pdf-lib');

const postgres=new URL(process.env.ARTY_TEST_DATABASE_URL||'http://invalid.test');
assert(postgres.protocol==='postgresql:'&&['127.0.0.1','localhost'].includes(postgres.hostname)&&postgres.pathname.endsWith('_rehearsal'));
const pool=createPool(postgres.href);
Object.assign(process.env,{
  ARTY_DATA_DIR:mkdtempSync(join(tmpdir(),'arty-phase3-')),
  ARTY_CRM_SALES_DATABASE_URL:postgres.href,ARTY_CRM_SALES_DATABASE_NAME:postgres.pathname.slice(1),
  ARTY_CRM_QUOTE_PAYMENTS:'1',ARTY_PUBLIC_URL:'https://quotes.example.test',
  PAYMENT_PROVIDER:'stripe',STRIPE_MODE:'test',STRIPE_SECRET_KEY:'sk_test_phase3fixture',STRIPE_PUBLISHABLE_KEY:'pk_test_phase3fixture',
  STRIPE_WEBHOOK_SECRET:'phase3-webhook-fixture',RESEND_API_KEY:'',
});
const app=require('../server');
const { clock }=require('../crm-workflow');
const root='/api/admin/crm/sales';
const prefix=randomUUID().slice(0,8);
const future=new Date(Date.now()+10*86400000).toISOString().slice(0,10);
const tokenFor=name=>prefix+'-session-'+name;
const email=name=>name+'@example.test';
const roles=[['admin',101,''],['rep',102,'studio'],['other',103,'outside'],['client',104,'']];
const fixtureTime='2026-01-01T00:00:00Z';
const sessions=new Map();
let listener,origin,creates=0,legacyIntent=null;
const transport=https.request;

before(async()=>{
  await migrate(pool);
  https.request=function (options,callback) {
    assert.equal(options.hostname,'api.stripe.com','Only synthetic Stripe requests may leave the application');
    let raw='';
    const req=new EventEmitter();
    req.write=part=>{raw+=part;};
    req.end=()=>queueMicrotask(()=>{
      const p=new URLSearchParams(raw);
      let data;
      if (options.method==='POST'&&options.path==='/v1/checkout/sessions') {
        const id='cs_test_fixture'+(++creates);
        const orderId=p.get('metadata[orderId]'), crmQuoteId=p.get('metadata[crmQuoteId]');
        assert.equal(p.get('payment_intent_data[metadata][orderId]'),orderId);
        assert.equal(p.get('payment_intent_data[metadata][crmQuoteId]'),crmQuoteId);
        assert(options.headers['Idempotency-Key'].includes(orderId));
        assert.equal(new URL(p.get('success_url')).hash,'');
        data={id,mode:'payment',status:'open',livemode:false,payment_status:'unpaid',currency:'cad',
          amount_total:Number(p.get('line_items[0][price_data][unit_amount]')),metadata:{orderId,crmQuoteId},url:'https://checkout.stripe.com/c/pay/'+id};
        sessions.set(id,data);
      } else if (options.method==='GET'&&options.path.startsWith('/v1/checkout/sessions/')) {
        data=sessions.get(options.path.split('/').at(-1));
      } else if (options.method==='POST'&&options.path==='/v1/payment_intents') {
        legacyIntent={id:'pi_fixture_event',status:'requires_payment_method',amount:Number(p.get('amount')),
          currency:'cad',livemode:false,client_secret:'phase3_fixture_event',metadata:{
            eventRequestId:p.get('metadata[eventRequestId]'),quoteSetupKey:p.get('metadata[quoteSetupKey]'),
          }};
        assert(options.headers['Idempotency-Key']);
        data=legacyIntent;
      } else {
        assert.fail('Unexpected non-mocked provider call '+options.method+' '+options.path);
      }
      const res=new EventEmitter();
      res.statusCode=200;
      callback(res);
      res.emit('data',JSON.stringify(data));
      res.emit('end');
    });
    return req;
  };
  app.writeDB({
    adminEmails:[email('admin')], kits:[{id:31,name:'Peinture botanique',price:27.35,inStock:true,stockQty:30}],
    users:roles.map(([name,id])=>({id,name,email:email(name),role:name==='admin'?'admin':'user',provider:'local',emailVerifiedAt:fixtureTime})),
    adminAccessGrants:roles.filter(([, ,team])=>team).map(([name,id,crmTeamId])=>({id:'grant-'+id,verifiedUserId:id,acceptedAt:'2026-01-01T00:00:00Z',email:email(name),
      active:true,emailVerifiedAt:fixtureTime,permissions:['leads'],crmTeamId})),
    sessions:roles.map(([name,userId])=>({userId,expiresAt:'2099-01-01T00:00:00Z',tokenHash:createHash('sha256').update(tokenFor(name)).digest('hex')})),
    eventRequests:[{id:1903,reference:'FIX-1903',eventType:'Corporate painting workshop',email:'client@example.test',
      name:'Sample client',status:'nouvelle',crm:{ownerUserId:'102',status:'new'}}],
  });
  await new Promise(resolve=>{listener=app.app.listen(0,'127.0.0.1',resolve);});
  origin='http://127.0.0.1:'+listener.address().port;
});
after(async()=>{
  https.request=transport;
  if(listener) await new Promise(resolve=>listener.close(resolve));
  await app.app.locals.closeCrmSales();
  await pool.end();
});

async function request(path,{actor='rep',token,method='GET',body,code=200,headers={}}={}) {
  const bearer=token??(actor?tokenFor(actor):'');
  const response=await fetch(origin+path,{
    method,headers:{ 'Content-Type':'application/json','X-Arty-Language':'en', ...(bearer?{Authorization:'Bearer '+bearer}:{}),...headers },
    body:body===undefined?undefined:JSON.stringify(body),
  });
  const result=response.headers.get('content-type')?.includes('application/json')?await response.json():Buffer.from(await response.arrayBuffer());
  assert.equal(response.status,code,JSON.stringify(result).slice(0,500));
  return result;
}

const call=(path,opts)=>request(root+path,opts);
const api='/api/sales-quote';
const doc=(extra={})=>({
  title:'Devis '+prefix,recipient:'Studio fictif',email:'client@example.test',language:'fr',expiresOn:future,
  description:'Offre écrite pour une séance de créativité.',notes:'CONFIDENTIAL-MARGIN',discountCents:450,shippingCents:1000,
  address:{line1:'25 Sample St',city:'Montréal',province:'QC',postal:'H2X 1X1',country:'Canada'},
  lines:[{name:'Ensemble créatif',description:'Peinture et accessoires',quantity:3,unitCents:2750}],
  ...extra,
});
const post=(body,code=200)=>({method:'POST',body,code});
const patch=(body,code=200)=>({method:'PATCH',body,code});
const card=id=>'/records/'+id;
async function opp(pipeline,body={}) {
  const row=await call('/records',post({kind:'opportunity',name:'Project '+prefix,...body},201));
  return call(card(row.id)+'/pipeline',patch({pipeline,stage:pipeline==='partnership'?'prospecting':'new',revision:row.revision}));
}
async function draft(opportunity,body) {
  return call(card(opportunity.id)+'/quotes',post(body,201));
}
async function issue(quote) {
  const result=await call('/quotes/'+quote.id+'/issue',post({revision:quote.revision}));
  return result.sharePath.split('#').at(-1);
}
async function acceptQuote(token) {
  const quote=await request(api,{token});
  assert(quote.terms.fr.includes('Sommaire'));
  return request(api+'/decision',{token,...post({decision:'accepted',name:'Client Test',token:quote.offer.token,
    accepted:true,language:'fr',frenchVersionPresented:true})});
}
async function webhook(type,object) {
  const body={id:'evt_'+randomUUID(),type,data:{object}}, date=Math.floor(Date.now()/1000);
  const sig=createHmac('sha256',process.env.STRIPE_WEBHOOK_SECRET).update(date+'.'+JSON.stringify(body)).digest('hex');
  return request('/api/stripe/webhook',{actor:null,method:'POST',body,headers:{'stripe-signature':'t='+date+',v1='+sig}});
}

test('three pipelines are scoped and an administrator can customize and reorder stages',async()=>{
  const {pipelines}=await call('/pipelines');
  assert.deepEqual(pipelines.map(row=>row.id),['partnership','product','event']);
  assert.deepEqual(pipelines.map(row=>row.stages.length),[9,9,7]);
  const p=pipelines[1];
  const data={...p,stages:[p.stages[1],p.stages[0],...p.stages.slice(2),{id:'custom-'+prefix,en:'Wholesale review',fr:'Révision en gros',outcome:'open'}]};
  await call('/pipelines/product',{method:'PUT',body:data,code:403});
  const saved=await call('/pipelines/product',{actor:'admin',method:'PUT',body:data});
  assert.equal(saved.stages[1].id,'new');
  assert.equal(saved.revision,p.revision+1);
  const record=await opp('product');
  const values=await call('/pipelines/product/board?q='+prefix);
  assert(values.records.some(row=>row.id===record.id));
  const hidden=await call('/pipelines/product/board?q='+prefix,{actor:'other'});
  assert(!hidden.records.some(row=>row.id===record.id));
  assert.equal(hidden.stageTotals.new,undefined);
  const owner=await call('/pipelines/product/board?owner='+encodeURIComponent(email('rep'))+'&q='+prefix);
  assert(owner.records.some(row=>row.id===record.id));
  assert.equal(owner.stageTotals.new.count,1);
  await call('/pipelines/product',{actor:'admin',method:'PUT',body:{...saved,stages:saved.stages.filter(row=>row.id!=='new')},code:409});
  await call(card(record.id)+'/pipeline',patch({pipeline:'product',stage:'lost',revision:record.revision},400));
  const lost=await call(card(record.id)+'/pipeline',patch({pipeline:'product',stage:'lost',revision:record.revision,reason:'Budget shifted'}));
  assert.equal(lost.details.stage,'lost');
});

test('quote updates preserve revisions and protect customer terms and PDFs',async()=>{
  const record=await opp('product');
  const quote=await draft(record,doc());
  assert.equal(quote.document.subtotalCents,8250);
  assert.equal(quote.document.totalCents,10118);
  const old=await issue(quote);
  const directory=await call('/quote-directory?pipeline=product&q='+prefix);
  assert(directory.records.some(row=>row.id===quote.id&&row.status==='issued'));
  assert(!JSON.stringify(directory).includes('CONFIDENTIAL-MARGIN'));
  const hidden=await call('/quote-directory?q='+prefix,{actor:'other'});
  assert.equal(hidden.records.length,0);
  const next=await call('/quote-directory?q='+prefix+'&page=2');
  assert.equal(next.records.length,0);
  await call(card(record.id)+'/pipeline',patch({pipeline:'product',stage:'won',revision:record.revision,reason:'Manual close'},409));
  const second=await call('/quotes/'+quote.id,patch({...doc({title:'Version suivante'}),revision:quote.revision}));
  assert.equal(second.revision,2);
  await request(api,{token:old,code:404});
  const share=await issue(second);
  const viewer=await request(api,{token:share});
  assert.equal(viewer.document.title,'Version suivante');
  assert(!JSON.stringify(viewer).includes('CONFIDENTIAL-MARGIN'));
  assert(!Object.hasOwn(viewer.document,'address'));
  const pdf=await request(api+'/pdf',{token:share});
  assert(pdf.subarray(0,5).equals(Buffer.from('%PDF-')));
  assert.equal((await PDFDocument.load(pdf)).getPageCount(),1);
  const version=await call('/quotes/'+quote.id+'/version/1');
  assert.equal(version.snapshot.title,quote.document.title);
  assert(version.issued_at);
  await call('/quotes/'+quote.id,{actor:'other',code:404});
  const decline=await request(api+'/decision',{token:share,...post({name:'Sample customer',decision:'declined'})});
  assert.equal(decline.status,'declined');
  await request(api+'/decision',{token:share,...post({name:'Sample customer',decision:'accepted'},409)});
  const expiredQuote=await draft(record,doc()), expiredToken=await issue(expiredQuote);
  await pool.query("UPDATE arty_crm.sales_quote_version SET snapshot=jsonb_set(snapshot,'{expiresOn}','\"2000-01-01\"') WHERE quote_id=$1",[expiredQuote.id]);
  await request(api,{token:expiredToken,code:404});
  await request(api+'/decision',{token:expiredToken,...post({name:'Sample customer',decision:'accepted'},404)});
});

test('the combined quote directory filters before pagination and distinguishes viewing from payment',async()=>{
  const project=await opp('product',{name:'Directory sample '+prefix});
  const original=await draft(project,doc({title:'Earlier proposal '+prefix}));
  const token=await issue(original);
  await request(api,{token});
  const later=Array.from({length:42},()=>randomUUID());
  await pool.query(`INSERT INTO arty_crm.sales_quote (id,opportunity_id,pipeline_id,status)
    SELECT id,$2,'product','draft' FROM unnest($1::uuid[]) AS source(id)`,[later,project.id]);
  await pool.query(`INSERT INTO arty_crm.sales_quote_version (quote_id,revision,snapshot,actor_user_id)
    SELECT id,1,jsonb_build_object('title',$2::text,'recipient','Directory fixture','totalCents',1000),'102' FROM unnest($1::uuid[]) AS source(id)`,
  [later,'Latest drafts '+prefix]);
  const first=await call('/quote-directory?includeEvents=1&q='+prefix);
  assert.equal(first.records.length,40);
  assert.equal(first.more,true);
  assert(!first.records.some(row=>row.id===original.id));
  const filtered=await call('/quote-directory?includeEvents=1&status=issued&q='+prefix);
  assert.equal(filtered.records.find(row=>row.id===original.id).state,'viewed');
  const second=await call('/quote-directory?includeEvents=1&page=2&q='+prefix);
  assert(second.records.some(row=>row.id===original.id));
  assert.equal((await call('/quote-directory?includeEvents=1&status=paid&q='+prefix)).records.length,0);
  assert.equal((await call('/quote-directory?includeEvents=1&q='+prefix,{actor:'other'})).records.length,0);
});

test('pipeline uses recorded contact and retains manual control',async()=>{
  const contact=await call('/records',post({kind:'contact',details:{firstName:'Contact '+prefix}},201));
  const other=await call('/records',post({kind:'contact',details:{firstName:'Unrelated '+prefix}},201));
  const record=await opp('partnership',{name:'Contact evidence '+prefix,contactId:contact.id});
  const path=card(record.id);
  await call(path+'/history',post({method:'note',body:'Remember to reach out.'},204));
  assert.equal((await call(path)).pipelineStage,'prospecting');
  await call(card(other.id)+'/history',post({method:'call',body:'Call from an unrelated contact.',opportunityId:record.id},404));
  assert.equal((await call(path)).pipelineStage,'prospecting');
  await call(card(contact.id)+'/history',post({method:'call',body:'Called the customer.',opportunityId:record.id},204));
  assert((await call(card(contact.id))).history.some(row=>row.action==='call'));
  const contacted=await call(path);
  assert.equal(contacted.pipelineStage,'contacted');
  assert.equal(contacted.pipelineProgress.reason,'contact');
  const board=await call('/pipelines/partnership/board?q=Contact%20evidence');
  assert.equal(board.records.find(row=>row.id===record.id).pipelineStage,'contacted');
  const manual=await call(path+'/pipeline',patch({
    pipeline:'partnership',stage:'prospecting',revision:contacted.revision,automatic:false,
  }));
  await call(path+'/history',post({method:'email',body:'Sent a follow-up.'},204));
  assert.equal((await call(path)).pipelineStage,'prospecting');
  await call(path+'/pipeline',patch({pipeline:'partnership',stage:'prospecting',revision:manual.revision,automatic:true}));
  assert.equal((await call(path)).pipelineStage,'contacted');
});

test('verified customer account can review, accept, pay and follow its own quoted shipment',async()=>{
  const admin=(options={})=>({...options,actor:'admin'});
  const contact=await call('/records',admin(post({kind:'contact',websiteUserId:'104',
    details:{firstName:'Client',email:email('client')}},201)));
  const opportunity=await call('/records',admin(post({kind:'opportunity',name:'Account quote '+prefix,contactId:contact.id},201)));
  const recordPath=card(opportunity.id);
  await call(recordPath+'/pipeline',admin(patch({pipeline:'product',stage:'new',revision:opportunity.revision})));
  const proposal=await call(recordPath+'/quotes',admin(post(doc({
    title:'Account proposal',lines:[{kitId:31,quantity:1,unitCents:2499}],shippingCents:null,
  }),201)));
  assert.equal((await call(recordPath,admin())).pipelineStage,'new');
  await call('/quotes/'+proposal.id+'/issue',admin(post({revision:proposal.revision})));
  assert.equal((await call(recordPath,admin())).pipelineStage,'quoted');
  const account='/api/users/quotes', quotePath=account+'/'+proposal.id;
  const client=(options={})=>({...options,actor:'client'});
  await request(quotePath,{actor:'other',code:404});
  await request(quotePath+'/decision',{actor:'other',...post({revision:proposal.revision},404)});
  assert((await request(account,client())).find(row=>row.id===proposal.id));
  const display=await request(quotePath,client());
  assert.equal(display.order,null);
  assert.equal(display.canDecide,true);
  assert(!JSON.stringify(display).includes('CONFIDENTIAL-MARGIN'));
  await request(quotePath+'/decision',client(post({
    revision:0,name:'Client Test',decision:'declined',
  },409)));
  await request(quotePath+'/decision',client(post({
    revision:proposal.revision,name:'Client Test',decision:'request_change',message:'Please confirm the lead time.',
  })));
  assert.equal((await call(recordPath,admin())).pipelineStage,'negotiation');
  await request(quotePath+'/decision',client(post({
    revision:proposal.revision,decision:'accepted',name:'Client Test',token:display.offer.token,
    accepted:true,language:'fr',frenchVersionPresented:true,
  })));
  assert.equal((await call(recordPath,admin())).pipelineStage,'payment');
  assert.equal((await request(quotePath,client())).payable,true);
  await request(quotePath+'/payment',client(post({revision:proposal.revision})));
  const orderId='ARTY-Q-'+proposal.id;
  assert.equal((await request(quotePath,client())).order.state,'awaiting_payment');
  await webhook('payment_intent.succeeded',{id:'pi_account_fixture',amount:proposal.document.totalCents,amount_received:proposal.document.totalCents,
    status:'succeeded',currency:'cad',livemode:false,metadata:{orderId,crmQuoteId:proposal.id}});
  assert.equal((await call(recordPath,admin())).pipelineStage,'payment');
  process.env.ARTY_CRM_SYNTHETIC_REVIEW='1';
  try {
    assert.equal((await call(recordPath,admin())).pipelineStage,'won');
  } finally {
    delete process.env.ARTY_CRM_SYNTHETIC_REVIEW;
  }
  await request('/api/admin/orders/'+orderId+'/status',admin({
    method:'PUT',body:{status:'expédiée',tracking:{carrier:'Example carrier',number:'REF-1234',url:'https://tracking.example.test/REF-1234'}},
  }));
  const shipped=(await request(account,client())).find(row=>row.id===proposal.id);
  assert.deepEqual(shipped.order,{id:orderId,state:'shipped'});
  assert((await request('/api/orders/mine',client())).some(order=>order.id===orderId&&order.tracking.number==='REF-1234'));
  assert(!(await request('/api/orders/mine',{actor:'other'})).some(order=>order.id===orderId));
  await pool.query("UPDATE arty_crm.sales_quote_version SET snapshot=jsonb_set(snapshot,'{expiresOn}','\"2000-01-01\"') WHERE quote_id=$1",[proposal.id]);
  const history=await request(quotePath,client());
  assert.equal(history.payable,false);
  assert.equal(history.order.state,'shipped');
  const agreement=await request(quotePath+'/pdf',client());
  assert.equal(agreement.subarray(0,5).toString(),'%PDF-');
});

test('an accepted product quote creates one native order and reconciles capture and expiry',async()=>{
  const record=await opp('product');
  const input=doc({lines:[{kitId:31,quantity:4,unitCents:2499}],shippingCents:null});
  const quote=await draft(record,input);
  const share=await issue(quote);
  await request(api+'/payment',{token:share,...post({},409)});
  await acceptQuote(share);
  await call('/quotes/'+quote.id,patch({...input,revision:quote.revision},409));
  const [one,two]=await Promise.all([1,2].map(()=>request(api+'/payment',{token:share,...post({})})));
  assert.equal(one.url,two.url);
  let db=app.readDB();
  let order=db.orders.find(item=>item.crmQuoteId===quote.id);
  assert.equal(db.orders.filter(item=>item.crmQuoteId===quote.id).length,1);
  assert.equal(db.kits.find(kit=>kit.id===31).stockQty,30);
  assert.equal(order.items[0].unitPrice,24.99);
  assert.equal(db.eventRequests.length,1);
  const intent={id:'pi_product_fixture',amount:quote.document.totalCents,amount_received:quote.document.totalCents-1,
    status:'succeeded',currency:'cad',livemode:false,metadata:{orderId:order.id,crmQuoteId:quote.id}};
  await webhook('payment_intent.succeeded',intent);
  assert.equal((await request(api,{token:share})).payment.state,'pending');
  await webhook('payment_intent.succeeded',{...intent,amount_received:intent.amount});
  assert.equal((await request(api,{token:share})).payment.state,'paid');
  const set=await draft(record,input), fresh=await issue(set);
  await acceptQuote(fresh);
  await request(api+'/payment',{token:fresh,...post({})});
  db=app.readDB();
  order=db.orders.find(item=>item.crmQuoteId===set.id);
  assert.equal(db.kits.find(kit=>kit.id===31).stockQty,30);
  const session=sessions.get(order.stripe.checkoutSessionId);
  await webhook('checkout.session.expired',{...session,status:'expired'});
  await webhook('checkout.session.expired',{...session,status:'expired'});
  assert.equal(app.readDB().kits.find(kit=>kit.id===31).stockQty,30);
  assert.equal((await request(api,{token:fresh})).payment.state,'cancelled');
});

test('the linked event pipeline delegates quotation, agreement and capture to the current website flow',async()=>{
  const legacy=await call('/legacy',post({kind:'event',id:'1903'}));
  const record=await call(card(legacy.id)+'/pipeline',patch({pipeline:'event',stage:'new',revision:legacy.revision}));
  assert.equal((await call(card(record.id)+'/quotes')).eventId,'1903');
  await call(card(record.id)+'/quotes',post(doc(),409));
  const issued=await request('/api/admin/event-requests/1903/payment-link',{actor:'admin',...post({
    quoteLines:[{description:'Peinture en groupe',quantity:4,unitPrice:25}],quoteAddress:{province:'QC'},
  })});
  assert.equal((await call(card(record.id))).pipelineStage,'quoted');
  const token=issued.paymentLink.split('/event-quote/')[1];
  const publicPath='/api/event-quotes/'+token;
  const quote=await request(publicPath,{actor:null});
  assert(quote.offer.token);
  await request(publicPath+'/payment',{actor:null,...post({},409)});
  await request(publicPath+'/respond',{actor:null,...post({action:'accept',revision:issued.request.quoteRevision,
    token:quote.offer.token,language:'fr',accepted:true,frenchVersionPresented:true})});
  assert.equal((await call(card(record.id))).pipelineStage,'payment');
  await request(publicPath+'/payment',{actor:null,...post({})});
  assert.equal(legacyIntent.amount,Math.round(issued.request.quoteAmount*100));
  await webhook('payment_intent.succeeded',{...legacyIntent,status:'succeeded',amount_received:legacyIntent.amount});
  assert.equal((await call(card(record.id)+'/quotes')).payment.state,'paid');
  assert.equal(app.readDB().eventRequests.length,1);
});
test('signed partnership agreements have renewal reminders and no payment state',async()=>{
  const record=await opp('partnership');
  const path=card(record.id);
  const today=clock().slice(0,10);
  await call(path+'/pipeline',patch({pipeline:'partnership',stage:'signed',revision:record.revision},409));
  const attachment=Buffer.alloc(2*1024*1024,32);
  attachment.write('%PDF-1.4\nSynthetic white space');
  await call(path+'/attachments',post({name:'Draft.pdf',base64:attachment.toString('base64')},204));
  const detail=await call(path);
  const docId=detail.attachments[0].id;
  const agreement=await call(path+'/agreement',post({revision:0,title:'Studio partnership',status:'signed',signedOn:today,renewOn:today,attachmentId:docId},201));
  assert.equal(agreement.revision,1);
  const signed=await call(path+'/pipeline',patch({pipeline:'partnership',stage:'signed',revision:record.revision}));
  assert.equal(signed.pipelineStage,'signed');
  const reminders=await call('/pipelines/partnership/board?renewals=1');
  assert(reminders.records.some(row=>row.id===record.id));
  const proposal=await draft(record,doc());
  const share=await issue(proposal);
  await acceptQuote(share);
  assert.equal((await request(api,{token:share})).payable,false);
  await request(api+'/payment',{token:share,...post({},503)});
  assert(!app.readDB().orders.some(item=>item.crmQuoteId===proposal.id));
});
