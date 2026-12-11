'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const c=require('../crm-commerce-operations');
const owner={role:'admin',email:'owner@example.test'},staff={role:'staff',permissions:['orders'],email:'orders@example.test'};
const fixture=()=>({users:[],supportRequests:[],refunds:[],orders:[{id:'ORDER-1',customer:{name:'Sample',email:'customer@example.test'},paymentProvider:'stripe',paymentStatus:'paid',paymentReference:'pi_test_fixture',paymentEnvironment:'test',total:25,items:[{name:'Painting kit',qty:2,unitPrice:10,customData:{selectionLabel:'Traced',secret:'not visible'}}]}]});
test('order details project fulfillment, recipient and item options without provider secrets',()=>{
  const db=fixture(),order=db.orders[0];
  db.refunds=[{orderId:order.id,amount:5,providerStatus:'succeeded',paymentReference:'pi_secret'}];
  const result=c.orderDetail(db,order,staff,()=>[]);
  assert.equal(result.email,'customer@example.test');
  assert.equal(result.items[0].lineTotal,20);
  assert.equal(result.items[0].options,'Traced');
  assert.equal(result.refund.remainingCents,2000);
  assert.equal(result.refund.canRefund,false);
  assert.doesNotMatch(JSON.stringify(result),/pi_secret|pi_test_fixture|not visible/);
});
test('refund mode enforces owner, environment and existing approval',()=>{
  const db=fixture(),order=db.orders[0];
  const env={ARTY_CRM_QUOTE_PAYMENTS:'1',PAYMENT_PROVIDER:'stripe',STRIPE_SECRET_KEY:'sk_test_example',STRIPE_PUBLISHABLE_KEY:'pk_test_example'};
  assert.equal(c.refundAccess(owner,order,'order',env),true);
  assert.equal(c.refundAccess(staff,order,'order',env),false);
  assert.equal(c.refundAccess(owner,{...order,paymentEnvironment:'live'},'order',env),false);
  assert.equal(c.refundAccess(owner,order,'order',{...env,ARTY_CRM_SYNTHETIC_REVIEW:'1'}),false);
});
test('order contact creates a single canonical ticket and safely replays the same send',()=>{
  const db=fixture(),order=db.orders[0],input={body:'Your painting kits are ready.',requestKey:'unique-request-12345',expectedUpdatedAt:''};
  const first=c.makeOrderContact(db,order,staff,input);
  assert.equal(first.ticket.customer.email,'customer@example.test');
  assert.equal(first.ticket.department,'orders');
  assert.equal(first.message.by,staff.email);
  assert.equal(first.message.delivery,'pending');
  assert.equal(c.makeOrderContact(db,order,staff,input).replay,true);
  assert.equal(db.supportRequests.length,1);
  assert.equal(first.ticket.messages.length,1);
  assert.equal(c.makeOrderContact(db,order,staff,{...input,body:'Different content'}).error,409);
  first.ticket.department='billing';
  assert.equal(c.makeOrderContact(db,order,staff,{...input,expectedUpdatedAt:first.ticket.updatedAt}).error,403);
  assert.equal(c.orderContactView(db,order,staff,()=>first.ticket.messages).messages.length,0);
});