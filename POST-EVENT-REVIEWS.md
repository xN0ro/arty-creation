# Post-event follow-ups and email campaigns

Owners can open **Admin → Reviews** to manage reviews and email. The default follow-up delay is 24 hours. Automatic sending stays disabled until an owner enables it. Completed events remain available for manual sending after an owner reviews the recipient list.

In **Automation**, edit and save the French and English thank-you copy separately. The subject, greeting, headline, message, review invitation and sign-off accept `{{firstName}}` and `{{eventName}}`. An unsaved preview uses the current form. Test and customer emails use saved copy. Keep this copy focused on thanking attendees and asking for feedback. The editor accepts plain text. The template adds the review links automatically. Each delivery keeps the copy from its first attempt so a retry after an uncertain provider response uses the same message.

In **Email campaigns**, save a draft, choose all subscribers or subscribers who checked in to a past event, and filter by language if needed. Campaigns require recorded express marketing consent. Campaigns support a separate message and optional HTTPS button for each selected language. Review the saved message and recipient list before confirming the send. Updating the draft or audience invalidates a previous recipient confirmation. The queue rechecks consent, language eligibility and event attendance before sending each message. Each campaign queues at most one email per address.

Follow-ups group check-ins for the same event and email address. An eligible review invitation goes to a person with a valid checked-in ticket, including free-ticket attendees. The review invitation contains no promotion for upcoming events. Its opt-out stops future review invitations. Campaign unsubscribe updates the marketing suppression list and CRM preference. [CRTC guidance on surveys and commercial messages](https://crtc.gc.ca/eng/com500/faq500.htm)

The review link accepts one review per invited recipient for 90 days. Publication requires customer permission and owner approval. The public display includes the rating, event and optional comment and omits the stored customer identity. The unsubscribe link stays valid after the review expires.

## Marketing signup

Checkout and account creation show a separate, unchecked opt-in with Arty’s mailing address and contact email. An unchecked box leaves existing preferences alone. A checked box is recorded immediately on successful registration, including Google registration from the Create Account tab. At checkout it is recorded after successful payment. Abandoned and test orders do not subscribe recipients. Each new signup saves its source, timestamp and disclosure version. The welcome or payment confirmation acknowledges a newly recorded subscription. [CRTC guidance on obtaining express consent](https://crtc.gc.ca/eng/com500/faq500.htm)

## Engagement signals

Delivery history distinguishes an email image load from a review visit or submission using a valid invitation link. Each signal keeps its first detected timestamp. Tracking is optional in the customer's communication preferences and works only for messages sent with that permission. A customer can withdraw permission to stop further measurement. Test emails carry no engagement tracking. Image blocking, caching, scanners and preloading can affect the results. **No open detected** means no signal was recorded. [Office of the Privacy Commissioner of Canada guidance on meaningful consent](https://www.priv.gc.ca/en/privacy-topics/privacy-laws-in-canada/the-personal-information-protection-and-electronic-documents-act-pipeda/p_principles/p_consent/)

The open pixel is served by the Arty site. This implementation does not need Resend open or click tracking. Keep the provider's own tracking off for the sender domain so it does not independently track recipients who did not opt in.

## Configuration

- Keep the existing Resend configuration (`RESEND_API_KEY` and `EMAIL_FROM`). `EMAIL_EVENTS` supplies the contact address and reply-to for this feature.
- Set `ARTY_PUBLIC_URL` to the public HTTPS origin and `ARTY_POST_EVENT_SECRET` to a stable, high-entropy secret of at least 32 characters. Keep the secret across deployments so links continue to work.
- Set `ARTY_POST_EVENT_MAILING_ADDRESS` to the verified business mailing address. The signup checkboxes appear once this address is configured. The official Instagram and Facebook URLs in `.env.example` are optional links for marketing campaigns.
- Use the existing persistent data disk and run one application instance, as required by the site's file-backed database. Back up `<database filename>.post-event-reviews.json` beside the main database. Retain the current outbox when restoring booking data so prior sends remain recorded.
- After approval, set `ARTY_POST_EVENT_DELIVERY=live` to permit customer sends. Enable automation separately in the Reviews dashboard. The worker runs in the existing server process and polls once per minute. Past events with an automatic send time before activation can still be queued manually.
- For administrator-only test delivery, set `ARTY_POST_EVENT_TEST_DELIVERY=enabled` and add approved test inboxes to `ARTY_POST_EVENT_TEST_RECIPIENTS` as a comma-separated list. Test review invitations open the form in preview mode.
- For local simulation, use an isolated database, `ARTY_EMAIL_MODE=log`, and `ARTY_POST_EVENT_DELIVERY=simulate`. Keep development and production data separate.

In delivery history, **Sent** means Resend accepted the message. Known rejections can be retried. If acceptance is uncertain, retries use the same request key and stop before Resend’s 24-hour idempotency window expires. Review provider logs before further action on a locked row. [Resend idempotency documentation](https://resend.com/docs/dashboard/emails/idempotency-keys)

Run the feature tests with `node --test test/post-event-reviews.test.js test/post-event-routes.test.js test/marketing-opt-in.test.js`. The route tests intercept Resend and Stripe traffic in-process.
