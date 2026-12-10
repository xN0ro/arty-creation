# Arty CRM V4.2 communications

## Review on protected staging

Open `/crm`, unlock staging, and sign in using the staging staff account. The CRM uses existing Arty staff permissions. Try the global **Create** menu, open a contact from **Contacts**, and use **Inbox** for conversation search and filters. The staging service uses synthetic business records and forces phone and SMS delivery off. The local review uses a synthetic phone provider, a local database, and a disconnected Google account. The PostgreSQL tests simulate Google OAuth, Gmail, and Calendar responses without sending messages or creating real events.

## Gmail and Calendar

- A staff member connects their own verified Google account under **Settings → Integrations**. Gmail sync, sending, and Calendar access depend on the Google scopes enabled for that connection. A staff member can compose or track email from a contact directly without creating an opportunity.
- Gmail drafts, signatures, and synced mail stay with the authenticated mailbox. The Inbox shows incoming attachment names and can attach outgoing files. Incoming files can be accessed from the original Gmail message. Assign the related CRM record to change its owner. The receiving employee uses their own authorized mailbox.
- **Calendar** distinguishes Google events, CRM tasks, and Arty business events. Supported appointments, meetings, and calendar-enabled follow-ups use the connected Google Calendar and its existing event mapping. The tests cover duplicate prevention, reconciliation, and the employee's access to the chosen calendar. Live sync requires an approved Google connection.

## Phone and SMS activation

**Settings → Integrations** shows phone availability. Configuration and secrets are set on the server. Use a dedicated Twilio project and start with an approved isolated pilot. Canadian local, mobile, and toll-free portability depends on the exact number, rate center, and losing carrier. A dedicated number is the simplest pilot when the existing number and routing need to stay in service. If keeping the number in the CRM is important, confirm eligibility with Twilio and the carrier before approving porting. Expect to need the most recent bill, matching service information, and a signed authorization. [Twilio Canada porting](https://www.twilio.com/en-us/guidelines/ca/porting)

| Environment variable | Purpose |
| --- | --- |
| `ARTY_COMMS_MODE` | `off` for staging. `mock` for isolated local development. `twilio` for an approved provider installation. |
| `ARTY_COMMS_NUMBERS` | Comma-separated provisioned `+1` numbers. The first is the default line for a new conversation. |
| `ARTY_COMMS_WEBHOOK_ORIGIN` | Exact public HTTPS origin Twilio uses for signed callbacks. |
| `ARTY_COMMS_ACCOUNT_SID`, `ARTY_COMMS_AUTH_TOKEN` | Account credentials for webhook verification, SMS requests, and authenticated voicemail access. |
| `ARTY_COMMS_API_KEY_SID`, `ARTY_COMMS_API_KEY_SECRET`, `ARTY_COMMS_VOICE_APPLICATION_SID` | Voice SDK token signing and the TwiML application for authorized browser calls. |
| `ARTY_COMMS_LIVE_APPROVED` | Set to `1` after the live provider, number, and operating process are approved. |
| `ARTY_COMMS_OUTBOUND_ENABLED` | Set to `1` after separately approving outbound use. The CRM checks channel consent and the record’s contact preference. |
| `ARTY_COMMS_IDENTITY_URL` | Public HTTPS page with Arty’s identity and contact information for the SMS footer. |
| `ARTY_COMMS_ROUTING_USER` | Optional active Arty staff ID for inbound calls without an assigned owner. Staff use **Receive calls** and allow microphone access. |
| `ARTY_COMMS_VOICEMAIL_ENABLED` | Optional `1` to turn on the voicemail prompt after a missed call. Live call recording is disabled. |

Set the provisioned numbers' incoming message callback to `POST /api/crm-provider/twilio/sms` and voice callback to `POST /api/crm-provider/twilio/voice/incoming`. Set the TwiML application voice URL to `POST /api/crm-provider/twilio/voice/outbound`. The CRM provides its own signed delivery, dial-result, and voicemail callback URLs to the provider. Keep callback URLs on the configured origin, retain the form body and query string used in signature validation, and configure authenticated recording access if using voicemail. Use a verified destination and a controlled pilot to confirm SMS delivery states, web calling, missed calls, and voicemail. [Twilio Canada messaging](https://www.twilio.com/en-us/guidelines/ca/sms), [Twilio Canada voice](https://www.twilio.com/en-us/guidelines/ca/voice), [Twilio Voice JavaScript SDK](https://www.twilio.com/docs/voice/sdks/javascript), [Twilio webhook security](https://www.twilio.com/docs/usage/security)

## Operational approval

Before sending commercial texts, document applicable consent, provide sender identification, and verify that the carrier and CRM process unsubscribe requests. A provider STOP event records an SMS withdrawal in the CRM. Before outbound calling, review applicable CRTC telemarketing and National Do Not Call List rules, exemptions, internal opt-outs, and calling practices. Call consent is tracked separately from SMS consent. Review the voicemail disclosure, access, and retention before enabling it. Assess Québec privacy requirements, including a privacy impact assessment and a written agreement before transferring personal information outside Québec when applicable. Confirm provider processing locations and retention before using real customer data. [CRTC CASL guidance](https://crtc.gc.ca/eng/com500/faq500.htm), [CRTC telemarketing rules](https://crtc.gc.ca/eng/phone/telemarketing/reg.htm), [Québec private-sector privacy law, section 17](https://www.legisquebec.gouv.qc.ca/en/pdf/cs/P-39.1.pdf#page=10)
