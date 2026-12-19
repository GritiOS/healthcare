# Phase 16C – Integration Platform: Review Report

Date: 2026-12-19 · Design: [PHASE_16_ENTERPRISE_INTEGRATIONS.md](PHASE_16_ENTERPRISE_INTEGRATIONS.md) §7 · Previous
part: [PHASE_16B_REVIEW.md](PHASE_16B_REVIEW.md) (approved)

## 1. Result

**Complete; approved under the product owner's standing approval of 2026-12-18** to complete the roadmap through
Phase 16. Every acceptance criterion passes (§2) against local stand-ins of each provider's published interface; each
provider still needs a sandbox check with real keys before use (§4.3). No bug in earlier work was found
([bug register](../BUG_REGISTER.md)).

Checks run on 2026-12-19:

| Check | Result |
|---|---|
| Formatting (`prettier --check .`) | Pass |
| Build (6 packages) | Pass |
| Type-check (9 tasks) | Pass |
| Lint (9 tasks; module boundaries: 427 modules, no violations) | Pass |
| Unit and integration tests | **618 passed**, 1 skipped (API 518 in 56 files, contracts 91, permissions 6, UI 3). The skipped test needs a local S3 storage server and is not related to this part. |
| OpenAPI | Regenerated: 574 paths, 17 new |
| Browser tests | **All 30 passed**, `phase16c.spec.ts` included |

Tests ran against PostgreSQL 16 (CI uses 17).

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-C1 | Credentials vault | Razorpay, MSG91 and WhatsApp credentials per organization: secrets encrypted with the data key, never returned, never in the audit log (only the names of changed secrets), kept when left out on a later save; a connection test whose outcome is kept. Platform-owned sender credentials have their table (D-15). Tests: `integrations.e2e.test.ts` AC-C1 (1): a wrong key fails the test, the right one passes. Browser: keys saved and tested on screen. | **Pass** |
| AC-C2 | API clients and the external API | Scoped keys `hms_<prefix>_<secret>` shown once and kept as SHA-256 hashes; expiry, revocation, last use; 120 requests a minute per client and the plan's `limit.api_calls_monthly`. `/api/ext/v1` lists patients, appointments, visits and bills by last change with a cursor, and books appointments under the desk's rules with the client as the audit actor. Tests: AC-C2 (1): no key, wrong key, missing scope, bad cursor, two pages, a booking, the quota (`429`) and revocation (`401`). Browser: a key made on screen reads patients. | **Pass** |
| AC-C3 | Webhooks and deliveries | Eight domain events published from the audit of their actions through the outbox; one delivery per subscription and event even when the relay repeats; `X-HMS-Signature` HMAC-SHA256 of the timestamp and body; identifiers only (IN-11); retries after 1, 2, 4 … minutes up to an hour, failed 24 hours after the event; log, test event and redelivery; paused subscriptions get nothing; https to public addresses only (SSRF guard). Tests: AC-C3 (1) and security unit tests (3). Browser: a signed test event received and checked. | **Pass** |
| AC-C4 | Online payments | A Razorpay payment link for a bill's patient balance; the callback is accepted only with a valid signature and the organization's token, and records the payment once with mode `online` (IN-12); the bill becomes paid; a paid bill gets no new link. Tests: AC-C4 (1): bad signature `401`, wrong token `404`, a replay records nothing. Browser: link made on screen, the signed callback marks the bill paid online. | **Pass** |
| AC-C5 | SMS and WhatsApp | Without credentials messages stay skipped as before. With MSG91 or WhatsApp credentials and a template map, messages go out through the provider with the rendered text, the provider's message id is kept, and delivery receipts (MSG91 reports; WhatsApp statuses signed with the app secret) move the status forward to delivered or read. Tests: AC-C5 (1). | **Pass** |
| AC-C6 | Permissions, isolation, entitlement | `integration:manage` (Owner, Admin) on every management endpoint; payment links on the billing permissions; another organization sees none of the credentials, clients or webhooks; API clients and webhooks need `feature.module.api` (Enterprise plan) while the vault stays available. Tests: AC-C6 (1). | **Pass** |
| AC-C7 | Browser test | `e2e/tests/phase16c.spec.ts`: Razorpay keys saved and tested → an API client's key reads patients through `/api/ext/v1` → a webhook receives a signed test event → a payment link for a bill → the gateway's signed callback marks it paid online. Screens in [phase16c-screens](phase16c-screens/). | **Pass** |

## 3. What was built

- **Module** `modules/integrations`: `CredentialsVault`, `ApiClientsService` with `ApiKeyGuard`, `ExternalApiController`,
  `WebhooksService` (outbox handler and delivery job), `PaymentLinksService`, `MessagingAdapters`; provider calls in
  `domain/providers.ts` on Node's own `fetch` and crypto.
- **Platform**: the audit service publishes the eight webhook events to the outbox; the notification service takes
  channel senders (`NotificationChannels`) and records delivery receipts; actor type `api_client`; raw request bodies
  for signed callbacks; provider addresses and the webhook address rule are configuration.
- **Billing**: `BillsService.collectOnline` records gateway payments (mode `online`, no cashier, no cash desk).
- **Database**: migration `0023_integrations`; entitlement `feature.module.api`; permission `integration:manage`.
- **Screens**: Integrations (providers with connection test and callback address, API clients with the key shown
  once, webhooks with test, pause and deliveries) and "Payment link" on bills.

## 4. Findings

### 4.1 Bugs in earlier work

None found.

### 4.2 Decided while building

- The catalog's single feature `feature.module.api` stands for the design's `feature.api` and `feature.webhooks`.
- Webhook events come from audited actions so no module needed changing; the audit and outbox rows share the
  transaction.
- Bookings through the API are recorded with source `phone` (the contract's closest value) and the API client as the
  audit actor.

### 4.3 Limits and residual risks

- **Providers are not yet tried for real**: Razorpay, MSG91 and WhatsApp are built against their published interfaces
  and tested with local stand-ins; each needs a sandbox check with the organization's keys (P16-1, P16-2). MSG91's
  connection test uses its balance endpoint.
- **Not built**: payment links for SaaS invoices (the platform's own gateway account, R16-33 second half), the
  platform-sender screen and delivery receipts for messages sent through the platform sender.
- **Template content**: SMS and WhatsApp send the rendered notification text as one template variable; DLT and
  WhatsApp approval of matching templates is the organization's task.
- **Rate limit** is fixed at 120 requests a minute per client; the monthly quota follows the plan.

## 5. Choices taken while building

Recorded in the design's *Part C – implementation notes*.

## 6. Open decisions

P16-1 (payment gateway) and P16-2 (SMS and WhatsApp providers) stay open: the adapters built are the recommended
options and stay switched off until an organization saves its credentials.

## 7. Next

Part 16D: interoperability (FHIR R4 mapping and read API, ABDM against the sandbox, HL7 v2 laboratory interface,
DICOMweb image links, NHCX claim bundles).
