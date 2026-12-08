'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {configuration,draft}=require('../crm-draft-assist');

test('draft assistance can only connect to a configured loopback model',()=>{
  const env={ARTY_CRM_DRAFT_MODEL:'fixture',ARTY_CRM_DRAFT_MODEL_URL:'https://model.example.test/v1/chat/completions'};
  assert.equal(configuration(env),null);
  env.ARTY_CRM_DRAFT_MODEL_URL='http://127.0.0.1:1080/v1/chat/completions';
  assert.equal(configuration(env).model,'fixture');
});

test('draft assistance sends only the chosen purpose and language and returns plain text',async t=>{
  const keys=['ARTY_CRM_DRAFT_MODEL','ARTY_CRM_DRAFT_MODEL_URL'];
  const saved=keys.map(key=>process.env[key]);
  t.after(()=>keys.forEach((key,index)=>{
    if(saved[index]===undefined)delete process.env[key];
    else process.env[key]=saved[index];
  }));
  process.env.ARTY_CRM_DRAFT_MODEL='synthetic';
  process.env.ARTY_CRM_DRAFT_MODEL_URL='http://127.0.0.1:1080/v1/chat/completions';
  const request={purpose:'quote',language:'fr',privateField:'synthetic-customer@example.test'};
  const result=await draft(request,async (url,options)=>{
    assert.equal(url.hostname,'127.0.0.1');
    assert.equal(options.redirect,'error');
    assert.match(options.body,/Canadian French/);
    assert.doesNotMatch(options.body,/synthetic-customer/);
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({subject:'Votre devis',body:'Avez-vous des questions?'})}}]}));
  });
  assert.deepEqual(result,{subject:'Votre devis',body:'Avez-vous des questions?'});
  await assert.rejects(draft(request,async()=>new Response('unavailable',{status:503})),{status:502});
});
