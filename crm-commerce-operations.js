'use strict';
const stripe=require('./stripe-reconciliation');
const {paymentMode}=require('./crm-payment-policy');
const mail=require('./crm-department-mail');
const {randomUUID}=require('node:crypto');
const clean=(value,max=240)=>String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,max).trim();
const number=value=>Number.isFinite(Number(value))?Number(value):0;
const cents=value=>Math.max(0,Math.round(number(value)*100));
const status=row=>String(row.providerStatus||row.status||'');
const orderEmail=order=>mail.emailKey(order.customer?.email||order.guestEmail||'');
function refundMode(env=process.env){
  if(env.ARTY_CRM_SYNTHETIC_REVIEW==='1')return '';
  const secret=String(env.STRIPE_SECRET_KEY||'');
  const mode=/^(sk|rk)_live_/.test(secret)?'live':/^(sk|rk)_test_/.test(secret)?'test':'';
  return paymentMode(mode,env);
}
function targetMode(target,kind){
  return kind==='order'?target.paymentEnvironment||'':target.crmQuotePaymentEnvironment||(target.crmTestQuote?'test':'');
}
function refundAccess(actor,target,kind,env=process.env){
  const mode=refundMode(env),expected=targetMode(target,kind);
  return actor?.role==='admin'&&!!mode&&(!expected||mode===expected)&&
    !!target.paymentReference&&(kind==='order'?target.paymentProvider==='stripe'&&stripe.confirmedPayment(target):Boolean(target.quotePaidAt));
}
function refundRows(db,target,kind){
  return kind==='order'?(db.refunds||[]).filter(row=>String(row.orderId)===String(target.id)):(target.quoteRefunds||[]);
}
function refundView(db,target,kind,actor){
  const rows=refundRows(db,target,kind);
  const captured=kind==='order'?(stripe.confirmedPayment(target)?cents(target.stripe?.amountReceived??target.total):0):
    target.quotePaidAt?cents(target.paymentAmountReceived??target.quoteAmount):0;
  const succeeded=Math.max(cents(kind==='order'?target.refundedTotal:target.quoteRefundedTotal),
    rows.filter(row=>status(row)==='succeeded').reduce((sum,row)=>sum+cents(row.amount),0));
  const pending=Math.max(cents(kind==='order'?target.refundPendingTotal:target.quoteRefundPendingTotal),
    rows.filter(row=>['creating','pending','requires_action'].includes(status(row))).reduce((sum,row)=>sum+cents(row.amount),0));
  const remaining=Math.max(0,captured-succeeded-pending);
  return {capturedCents:captured,refundedCents:succeeded,pendingCents:pending,remainingCents:remaining,
    permitted:refundAccess(actor,target,kind),canRefund:refundAccess(actor,target,kind)&&remaining>0&&!pending,
    isTest:targetMode(target,kind)==='test'||Boolean(target.isTest||target.crmTestQuote),
    paymentMode:refundMode(),
    history:rows.map(row=>({id:clean(row.id,160),amount:number(row.amount),status:status(row),createdAt:row.createdAt,
      ...(actor?.role==='admin'&&{reason:clean(row.reason,450),by:clean(row.by)})})).slice(-100)};
}
function address(value={}){
  return Object.fromEntries(['line1','line2','city','province','postal','country'].map(key=>[key,clean(value?.[key],200)]));
}
function orderItems(order){
  return (Array.isArray(order.items)?order.items:[]).map(item=>{
    const qty=Math.max(0,number(item.qty??item.quantity)),unitPrice=number(item.unitPrice??item.price);
    const custom=item.customData||{};
    return {id:clean(item.id,120),name:clean(item.name,300),type:clean(item.type,60),qty,unitPrice,
      lineTotal:number(item.lineTotal??qty*unitPrice),options:clean(custom.selectionLabel,500),
      components:(Array.isArray(custom.items)?custom.items:[]).slice(0,200).map(row=>({name:clean(row.name,240),qty:number(row.qty??row.quantity),
        canvasTracing:clean(row.canvasTracing,80),size:clean(row.sizeLabel??row.size,80)})),
      detail:clean(custom.notes??custom.description??'',1000)};
  });
}
function orderContactCase(db,order){
  const email=orderEmail(order);
  return (db.supportRequests||[]).find(ticket=>ticket.source==='order-contact'&&String(ticket.orderId)===String(order.id)&&mail.emailKey(ticket.customer?.email)===email);
}
function canReadOrderCase(actor,ticket){
  return Boolean(!ticket||actor?.role==='admin'||mail.department(ticket)==='orders');
}
function canWorkOrderCase(actor,ticket){
  return canReadOrderCase(actor,ticket)&&(!ticket||mail.department(ticket)==='orders'&&
    (actor.role==='admin'||!ticket.assignedTo||mail.emailKey(ticket.assignedTo)===mail.emailKey(actor.email)));
}
function orderContactView(db,order,actor,supportMessages){
  const ticket=orderContactCase(db,order),canRead=canReadOrderCase(actor,ticket);
  return {recipient:orderEmail(order),sender:mail.address('orders'),canSend:mail.validEmail(orderEmail(order))&&canWorkOrderCase(actor,ticket),
    transferred:Boolean(ticket&&mail.department(ticket)!=='orders'),ticketId:canRead&&ticket?ticket.id:'',
    updatedAt:canRead&&ticket?ticket.updatedAt||'':'',assignedTo:canRead&&ticket?ticket.assignedTo||'':'',
    messages:canRead&&ticket?supportMessages(ticket).slice(-100):[]};
}
function orderDetail(db,order,actor,supportMessages){
  const financial=refundView(db,order,'order',actor);
  return {id:String(order.id),name:clean(order.customer?.name),email:orderEmail(order),phone:clean(order.customer?.phone,80),
    address:address(order.address),items:orderItems(order),status:order.status,paymentStatus:order.paymentStatus,
    total:number(order.total),isTest:Boolean(order.isTest),subtotal:order.subtotal==null?null:number(order.subtotal),
    discountTotal:order.discountTotal==null?null:number(order.discountTotal),shipping:order.shipping==null?null:number(order.shipping),
    taxTotal:order.taxTotal==null?null:number(order.taxTotal),taxLines:(Array.isArray(order.taxLines)?order.taxLines:[]).map(row=>({label:clean(row.label||row.code),amount:number(row.amount)})),
    refundedTotal:financial.refundedCents/100,createdAt:order.createdAt,updatedAt:order.updatedAt,paidAt:order.paidAt,
    crmQuoteId:clean(order.crmQuoteId,100),tracking:order.tracking||{},refund:financial,refunds:financial.history,
    history:(order.statusHistory||[]).slice(-100).map(({from,to,at,by})=>({from,to,at,by})),
    communication:orderContactView(db,order,actor,supportMessages)};
}
function makeOrderContact(db,order,actor,{body,requestKey,expectedUpdatedAt}){
  const email=orderEmail(order),message=String(body||'').trim();
  if(!mail.validEmail(email)||message.length<2||message.length>2400||!/^[a-z0-9-]{16,100}$/i.test(requestKey||''))return {error:400};
  let ticket=orderContactCase(db,order);
  if(ticket&&!canWorkOrderCase(actor,ticket))return {error:403};
  const existing=ticket?.messages?.find(row=>row.clientRequestKey===requestKey);
  if(existing)return existing.body===message&&existing.by===actor.email?{ticket,message:existing,replay:true}:{error:409};
  if(String(expectedUpdatedAt??'')!==(ticket?.updatedAt||''))return {error:409};
  const now=new Date().toISOString();
  if(!ticket){
    // This conversation is tied to the immutable order recipient. No client
    // can supply a different email, customer ID, order ID or sender alias.
    const account=(db.users||[]).find(user=>String(user.id)===String(order.userId)&&mail.emailKey(user.email)===email);
    ticket={id:'SUP-ORDER-'+randomUUID(),source:'order-contact',department:'orders',channel:'orders',topic:'commande',
      subject:'Order '+String(order.id),customer:{name:clean(order.customer?.name)||email,email},
      userId:account?.id??null,orderId:String(order.id),locale:order.locale||'en',status:'répondue',priority:'normal',
      assignedTo:'',createdAt:now,message:'',messages:[],internalNotes:[],history:[]};
    (db.supportRequests||=([])).push(ticket);
  }
  if(!ticket.assignedTo&&mail.canSee(actor,ticket))ticket.assignedTo=actor.email;
  mail.ensureReference(ticket);
  const row={id:'MSG-'+randomUUID(),role:'staff',body:message,by:actor.email,at:now,delivery:'pending',clientRequestKey:requestKey};
  (ticket.messages||=([])).push(row);
  ticket.adminReply=message;ticket.status='répondue';ticket.closedAt='';
  ticket.repliedAt=now;ticket.firstResponseAt||=now;ticket.updatedAt=now;
  (ticket.history||=([])).push({type:'staff_reply',at:now,by:actor.email,messageId:row.id});
  return {ticket,message:row,replay:false};
}
module.exports={refundMode,targetMode,refundAccess,refundView,orderEmail,orderItems,orderDetail,orderContactCase,orderContactView,makeOrderContact};