# Phase 05 – Subscription Management: Implementation Instructions

Status: **Approved for implementation 2026-12-11** · Implementer: Claude Code · Review: `PHASE_05_REVIEW.md`

## 1. Objective

Build the configurable SaaS revenue engine described in [SUBSCRIPTION_MATRIX.md](../SUBSCRIPTION_MATRIX.md): plans,
versions, prices, trials, add-ons, limits, usage, invoices, manual payment tracking, renewals, upgrades, downgrades,
expiry and grace periods. Replace the Phase 03 default-entitlement provider with the subscription engine behind the
same interface (ADJ-04). No plan names or limits in module code.

## 2. Product-owner decisions (2026-12-11)

| Decision | Answer |
|---|---|
| Phase 04 | Approved |
| Payments | Manual recording by platform staff (bank transfer, UPI, cheque, cash, card) with a payment-gateway interface; gateway integration when an account and keys exist |
| D-13 Trial | 30-day Professional trial by default, no card; configurable |
| D-10 After exit | Read-only access for 90 days after cancellation, then archived; data is never deleted automatically |
| D-11 Prices | Not decided — engine ships without prices; Super Admin enters them. A plan cannot be sold for a billing cycle without a price |

## 3. Scope

### In scope

| # | Item |
|---|---|
| 1 | Entitlement catalogue (feature and limit keys) in shared code; values only in the database |
| 2 | Plans, immutable published plan versions with entitlements, trial/grace/restriction durations; draft → published → retired |
| 3 | Prices per plan version and add-on, per billing cycle (monthly, annual, one-time), INR, GST rate, effective dates |
| 4 | Add-ons: module, quantity (adds to a limit) and consumable packs |
| 5 | Subscriptions: trial on registration, conversion, upgrade (immediate, prorated invoice), downgrade (end of period, usage pre-check), cancel / undo cancel, renewal |
| 6 | Lifecycle job: trialing → expired → suspended; active → past due → restricted → suspended; cancelled → archived (90 days) |
| 7 | Enforcement: entitlements through `EntitlementService`; subscription state blocks new work (read-only) without blocking reads; platform tenant status unchanged |
| 8 | Tenant-specific overrides with reason, approver and expiry |
| 9 | Usage: live counts (doctors, staff users, hospitals, branches, beds) and period counters (patient visits, storage, messages, API calls) |
| 10 | SaaS invoices with gap-free numbering, GST lines, issuer details; manual payments; outstanding balance |
| 11 | Payment-gateway port with a manual-instructions implementation |
| 12 | Self-service sign-up starting the trial (email verified through the owner invitation) |
| 13 | Web screens: tenant Subscription page; admin Plans, Add-ons, Invoices, Platform settings, tenant subscription panel |

### Out of scope

| Item | Where |
|---|---|
| Online gateway (Razorpay or similar) | When an account and keys exist; plugs into the payment port |
| Data export tool for the 90-day exit window | Phase 16 (production readiness); read-only access is available now |
| Counters fed by clinical modules (visits, storage, messages, API) | Incremented by Phases 08, 09, 10, 16 through `UsageService` |
| Dunning emails | Phase 08 notification service (lifecycle events are already published) |

## 4. Rules

| ID | Rule |
|---|---|
| SR-01 | Published plan versions are immutable; changes create a new version. Existing subscriptions keep their version and agreed price until migrated. |
| SR-02 | Entitlement resolution: active override → plan version + add-ons → platform default → not entitled (features) / configuration error (limits). Limits add up; `null` means unlimited. |
| SR-03 | A subscription stores the agreed price (amount, cycle, GST rate) at conversion; renewals use it. |
| SR-04 | Upgrade is immediate; the price difference for the rest of the period is invoiced (prorated by days). |
| SR-05 | Downgrade takes effect at period end; refused while current usage exceeds the new limits (the response lists them); re-checked at period end and held if still exceeded. |
| SR-06 | Overdue: from the oldest unpaid invoice's due date — past due (full access) for the version's grace days, restricted (read-only) for its restriction days, then suspended. Paying all overdue invoices returns to active. |
| SR-07 | Trial end without conversion → expired (read-only) for the restriction days → suspended. |
| SR-08 | Read-only states (expired, restricted, suspended, cancelled) refuse tenant write requests except subscription actions; reads stay available. Archived subscriptions refuse tenant access. Never delete data. |
| SR-09 | Cancellation takes effect at period end (owner) or immediately (platform); 90 days later the subscription is archived. |
| SR-10 | Invoices are never edited after issue; mistakes are voided with a reason. Invoice numbers are gap-free per financial year. |
| SR-11 | Payments are recorded by platform staff with method, reference and date; over-payment is refused. |
| SR-12 | Sign-up is rate-limited; the organization becomes usable only when the owner accepts the emailed invitation. |

## 5. Acceptance criteria

| # | Criterion |
|---|---|
| AC-01 | Plans, versions, entitlements and prices are managed in the admin console and API; published versions cannot change. |
| AC-02 | Registration and sign-up start a 30-day Professional trial; entitlements come from the plan. |
| AC-03 | Conversion, upgrade (prorated invoice), downgrade (pre-check, end of period), add-ons and cancellation work. |
| AC-04 | The lifecycle job moves subscriptions through every state on the right dates (tested with a controlled clock). |
| AC-05 | Read-only states refuse writes and allow reads; payment restores access. |
| AC-06 | Limits from plan + add-ons + overrides are enforced; usage is reported. |
| AC-07 | Invoices and payments: numbering, GST, outstanding balance, void. |
| AC-08 | Web screens work end to end (browser test). |
