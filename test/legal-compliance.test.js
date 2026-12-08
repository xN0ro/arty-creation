'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const {harness,deferred}=require('./helpers/phase-one');
const {gzipSync}=require('node:zlib');
const fixtureKeys=['privacy','sales','shipping','returns','publicEvents','privateEvents','cookies','studio'];
const fixtureCopy=Object.fromEntries(fixtureKeys.map(key=>[key,Object.fromEntries(['fr','en'].map(lang=>[lang,
  Array.from({length:3},(_,i)=>({heading:key+' '+lang+' '+i,body:'Synthetic document text '+i}))
]))]));
process.env.ARTY_LEGAL_DRAFTS_GZIP=gzipSync(JSON.stringify(fixtureCopy)).toString('base64');
const h=harness();
const owner={token:h.ownerToken};
const proof=(token,language='fr')=>({token,accepted:true,frenchVersionPresented:true,language,englishChoice:language==='en'});
const kitBody=()=>({items:[{id:1,qty:1}],customer:h.customer,address:h.address,checkoutMode:'guest'});
const legalBusiness={legalName:'Synthetic Arty CC',address:'1 Example Street, Montréal, QC H2X 1Y4',
  email:'merchant@example.test',phone:'514-555-0111',privacyOfficerTitle:'Privacy Officer',
  privacyEmail:'privacy@example.test',shippingTimingFr:'4 jours ouvrables',shippingTimingEn:'4 business days',
  confirm:true,evidence:'Local fixture only'};
const locales=word=>({
  fr:{title:'Conditions test '+word,sections:[{heading:'Livraison',body:'Sommaire test '+word}]},
  en:{title:'Test terms '+word,sections:[{heading:'Delivery',body:'Test summary '+word}]}
});
const publicationDate=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const orderBody=(body,offer)=>({body:{...body,agreement:offer}});
const eventRow=()=>({id:41,reference:'SYNTHETIC-41',eventType:'Synthetic booking',name:'Example Customer',email:'event@example.test',
  status:'nouvelle',preferredDate:'2099-08-02',eventTime:'13:00',location:'Example venue',guests:12,
  address:h.address,servicePath:'expert',locale:'en'});
const quotePath='/admin/event-requests/41/payment-link';
const issue=(amount=200)=>h.api(quotePath,{...owner,body:{quoteSubtotal:amount,quoteDetails:{company:'Example Inc.',duration:'2 h'}}});
const tokenOf=result=>result.data.paymentLink.split('/').at(-1);
async function acceptQuote(token,language='fr'){
  const quote=await h.api('/event-quotes/'+token);
  assert.equal(quote.status,200);
  const vote=await h.api('/event-quotes/'+token+'/respond',{body:{
    ...proof(quote.data.offer.token,language),action:'accept',revision:quote.data.revision
  }});
  assert.equal(vote.status,200,JSON.stringify(vote.data));
  return vote;
}

test('checkout requires the current reviewed contract and records a single accepted order',async()=>{
  h.seed({kits:[h.kit()]});
  const body=kitBody();
  assert.equal((await h.api('/orders',{body})).data.code,'agreement_required');
  const review=await h.api('/checkout/agreement',{body});
  assert.equal(review.status,200);
  assert.match(review.data.fr,/Sommaire de la commande/);
  assert.match(review.data.en,/Order summary/);
  const pricing=await h.api('/checkout-quote',{body});
  assert.deepEqual(review.data.pricing,pricing.data);
  assert.equal((await h.api('/orders',orderBody(body,{...proof(review.data.token,'en'),englishChoice:false}))).status,409);
  assert.equal((await h.api('/orders',orderBody({...body,customer:{...body.customer,email:'changed@example.test'}},proof(review.data.token)))).status,409);
  assert.equal(h.provider.created.size,0);
  const pdf=await h.api('/checkout/agreement/pdf',{body:{...body,offerToken:review.data.token,agreementLanguage:'en'}});
  assert.equal(pdf.status,200);
  assert.match(pdf.headers.get('content-type'),/application\/pdf/);
  const results=await Promise.all([h.api('/orders',orderBody(body,proof(review.data.token,'en'))),
    h.api('/orders',orderBody(body,proof(review.data.token,'en')))]);
  assert.deepEqual(results.map(entry=>entry.status).sort(),[200,409]);
  assert.equal(h.provider.created.size,1);
  const db=h.server.readDB(),agreement=db.orders[0].agreement;
  assert.equal(agreement.language,'en');
  assert.ok(agreement.frenchDeliveredAt);
  assert.equal(agreement.documents[0].document,'sales');
  assert.ok(agreement.snapshot.total>0);
  const payment=h.provider.intents.values().next().value;
  await h.webhook(h.paid(payment),'payment_intent.succeeded');
  assert.ok([...h.provider.emails.values()].some(email=>email.attachments?.some(attachment=>attachment.content.startsWith('JVBER'))));
});

test('owner drafts remain private, approval protects versions, and case exports need verification',async()=>{
  assert.equal((await h.api('/admin/legal')).status,401);
  assert.equal((await h.api('/admin/legal/business',{...owner,method:'PUT',body:legalBusiness})).status,200);
  const draft=await h.api('/admin/legal/drafts/sales',{...owner,method:'PUT',body:{locales:locales('one'),revision:null}});
  assert.equal(draft.status,200);
  assert.equal((await h.api('/admin/legal/drafts/sales',{...owner,method:'PUT',body:{locales:locales('stale')}})).status,409);
  assert.equal((await h.api('/admin/legal/publish/sales',{...owner,body:{revision:draft.data.revision}})).status,400);
  const publish=revision=>h.api('/admin/legal/publish/sales',{...owner,body:{approve:true,reviewReference:'Synthetic review',
    effectiveDate:publicationDate(),revision}});
  const first=await publish(draft.data.revision);
  assert.equal(first.status,200);
  const updated=await h.api('/admin/legal/drafts/sales',{...owner,method:'PUT',body:{locales:locales('two')}});
  const second=await publish(updated.data.revision);
  assert.notEqual(second.data.id,first.data.id);
  const register=await h.api('/admin/legal',owner);
  assert.match(register.data.versions.sales[0].locales.en.title,/one/);
  assert.match(register.data.versions.sales[1].locales.en.title,/two/);
  const privacy=await h.api('/privacy/requests',{body:{email:'request@example.test',type:'access',message:'I request access.'}});
  assert.equal(privacy.status,201);
  const path='/admin/legal/requests/'+privacy.data.reference;
  assert.equal((await h.api(path+'/export',{...owner,body:{}})).status,400);
  assert.equal((await h.api(path,{...owner,method:'PATCH',body:{status:'verified',note:'Verified in controlled fixture.'}})).status,200);
  assert.equal((await h.api(path+'/export',{...owner,body:{}})).data.reviewRequired,true);
});

test('the policy centre searches live translations and links directly to browser-readable sections',async()=>{
  const page=(url)=>h.api(url,{prefix:''});
  const privacy=await page('/en/legal/privacy');
  assert.equal(privacy.status,200);
  assert.match(privacy.data,/Stripe processes card payments/);
  assert.match(privacy.data,/Analytics and advertising/);
  assert.doesNotMatch(privacy.data,/Download PDF/);
  const fr=await page('/legal?q=expedier');
  assert.match(fr.data,/<html lang="fr">/);
  assert.match(fr.data,/\/legal\/sales#section-2/);
  const sales=await page('/en/legal?q=shipping');
  assert.match(sales.data,/\/en\/legal\/sales#section-2/);
  const noMatch=await page('/en/legal?q=sensitive-fictional-term');
  assert.match(noMatch.data,/0 results/);
  const root=await page('/en/legal');
  assert.match(root.data,/role="search"/);
  assert.match(root.data,/\/en\/legal\/privacy#section-1/);
  const draft=await h.api('/admin/legal/drafts/studio',{...owner,method:'PUT',body:{locales:locales('private-marker')}});
  assert.equal(draft.status,200);
  assert.match((await page('/en/legal/studio')).data,/Using Arty Studio/);
  assert.equal((await page('/en/legal/studio?version='+draft.data.revision)).status,404);
  assert.doesNotMatch((await page('/en/legal?q=private-marker')).data,/Test summary private-marker/);
  await h.api('/admin/legal/business',{...owner,method:'PUT',body:legalBusiness});
  const publish=await h.api('/admin/legal/publish/studio',{...owner,body:{approve:true,reviewReference:'Test approval',
    effectiveDate:publicationDate(),revision:draft.data.revision}});
  assert.equal(publish.status,200);
  assert.match((await page('/en/legal?q=private-marker')).data,/\/en\/legal\/studio/);
  const published=await page('/en/legal/studio');
  assert.match(published.data,/Test summary private-marker/);
  assert.match(published.data,/Effective date/);
  assert.doesNotMatch(published.data,/Download PDF/);
});

test('prepared bilingual policies and verified details use the existing publication register',async()=>{
  const register=await h.api('/admin/legal',owner);
  assert.equal(Object.keys(register.data.drafts).length,8);
  assert.ok(Object.values(register.data.drafts).every(draft=>draft.prepared&&
    draft.locales.fr.sections.length>=3&&draft.locales.en.sections.length===draft.locales.fr.sections.length));
  assert.equal(h.server.readDB().legal?.drafts?.privacy,undefined);
  const publish=(draft,details={})=>h.api('/admin/legal/publish/privacy',{...owner,body:{
    revision:draft.revision,effectiveDate:publicationDate(),approve:true,reviewReference:'Fixture review',...details}});
  const draft=register.data.drafts.privacy;
  assert.equal((await publish(draft)).data.code,'missingBusiness');
  await h.api('/admin/legal/business',{...owner,method:'PUT',body:legalBusiness});
  assert.equal((await publish(draft)).data.code,'missingPublicationDetails');
  await h.api('/admin/legal/business',{...owner,method:'PUT',body:{...legalBusiness,privacyOfficerTitleEn:'Privacy officer',
    retentionFr:'Texte de conservation vérifié.',retentionEn:'Verified retention information.'}});
  const ready=(await h.api('/admin/legal',owner)).data;
  assert.deepEqual(ready.readiness.privacy.missing,[]);
  assert.equal((await publish(draft)).data.code,'staleBusiness');
  const done=await publish(draft,{businessRevision:ready.readiness.privacy.businessRevision});
  assert.equal(done.status,200);
  assert.match(JSON.stringify(done.data.locales.en),/Verified retention information/);
  const page=await h.api('/en/legal/privacy?version='+done.data.id,{prefix:''});
  assert.match(page.data,/Privacy officer and contact details/);
  assert.match(page.data,/Last updated/);
  assert.match(page.data,/Request access/);
  assert.match(page.data,/Change privacy preferences/);
});

test('legal service forms route to the existing service queue and send acknowledgments',async()=>{
  const types={refund:'orders',damaged:'orders',cancel:'events'};
  for(const [requestKind,channel] of Object.entries(types)){
    const form=await h.api('/en/legal/help?type='+requestKind,{prefix:''});
    assert.match(form.data,new RegExp('data-kind="'+requestKind+'"'));
    const response=await h.api('/contact',{body:{requestKind,name:'Synthetic Customer',email:'service@example.test',
      orderReference:'EVENT-OR-ORDER-123',message:'Please help me with this synthetic request.'}});
    assert.equal(response.status,200);
    const ticket=h.server.readDB().supportRequests.find(row=>row.id===response.data.reference);
    assert.equal(ticket.channel,channel);
    assert.equal(ticket.orderReference,'EVENT-OR-ORDER-123');
  }
  const access=await h.api('/en/legal/privacy-request?type=access',{prefix:''});
  assert.match(access.data,/value="access" selected/);
  const privacy=await h.api('/privacy/requests',{body:{email:'privacy@example.test',type:'complaint',message:'Synthetic privacy complaint'}});
  assert.equal(privacy.data.emailStatus,'sent');
  const record=h.server.readDB().legal.requests[0];
  assert.equal(record.assignedQueue,'privacy');
  assert.equal(record.emailStatus,'sent');
  assert.ok([...h.provider.emails.values()].some(email=>email.text?.includes(privacy.data.reference)&&
    !email.text.includes(record.message)));
});

test('private quote replacement cancels the previous attempt and archives its accepted revision',async()=>{
  h.seed({eventRequests:[eventRow()]});
  const original=await issue();
  assert.equal(original.status,200,JSON.stringify(original.data));
  const token=tokenOf(original),path='/event-quotes/'+token;
  assert.equal((await h.api(path+'/payment',{body:{}})).status,409);
  assert.equal((await h.api(path+'/proposal.pdf?lang=fr')).status,200);
  const agreed=await acceptQuote(token,'en');
  assert.equal(agreed.data.agreementStage,'accepted');
  const started=await h.api(path+'/payment',{body:{}});
  assert.equal(started.status,200,JSON.stringify(started.data));
  const second=await issue(260);
  assert.equal(second.status,200,JSON.stringify(second.data));
  assert.equal(h.provider.intents.get(started.data.paymentIntentId).status,'canceled');
  assert.equal((await h.api(path+'/payment',{body:{}})).status,404);
  const row=h.server.readDB().eventRequests[0];
  assert.equal(row.quoteHistory[0].agreement.revision,1);
  assert.equal(row.quoteHistory[0].agreement.snapshot.subtotal,200);
  assert.equal(row.quoteRevision,2);
  assert.equal(row.quoteSnapshot.subtotal,260);
});

test('a payment starting or processing cannot be overwritten by a quote revision',async()=>{
  h.seed({eventRequests:[eventRow()]});
  const original=await issue(), path='/event-quotes/'+tokenOf(original);
  await acceptQuote(tokenOf(original));
  const waiting=deferred(), resumed=deferred();
  h.provider.extras.request=async call=>{
    if(call.host==='api.stripe.com'&&call.method==='POST'&&call.path==='/v1/payment_intents'){waiting.resolve();await resumed.promise;}
  };
  const pending=h.api(path+'/payment',{body:{}});
  try{
    await waiting.promise;
    assert.equal((await issue(245)).status,409);
  }finally{resumed.resolve();}
  const opened=await pending;
  assert.equal(opened.status,200);
  const intent=h.provider.intents.get(opened.data.paymentIntentId);
  intent.status='processing';
  assert.equal((await issue(245)).status,409);
  assert.equal(h.server.readDB().eventRequests[0].paymentReference,intent.id);
  Object.assign(intent,h.paid(intent));
  assert.equal((await issue(245)).status,409);
  assert.equal(h.server.readDB().eventRequests[0].quotePaymentStatus,'paid');
  assert.equal(h.server.readDB().eventRequests[0].quoteRevision,1);
});

test('customer modifications and declines are tied to a revision; owner cancellation retires the intent',async()=>{
  h.seed({eventRequests:[eventRow()]});
  const predicted=await issue();
  const token=tokenOf(predicted), route='/event-quotes/'+token;
  await h.api(route);
  const response=await h.api(route+'/respond',{body:{action:'request_change',revision:1,message:'Please quote for ten guests.'}});
  assert.equal(response.status,200);
  assert.equal(response.data.agreementStage,'modification_requested');
  assert.equal((await h.api(route+'/respond',{body:{action:'decline',revision:9}})).status,409);
  const declined=await h.api(route+'/respond',{body:{action:'decline',revision:1}});
  assert.equal(declined.data.agreementStage,'declined');
  const next=await issue(240), nextToken=tokenOf(next), nextPath='/event-quotes/'+nextToken;
  await acceptQuote(nextToken);
  const payment=await h.api(nextPath+'/payment',{body:{}});
  const cancellation=await h.api('/admin/event-requests/41/agreement-cancellation',{...owner,body:{reason:'Synthetic cancellation'}});
  assert.equal(cancellation.status,200,JSON.stringify(cancellation.data));
  assert.equal(h.provider.intents.get(payment.data.paymentIntentId).status,'canceled');
  assert.equal((await h.api(nextPath+'/payment',{body:{}})).status,404);
  assert.equal(h.server.readDB().eventRequests[0].quoteAgreement.snapshot.subtotal,240);
  assert.equal(h.server.readDB().legal.audit.at(-1).action,'event-proposal-cancelled');
});

test('analytics and written marketing attribution require corresponding signed choices',async()=>{
  const track={consent:true,event:'page_view',page:'/synthetic'};
  assert.equal((await h.api('/marketing-insights/track',{body:track})).status,400);
  const choices=async (analytics,marketing)=>{
    const response=await h.api('/privacy/preferences',{body:{version:2,analytics,marketing}});
    assert.equal(response.status,200);
    return response.headers.get('set-cookie').split(';')[0];
  };
  const body={name:'Privacy Tester',email:'privacy-test@example.test',message:'Testing a synthetic customer request',
    topic:'autre',marketingAttribution:{firstTouch:{source:'newsletter',campaign:'test',gclid:'PRIVATE_CLICK',
      landingPage:'https://example.test/secret-token'}}};
  assert.equal((await h.api('/contact',{body})).status,200);
  const allowed=await choices(true,true);
  assert.equal((await h.api('/marketing-insights/track',{body:track,headers:{Cookie:allowed}})).status,204);
  assert.equal((await h.api('/contact',{body:{...body,email:'opted-in@example.test'},headers:{Cookie:allowed}})).status,200);
  const withdrawn=await choices(false,false);
  assert.equal((await h.api('/marketing-insights/track',{body:track,headers:{Cookie:withdrawn}})).status,400);
  assert.equal((await h.api('/marketing-insights/track',{body:track,headers:{Cookie:allowed+'forged'}})).status,400);
  const db=h.server.readDB();
  const records=Object.values(db.contactRequests||{});
  assert.deepEqual(records.find(item=>item.email===body.email).marketingAttribution,{});
  const saved=records.find(item=>item.email==='opted-in@example.test').marketingAttribution;
  assert.equal(saved.firstTouch.source,'newsletter');
  assert.equal(saved.consentVersion,2);
  assert.equal(saved.firstTouch.gclid,undefined);
  assert.equal(saved.firstTouch.landingPage,undefined);
});

test('private quote email, payment and verified customer profile use the same event',async()=>{
  const customerToken='quote-owner-session',otherToken='quote-other-session',unverifiedToken='quote-unverified-session';
  const event={...eventRow(),userId:null};
  const seed=h.server.readDB();
  h.seed({
    users:[...seed.users,
      {id:201,email:event.email,name:'Example Customer',role:'user',provider:'local',emailVerifiedAt:'2026-01-01T00:00:00Z'},
      {id:202,email:'other@example.test',name:'Other',role:'user',provider:'local',emailVerifiedAt:'2026-01-01T00:00:00Z'},
      {id:203,email:'unverified@example.test',name:'Unverified',role:'user',provider:'local'}],
    sessions:[...seed.sessions,
      {userId:201,email:event.email,tokenHash:h.hash(customerToken)},
      {userId:202,email:'other@example.test',tokenHash:h.hash(otherToken)},
      {userId:203,email:'unverified@example.test',tokenHash:h.hash(unverifiedToken)}],
    eventRequests:[event]
  });
  const issued=await issue();
  assert.equal(issued.status,200,JSON.stringify(issued.data));
  const token=tokenOf(issued),url='/event-quotes/'+token,base='/event-requests/41';
  assert.equal(issued.data.emailStatus,'sent');
  assert.ok([...h.provider.emails.values()].some(mail=>mail.to.includes(event.email)&&mail.html?.includes(issued.data.paymentLink)&&mail.attachments?.length));
  const quote=await h.api(url);
  assert.equal(quote.data.proposalSummary.name,event.eventType);
  assert.equal(quote.data.proposalSummary.time,event.eventTime);
  assert.ok(quote.data.proposal.fr.includes('SYNTHETIC-41'));
  const mine=await h.api('/event-requests/mine',{token:customerToken});
  assert.equal(mine.status,200);assert.equal(mine.data.length,1);
  assert.equal(mine.data[0].quoteLinkAvailable,true);
  assert.equal(mine.data[0].quoteDocumentAvailable,true);
  assert.ok(!JSON.stringify(mine.data).includes(token));
  assert.equal((await h.api(base+'/quote-link',{token:customerToken})).data.path,'#/event-quote/'+token);
  assert.equal((await h.api(base+'/quote-link',{token:otherToken})).status,404);
  assert.equal((await h.api(base+'/agreement.pdf',{token:otherToken})).status,404);
  assert.equal((await h.api(base+'/quote-link',{token:unverifiedToken})).status,404);
  assert.equal((await h.api(base+'/agreement.pdf')).status,401);
  assert.equal((await h.api(url+'/payment',{body:{}})).status,409);
  await acceptQuote(token,'en');
  const prepared=await h.api(url+'/payment',{body:{}});
  assert.equal(prepared.status,200,JSON.stringify(prepared.data));
  const intent=h.provider.intents.get(prepared.data.paymentIntentId);
  assert.equal(intent.metadata.eventRequestId,'41');
  assert.equal(intent.amount,Math.round(issued.data.request.quoteAmount*100));
  Object.assign(intent,h.paid(intent));
  assert.equal((await h.webhook(intent)).status,200);
  const paid=await h.api('/event-requests/mine',{token:customerToken});
  assert.equal(paid.data[0].paymentStatus,'paid');
  assert.ok(paid.data[0].acceptedAt);
  const db=h.server.readDB();
  db.eventRequests[0].paymentLinkExpiresAt='2000-01-01T00:00:00Z';
  h.server.writeDB(db);
  assert.equal((await h.api(base+'/quote-link',{token:customerToken})).status,404);
  const archived=await h.api('/event-requests/mine',{token:customerToken});
  assert.equal(archived.data[0].quoteLinkAvailable,false);
  assert.equal(archived.data[0].quoteDocumentAvailable,true);
  const pdf=await h.api(base+'/agreement.pdf',{token:customerToken});
  assert.equal(pdf.status,200);
  assert.match(pdf.headers.get('content-type'),/application\/pdf/);
  assert.ok(pdf.data.startsWith('%PDF'));
});
