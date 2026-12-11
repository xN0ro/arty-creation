'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const s=require('../crm-email-signature');
test('professional signatures are bilingual, escaped and embed the first-party logo',()=>{
 const person={name:'Sample <Sender>',email:'staff@example.test',signature:s.validate({titleEn:'Sales',titleFr:'Ventes',phone:'819-555-0100',showInstagram:true})};
 const result=s.render(person,undefined,'fr');
 assert(result.html.includes('Sample &lt;Sender&gt;'));
 assert(result.text.includes('Ventes'));
 assert(!result.text.includes('Sales'));
 assert(result.html.includes('cid:arty-brand-logo@creationarty.com'));
 assert.equal(result.attachments.length,1);
 assert.equal(result.attachments[0].contentDisposition,'inline');
 assert(!result.html.includes('Sample <Sender>'));
 assert(!s.render(person,{enabled:false}).html);
 assert.throws(()=>s.validate({name:'Imposter'}));
 assert.throws(()=>s.validate({phone:'<script>'}));
});
