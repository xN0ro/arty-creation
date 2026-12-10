'use strict';

const { SalesError, conflict } = require('./crm-sales-fields');
const { confirmedPayment } = require('./stripe-reconciliation');
const { paymentMode }=require('./crm-payment-policy');

const dollars = cents => cents / 100;
const cents = value => Math.round(Number(value || 0) * 100);
const productOrderId = id => 'ARTY-Q-' + id;
const liveOrder = order => order.paymentEnvironment === 'live';

function orderFor(db, quoteId) {
  return (db.orders || []).find(order=>order.id===productOrderId(quoteId) && order.crmQuoteId===quoteId);
}

function eventFor(db, eventId) {
  return eventId ? (db.eventRequests || []).find(event=>String(event.id)===String(eventId)) : null;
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

function eventStatus(event) {
  if (!event) return { state:'none' };
  const capturedCents=cents(event.paymentAmountReceived), refundedCents=cents(event.quoteRefundedTotal);
  return { state:capturedCents>0 ? refundedCents>=capturedCents ? 'refunded' : 'paid' :
      event.quotePaymentStatus==='cancelled' ? 'cancelled' : 'pending',
    capturedCents,refundedCents,isTest:!!event.isTest };
}

function createCheckout({
  readDb,writeDb,stripeReady,stripeEnvironment,stripeRequest,publicUrl,buildOrderItems,reserveInventory,cancelOrder,contract,
}) {
  const pending = new Map();

  function configured() {
    return stripeReady()&&process.env.ARTY_PUBLIC_URL?paymentMode(stripeEnvironment()):'';
  }

  function status({ pipeline,eventId,quoteId },db=readDb()) {
    if (pipeline==='partnership') return { state:'none' };
    return pipeline==='event' ? eventStatus(eventFor(db,eventId)) : orderStatus(orderFor(db,quoteId));
  }

  function customerOrder({pipeline,quoteId,userId,snapshot},db=readDb()) {
    if (pipeline!=='product') return null;
    const order=orderFor(db,quoteId);
    if (!order || userId==null || String(order.userId)!==String(userId)) return null;
    const tracking=order.tracking || {};
    const tracked=Boolean(tracking.carrier || tracking.number || tracking.url || tracking.estimatedDelivery);
    const statuses={ 'préparation':'preparing','expédiée':'shipped','livrée':'delivered','annulée':'cancelled','remboursée':'refunded' };
    const canShip=confirmedPayment(order) && !order.paymentResolution?.required;
    const state=snapshot.needsShipping || tracked ? statuses[order.status] || (canShip?'awaiting_shipment':'awaiting_payment') : '';
    return { id:order.id,state };
  }

  function canPay(input) {
    const mode=configured();
    if (!mode || input.pipeline!=='product' || !input.agreement || input.snapshot.totalCents<50) return false;
    const db=readDb(),existing=orderFor(db,input.quoteId);
    if(existing&&existing.paymentEnvironment!==mode)return false;
    return ['none','pending'].includes(status(input,db).state);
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

  function reserveOrder({ quoteId,snapshot,agreement,userId },mode) {
    const db=readDb(), found=orderFor(db,quoteId);
    if(found){if(found.paymentEnvironment!==mode)unavailable();return found;}
    const id=productOrderId(quoteId), items=buildItems(db,snapshot);
    const user=(db.users || []).find(person=>String(person.id)===String(userId) && person.email.toLowerCase()===snapshot.email);
    const now=new Date().toISOString();
    const order={
      id,crmQuoteId:quoteId,locale:agreement.language,userId:user?.id ?? null,checkoutMode:user?'account':'guest',agreement,
      customer:{ name:snapshot.recipient,email:snapshot.email,phone:'' },guestEmail:snapshot.email,address:snapshot.address,items,
      subtotal:dollars(snapshot.subtotalCents),discountTotal:dollars(snapshot.discountCents),discountsApplied:[],
      merchandiseTotal:dollars(snapshot.subtotalCents-snapshot.discountCents),shippingTotal:dollars(snapshot.shippingCents),
      taxTotal:dollars(snapshot.taxTotalCents),taxLines:taxLines(snapshot),taxProvince:snapshot.address.province,
      total:dollars(snapshot.totalCents),status:'en attente de paiement',paymentStatus:'pending',
      paymentProvider:'stripe',paymentEnvironment:mode,isTest:mode==='test',paymentReference:'',
      inventoryReserved:false,inventoryRestocked:false,refundStatus:'none',refundedTotal:0,ticketBookingIds:[],
      statusHistory:[{ from:'',to:'en attente de paiement',at:now,by:'crm-quote' }],createdAt:now,updatedAt:now,
      crmCheckoutExpires:Math.floor(Date.now()/1000)+3600,
      crmCheckoutOrigin:publicUrl(),
    };
    // Reserve real stock in the authoritative website store before creating
    // a live payment session. Sandbox never reserves inventory.
    if(mode==='live'){
      if(typeof reserveInventory!=='function')unavailable();
      const reserved=reserveInventory(db,order);
      if(!reserved||reserved.error)conflict('The quoted stock is unavailable. Contact Arty Creation before paying.','Le stock du devis est indisponible. Contactez Arty Création avant de payer.');
    }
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
    cancelOrder(db,order,'reservation_expired','stripe:checkout-expired');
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
    const mode=configured();
    if (!mode||!canPay(input)) unavailable();
    const order=reserveOrder(input,mode);
    if (order.paymentEnvironment!==mode||mode!==configured()) unavailable();
    if (pending.has(order.id)) return pending.get(order.id);
    const wait=sessionFor(order).finally(()=>pending.delete(order.id));
    pending.set(order.id,wait);
    return wait;
  }

  return { status,canPay,pay,expire,contract,customerOrder };
}

function isMatchingQuoteIntent(order, intent) {
  if (!order.crmQuoteId) return true;
  if (intent.metadata?.crmQuoteId!==order.crmQuoteId || intent.metadata?.orderId!==order.id ||
      intent.livemode!==liveOrder(order) || intent.currency!=='cad' || intent.amount!==cents(order.total) ||
      (order.paymentReference && order.paymentReference!==intent.id)) return false;
  return intent.status!=='succeeded' || intent.amount_received===cents(order.total);
}

module.exports = { createCheckout, isMatchingQuoteIntent };
