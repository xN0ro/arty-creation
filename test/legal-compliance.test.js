'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const {harness,deferred}=require('./helpers/phase-one');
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
  assert.equal((await page('/en/legal/studio')).status,404);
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
