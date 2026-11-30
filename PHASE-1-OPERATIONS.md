# Phase 1 operations

## Runtime and storage

Use Node.js 24.22.3 with the committed root lockfile. Install with npm ci and start one process with npm start (node server.js). The GitHub Actions workflow reads .node-version. If a Render NODE_VERSION variable overrides that file, pin it to the same release.

Keep the existing ARTY_DB_PATH or ARTY_DATA_DIR on the service’s persistent disk. The JSON schema remains compatible and gains optional fields as records are updated. There is no storage migration. On Render, the disk is exclusive to one service instance and Render stops that instance before starting its replacement. Use one Node process, without a cluster, shared-volume sidecar, or another program that writes the same file. Use transactional storage before introducing concurrent writer processes.

All application writers use database-write.js through core-server.js. A synchronous read, validation, and write is one operation in the supported writer process. New reconciliation code uses mutateDB for that sequence. Providers are called after the intent is saved, and their results are applied to the latest state. The legacy writer rejects stale snapshots. The primary file is replaced atomically and the previous valid file is retained as db.json.bak when a backup write succeeds. Startup fails if an existing primary and its backup are unreadable.

## Deployment after review

1. Verify the live service points to the existing data directory and uses one Node writer. Take an application-consistent off-service copy of db.json, db.json.bak, uploads, and any companion data under the mount. Validate the JSON and record the account, order, event, product, and inventory counts. Keep the backup with the previous deploy’s commit reference.
2. With copies and sandbox credentials, run npm ci, npm test, and npm audit. Start npm start and verify /api/config, storefront requests, and the configured database location in the startup log. Exercise guest claims, a paid mixed cart, abandoned checkout, and partial/full refund against the sandbox. The test suite uses synthetic accounts and provider mocks.
3. Use the existing Render service, build command npm ci, and start command npm start. Preserve the configured database and credentials. ARTY_INVENTORY_HOLD_MINUTES defaults to 30 and accepts a positive value through 1440. Event capacity retains its shorter hold and event end time. A mixed cart reconciles both reservations at the earlier deadline.
4. Review Stripe’s signed webhook destination at /api/stripe/webhook. In addition to the PaymentIntent events already configured, subscribe to refund.created, refund.updated, and refund.failed for prompt provider refund synchronization. Keep the live and test keys, webhook secret, and event modes consistent. Verify Resend and ARTY_PUBLIC_URL so customers and staff can receive recovery links.
5. After the planned deployment, check the reported path, account and order counts, catalog stock and prices, webhook outcomes, and pending operations. Verify with copies that legacy orders with open holds are handled at the chosen expiry before the live worker starts using the same policy.

## Operator decisions

- If an order displays **Paid — resolution required**, review the existing Stripe charge and reservation. A recovered reservation still requires an administrator to select Paid to resume fulfillment. If stock or seats could not be recovered, confirm an alternative with the customer or use the authorized refund action. No automatic refund is triggered.
- Legacy physical holds require a matching stock debit in the inventory ledger. Older orders can carry a reservation flag even when checkout deducted no inventory. An order without a recorded debit does not qualify for physical hold expiry. Review any manually recorded holds whose inventory history is incomplete.
- A provider timeout does not release stock. The worker rechecks the same PaymentIntent. Processing and capture-required attempts keep their reservations until the provider reports a terminal state.
- Refund retries reuse the stored operation. Retrying identical inputs without an Idempotency-Key returns the original operation. Send a new explicit Idempotency-Key to request a deliberately separate refund with identical inputs. After 23 hours an unconfirmed create will no longer be replayed blindly. Search Stripe for the stored operation or PaymentIntent and reconcile it before releasing stock or retrying the charge or refund.
- Google proves ownership for Gmail and hosted Workspace identities. A third-party Google address can sign in by its stored Google subject and needs mailbox recovery to claim guest records, link to an existing account, or activate an invitation. Use Forgot password to set a trusted password after a mailbox claim. Historical records that already marked an email verified lack enough evidence to reconstruct earlier ownership; investigate any account known to have been affected before this release.
- If a configured email request loses its acknowledgement, retries reuse the same provider key. An uncertain attempt older than the provider retry window is marked requires_review. Check the provider’s delivery records before resending.

## Rollback

1. Pause checkout and refund actions, keep Stripe webhook delivery active where it can be processed safely, and capture a fresh copy of the current data. Check open PaymentIntents, refunds, and webhook follow-ups against Stripe.
2. Redeploy the previous reviewed commit on the same single-writer service and retain the live JSON database. Optional fields are backward-compatible. The older code lacks these payment and concurrency safeguards, so keep checkout and refunds paused until you have reconciled any in-flight operations.
3. Restore the pre-deploy copy only for verified data corruption, with the writer stopped. Reconcile transactions, accounts, and stock changes since the backup before resuming traffic. A file restore does not reverse charges or refunds already accepted by Stripe.
