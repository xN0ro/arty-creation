# Arty CRM V4 roadmap and implementation review

## Branch and recovery

The standalone branch started at main commit 704ff17 and includes current main through c694951. The V3 branch remains at b81868b, with a common ancestor at 00eb1a6. The review covered all ten V3-only commits, the V3 roadmap, four phase guides, migrations, the application entry point, and relevant test fixtures. The earlier branch remains the historical reference. This branch selectively reuses its CRM modules and migrations while retaining current main as the authority for shared website behavior.

The main storefront test suite passed 292 tests before implementation. Main had materially changed account ownership, staff invitations, payment matching and retries, refunds, private-event proposals, versioned policies, product options, and persisted JSON writes.

## Application and data ownership

The dedicated bilingual interface is served by Express on /crm for local use. A configured HTTPS CRM host opens the application at /. Its staff session uses an HTTP-only, Strict SameSite, host-scoped cookie with an eight-hour lifetime. Cookie-authenticated mutations check the exact origin. Staff roles and grants are evaluated by the server against the current account. Record assignments are resolved separately from section permissions. Owner and administrator access currently shares the existing full-admin role.

Create and manage staff in **Arty Admin → Staff access**. Staff accept the existing invitation, set a password through Arty’s existing password recovery flow if needed, and use that email address and password in the CRM. The CRM’s Team management page links to Arty Admin. The optional CRM team ID, purchase history grant and export grant are managed in that same Staff access panel. Removing a staff grant revokes the active CRM session.

| Data | Authoritative system |
| --- | --- |
| Customer and staff accounts, mailbox verification, staff grants, sessions, website customer assignments | Existing application storage and identity checks |
| Product catalog, product options, orders, bookings, Stripe references and refunds, event requests and financial status | Existing website storage and commerce code |
| Existing private-event quotes, customer decisions, agreement snapshots and legal policy versions | Website event and legal workflow |
| Companies, contacts, leads, opportunities, pipelines, record histories, private attachments and partnership agreements | PostgreSQL schema arty_crm |
| Product and partnership quote content, revisions, issued legal copy, agreement snapshots and customer account links | PostgreSQL. The website owns any resulting order and payment. |
| Individual mailbox connections, drafts, templates, scoped thread cache and staff-created calendar activities | PostgreSQL for CRM state. Google owns the mailbox and calendar. |
| Preparatory import generations and reconciliation evidence | PostgreSQL rehearsal tables. These imports do not activate a new writer. |

The CRM reads website records through allowlisted routes with scoped projections. A manager sees owned and same-team records. Accounts and sales contacts link via stable IDs, with a separate grant for viewing an assigned customer’s purchase history. Existing website inquiries are visible in scope. Converting an inquiry reuses a single linked opportunity, including where a manual lead was converted into the inquiry. Website purchases and payment references stay in their original records.

### Compatibility decisions

- Identity uses main’s verified mailbox and accepted-invite binding. The recovered V3 lookup would have trusted weaker historical provider markers. Existing customer logins, password recovery and invitations remain shared. Standalone sessions cannot be reused as storefront or legacy admin bearer credentials.
- Recovered database migrations use a checksum ledger and a transaction lock. V4 adds a migration for issued contract copies, acceptance evidence, change requests and stable storefront account links. Original V3 migration files are retained. Workspace offboarding uses current grants, blocks subsequent requests and cancels queued work through the recovered integration.
- Sales proposals use the recovered draft, revision and line-item workflow. Product quotes use the current commerce tax rules and agreement templates. Their test checkout creates one website order keyed to the quote ID. Accepted terms, policy versions, provider receipts, capture and refunds can be reconciled against that stable reference.
- An event opportunity opens its linked website inquiry. The CRM prepares and previews that inquiry’s quote using the same item, tax, language and policy snapshot code as the website. Main owns revisions, acceptance, the existing Stripe PaymentIntent, the dedicated payment confirmation screen and verified customer access to the event documents. Recovered V3 event-quote rows are excluded from the public sales payment path. Reconcile any such historical rows before importing from a previously used environment.
- Event resending reuses the same unexpired link and revision, with a short provider idempotency window. The customer account provides authorized event quote and agreement downloads after bearer-link expiry. Sales quote history is available to a verified customer account explicitly linked on the quote.
- Stripe remains the payment authority. Capture and refunds are read from the website order or event record, even when the sales stage is unchanged. Production commerce and quote issuance should continue to use the live website's established flows until a later release is approved. Deposits and balance payments remain outside this branch.

## Recovery status

| Phase | Delivered | Review gate |
| --- | --- | --- |
| 0. Architecture audit and branch recovery | Baseline, V3 history review, data authority and compatibility decisions | Review the chosen staging architecture. |
| 1. Security, database and permissions | Standalone staff login, scoped sales and website routes, grants and team management, audit and scoped CSV export, staff revocation, read/verify import CLI and migrations | Review the matrix of employee grants and customer assignments. Hosted backup and restore exercises are still required. Bulk cross-store reassignment and standalone Google login are open. |
| 2. Companies, contacts, leads and opportunities | Relational sales records, scoped links, qualification, conversion, merge, private attachments, communication logs, activity history and follow-ups | Review the customer workflow on synthetic records. Improve website account and sales contact navigation as part of Phase 5. |
| 3. Pipelines, quotes, agreements and payments | Three configurable pipelines, Kanban and table views, product and partnership proposal documents, revision history, policy snapshots, event quote handoff, signed payment reconciliation and account PDF access | Owner review of bilingual quote terms and layouts. Hosted checkout and refund verification, full event operations, and live product quote checkout require later work. |
| 4. Google Workspace | Individual OAuth, encrypted tokens, mailbox-owner drafts, templates, signatures, send and sync queues, retry reconciliation, scoped replies and private Calendar activities | Verify provider consent and permissions using Arty-controlled staging accounts. Send and sync stay disabled until this review. |
| 5. Standalone workspace | Foundation includes independent login and navigation, French and English, light and dark appearance, responsive layouts, search, quick-create, and dashboard follow-ups, events, quotes and scoped opportunities | Complete the customer and company activity workspace. Add task editing and assignment, an aggregated inbox and calendar, event and order mutations, and service replies in the CRM. Apply role-specific navigation and verify assisted keyboard workflows. |
| 6. Automation and productivity | Planned | Add draft templates, explicit triggers, execution history, idempotent jobs and user-reviewed AI suggestions. Document consent requirements and test workflows with provider activity disabled. |
| 7. Reporting and team performance | Planned | Agree on sales metrics, revisions and refund semantics, conversion windows, assignment and team targets. Reconcile reports to the source ledgers and distinguish forecasts from settled revenue. |
| 8. Production readiness | Planned | Conduct the access and retention review, staging/provider validation, verified backup and restore, production migration rehearsal and rollback exercise. Review isolated service capacity and operating costs. Obtain release approval before DNS or provider activation. |

## Isolated staging and hosting

Begin with one application process on one Render Web Service for each environment. A production CRM host could eventually use the existing website service and a second TLS hostname. This arrangement keeps one writer for the website disk and shared commerce records. If Arty’s existing Render PostgreSQL instance has sufficient capacity, create a separate arty_crm database and scoped login on that instance. Point ARTY_CRM_SALES_DATABASE_URL to the same internal host with /arty_crm as the database name. Keep staged rehearsal data isolated from production. A separate CRM Web Service would isolate compute and deploys. It would require an authenticated inter-service commerce interface and a deliberate design for jobs, session revocation and filesystem ownership. The current architecture assumes one process owns the writable website store. [Render guide to additional databases](https://render.com/docs/postgresql-creating-connecting#adding-multiple-databases-to-a-single-instance)

Render’s published rates put entry-level paid PostgreSQL compute at **US$6/month**, plus storage. Using the existing web service could avoid incremental web compute charges if it has headroom. A separate entry-level web service adds **US$7/month**, for **US$13/month** combined before storage, bandwidth and workspace charges. A small paid service with a separate PostgreSQL database can serve as staging. The figures are public starting prices and omit any current Arty subscription or negotiated terms. [Render pricing](https://render.com/pricing.md) · [Custom domains](https://render.com/docs/custom-domains.md) · [Service previews](https://render.com/docs/service-previews.md)

1. Use a manually configured, access-controlled temporary host for the feature branch. Require an identity-aware proxy or equivalent reviewer restriction for the entire preview. An unlisted URL and a no-index header provide no access control. Disable automated production deploy triggers for the feature branch.
2. Create a fresh website data directory and a separate PostgreSQL database with synthetic records. Bind ARTY_CRM_ORIGIN to the exact temporary HTTPS CRM origin. Set ARTY_PUBLIC_URL to the staging website URL used for customer quote links. Use separate approval and provisioned service credentials. Keep the staging database pool small and restrict external connections.
3. Initialize the migrations with the isolated CLI variables below. Use separate runtime and migration roles with least-privilege grants. Set ARTY_CRM_MAIL_DISABLED=1 and leave transactional delivery, Gmail send, Gmail sync and CRM payments off for initial review. Use mocked providers. A later test-Stripe and Google-tenant validation uses explicit staging accounts and synthetic recipients.
4. Validate bilingual login and staff grants, representative quote types and policy versions, expired-link customer access, Stripe and Calendar event matching, restore from an independently captured backup, and provider rollback. Resolve the pre-existing legacy suite failures before release.
5. Preserve original IDs, legal acceptance snapshots and payment references. Before production migration, inventory the mounted website files and CRM PostgreSQL state. Take coordinated encrypted backups and keep encryption keys separate. Compare record and attachment digests, net payments, application versions, account links and historical import issues. Verify a native database restore on a fresh target, then obtain approval for any writer change. [Render PostgreSQL recovery](https://render.com/docs/postgresql-backups.md)

### Isolated commands

~~~sh
npm ci
npm test
npm ci --prefix test/mobile-commerce
npm run test:crm-ui
npm run test:crm-postgres
npm run crm:db -- plan test/fixtures/crm-legacy.sample.json
npm run crm:db -- migrate
npm run crm:db -- import test/fixtures/crm-legacy.sample.json
npm run crm:db -- verify test/fixtures/crm-legacy.sample.json
~~~

Set ARTY_TEST_DATABASE_URL to a disposable loopback database ending in _rehearsal. Run the database suite against a fresh target. The CLI uses ARTY_CRM_STAGE_DATABASE_URL and ARTY_CRM_STAGE_DATABASE_NAME, then verifies the connected database name. To start the local UI, set ARTY_CRM_ENABLED=1, ARTY_DATA_DIR to an isolated fixture directory, and ARTY_CRM_SALES_DATABASE_URL and ARTY_CRM_SALES_DATABASE_NAME to the migrated database. Run npm start and open /crm on the loopback server. Provision authorized synthetic staff through the isolated fixture.

## Verification summary

- Unmodified main. 292 of 292 primary tests passed on the original baseline. The updated main at c694951 passed 297 of 297.
- Standalone branch after integrating c694951. 301 of 301 primary tests passed, including a complete Arty Admin staff invitation, reset and sign-in through both applications. The suite also verifies immediate permission changes, revocation, staff-only sessions, team and customer scope, audit, and expiry-safe event documents.
- Recovered suites. 18 PostgreSQL tests and 6 bilingual DOM tests passed with synthetic data, mocked provider transport and Stripe test-mode identifiers. Coverage includes concurrent imports, scoped relationships and files, merge and conversion, versioned quotes, one order per accepted product quote, signed provider events, canonical event quote acceptance, Workspace scheduling and safe retries.
- Synthetic logical transfer between isolated PostgreSQL databases matched all 25 CRM tables, 204 rows and the history identity sequence by content. A native pg_dump and pg_restore rehearsal on Render remains a release gate.
- Chrome. Desktop, tablet and mobile verification at 1440, 790 and 390 px, including sign-in, navigation, pipelines, search, the event quote editor and English/French appearance. The CRM link opened Staff access in Arty Admin and saved an invitation in the isolated fixture. Screenshots show synthetic data.
- Supplemental legacy checks from the original recovery. The same six of 32 checks failed on both the initial main baseline and the initial feature branch. The legacy mobile-commerce script stopped at the same 3-versus-4 assertion on both. The storefront’s primary regression command remains green.

Recommended next phase is an owner review on the isolated staging environment followed by Phase 5. Start with one end-to-end staff journey from an event inquiry through quote preview, customer acceptance, test payment and confirmation. Then close the gaps in the unified record, team task ownership and aggregated communications screens.
