# Phase 05 – Subscription Management: Review Report

Date: 2026-12-11 · Reviewer: Claude · Scope: [PHASE_05_SUBSCRIPTIONS.md](PHASE_05_SUBSCRIPTIONS.md)

## 1. Result

**Ready for product-owner approval.** All acceptance criteria pass. Plan prices (D-11) are still open: the engine
ships with **no prices**, and Super Admin enters them in the admin console. The limits seeded on the four plans are the
placeholders from [SUBSCRIPTION_MATRIX.md](../SUBSCRIPTION_MATRIX.md) §3.2 and can be changed in a new plan version.

| Check | Result |
|---|---|
| Build, type-check, lint, formatting (5 packages, 2 web apps) | Pass |
| Module boundaries (185 modules) | Pass, 0 violations |
| Unit and integration tests | **178 passed** (API 153, contracts 16, permissions 6, UI 3) |
| New Phase 05 tests | 7 billing/lifecycle unit tests, 16 subscription integration tests, 1 frontend access test |
| Browser end-to-end tests (Playwright, real emails via Mailpit) | **8 passed** (4 from Phase 04, 4 new) |
| OpenAPI | Regenerated: 96 paths (33 new) |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-01 | Plans, versions, entitlements and prices managed; published versions immutable | `subscriptions.e2e.test.ts` (catalogue), `phase05.spec.ts` (admin prices a plan) | Pass |
| AC-02 | Registration and self-service sign-up start the configured 30-day Professional trial | `subscriptions.e2e.test.ts` (trial, sign-up), `phase05.spec.ts` | Pass |
| AC-03 | Conversion, prorated upgrade, downgrade pre-check and scheduling, add-ons, cancel/undo | `subscriptions.e2e.test.ts` (plan changes, add-ons) | Pass |
| AC-04 | Lifecycle moves through every state on the right dates (controlled clock) | `subscriptions.e2e.test.ts` (trial → expired → suspended; past due → restricted → suspended; renewals incl. catch-up; cancelled → archived after 90 days), `domain.test.ts` | Pass |
| AC-05 | Read-only states refuse writes, allow reads and subscription actions; payment restores access | `subscriptions.e2e.test.ts`, `phase05.spec.ts` (banner, hidden actions) | Pass |
| AC-06 | Plan + add-ons + overrides enforced; usage reported | `subscriptions.e2e.test.ts` (add-ons, overrides), `rbac.e2e.test.ts`, `tenants.e2e.test.ts` | Pass |
| AC-07 | Invoices: gap-free numbers, GST, part payments, over-payment refused, void, tenant isolation | `subscriptions.e2e.test.ts` (platform billing, payments) | Pass |
| AC-08 | Web screens end to end | `e2e/tests/phase05.spec.ts`: Super Admin prices Starter → clinic signs up → buys Starter → invoice → payment recorded → cancellation → read-only | Pass |

Screens captured during the browser run: [`phase05-screens/`](phase05-screens/).

## 3. What was built

| Area | Delivered |
|---|---|
| Database (`0003_subscriptions.sql`) | Plans, versions, entitlements, add-ons, append-only prices, subscriptions with agreed-price snapshot, add-on items, overrides, usage counters, gap-free SaaS invoice sequence, invoices, payments, platform settings; two security-definer lookups that answer only for the current tenant |
| Entitlement engine | `SubscriptionEntitlementProvider` behind the Phase 03 interface: override → plan version + add-ons → platform default (SR-02). No plan names in code. |
| Usage | `UsageRegistry`: the owning modules report live counts (hospitals, branches, doctors, staff users); metered counters for monthly items |
| Lifecycle | Hourly worker job (and a platform "run now" endpoint): trial expiry, renewals with catch-up, scheduled downgrades with re-check, overdue grace → restricted → suspended, cancellation → archived |
| Read-only enforcement | `RealmGuard` refuses tenant writes in read-only states (`/problems/subscription-restricted`); subscription endpoints stay open; status cached 15 s and invalidated on change |
| Billing | Invoices with GST (basis points), proration by days, payment instructions, manual payments, void; `PaymentGateway` interface with a manual implementation, ready for an online gateway |
| Tenant screens | Subscription page (plan, usage meters, modules, invoices, printable invoice, payment instructions, choose/change plan, add-ons, cancel/undo); read-only banner on every page; write actions hidden in read-only states; self-service sign-up page |
| Admin screens | Plans (versions, limits/features editor, prices, publish, retire), Add-ons, Invoices (record payment, void), Billing settings (trial, issuer, payment instructions, due days, exit period), tenant subscription panel (change plan with/without invoice, extend trial, cancel, overrides) |
| Permissions | `subscription:view`, `subscription:manage` (owners only by default); platform `plan:view/edit`, `subscription:view/edit`, `payment:record`, `settings:edit` |

## 4. Issues found during implementation and review

| # | Severity | Issue | Fix |
|---|---|---|---|
| F-01 | High | Users without `subscription:view` (for example receptionists) had no way to learn why every save failed once the subscription became read-only. | `/auth/me` returns the subscription status; every user sees a plain-language banner, and the web app hides write actions in read-only states (the API still refuses them). |
| F-02 | Medium | Starting a trial on registration broke three Phase 04 tests that relied on platform-default limits (audit order, owner-only check, rollback). | Tests now set limits explicitly (per-organization overrides or defaults) and expect the `subscription.trial_started` event. |
| F-03 | Medium | The Phase 04 browser test adds a second hospital, which the Professional trial (1 hospital) refuses. | The test now gives that organization a hospitals override through the new admin panel — the intended way to grant negotiated limits. |
| F-04 | Low | The admin tenant page had two fields labelled "Reason (required)" once the subscription panel was added. | Panel field renamed "Reason for the trial or cancellation change". |
| F-05 | Low | Platform-settings keys in camel case failed the migration's key check. | Check widened before the migration was applied outside local. |
| F-06 | Low | A usage meter at exactly its limit showed red (looked like an error). | Red only above the limit; amber from 80 %. |

## 5. Known limitations (accepted for this phase)

| Item | Plan |
|---|---|
| Online payment gateway | Interface only (manual payments). Add Razorpay or similar when the product owner chooses one. |
| Invoice PDF and email | Invoices are printable from the browser; PDF generation and emailing invoices arrive with the document service (Phase 13 billing). |
| Data export during the read-only period | Reads stay available; a bulk export tool arrives with patient data (Phase 07) and is required before the first cancellation of a real customer. |
| Message, API and storage counters | Metered keys exist; they are counted once those features exist (Phases 08, 16). |
| Limit pre-checks | Run in a second transaction alongside the write; acceptable at current volume, revisit under load testing (Phase 16). |

## 6. Decisions needed

| # | Decision | Recommendation |
|---|---|---|
| D-11 | Plan prices and final limits | Enter prices in the admin console; no code change needed. |
| ADR-0017 | Free-tier hosting plan (from Phase 04) | Still awaiting confirmation. |
| D-18 | No real patient data on free tiers until a paid production plan exists | Still awaiting confirmation. |
| Branch type | Can a branch's type change after patient visits exist? | Needed before Phase 09. |

## 7. Next phase

Phase 06 – Master data management, after approval.
