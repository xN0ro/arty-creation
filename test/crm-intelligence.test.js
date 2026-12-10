'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {nextAction}=require('../crm-intelligence');
const {eventQuotes}=require('../crm-quote-directory');
const {rangeDates}=require('../crm-google-calendar-hub');

const record={id:'x',kind:'opportunity',pipeline_id:'product',stage_id:'contacted',details:{stage:'new'},created_at:'2026-01-01T15:00:00Z'};
const now='2026-12-10';
test('recommendations distinguish outreach, responses, quote views and acceptance',()=>{
  const interaction={at:'2026-12-09T17:00:00Z'};
  assert.equal(nextAction({record,interaction},now).code,'waiting');
  const oldReply={at:'2026-12-08T17:00:00Z'};
  assert.equal(nextAction({record,interaction,reply:oldReply},now).code,'waiting');
  const reply={at:'2026-12-10T17:00:00Z',thread:'conversation'};
  assert.equal(nextAction({record,interaction,reply},now).target.thread,'conversation');
  const quote={id:'quote',status:'issued',viewedAt:reply.at,expiresOn:'2026-12-15'};
  assert.equal(nextAction({record,quote},now).code,'quoteViewed');
  assert.equal(nextAction({record,quote:{...quote,status:'accepted'},order:{paymentStatus:'paid'}},now).code,'payment');
  assert.equal(nextAction({record:{...record,outcome:'lost'},quote},now),null);
  const event={id:80,quoteConfirmedAt:'2026-12-01T15:00:00Z',crmCompletedAt:'2026-12-09T20:00:00Z'};
  const completed=nextAction({record:{...record,pipeline_id:'event',outcome:'won'},event},now);
  assert.equal(completed.code,'eventComplete');
  assert.equal(completed.target.action,'task');
});

test('event directory respects sales ownership and never treats confirmation as verified payment',()=>{
  const event={id:901,name:'Customer',eventType:'Workshop',crm:{ownerUserId:'47'},quoteRevision:1,quoteStage:'confirmed',
    quoteConfirmedAt:'2026-12-10T16:00:00Z',createdAt:'2026-12-09T15:00:00Z'};
  const db={eventRequests:[event]};
  const actor={userId:47,role:'staff',permissions:['leads']};
  const [quote]=eventQuotes(db,actor);
  assert.equal(quote.confirmed,true);
  assert.equal(quote.state,'pending');
  assert.equal(eventQuotes(db,{...actor,userId:12}).length,0);
});

test('calendar range accepts a valid time zone and bounds the provider query',()=>{
  assert.equal(rangeDates({start:'2026-03-07',end:'2026-03-09',tz:'America/Toronto'}).tz,'America/Toronto');
  assert.throws(()=>rangeDates({start:'2026-01-01',end:'2026-04-07',tz:'UTC'}));
  assert.throws(()=>rangeDates({start:'2026-03-07',end:'2026-03-09',tz:'invalid'}));
});
