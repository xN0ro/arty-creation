'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {splitQuoted}=require('../crm-workspace-content');
test('email preview folds English and French reply histories without discarding text',()=>{
 for(const separator of ['On Tue, Dec 8, 2026, Client <client@example.test> wrote:','Le mer. 9 déc. 2026, 09 h 26, Client <client@example.test> a écrit :','________________________________\nFrom: Client <client@example.test>\nSent: Tuesday','> earlier\n> earlier again']){
  const old=separator+'\nEarlier message';
  const text='Hello,\n\nNew reply.\n\n'+old;
  const result=splitQuoted(text);
  assert.equal(result.body,'Hello,\n\nNew reply.');
  assert.equal(result.quotedText,old);
 }
});
test('messages without a recognizable quote boundary remain complete, including literal HTML',()=>{
 const value='Hello,\n\n<img src=x onerror=alert(1)>\nThank you.';
 assert.deepEqual(splitQuoted(value),{body:value,quotedText:''});
});