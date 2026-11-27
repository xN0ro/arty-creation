# Arty CRM Phase 3 Pipelines, Quotes and Agreements

## Work in a pipeline

Open an opportunity under **CRM → Sales records** and choose **Add to a pipeline**. The three pipelines cover partnerships, products and wholesale, and private or corporate events. Use **CRM → Pipelines & quotes** to switch between the Kanban board and table. Select a card or table row to move an opportunity, review quotes or update an agreement. Set an outcome reason for a won or lost stage.

Administrators can rename pipelines in English and French, add stages, change their order and set open, won or lost outcomes. Move records out of a stage before removing it or changing its outcome. An opportunity with quotes or agreements keeps its pipeline. These rules preserve interpretation of historical records.

## Prepare and share a quote

1. Open an assigned opportunity in its pipeline and choose **New quote**. Select the customer’s language and enter the recipient, validity date and customer-facing description. Keep internal notes in their own field.
2. Add services or products and set quantities, custom prices, discounts and shipping. Link painting-kit lines using **Find kits** to reuse the catalog and check inventory at checkout. For custom physical items, select **Ship custom products**. Quote values are in CAD. Calculate taxes using the configured commerce rules and destination province. The saved revision fixes the amounts in cents.
3. Download the branded PDF or generate a customer share link. Share the link through a channel you control. Quote creation and sharing do not send email. The customer page lets the recipient accept or decline until the stated validity date. Replacing a share link invalidates the preceding link.
4. Create a revision to change terms before acceptance. Prior PDFs, issue dates and decisions are available in revision history. An accepted quote is locked. New commercial terms use a separate quote after reviewing any outstanding checkout. Archived opportunities keep their staff history and withdraw customer access.

The quote link is a bearer credential. Store or forward it only as you would the quote itself. The public page uses the selected language and includes the customer description, items, validity and totals. It excludes internal notes, customer email, address and account history. The acceptance record captures the name provided, decision and time. It does not provide identity verification or an electronic signature.

## Payment and revenue

- **Products and wholesale.** Accepted payable quotes open Stripe Checkout. A stable order ID anchors an order in the existing storefront and inventory store. That order keeps the accepted quote prices and tax lines. Stripe Checkout receives the fixed total. A signed matching PaymentIntent updates the actual capture. An expired unpaid Checkout session releases its inventory reservation. Existing order handling and refund tools apply. Test-mode orders remain distinct.
- **Events.** Start from the existing inquiry’s **Linked opportunity** action, then assign the event pipeline. The accepted quote hands off to the established event payment page using the real inquiry and its current operational workflow. An inquiry with an existing payment or link needs review before another checkout can be attached.
- **Partnerships.** Upload the agreement to the opportunity’s private **Attachments** and select it from the agreement form. Record effective, signed, end and renewal review dates. Signed status requires a date and an attached document. Use the renewal review filter for signed agreements due within 30 days. This history is independent of captured revenue.

Board stages, quote acceptance, and signed agreements are commercial outcomes. The order or event payment record determines captured and refunded amounts. A payment redirect is never capture evidence.

## Final staging setup

Continue using local PostgreSQL and synthetic fixtures during the development phases. For the final Render staging review, first follow [Phase 2 setup](crm-phase-2.md), then run `npm run crm:db -- migrate` to apply `003_sales_pipelines_and_quotes.sql` to the isolated sales database. Grant the application role access to the new sales tables through the existing `arty_crm` schema. The migration seeds all three bilingual pipelines.

Quote sharing, revisions and customer decisions work without a payment provider. For approved staging payment tests, use an isolated Stripe test account and webhook signing secret, set `ARTY_PUBLIC_URL` to staging, and enable `ARTY_CRM_QUOTE_PAYMENTS=1`. Configure Stripe to deliver the existing PaymentIntent events and `checkout.session.expired` to the existing `/api/stripe/webhook` path. Keep live payment credentials out of staging. [Stripe Checkout sessions](https://docs.stripe.com/api/checkout/sessions/create) · [Stripe fulfillment](https://docs.stripe.com/checkout/fulfillment)

An interrupted checkout can leave a pending reservation while Stripe’s outcome is uncertain. Retry using the same quote and order while the checkout window is open. If the order has no session reference after the retry window, reconcile the order and original request in Stripe before releasing stock. A fresh quote must not be used to collect a payment while the previous attempt remains unresolved.

## Backup, verification and rollback

Back up the PostgreSQL sales records and the JSON orders, event inquiries, and uploads at a coordinated recovery point. Verify quote versions, agreement files, order or inquiry references, capture and refund totals, and accepted quotes awaiting payment. Disable new quote checkout before an app rollback and continue honoring signed events for reservations already opened. Preserve the new quote and agreement rows through rollback.

Run `npm test`, `npm run test:workspaces`, and `npm run test:mobile`. Run `npm run test:postgres` using a disposable loopback database whose name ends in `_rehearsal`. The Phase 3 suite uses a mock Stripe transport and synthetic webhook signatures. Final hosted provider delivery and device testing remain part of release staging.
