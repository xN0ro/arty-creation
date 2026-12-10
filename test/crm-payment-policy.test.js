'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {paymentMode,eventModeMatches}=require('../crm-payment-policy');
const {createCheckout,isMatchingQuoteIntent}=require('../crm-quote-checkout');
const live={
 NODE_ENV:'production',ARTY_CRM_QUOTE_PAYMENTS:'1',ARTY_CRM_LIVE_PAYMENTS_APPROVED:'1',
 ARTY_CRM_SYNTHETIC_REVIEW:'0',PAYMENT_PROVIDER:'stripe',STRIPE_MODE:'live',
 STRIPE_SECRET_KEY:'sk_live_fixture',STRIPE_PUBLISHABLE_KEY:'pk_live_fixture',
 STRIPE_WEBHOOK_SECRET:'whsec_fixture',ARTY_PUBLIC_URL:'https://store.example.test',
};
const sandbox={...live,STRIPE_MODE:'test',STRIPE_SECRET_KEY:'sk_test_fixture',STRIPE_PUBLISHABLE_KEY:'pk_test_fixture'};
test('live checkout requires explicit approval, consistent keys, HTTPS and no synthetic review',()=>{
 assert.equal(paymentMode('live',live),'live');
 for(const override of [{ARTY_CRM_QUOTE_PAYMENTS:'0'},{ARTY_CRM_LIVE_PAYMENTS_APPROVED:'0'},
  {ARTY_CRM_SYNTHETIC_REVIEW:'1'},{NODE_ENV:'development'},{STRIPE_SECRET_KEY:'sk_test_fixture'},
  {STRIPE_PUBLISHABLE_KEY:'pk_test_fixture'},{STRIPE_WEBHOOK_SECRET:''},{ARTY_PUBLIC_URL:'http://store.example.test'},
  {STRIPE_MODE:'test'},{PAYMENT_PROVIDER:''}]){
   assert.equal(paymentMode('live',{...live,...override}),'');
 }
 assert.equal(paymentMode('test',sandbox),'test');
 assert.equal(paymentMode('test',{...sandbox,STRIPE_SECRET_KEY:'sk_live_fixture'}),'');
 assert.equal(paymentMode('test',live),'');
 assert.equal(eventModeMatches({crmTestQuote:true},'live'),false);
 assert.equal(eventModeMatches({crmQuotePaymentEnvironment:'live'},'test'),false);
 assert.equal(eventModeMatches({crmQuotePaymentEnvironment:'live'},'live'),true);
 assert.equal(eventModeMatches({},'live'),true);
});
test('live quote checkout reserves stock once and refuses cross-mode replay',async t=>{
 const previous=Object.fromEntries(Object.keys(live).map(k=>[k,process.env[k]]));
 Object.assign(process.env,live);
 t.after(()=>{for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 let db={orders:[],users:[],stock:4},writes=0,holds=0,creates=0,gets=0;
 let providerMode='live',session;
 const service=createCheckout({
  readDb:()=>structuredClone(db),writeDb:next=>{db=structuredClone(next);writes++;},
  stripeReady:()=>true,stripeEnvironment:()=>providerMode,publicUrl:()=>live.ARTY_PUBLIC_URL,
  buildOrderItems:(_db,[item])=>({items:[{id:item.id,kitId:31,type:'kit',qty:item.qty}]}),
  reserveInventory:(data,order)=>{
    const qty=order.items.reduce((n,item)=>n+item.qty,0);
    if(qty>data.stock)return {error:'out of stock'};
    holds++;data.stock-=qty;order.inventoryReserved=true;return {};
  },
  cancelOrder:()=>{throw Error('unexpected cancellation')},
  stripeRequest:async(method,_path,params)=>{
    if(method==='GET'){gets++;return session;}
    creates++;
    session={id:'cs_live_fixture'+creates,status:'open',livemode:true,currency:'cad',
      amount_total:params['line_items[0][price_data][unit_amount]'],
      metadata:{orderId:params['metadata[orderId]'],crmQuoteId:params['metadata[crmQuoteId]']},
      url:'https://checkout.stripe.com/c/pay/fixture'};
    return session;
  },
 });
 const input={pipeline:'product',quoteId:'fixture',agreement:{language:'en'},snapshot:{
  recipient:'Sample customer',email:'customer@example.test',address:{country:'Canada',province:'QC'},
  lines:[{kitId:31,name:'Kit',quantity:2,unitCents:2500,lineCents:5000}],taxLines:[],
  subtotalCents:5000,discountCents:0,shippingCents:0,taxTotalCents:0,totalCents:5000,
 }};
 process.env.ARTY_CRM_LIVE_PAYMENTS_APPROVED='0';
 await assert.rejects(()=>service.pay(input),e=>e.status===503);
 assert.equal(writes,0);assert.equal(creates,0);
 process.env.ARTY_CRM_LIVE_PAYMENTS_APPROVED='1';
 const results=await Promise.all([service.pay(input),service.pay(input)]);
 assert.equal(results[0].url,results[1].url);
 assert.equal(creates,1);assert.equal(holds,1);assert.equal(db.stock,2);assert.equal(db.orders.length,1);
 const saved=db.orders[0];
 assert.equal(saved.isTest,false);assert.equal(saved.paymentEnvironment,'live');assert.equal(saved.inventoryReserved,true);
 await service.pay(input);assert.equal(gets,1);assert.equal(holds,1);
 const intent={id:'pi_fixture',livemode:true,status:'succeeded',amount:5000,amount_received:5000,currency:'cad',metadata:{orderId:saved.id,crmQuoteId:'fixture'}};
 assert.equal(isMatchingQuoteIntent(saved,intent),true);
 assert.equal(isMatchingQuoteIntent(saved,{...intent,livemode:false}),false);
 assert.equal(isMatchingQuoteIntent(saved,{...intent,amount_received:4999}),false);
 await assert.rejects(()=>service.pay({...input,quoteId:'out-of-stock',snapshot:{...input.snapshot,lines:[{...input.snapshot.lines[0],quantity:3}]}}),e=>e.status===409);
 assert.equal(db.orders.length,1);assert.equal(creates,1);
 Object.assign(process.env,sandbox);providerMode='test';
 await assert.rejects(()=>service.pay(input),e=>e.status===503);
 assert.equal(db.orders.length,1);assert.equal(holds,1);assert.equal(creates,1);
});
