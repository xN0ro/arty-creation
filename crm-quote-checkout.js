'use strict';

const { randomBytes, createHash } = require('node:crypto');
const { SalesError, conflict } = require('./crm-sales-fields');
const { clock } = require('./crm-workflow');

const dollars = cents => cents / 100;
const cents = value => Math.round(Number(value || 0) * 100);
const productOrderId = id => 'ARTY-Q-' + id;
const liveOrder = order => order.paymentEnvironment === 'live';

function expiryInCrmTime(day) {
  const midnight=Date.parse(day+'T00:00:00Z')+86400000;
  let timestamp=midnight;
  for (let attempt=0;attempt<3;attempt++) {
    const actual=Date.parse(clock(new Date(timestamp))+':00Z');
    if (actual===midnight) break;
    timestamp+=midnight-actual;
  }
  return new Date(timestamp).toISOString();
}

function orderFor(db, quoteId) {
  return (db.orders || []).find(order=>order.id===productOrderId(quoteId) && order.crmQuoteId===quoteId);
}

function eventFor(db, eventId) {
  return eventId ? (db.eventRequests || []).find(event=>String(event.id)===String(eventId)) : null;
}

function eventHasPayment(event) {
  return event.crmQuoteId || event.paymentTokenHash || event.paymentReference ||
    event.quotePaidAt || event.quotePaymentStatus==='paid' || ['payée','remboursée'].includes(event.status);
}

function taxLines(snapshot) {
  return snapshot.taxLines.map(line=>({ code:line.code,label:line.code,rate:line.rate,amount:dollars(line.amountCents) }));
}

function unavailable() {
  throw new SalesError(503,'Secure payment is unavailable for this quote.', 'Le paiement sécurisé est indisponible pour ce devis.');
}

function orderStatus(order) {
  if (!order) return { state:'none' };
  const capturedCents=cents(order.stripe?.amountReceived);
  const refundedCents=cents(order.refundedTotal);
  const state=capturedCents>0 ? refundedCents>=capturedCents ? 'refunded' : 'paid'
    : order.paymentStatus==='cancelled' ? 'cancelled' : 'pending';
  return { state, capturedCents, refundedCents, isTest:!!order.isTest };
}

function eventStatus(event,quoteId) {
  if (event?.crmQuoteId!==quoteId) return { state:'none' };
  const capturedCents=cents(event.paymentAmountReceived), refundedCents=cents(event.quoteRefundedTotal);
  return { state:capturedCents>0 ? refundedCents>=capturedCents ? 'refunded' : 'paid' :
      event.quotePaymentStatus==='cancelled' ? 'cancelled' : 'pending',
    capturedCents,refundedCents,isTest:!!event.isTest };
}

function createCheckout({
  readDb,writeDb,stripeReady,stripeEnvironment,stripeRequest,publicUrl,buildOrderItems,reserveInventory,releaseInventory,recordCancellation,
}) {
  const pending = new Map();

  function configured() {
    return process.env.ARTY_CRM_QUOTE_PAYMENTS==='1' && stripeReady() && Boolean(publicUrl());
  }

  function status({ pipeline,eventId,quoteId }) {
    if (pipeline==='partnership') return { state:'none' };
    const db=readDb();
    return pipeline==='event' ? eventStatus(eventFor(db,eventId),quoteId) : orderStatus(orderFor(db,quoteId));
  }

  function canPay(input) {
    if (!configured() || input.pipeline==='partnership' || input.snapshot.totalCents<50) return false;
    if (input.pipeline==='event') {
      const event=eventFor(readDb(),input.eventId);
      if (!event) return false;
      if (event.crmQuoteId!==input.quoteId && eventHasPayment(event)) return false;
    }
    return ['none','pending'].includes(status(input).state);
  }

  function payEvent({ quoteId,eventId,snapshot }) {
    const db=readDb(), event=eventFor(db,eventId);
    if (!event) unavailable();
    if (event.crmQuoteId===quoteId && event.paymentLinkUrl) {
      return { url:event.paymentLinkUrl, kind:'event' };
    }
    if (eventHasPayment(event)) {
      conflict('This inquiry already has a payment or payment link. Review it in Events.', 'Cette demande a déjà un paiement ou un lien. Consultez la section Événements.');
    }
    const raw=randomBytes(30).toString('hex');
    const created=new Date().toISOString();
    const rates=taxLines(snapshot);
    Object.assign(event,{
      crmQuoteId:quoteId,quoteSubtotal:dollars(snapshot.subtotalCents-snapshot.discountCents),quoteShipping:dollars(snapshot.shippingCents),
      quoteTaxTotal:dollars(snapshot.taxTotalCents),quoteTaxLines:rates,quoteTaxProvince:snapshot.address.province,
      quoteTaxRate:rates.reduce((sum,line)=>sum+line.rate,0),quoteAmount:dollars(snapshot.totalCents),
      quoteAddress:snapshot.address,quoteDescription:snapshot.description || snapshot.title,
      paymentTokenHash:createHash('sha256').update(raw).digest('hex'),paymentLinkCreatedAt:created,
      paymentLinkExpiresAt:expiryInCrmTime(snapshot.expiresOn),
      paymentLinkUrl:'/?lang='+snapshot.language+'#/event-quote/'+raw,
      quotePaymentStatus:'ready',status:'paiement prêt',updatedAt:created,
    });
    writeDb(db);
    return { url:event.paymentLinkUrl,kind:'event' };
  }

  function buildItems(db,snapshot) {
    return snapshot.lines.map((line,index)=>{
      let item={ id:'crm-line-'+index,type:'crm-service',name:line.name,qty:line.quantity };
      if (line.kitId!==null) {
        const built=buildOrderItems(db,[{ id:String(line.kitId),qty:line.quantity }]);
        if (built.error) conflict('A quoted catalog item is unavailable. Contact Arty Creation.', 'Un article du devis est indisponible. Communiquez avec Arty Création.');
        [item]=built.items;
      }
      return { ...item,unitPrice:dollars(line.unitCents),price:dollars(line.unitCents),lineTotal:dollars(line.lineCents) };
    });
  }

  function reserveOrder(quoteId,snapshot) {
    const db=readDb(), found=orderFor(db,quoteId);
    if (found) return found;
    const isTest=stripeEnvironment()==='test';
    const id=productOrderId(quoteId), items=buildItems(db,snapshot);
    if (!isTest) {
      const hold=reserveInventory(db,items,id);
      if (hold.error) conflict('Inventory is no longer available for this quote.', 'Le stock de ce devis n’est plus disponible.');
    }
    const now=new Date().toISOString();
    const order={
      id,crmQuoteId:quoteId,locale:snapshot.language,userId:null,checkoutMode:'guest',
      customer:{ name:snapshot.recipient,email:snapshot.email,phone:'' },guestEmail:snapshot.email,address:snapshot.address,items,
      subtotal:dollars(snapshot.subtotalCents),discountTotal:dollars(snapshot.discountCents),discountsApplied:[],
      merchandiseTotal:dollars(snapshot.subtotalCents-snapshot.discountCents),shippingTotal:dollars(snapshot.shippingCents),
      taxTotal:dollars(snapshot.taxTotalCents),taxLines:taxLines(snapshot),taxProvince:snapshot.address.province,
      total:dollars(snapshot.totalCents),status:'en attente de paiement',paymentStatus:'pending',
      paymentProvider:'stripe',paymentEnvironment:isTest?'test':'live',isTest,paymentReference:'',
      inventoryReserved:!isTest,inventoryRestocked:false,refundStatus:'none',refundedTotal:0,ticketBookingIds:[],
      statusHistory:[{ from:'',to:'en attente de paiement',at:now,by:'crm-quote' }],createdAt:now,updatedAt:now,
      crmCheckoutExpires:Math.floor(Date.now()/1000)+3600,
      crmCheckoutOrigin:publicUrl(),
    };
    (db.orders ||= []).push(order);
    writeDb(db);
    return order;
  }

  function checkSession(session,order) {
    if (!/^cs_(?:test|live)_[A-Za-z0-9]+$/.test(session?.id||'') ||
        session.amount_total!==cents(order.total) || session.currency!=='cad' ||
        session.metadata?.orderId!==order.id || session.metadata?.crmQuoteId!==order.crmQuoteId ||
        session.livemode!==liveOrder(order)) unavailable();
    if (session.status!=='open') return { state:session.status==='expired'?'cancelled':'pending' };
    let url;
    try { url=new URL(session.url); } catch { unavailable(); }
    if (url.origin!=='https://checkout.stripe.com' || url.username || url.password) unavailable();
    return { url:url.href,kind:'product' };
  }

  function expire(db,session) {
    const quoteId=session.metadata?.crmQuoteId;
    if (!quoteId || session.status!=='expired' || session.payment_status!=='unpaid') return false;
    const order=orderFor(db,quoteId);
    if (!order || session.metadata?.orderId!==order.id ||
        (order.stripe?.checkoutSessionId && order.stripe.checkoutSessionId!==session.id) ||
        order.paymentStatus!=='pending' || session.livemode!==liveOrder(order) ||
        session.currency!=='cad' || session.amount_total!==cents(order.total)) return false;
    if (order.inventoryReserved && !order.inventoryRestocked) {
      releaseInventory(db,order.items,order.id,'CRM checkout expired');
      order.inventoryRestocked=true;
    }
    const old=order.status;
    order.paymentStatus='cancelled';
    order.status='annulée';
    order.updatedAt=new Date().toISOString();
    recordCancellation(order,'reservation_expired',{ by:'stripe:checkout-expired' });
    (order.statusHistory ||= []).push({ from:old,to:'annulée',at:order.updatedAt,by:'stripe:checkout-expired',cancellationReason:'reservation_expired' });
    return true;
  }

  async function sessionFor(order) {
    const existing=order.stripe?.checkoutSessionId;
    const checkoutUrl=order.crmCheckoutOrigin+'/sales-quote.html?checkout=returned';
    let session;
    if (existing) {
      session=await stripeRequest('GET','/v1/checkout/sessions/'+encodeURIComponent(existing));
    } else {
      if (order.crmCheckoutExpires<=Math.floor(Date.now()/1000)+1800) {
        conflict('The checkout window ended. Ask Arty Creation to verify this reservation.', 'La période de paiement est terminée. Demandez à Arty Création de vérifier la réservation.');
      }
      session=await stripeRequest('POST','/v1/checkout/sessions',{
        mode:'payment',locale:order.locale,customer_email:order.customer.email,
        success_url:checkoutUrl,cancel_url:checkoutUrl,expires_at:order.crmCheckoutExpires,
        'payment_method_types[0]':'card',
        'line_items[0][price_data][currency]':'cad',
        'line_items[0][price_data][unit_amount]':cents(order.total),
        'line_items[0][price_data][product_data][name]':'Arty Création · '+order.id,
        'line_items[0][quantity]':1,
        'metadata[orderId]':order.id,'metadata[crmQuoteId]':order.crmQuoteId,
        'payment_intent_data[metadata][orderId]':order.id,'payment_intent_data[metadata][crmQuoteId]':order.crmQuoteId,
      },{ 'Idempotency-Key':'arty-crm-checkout-'+order.id });
    }
    const payment=checkSession(session,order);
    const latest=readDb(), current=orderFor(latest,order.crmQuoteId);
    if (!current) unavailable();
    current.stripe={ ...current.stripe,checkoutSessionId:session.id };
    expire(latest,session);
    writeDb(latest);
    return payment;
  }

  async function pay(input) {
    if (!canPay(input)) unavailable();
    if (input.pipeline==='event') return payEvent(input);
    const order=reserveOrder(input.quoteId,input.snapshot);
    if (liveOrder(order)!==(stripeEnvironment()==='live')) unavailable();
    if (pending.has(order.id)) return pending.get(order.id);
    const wait=sessionFor(order).finally(()=>pending.delete(order.id));
    pending.set(order.id,wait);
    return wait;
  }

  return { status,canPay,pay,expire };
}

function isMatchingQuoteIntent(order, intent) {
  if (!order.crmQuoteId) return true;
  if (order.paymentStatus==='paid' || order.stripe?.amountReceived>0) return false;
  if (intent.metadata?.crmQuoteId!==order.crmQuoteId || intent.metadata?.orderId!==order.id ||
      intent.livemode!==liveOrder(order) || intent.currency!=='cad' || intent.amount!==cents(order.total) ||
      (order.paymentReference && order.paymentReference!==intent.id)) return false;
  return intent.status!=='succeeded' || intent.amount_received===cents(order.total);
}

module.exports = { createCheckout, isMatchingQuoteIntent };
