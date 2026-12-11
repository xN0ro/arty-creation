# Website Admin / CRM separation

Status: Phase 4 public-event workspace implementation in progress; full browser review and regression verification pending. All subsequent implementation belongs to feature/admin-website-redesign until explicit production approval.

## Ownership

| Workspace | Canonical functions |
| --- | --- |
| Admin / Overview | Website traffic and conversion indicators, catalog health, stock alerts, upcoming public events |
| Admin / Catalog | Products, categories, templates, variants, customization options, Studio configuration |
| Admin / Inventory | Stock levels, adjustments, low/out-of-stock filters, stock history if supported |
| Admin / Public events | Arty-created public events, pricing, ticket types, capacity, guest list, manual registrations, QR check-in |
| Admin / Marketing | Discounts, bundle deals, campaign attribution, analytics, customer reviews |
| Admin / Website | Announcements, featured products, tutorial content, legal documents |
| Admin / Settings | Shipping, tax and checkout configuration, website integrations |
| CRM / Sales | Leads, assigned contacts and companies, opportunities, follow-ups, corporate/private events |
| CRM / Quotes | Quotes, agreements, payment links, accepted/paid quotes |
| CRM / Operations | Orders, shipping, order communications, public-event purchase/booking financial records, refunds |
| CRM / Customer service | General, technical, billing, orders and events cases, departmental email and routing |
| CRM / Reports & Settings | Financial and sales reports, employee grants, Google Workspace, permissions, communications settings |

A public event is an Arty-published event record (db.events); a private/corporate inquiry is an event request (db.eventRequests). Do not duplicate, delete or convert either dataset. Public ticket refunds are financial operations in CRM, with a contextual link from the public event's ticket/booking record. Keep non-financial ticket management and manual registrations in Admin. Any paid manual registration must use the established payment/accounting safeguards. Shared product, event, customer, payment, booking and inventory data remain canonical.

## Baseline audit
- public/index.html: legacy horizontal Admin tabs include orders, support and event options alongside products, inventory, events and content.
- public/app.js: multiple definitions of loadAdminData, switchAdminTab, renderAdminOrders, renderAdminEvents; the last active implementations and script wrappers must be identified before removing old code. Current loadAdminData requests orders, private event requests and refunds even when displaying website management. Legacy event UI combines public events, participants and private quote requests.
- public/admin-access-control.js: existing staff grants and tab permissions; events permission currently combines public event access and private event requests. Orders permission currently permits legacy Admin refund operations.
- public/admin-notifications.js, crm-admin.js, marketing-admin-fix.js, admin-management-enhancements.js, product-admin-enhancements.js, studio-admin.js, post-event-admin.js: inspect dynamic menu/panel injection, wrapper order, alerts and lifecycle hooks.
- crm-ui/routes.js and crm-standalone.js: existing CRM order, service, sales and private event workspaces. Verify CRM feature parity for public-event booking finance, refunds, customer history, access grants and manual payments before retiring legacy controls.
- core-server.js: shared API access and existing Stripe, ticket, inventory and email handlers. Preserve the business rules and use server-side authorization rather than merely hiding links.

## Target permissions
Main administrator: all access. Sales: assigned CRM sales data (manager team scope only when granted); no Admin by default. Support/IT/billing: only their CRM case queues. Order staff: CRM order management, no refunds. Marketing: Admin marketing and optional promotions, no CRM/customer directory. Inventory: Admin inventory only. Public event staff: authorized Admin public event/ticket functions, not private event requests. Website/content staff: only explicitly granted catalog/content/settings tools. Proposed dedicated public-event permissions must be enforced by backend routes and response projections; review existing grants before migration, do not silently elevate or remove access. Refunds owner-only across both surfaces; payment/Stripe safeguards remain in effect. Staff identity and grant management has one canonical CRM interface.

## Implementation phases and acceptance gates
1. Foundation: branch from current main; feature ownership inventory; permissions and route audit. Record legacy capabilities and tests, identify gaps. No production changes.
2. Admin shell: one bilingual navigation registry, responsive sidebar/header, page state/deep links, scoped data loading and overview. Keep old behavior reachable on the test branch until parity is confirmed. No full rewrite of business logic.
3. Catalog/inventory: clean list/detail editor, search/filter/bulk options, existing images, variants, templates, Studio and stock operations; verify stock reservations and refund/restock interactions. Avoid unsupported new stock-history promises.
4. Public events: separate public event listing/editor and guest/ticket/check-in pages. Remove private quote UI only after parity and permissions review. Retain event availability rules, ticket types, manual registrations and existing check-in links/PWA.
5. Marketing/website: group existing promotions, bundles, campaigns, analytics, reviews, tutorials, announcements, featured products and legal settings. Preserve bilingual content and consent-aware tracking; do not restore About editor. Move customer-level email handling to CRM; review post-event automation ownership before migration.
6. CRM parity and cleanup: verify order and paid quote management; expose public booking financial actions and refunds through existing verified payment flow; direct links between public event bookings and CRM financial records. Make account and employee management canonical in CRM. Update permissions, notifications, legacy route redirects and remove duplicate UI/handlers only after coverage. Confirm no unauthorized backend access from legacy routes.
7. Final verification: run regression suite and targeted permission, payment/refund, inventory, check-in, quote, mail and data isolation tests; review both languages and mobile/desktop. Deploy only to isolated staging with synthetic data and disabled live payment/email integrations; never use production credentials or DB for staging. Review user acceptance, back up production, and merge to main only on explicit approval.

## Staging / rollout
Existing Render service arty-crm-staging-y704 is suspended and tracks feature/arty-crm-standalone, not this branch. Reconfigure and resume an isolated staging service only for review, after verifying separate data, no live payment/email credentials, and access controls. No production Render settings, migrations, customers, transactions or emails changed during this phase. Avoid a blanket deletion of legacy code or a bulk data migration. Final merge requires user approval, a fresh main comparison and a rollback plan.

## Phase 2 implementation notes
The responsive Admin shell and bilingual navigation registry are in public/admin-shell.js and public/admin-shell.css. Existing panel IDs and specialized editors are retained as compatibility adapters; legacy Orders, Support and Team access are grouped under Transition tools. Public event requests are still retained within the existing events panel until phase 4. The shipping/tax screen is a read-only preview until phase 5; Studio is listed only when its existing adapter is available. The new website-overview endpoint returns counts and bounded public event/stock-alert projections, not orders or customer data. Main and Render production are not changed. Complete authorization migration, live visual testing, analytics overview refinement and removal of obsolete adapters remain for later phases.

## Phase 3 implementation notes
Dedicated product editing mode preserves all existing product field IDs, options, translations, bulk previews and shared templates. Categories use searchable cards and the existing bilingual editor. Stock workspace reads a bounded projection and existing movement history; adjustments use the original stock write endpoint with explicit expected-state checks, integer quantities and reasons. No stock migration or changes to checkout/restock behavior. Studio retains stable option IDs and inactive options, saves a draft only on explicit confirmation, and checks the revision from its existing config endpoint. Deterministic loading fixes the previous asynchronous adapter order and restores the existing shipping/tax editor. Remaining: run full regression and browser/role tests; move featured-products ownership to Website in phase 5; complete public-event and CRM separation in later phases.

## Phase 4 implementation notes
The Website Admin public-event workspace reads only events and public ticket bookings; the CRM private/corporate event workspace remains canonical. Existing quote functions remain in the code for compatibility but are no longer mounted in the public-event screen. New public_events grants permit public event and attendance endpoints only; existing events grants are grandfathered for both public and CRM workflows pending an explicit review of existing assignments. Marketing and event coordinator presets no longer grant legacy combined access. Staff booking responses omit payment metadata and customer history. Private-event refunds are owner-only, while the remaining legacy order refund migration belongs to Phase 6. The event editor and guest management reuse the original ticket type, email and check-in handlers. Public events with booking history cannot be deleted; cancel or unpublish instead. No event/request data migration, main merge or production deployment. Manual registrations retain the existing e-transfer endpoint. Confirm staff grants, paid registration/capacity, PWA, browser and full regression behavior in staging before production.
