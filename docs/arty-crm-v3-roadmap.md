# Arty CRM V3 Development Roadmap

**27 November 2026 · Phase 1 implementation complete for review**

Development branch `feature/arty-crm-v3`. Phase 0 audited `main` at `00eb1a650ce8dec16253225c1f3c50764c81a864`. Phase 1 repairs the regression harness, adds staff authorization and PostgreSQL rehearsal tooling, and preserves the existing production cutover gate. See [Phase 1 operations](crm-phase-1.md) for setup, verification and rollback.

## Phase tracker

| Phase | Status | Deliverable and exit decision |
| --- | --- | --- |
| 0 · Audit | Approved | Verified repository, deployment configuration, eight limitations and the existing failing baseline. |
| 1 · Persistence and security | Ready for owner review | Shared authorization, team and record scope, archive/restore, audited staff and export actions, versioned PostgreSQL migrations, synthetic import and backup/restore rehearsal, and CI checks for the target revision. |
| 2 · Sales records | Awaiting approval | Companies, contacts, early leads, opportunities, attachments, deduplication, conversion and stable links to existing customer and private-event history. The owner approves the CRM-authority cutover design before any promotion. |
| 3 · Pipelines and quotes | Planned | Configurable partnership, wholesale/product and events pipelines. Versioned bilingual quotes and agreements use their appropriate order, payment or event path. |
| 4 · Workspace | Planned | Verified individual Gmail and Calendar connections, authorized sending, threading and scoped sync. Preserve legacy Calendar references while moving future CRM events. |
| 5 · CRM workspace | Planned | Bilingual responsive My Day, Inbox and record views with accessible navigation and real viewport verification. |
| 6 · Productivity | Planned | Templates, validated imports, human-approved follow-ups and optional AI. Obtain compliance and provider approval before enabling corresponding workflows. |
| 7 · Reporting | Planned | Team and personal dashboards, targets, assignment rules and finance reconciliation. Commission calculations require approval of compensation rules. |
| 8 · Production readiness | Planned | Full release and security review, staged migration and restore evidence, staff guides and explicit production approval. |

## Decisions carried forward

- Keep the existing Express entry point, bilingual customer flows, Resend for storefront mail, and Stripe and booking contracts.
- Move CRM data to PostgreSQL by domain with one authoritative writer per record. Phase 1 PostgreSQL tables hold rehearsal snapshots and projections. Phase 2 must define the ownership boundary around embedded event CRM data before enabling relational writes. Preserve IDs, payment references, upload URLs and legacy histories.
- Use server-side identity, action, team, object and field checks. A sales assignment can reveal the authorized lead context. Access to website purchases and account controls requires an explicit customer assignment plus the specific capability.
- Verify in isolation using synthetic fixtures and provider stubs. Keep production credentials, backups and customer data outside GitHub. Use dedicated test accounts and Stripe test mode for later provider checks.
- Production auto-deploys from `main`. Use the feature branch and stop at the end of each phase until the owner approves continuation.

## Phase 1 validation handoff

The Phase 0 primary suite had 136 passes and 16 failures, including nine test files that could not start. Phase 1 makes those files exercise the production entry point and isolates contact rate-limit state in tests. The regression, CRM/contact workspace, mobile and PostgreSQL rehearsal suites form the CI gate. Before Phase 2, review staff grants and decide which active staff belong to each CRM team and which customer histories should be explicitly shared.

Update this roadmap at each phase with test results, decisions, schema changes, review and release status. Keep sensitive operational and security evidence in the private review record.
