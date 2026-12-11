'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const mail=require('../crm-department-mail');
const {migrateOwner,adminEmails}=require('../admin-identity');
test('sender rules route mail from approved departmental addresses',()=>{
  const prior=process.env.ARTY_DEPARTMENT_EMAIL_ENABLED;
  process.env.ARTY_DEPARTMENT_EMAIL_ENABLED='1';
  try{
    const route=(sender,replyTo)=>mail.outbound({sender,replyTo,legacyFrom:'old@example.test'});
    for(const [sender,reply] of [['billing','billing'],['orders','orders'],['noreply','support'],['marketing','events'],['events','events'],['support','support']]){
      const result=route(sender,sender==='marketing'?'events':sender);
      assert.match(result.from,new RegExp('<'+sender+'@creationarty\\.com>$'));
      assert.equal(result.replyTo,reply+'@creationarty.com');
    }
    assert.equal(route('contact','contact').replyTo,'info@creationarty.com');
    assert.equal(route('support','customer@example.test').replyTo,'customer@example.test');
  }finally{if(prior===undefined)delete process.env.ARTY_DEPARTMENT_EMAIL_ENABLED;else process.env.ARTY_DEPARTMENT_EMAIL_ENABLED=prior;}
});
test('rename requires the approved verified identity, retains IDs and removes the old admin allowlist entry',()=>{
  const user={id:1,email:'info@creationarty.com',role:'admin',emailVerifiedAt:'2026-01-01',googleSubject:'stable-sub'};
  const db={users:[user],adminEmails:[user.email],sessions:[{userId:1}],supportRequests:[{assignedTo:user.email}],eventRequests:[{crm:{owner:user.email,ownerUserId:1}}]};
  const proof={email:'naira.berujanyan@creationarty.com',sub:'stable-sub',hostedDomain:'creationarty.com',authoritative:true};
  assert.equal(migrateOwner(db,user,{...proof,sub:'different'}),false);
  assert.equal(migrateOwner(db,user,{...proof,hostedDomain:'other.test'}),false);
  assert.equal(migrateOwner(db,user,proof),true);
  assert.equal(user.id,1);assert.equal(user.email,proof.email);assert.equal(user.role,'admin');
  assert.deepEqual(adminEmails(db),[proof.email]);
  assert.equal(db.eventRequests[0].crm.owner,proof.email);
  assert.equal(db.supportRequests[0].assignedTo,proof.email);
  assert.equal(db.sessions.length,0);
});