# Arty CRM V3 Development Roadmap

**27 November 2026 · Phase 4 Google Workspace**

Development branch `feature/arty-crm-v3`. Phase 0 audited `main` at `00eb1a650ce8dec16253225c1f3c50764c81a864`. Phases 1 through 3 added authorization, relational sales records, pipelines, quotations and agreements. Phase 4 adds individual Workspace identities, CRM email and Calendar activity. [Phase 1 operations](crm-phase-1.md) · [Phase 2 sales records](crm-phase-2.md) · [Phase 3 pipelines and quotations](crm-phase-3.md) · [Phase 4 Google Workspace](crm-phase-4.md)

## Phase tracker

| Phase | Status | Deliverable and exit decision |
| --- | --- | --- |
| 0 · Audit | Approved | Verified repository, deployment configuration, eight limitations and the existing failing baseline. |
| 1 · Persistence and security | Approved to proceed | Shared authorization, team and record scope, archive/restore, audited staff and export actions, versioned PostgreSQL migrations, synthetic import and backup/restore rehearsal, and passing branch CI. |
| 2 · Sales records | Approved to proceed | Companies, contacts, early leads, opportunities, private attachments, duplicates, conversion and scoped links to customer and private-event history. |
| 3 · Pipelines and quotes | Approved to proceed | Configurable partnership, product/wholesale and event pipelines, versioned quotes and agreements, customer decisions, branded PDFs, and payment links through the appropriate existing order or event flow. |
| 4 · Workspace | Ready for owner review | Verified individual Gmail and Calendar connections, authorized drafts and scheduling, safe retry, scoped threads, Calendar activities and offboarding. |
| 5 · CRM workspace | Awaiting approval | Bilingual responsive My Day, Inbox and record views with accessible navigation and real viewport verification. |
| 6 · Productivity | Planned | Templates, validated imports, human-approved follow-ups and optional AI. Obtain compliance and provider approval before enabling corresponding workflows. |
| 7 · Reporting | Planned | Team and personal dashboards, targets, assignment rules and finance reconciliation. Commission calculations require approval of compensation rules. |
| 8 · Production readiness | Planned | Full release and security review, staged migration and restore evidence, staff guides and explicit production approval. |

## Decisions carried forward

- Keep the existing Express entry point, bilingual customer flows, Resend for storefront mail, and Stripe and booking contracts.
- Move CRM data to PostgreSQL by domain with one authoritative writer per record. Phase 2 relational writes cover new sales records only. Embedded event and checkout data remain authoritative in JSON. Links use stable IDs and current access checks. Preserve payment references, upload URLs and legacy histories.
- Use server-side identity, action, team, object and field checks. A sales assignment can reveal the authorized lead context. Access to website purchases and account controls requires an explicit customer assignment plus the specific capability.
- Verify in isolation using synthetic fixtures and provider stubs. Keep production credentials, backups and customer data outside GitHub. Use dedicated test accounts and Stripe test mode for later provider checks.
- Defer Render PostgreSQL and hosted end-to-end testing to final release staging. Use disposable local databases and synthetic records for development. Keep quote and agreement status separate from settled revenue.
- Production auto-deploys from `main`. Use the feature branch and stop at the end of each phase until the owner approves continuation.

## Phase 1 validation handoff

The Phase 0 primary suite had 136 passes and 16 failures, including nine test files that could not start. Phase 1 makes those files exercise the production entry point and isolates contact rate-limit state in tests. The regression, CRM/contact workspace, mobile and PostgreSQL rehearsal suites form the CI gate. Before Phase 2, review staff grants and decide which active staff belong to each CRM team and which customer histories should be explicitly shared.

Update this roadmap at each phase with test results, decisions, schema changes, review and release status. Keep sensitive operational and security evidence in the private review record.

## Phase 2 validation handoff

Review the bilingual sales-record workspace with synthetic data. Validate staff scope and reassignment, partial lead qualification, repeatable conversion, merges, private downloads, archiving, consent and reminders. Validate the migration and verify both stores and their links during staging recovery.

## Phase 3 validation handoff

Review the three pipelines, custom labels and stages, quote revisions and decisions, PDF layout, product inventory and Stripe Checkout handoff, event inquiry payment linkage and partnership renewal dates. Reserve hosted acceptance testing and any live provider or data change for separate approval.

Local verification passed 206 regression tests, 36 workspace tests, 24 mobile commerce checks and 11 PostgreSQL tests. A logical restore matched the pipeline, quote, agreement and existing sales data by count and content. The sample quote and a three-page fixture were rendered and checked.

## Phase 4 validation handoff

Verify staff OAuth and encryption, scheduled mail and Sent receipts, per-opportunity conversation boundaries, reply notifications, individual Calendar changes and deactivation with mock providers. For final staging, confirm Internal Google Cloud audience eligibility, tenant scope controls and independent credential storage. Keep provider flags off until staging authorization. Phase 5 awaits approval.

Local verification passed 206 regression tests, 38 workspace tests, 24 mobile commerce checks and 18 PostgreSQL tests. A logical restore matched 16 tables by count and content. The offline preview was checked in Chrome at desktop, tablet and mobile widths.
