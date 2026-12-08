# Arty CRM Phase 1 Operations and Migration Rehearsal

## Application and access

Start the application with `node server.js`. It exports the same Express app used by the command-line entry point and registers the CRM routes explicitly. Node 24.22.3 and npm are pinned in the repository. Use `npm ci` for a reproducible installation. In future approved Render staging, align the build command to `npm ci --no-audit --no-fund` and check any existing `NODE_VERSION` override. An override takes precedence over `.node-version`. Keep the mounted database and product uploads together on their existing persistent path.

Use **Staff access** as an administrator to set each employee's grants and CRM team. The same normalized team identifier groups verified, active sales staff. Salespeople see their assigned leads. A manager without a team sees their own records. A manager with a team sees active sales members in that team. Independently granted website permissions for support, orders and events retain their existing roles.

- On the customer record, **Customer owner** establishes the independent CRM assignment. This does not overwrite the owner of associated leads. Add **CRM purchase history** for assigned order/booking summaries and **Account security** for authorized account administration. Lead ownership exposes the scoped sales activity only. A staff grant never permits management of a privileged staff/owner account through Customer Account.
- **CRM exports** adds CSV access within the user's existing lead or customer scope. The administrator-only CRM JSON download is a redacted report. Operator backups require the database snapshot and uploads described below.
- Archive/restore records audit events and preserves lead history, requests and payments. The optional purge API requires a full administrator, explicit retention settings, an eligible archived manual lead, and a reason. Leave `ARTY_CRM_PURGE_MIN_AGE_DAYS` empty unless a separate retention policy has been approved.
- Deactivating a staff grant revokes its sessions and CRM access. **Transfer records** moves the old owner's assigned leads and customer records to an active owner in one write. It preserves activities and write history. Review or resync pre-existing shared Calendar reminders after a transfer. Individual Google account lifecycle and durable Calendar migration belong to Phase 4.
- View the audit history through the owner-only `GET /api/admin/access-grants/audit` endpoint. It returns pages of 100 events and an opaque `nextBefore` cursor for `?before=…`. Exports, grants, lead archive/restore and ownership changes are logged with the acting user and target.

## PostgreSQL rehearsal

Phase 1 leaves the web application on its existing authoritative JSON database. The `arty_crm` PostgreSQL schema holds isolated snapshots, import issues and relational projections for staff, leads, assignments and history. Each snapshot is immutable through the importer and identified by a canonical content hash. Raw records preserve legacy identifiers, payment links/references, order/booking details, archived and converted leads, and unknown fields for reconciliation. Restrict the rehearsal database to approved operators. Use only synthetic fixtures in development and CI.

Run these commands from the repository root. Set `ARTY_CRM_STAGE_DATABASE_URL` through secret storage and `ARTY_CRM_STAGE_DATABASE_NAME` to the expected isolated target. Use an internal Render connection in the same workspace and region when staging is provisioned. The CLI checks the actual database name before applying changes.

~~~sh
npm ci
npm run crm:db -- plan test/fixtures/crm-legacy.sample.json
npm run crm:db -- migrate
npm run crm:db -- import test/fixtures/crm-legacy.sample.json
npm run crm:db -- verify test/fixtures/crm-legacy.sample.json
~~~

- Migrations run in one transaction with an advisory lock and recorded file checksums. Add a new numbered migration when the schema changes.
- Imports lock writes to rehearsal generations and complete atomically. Repeating the same snapshot verifies the original generation and inserts no duplicate rows. Multiple historical generations can coexist for comparison.
- Verification reconstructs the source from PostgreSQL and checks the content hash, collection counts, relational projections and issue counts. Amounts are grouped by currency and live/test classification. The report keeps order, refund, private-event and distinct manual ticket amounts visible for reconciliation. It is an import integrity report. Financial close and reporting definitions belong to Phase 7.
- Examine import issues before promoting a future data set. Resolve duplicate IDs, missing owners, broken order and booking relationships and invalid amounts with the business owner. Raw records and audit details stay in the protected rehearsal store. The command prints aggregate counts.

## Backup, restore and rollback

1. Confirm the active `ARTY_DATA_DIR` or `ARTY_DB_PATH` from owner diagnostics. For a separately approved cutover, pause relevant writers and preserve any pending provider events. Capture the active JSON and the uploads together in a protected backup location. Record the SHA-256 hashes, record counts, deployment commit and timestamp. Verify the copy opens before using it as a migration source. Keep the active copy and backup outside the repository.
2. Rehearse JSON restoration in an isolated data directory. Copy the verified snapshot into that directory and start the application there. A missing or invalid database in production stops startup instead of silently creating an empty data set. Use `ARTY_ALLOW_DB_BOOTSTRAP=1` only on a deliberately empty hosted environment. `/api/storage-health` provides a minimal status. Use the protected diagnostics and smoke routes for validation.
3. Back up the approved rehearsal PostgreSQL database with `pg_dump -Fc` into restricted, encrypted storage. Restore with `pg_restore --exit-on-error --no-owner` into a **separate empty database**. Use a protected PostgreSQL service or environment configuration for the credentials. Point the rehearsal CLI to the restored database and repeat `verify` against the original fixture. A local PostgreSQL 18.7 logical restore was verified this way. Hosted point-in-time recovery and production restore timing require a later Render rehearsal.
4. Before any writer switch, undo a failed rehearsal by abandoning the rehearsal generation. Re-run the previous reviewed build against the authoritative JSON snapshot if an application rollback is needed. In future cutovers, once PostgreSQL has accepted business writes, use a compatible app build or a fresh restored database plus replay. Return a domain to JSON only after reverse reconciliation. Drain and reconcile Stripe and other provider receipts before reopening writes.

## Validation commands

Use temporary local data, controlled accounts and mocked providers. `ARTY_TEST_DATABASE_URL` is for a fresh loopback PostgreSQL database whose name ends in `_rehearsal`.

~~~sh
npm test
npm ci --prefix test/mobile-commerce
npm ci --prefix test/contact-center
npm run test:workspaces
npm run test:mobile
npm run test:postgres
~~~

The checks cover the wrapper and admin permissions, storefront and billing fixtures, bilingual CRM/contact workspace behavior, mobile commerce, concurrent identical imports, issue reporting and transactional rollback. The Phase 1 branch is for review. Production cutover still requires confirmation of live data paths, team assignments and entitlements, a backup recovery rehearsal, runtime/build settings and explicit release approval.
