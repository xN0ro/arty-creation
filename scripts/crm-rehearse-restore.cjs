'use strict';

const { deepStrictEqual } = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { Client } = require('pg');

function database(variable) {
  let url;
  try { url = new URL(process.env[variable]); } catch {
    throw new Error('Set ' + variable + ' to a disposable local PostgreSQL database.');
  }
  const name = url.pathname.slice(1);
  if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || !url.username ||
      url.search || url.hash || name.length > 63 || !/^[a-z][a-z0-9_]*_rehearsal$/.test(name)) {
    throw new Error(variable + ' must use 127.0.0.1 and a database name ending in _rehearsal.');
  }
  return { host: '127.0.0.1', port: Number(url.port || 5432), database: name,
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), ssl: false };
}

function run(tool, connection, args) {
  const program = process.env.ARTY_CRM_PG_BIN ? join(process.env.ARTY_CRM_PG_BIN, tool) : tool;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG/i.test(key)));
  Object.assign(env, { PGPASSWORD: connection.password, PGCONNECT_TIMEOUT: '5', PGSSLMODE: 'disable' });
  const result = spawnSync(program, [
    '--host', connection.host, '--port', String(connection.port),
    '--username', connection.user, '--dbname', connection.database, '--no-password', ...args,
  ], { env, stdio: 'inherit', timeout: 120000 });
  if (result.error || result.status !== 0) {
    throw new Error(tool + ' failed' + (result.error ? ' (' + result.error.code + ')' : '') + '.');
  }
}

const relation = name => 'arty_crm."' + name.replaceAll('"', '""') + '"';
const digest = value => createHash('sha256').update(value).digest('hex');

async function snapshot(client) {
  await client.query("SET LOCAL TIME ZONE 'UTC'");
  const { rows: tables } = await client.query(
    "SELECT tablename FROM pg_tables WHERE schemaname='arty_crm' ORDER BY tablename");
  const { rows: sequences } = await client.query(
    "SELECT sequencename FROM pg_sequences WHERE schemaname='arty_crm' ORDER BY sequencename");
  const results = { tables: [], sequences: [] };
  for (const { tablename:name } of tables) {
    const { rows:[row] } = await client.query(
      "SELECT count(*)::int AS count, coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)), '[]')::text AS data FROM " +
      relation(name) + ' t');
    results.tables.push({ name, count: row.count, sha256: digest(row.data) });
  }
  for (const { sequencename:name } of sequences) {
    const { rows:[state] } = await client.query('SELECT last_value,is_called FROM ' + relation(name));
    results.sequences.push({ name, ...state });
  }
  return results;
}

async function main() {
  const source = database('ARTY_CRM_RESTORE_SOURCE_URL');
  const target = database('ARTY_CRM_RESTORE_TARGET_URL');
  if (source.port === target.port && source.database === target.database) {
    throw new Error('Use two distinct rehearsal databases.');
  }
  const original = new Client({ ...source, connectionTimeoutMillis: 5000 });
  const restored = new Client({ ...target, connectionTimeoutMillis: 5000 });
  const temp = mkdtempSync(join(tmpdir(), 'arty-crm-restore-'));
  const archive = join(temp, 'crm.dump');
  try {
    await original.connect();
    await restored.connect();
    const { rows:[destination] } = await restored.query(
      "SELECT current_database() AS name, EXISTS (SELECT 1 FROM pg_namespace WHERE left(nspname,3)<>'pg_' " +
      "AND nspname NOT IN ('public','information_schema')) OR EXISTS (SELECT 1 FROM pg_class c " +
      "JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public') AS populated");
    if (destination.name !== target.database || destination.populated) {
      throw new Error('Restore requires a new empty rehearsal database.');
    }
    await original.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows:[origin] } = await original.query('SELECT current_database() AS name, pg_export_snapshot() AS snapshot');
    const expected = await snapshot(original);
    if (origin.name !== source.database || !expected.tables.some(table => table.name === 'sales_record' && table.count > 0)) {
      throw new Error('Run the synthetic PostgreSQL tests to populate the source rehearsal database first.');
    }
    run('pg_dump', source, ['--format=custom', '--schema=arty_crm', '--snapshot=' + origin.snapshot, '--file', archive]);
    await original.query('COMMIT');
    run('pg_restore', target, ['--exit-on-error', '--single-transaction', '--no-owner', '--no-privileges', archive]);
    await restored.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const actual = await snapshot(restored);
    await restored.query('COMMIT');
    deepStrictEqual(actual, expected, 'Restored tables or sequence state differ from the source.');
    const rows = expected.tables.reduce((total, table) => total + table.count, 0);
    console.log('Native PostgreSQL restore verified ' + expected.tables.length + ' tables, ' + rows +
      ' rows, and ' + expected.sequences.length + ' sequences.');
  } finally {
    await Promise.allSettled([original.end(), restored.end()]);
    rmSync(archive, { force: true });
    rmdirSync(temp);
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
