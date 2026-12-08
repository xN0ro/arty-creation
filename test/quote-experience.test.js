'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const agreements=require('../agreement-documents');
const source=fs.readFileSync(path.join(__dirname,'../public/agreements-client.js'),'utf8');
const clientApp=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
const snapshot={kind:'event',revision:1,merchant:{legalName:'Synthetic Arty'},customer:{name:'Sample Customer'},address:{},
  event:{name:'Sample event',date:'2027-01-22',time:'10:00',participants:12},
  issuedAt:'2026-12-08T21:36:16.526Z',expiresAt:'2027-01-07T21:36:16.526Z',
  items:[{name:'Painting',qty:12,unitPrice:10,lineTotal:120}],subtotal:120,discount:0,shipping:0,taxes:[],total:120,
  paymentMethod:'Stripe',policies:[{id:'test-v1',locales:{fr:{title:'Conditions de test',sections:[{heading:'Annulation',body:'Texte contractuel original.'}]},en:{title:'Test terms',sections:[{heading:'Cancellation',body:'Original contract text.'}]}}}]};
test('event policy versions remain fully accessible but collapsed by default in both languages',()=>{
  for(const lang of ['fr','en']){
    const html=agreements.agreementBody(snapshot,lang,'SAMPLE-1');
    assert.match(html,/<details class="quote-contract-terms" data-quote-terms>/);
    assert.ok(html.includes(lang==='fr'?'Texte contractuel original.':'Original contract text.'));
    assert.ok(html.includes('test-v1'));
    assert.ok(!html.includes('2026-12-08T21:36:16.526Z'));
    assert.ok(html.indexOf('Painting')<html.indexOf('<details'));
  }
  const order=agreements.agreementBody({...snapshot,kind:'order',event:undefined},'en','SAMPLE-2');
  assert.ok(!order.includes('data-quote-terms'));
  assert.ok(order.includes('Original contract text.'));
});
function browser(lang='fr'){
  const handlers={};
  const window={I18n:{language:()=>lang},addEventListener:(name,fn)=>{handlers[name]=fn;},scrollTo(){}};
  const context={window,I18n:{currency:x=>String(x)},console};
  vm.runInNewContext(source,context);
  const container={innerHTML:'',querySelector(){return null;}};
  return {window,container,handlers};
}
const paid={paymentStatus:'paid',quoteAmount:120,reference:'SAMPLE-1',eventName:'Sample event',proposal:{fr:'Contract',en:'Contract'},acceptedAt:'2026-12-08'};
test('paid quote renders a dedicated bilingual success view with navigation and no payment control',()=>{
  for(const lang of ['fr','en']){
    const {window,container}=browser(lang);
    window.ArtyAgreements.renderQuote(container,paid,'synthetic-token',{totals:()=>'<div>120 CAD</div>'});
    const html=container.innerHTML;
    assert.match(html,/quote-result is-success/);
    assert.ok(html.includes(lang==='fr'?'Merci pour votre paiement!':'Thank you for your payment!'));
    assert.ok(html.includes(lang==='fr'?'En attente de confirmation':'Awaiting confirmation'));
    assert.ok(html.includes('SAMPLE-1')&&html.includes('120 CAD'));
    assert.ok(html.includes('href="#/"')&&html.includes('href="#/profile"')&&html.includes('/proposal.pdf?lang='));
    assert.ok(!html.includes('eventQuotePayButton')&&!html.includes('data-response'));
    window.ArtyAgreements.renderQuote(container,{...paid,confirmedAt:'2026-12-09'},'synthetic-token',{});
    assert.ok(container.innerHTML.includes(lang==='fr'?'votre événement est confirmé':'your event is confirmed'));
  }
});
test('refund or partial refund cannot be presented as a new successful payment',()=>{
  for(const quote of [{...paid,paymentStatus:'refunded'},{...paid,paymentStatus:'refund_pending'},{...paid,quoteRefundStatus:'partial_refund',quoteRefundedTotal:10}]){
    const {window,container}=browser('en');
    window.ArtyAgreements.renderQuote(container,quote,'synthetic-token',{});
    assert.match(container.innerHTML,/quote-result is-adjusted/);
    assert.ok(!container.innerHTML.includes('Thank you for your payment!'));
    assert.ok(!container.innerHTML.includes('eventQuotePayButton'));
  }
});
test('app routes server-confirmed payment into the dedicated result view before displaying proposals',()=>{
  const start=clientApp.indexOf('function renderEventQuotePaymentContent(){');
  const end=clientApp.indexOf('async function prepareEventQuotePayment()',start);
  const render=clientApp.slice(start,end);
  assert.ok(render.indexOf('renderPaidQuote')>=0);
  assert.ok(render.indexOf('renderPaidQuote')<render.indexOf('if(quote.proposal)'));
});
