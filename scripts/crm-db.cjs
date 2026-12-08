'use strict';

const fs = require('node:fs');
const { createPool, migrate, transaction } = require('../db/postgres');
const { summarize, importSnapshot, verify } = require('../db/legacy-import');

async function main() {
  const [command, file, extra] = process.argv.slice(2);
  if (!['plan','migrate','import','verify'].includes(command) || extra || (command === 'migrate' ? file : !file)) {
    console.error('Usage: npm run crm:db -- migrate | plan <snapshot> | import <snapshot> | verify <snapshot>');
    process.exitCode = 2;
    return;
  }
  let document;
  if (file) {
    try { document = JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/, '')); }
    catch { throw new Error('The snapshot could not be read as JSON.'); }
  }
  if (command === 'plan') {
    console.log(JSON.stringify(summarize(document).manifest,null,2));
    return;
  }

  const name = process.env.ARTY_CRM_STAGE_DATABASE_NAME;
  const url = process.env.ARTY_CRM_STAGE_DATABASE_URL;
  if (!name || !url) throw new Error('Set both isolated PostgreSQL settings described in the migration runbook.');
  const pool = createPool(url);
  try {
    const { rows:[database] } = await pool.query('SELECT current_database() AS name');
    if (database.name !== name) throw new Error('The connected database does not match the intended rehearsal target.');
    const result = command === 'migrate' ? {applied:await migrate(pool)}
      : command === 'import' ? await importSnapshot(pool,document)
        : await transaction(pool,client=>verify(client,document));
    console.log(JSON.stringify(result,null,2));
  } finally {
    await pool.end();
  }
}

const messages = new Set([
  'The snapshot could not be read as JSON.',
  'Expected a legacy JSON object.',
  'Set both isolated PostgreSQL settings described in the migration runbook.',
  'The connected database does not match the intended rehearsal target.',
  'A previously applied migration is missing or changed.',
  'The requested rehearsal snapshot is absent.',
  'Snapshot data, record counts or financial totals did not reconcile.',
  'Relational projection row counts did not reconcile.',
]);
main().catch(error=>{
  // Driver errors may include source values or connection details.
  console.error(messages.has(error.message) ? error.message : 'The PostgreSQL rehearsal failed. Check connectivity and the schema in the isolated environment.');
  process.exitCode = 1;
});
