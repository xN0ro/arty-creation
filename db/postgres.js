'use strict';

const { Pool } = require('pg');
const { createHash } = require('node:crypto');
const { readdirSync, readFileSync } = require('node:fs');
const path = require('node:path');

const directory = path.join(__dirname, 'migrations');
const lockNamespace = 4182651;

function createPool(connectionString) {
  if (!connectionString) throw new Error('Provide the isolated PostgreSQL connection URL.');
  return new Pool({ connectionString, max: 4, connectionTimeoutMillis: 5000, application_name: 'arty-crm-rehearsal' });
}

async function transaction(pool, work) {
  const client = await pool.connect();
  let releaseError;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); }
    catch (rollbackError) { releaseError = rollbackError; }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

async function migrate(pool) {
  const files = readdirSync(directory).filter(file => /^\d{3}_[a-z0-9_]+\.sql$/.test(file)).sort();
  const scripts = files.map(file => {
    const sql = readFileSync(path.join(directory, file), 'utf8').replace(/\r\n/g, '\n');
    return { file, sql, checksum: createHash('sha256').update(sql).digest('hex') };
  });
  return transaction(pool, async client => {
    await client.query('SELECT pg_advisory_xact_lock($1, 1)', [lockNamespace]);
    await client.query('CREATE SCHEMA IF NOT EXISTS arty_crm');
    await client.query('CREATE TABLE IF NOT EXISTS arty_crm.schema_migration (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const { rows } = await client.query('SELECT name, checksum FROM arty_crm.schema_migration');
    const applied = new Map(rows.map(row => [row.name, row.checksum]));
    for (const [name, checksum] of applied) {
      if (!scripts.some(script => script.file === name && script.checksum === checksum)) {
        throw new Error('A previously applied migration is missing or changed.');
      }
    }
    const added = [];
    for (const { file, sql, checksum } of scripts) {
      if (applied.has(file)) continue;
      await client.query(sql);
      await client.query('INSERT INTO arty_crm.schema_migration (name, checksum) VALUES ($1, $2)', [file, checksum]);
      added.push(file);
    }
    return added;
  });
}

module.exports = { createPool, transaction, migrate, lockNamespace };
