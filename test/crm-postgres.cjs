'use strict';

const { test, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { createPool, migrate, transaction } = require('../db/postgres');
const { prepareDatabase, verifySchema, checksums } = require('../scripts/crm-prepare-production.cjs');
const { summarize, importSnapshot, verify } = require('../db/legacy-import');
const fixture = require('./fixtures/crm-legacy.sample.json');

const url = new URL(process.env.ARTY_TEST_DATABASE_URL || 'http://invalid.test');
if (url.protocol !== 'postgresql:' || !['127.0.0.1','localhost'].includes(url.hostname) || !url.pathname.endsWith('_rehearsal')) {
  throw new Error('Set ARTY_TEST_DATABASE_URL to a fresh loopback PostgreSQL database ending in _rehearsal.');
}
const pool = createPool(url.href);
before(async()=>{
  const name=url.pathname.slice(1);
  const result=await prepareDatabase(pool,name);
  assert.equal(result.verified,checksums().length);
  assert.deepEqual(await prepareDatabase(pool,name),{applied:0,verified:checksums().length});
  await assert.rejects(prepareDatabase(pool,'unrelated_database'),/Unexpected or unrelated database/);
  await Promise.all([migrate(pool),migrate(pool)]);
});
after(()=>pool.end());

test('concurrent identical imports are repeatable and preserve IDs, totals, archive and Calendar history',async()=>{
  const results=await Promise.all([importSnapshot(pool,fixture),importSnapshot(pool,structuredClone(fixture))]);
  assert.equal(results.filter(item=>item.imported).length<=1,true);
  const expected=summarize(fixture).manifest;
  assert.deepEqual(expected.issueCounts,{});
  const actual=await transaction(pool,client=>verify(client,fixture));
  assert.deepEqual(actual,expected);
  assert.equal(actual.amounts['CAD/live'].order_captured,'10550');
  assert.equal(actual.amounts['CAD/live'].order_refunded,'550');
  assert.equal(actual.amounts['CAD/live'].event_captured,'8525');
  assert.equal(actual.amounts['CAD/live'].manual_booking_captured,'3000');
  assert.equal(actual.amounts['CAD/test'].order_captured,'1200');
  const {rows:[lead]}=await pool.query('SELECT owner_user_id,archived FROM arty_crm.lead WHERE source_hash=$1 AND legacy_id=$2',[actual.sourceHash,'L1']);
  assert.deepEqual(lead,{owner_user_id:'2',archived:true});
  const {rows:[activity]}=await pool.query("SELECT payload FROM arty_crm.lead_activity WHERE source_hash=$1 AND legacy_id='legacy-follow-up'",[actual.sourceHash]);
  assert.equal(activity.payload.calendar.eventId,'fixture-reminder');
  const {rows:[order]}=await pool.query("SELECT payload FROM arty_crm.legacy_record WHERE source_hash=$1 AND collection='orders' AND legacy_id='O1'",[actual.sourceHash]);
  assert.equal(order.payload.paymentReference,'fixture-payment');
  assert.deepEqual(await migrate(pool),[]);
});

test('ambiguous historical rows stay in the source snapshot and the report contains aggregate issues',async()=>{
  const variant=structuredClone(fixture);
  variant.bookings.push({id:'B3',eventId:999,sourceOrderId:'missing'});
  variant.crmLeads.push({id:'L1',crm:{owner:'unknown@example.test'}},null);
  const {manifest}=await importSnapshot(pool,variant);
  assert.equal(manifest.collectionCounts.crmLeads,3);
  assert.equal(manifest.issueCounts.duplicate_id,1);
  assert.equal(manifest.issueCounts.missing_or_invalid_id,1);
  assert.equal(manifest.issueCounts['unresolved_reference:events'],1);
  const {rows:[record]}=await pool.query("SELECT count(*)::int AS total FROM arty_crm.legacy_record WHERE source_hash=$1 AND collection='crmLeads'",[manifest.sourceHash]);
  assert.equal(record.total,3);
});

test('verification rejects changed source records and a failed transaction leaves the verified snapshot intact',async()=>{
  const {manifest}=await importSnapshot(pool,fixture);
  await assert.rejects(transaction(pool,async client=>{
    await client.query("UPDATE arty_crm.legacy_record SET payload=jsonb_set(payload,'{total}','0') WHERE source_hash=$1 AND collection='orders' AND legacy_id='O1'",[manifest.sourceHash]);
    await verify(client,fixture);
  }),/did not reconcile/);
  assert.equal((await transaction(pool,client=>verify(client,fixture))).amounts['CAD/live'].order_total,'10550');
});


test('production schema verification catches a changed checksum and unexpected non-CRM tables',async()=>{
 const name=url.pathname.slice(1);
 assert.equal(await verifySchema(pool,name),checksums().length);
 await pool.query('CREATE TABLE public.crm_preparation_unrelated_fixture(id integer)');
 try{
   await assert.rejects(prepareDatabase(pool,name),/Unexpected or unrelated database/);
 }finally{
   await pool.query('DROP TABLE public.crm_preparation_unrelated_fixture');
 }
 await transaction(pool,async client=>{
   const expected=checksums()[0];
   await client.query('UPDATE arty_crm.schema_migration SET checksum=$2 WHERE name=$1',[expected.name,'fixture-invalid-checksum']);
   await assert.rejects(verifySchema(client,name),/migration history does not match/);
   await client.query('UPDATE arty_crm.schema_migration SET checksum=$2 WHERE name=$1',[expected.name,expected.checksum]);
 });
 assert.equal(await verifySchema(pool,name),checksums().length);
});
