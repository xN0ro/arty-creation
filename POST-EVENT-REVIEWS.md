# Post-event follow-ups

Owners can open **Admin → Reviews** to see feedback, moderate reviews, inspect follow-up attempts, change automation settings, and preview the French and English templates. The default delay is 24 hours. Automatic sending stays disabled until an owner enables it. Completed events remain available for manual sending. The recipient list must be confirmed before the queue accepts a manual send.

The outbox groups check-ins for the same event and email address. An eligible address needs a currently checked-in ticket, a valid booking and recorded express consent or an eligible paid purchase within the previous two years. The feature uses any explicit opt-out in the account or CRM. Its unsubscribe link updates the feature suppression list and the CRM preference immediately. Learn more about [CRTC guidance on consent](https://crtc.gc.ca/eng/com500/guide.htm) and [sender identification and unsubscribe requirements](https://crtc.gc.ca/eng/com500/faq500.htm).

The review link is valid for 90 days from sending and accepts one review per invited recipient. Public reviews require customer permission and owner approval. The public display includes the rating, event and optional comment. It omits the stored customer identity. The unsubscribe link remains valid after the review expires.

## Configuration

- Keep the existing Resend configuration (`RESEND_API_KEY` and `EMAIL_FROM`). `EMAIL_EVENTS` supplies the contact address and reply-to for this feature.
- Set `ARTY_PUBLIC_URL` to the public HTTPS origin and `ARTY_POST_EVENT_SECRET` to a stable, high-entropy secret of at least 32 characters. Keep the secret across deployments so links continue to work.
- Set `ARTY_POST_EVENT_MAILING_ADDRESS` to the verified business mailing address and configure the official Instagram and Facebook URL values in `.env.example`.
- Use the existing persistent data disk and run one application instance, as required by the site's file-backed database. Include the file beside the main database named `<database filename>.post-event-reviews.json` in backups. Retain the current outbox when restoring booking data so prior sends remain recorded.
- After approval, set `ARTY_POST_EVENT_DELIVERY=live` and enable automatic sending in the Reviews dashboard. The worker runs in the existing server process and polls once per minute. Past events whose scheduled send time predates activation can still be queued manually.
- For administrator-only test delivery, set `ARTY_POST_EVENT_TEST_DELIVERY=enabled` and `ARTY_POST_EVENT_TEST_RECIPIENTS` to a comma-separated list of approved test inboxes. Test invitations open the same form in preview mode.
- For local simulation, use an isolated database, `ARTY_EMAIL_MODE=log`, and `ARTY_POST_EVENT_DELIVERY=simulate`. Keep development and production data separate.

In delivery history, **Sent** means Resend accepted the message. The outbox keeps its current state and all attempt outcomes across restarts. A known rejection can be retried. When acceptance is uncertain, retries reuse the same key and stop before Resend’s 24-hour idempotency window expires. A locked row requires checking the provider logs before any further action. [Resend idempotency documentation](https://resend.com/docs/dashboard/emails/idempotency-keys)

Run the feature tests with `node --test test/post-event-reviews.test.js test/post-event-routes.test.js`. The route test intercepts Resend traffic in-process.
