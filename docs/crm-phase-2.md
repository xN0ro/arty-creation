# Arty CRM Phase 2 Sales Records

Open **CRM → Sales records** to work with companies, contacts, leads and opportunities. Select a record type and use **New record** to add one. A lead can start with a working title. Contacts can be independent or belong to a company. A company and its contacts can have multiple opportunities. Use the company or contact finder in the form to create links.

## Sales workflow

1. Enter the source, qualification, priority, expected revenue and close date as they become available. Add a next action and a follow-up date. Use the follow-up filter to see work due through today in the CRM time zone.
2. When a lead reaches **Qualified**, convert it to an opportunity. The linked lead keeps its history and remains available in the archive. Repeating conversion opens the same opportunity. Use the outcome fields to record a reason when marking a record won or lost.
3. From an existing lead or private-event inquiry, use **Linked opportunity** to open or create a sales record linked to the original. If the inquiry was created by converting a manual lead, both paths resolve to the same opportunity. The original continues to hold booking, quote, payment and historical activity.
4. In a contact, use **Find account** with the exact website account email to link the stable account ID. The **Open website customer history** action uses the existing permissions for orders, bookings and account management. Salespeople need an explicit existing customer assignment to make this link.
5. **Find duplicates** proposes matches within the same record scope. Review both records and choose which one to keep. A merge preserves the archived duplicate, moves its linked records, attachments and history, and preserves contact restrictions. The kept record’s values take precedence when both records contain a value. Protected conversion and conflicting links require manual resolution. Use **Archive** and **Restore** for ordinary reversible removal.
6. Record prior contact under **Communication and record history**. A logged email records activity without sending a message. Attach PDF, PNG or JPEG documents up to 2 MiB and ten files per record. Downloads require access to the record. Use the source, date and status fields to record outreach consent and restrictions.

## Authority and access

PostgreSQL is the writer for these four new types wherever the sales store is enabled. Migration `002_sales_records.sql` adds typed relationships, revisions, an event history and private attachment storage. A database transaction serializes graph updates, merges and conversions. The storefront JSON store remains authoritative for staff, accounts, orders, refunds, bookings and established CRM inquiries. Links to JSON data are resolved against current access at read time.

Salespeople work on assigned sales records. Managers can reassign within their active team and administrators can recover unassigned or former-staff records. The Phase 1 bulk transfer applies to JSON records. For V3 records, an administrator reassigns the sales owner in the record editor. Deactivating a staff grant removes access to both workspaces immediately for subsequent requests. Reassignment on one record keeps existing owners on related records. Related names and download links are filtered by the current viewer’s permissions.

## Staging configuration

1. Deploy the feature branch to the designated staging Web Service. Use the isolated JSON disk and test logins described in the [Phase 1 operations guide](crm-phase-1.md).
2. Create a separate PostgreSQL database for staging. With a migration role, set `ARTY_CRM_STAGE_DATABASE_URL` and `ARTY_CRM_STAGE_DATABASE_NAME` to that database and run `npm run crm:db -- migrate` from the repository root.
3. Provide `ARTY_CRM_SALES_DATABASE_URL` and `ARTY_CRM_SALES_DATABASE_NAME` to the staging service. Use an internal URL where available. Give the application database role access to the `arty_crm` schema, sales tables and the history identity sequence. Use an independent migration role for schema changes and omit credentials from Git. The API checks the database name and schema before accepting requests.
4. Sign in with a test administrator, manager and two salespeople from different teams. Work through a company/contact link, partial lead, qualification, conversion, follow-up, attachment, archive, restore and duplicate merge. Restart staging and verify persisted records. Use synthetic records. Provider credentials can remain disconnected for these checks.

The feature branch supports staging with the sales store enabled. A production deployment or a transfer of existing JSON business data requires separate approval. If the sales store is disabled or unavailable, the Sales records panel reports the condition. Existing storefront and CRM flows use their own storage path.

## Backup and rollback

The sales record tables and private attachments are part of the PostgreSQL logical backup. Keep them alongside the existing JSON and uploads backups from the same cutover window. Verify counts and content after restoring PostgreSQL to a new database. The JSON owner IDs and original lead and website IDs must match the snapshot used for recovery. An application rollback can disable Sales records while preserving their PostgreSQL data. Reopen writes only after verifying both stores and the link permissions.

Run `npm test`, `npm run test:workspaces` and `npm run test:mobile` for the browser and storefront checks. Run `npm run test:postgres` against a fresh loopback test database ending in `_rehearsal`. The PostgreSQL suite exercises the existing import alongside Phase 2 permissions, conversion, merge, private files and website links.
