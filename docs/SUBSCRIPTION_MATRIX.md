# Subscription Matrix & Subscription Engine

Phase 01 · Status: **PROPOSED** · Last updated: 2026-12-11

> **No price, limit or module list in this document is code.** All values below are the proposed initial
> configuration of the subscription engine, editable by Super Admin. Every number is a placeholder for business
> validation (**OPEN D-11**).

## 1. Design principles

1. **Configuration, not code.** Modules ask the Entitlement service "does this tenant have X / how much of Y is
   left?". No module checks plan names.
2. **Plans are versioned.** Changing a plan creates a new version; existing subscribers keep their version until
   migrated (grandfathering).
3. **Contract overrides.** Any entitlement can be overridden per tenant (enterprise deals, promotions, pilots).
4. **Never lose data, never block care.** Downgrades and expiry restrict creation of new work; they never delete
   data, never block viewing clinical records, and never block emergency registration or treatment.
5. **Entitlements ≠ permissions.** Entitlements say what the *organization* bought; permissions say what a *user*
   may do (§8).

## 2. Catalogue concepts

```mermaid
erDiagram
    MODULE ||--o{ FEATURE : contains
    PLAN ||--o{ PLAN_VERSION : versions
    PLAN_VERSION ||--o{ PLAN_ENTITLEMENT : grants
    ADDON ||--o{ ADDON_ENTITLEMENT : grants
    PLAN_VERSION ||--o{ PRICE : priced_by
    ADDON ||--o{ PRICE : priced_by
    TENANT ||--o{ SUBSCRIPTION : holds
    SUBSCRIPTION ||--o{ SUBSCRIPTION_ITEM : includes
    SUBSCRIPTION_ITEM }o--|| PLAN_VERSION : "base plan"
    SUBSCRIPTION_ITEM }o--|| ADDON : "add-on"
    TENANT ||--o{ ENTITLEMENT_OVERRIDE : has
    TENANT ||--o{ USAGE_COUNTER : measures
    SUBSCRIPTION ||--o{ SAAS_INVOICE : bills
    SAAS_INVOICE ||--o{ SAAS_PAYMENT : settled_by
```

| Concept | Description |
|---|---|
| Module | A product module (catalog code A–Z, AA–AG, BA–BG) |
| Feature | A switchable capability inside a module (for example `opd.queue_display`, `billing.packages`) |
| Limit metric | A countable quantity: doctors, staff users, branches, beds, monthly patients, storage GB, API calls, SMS, WhatsApp, email |
| Plan / Plan version | Starter, Professional, Hospital, Enterprise; each version has a fixed set of entitlements |
| Entitlement | `feature → on/off` or `metric → limit + enforcement type` |
| Price | Amount per plan version / add-on, per billing cycle, currency, tax class, effective dates. Supports flat, per-unit (per doctor, per bed), tiered and metered pricing |
| Add-on | Purchasable module, feature or quantity pack (for example +5 doctors, 1,000 SMS) |
| Subscription | Tenant's commercial agreement: items, cycle, term dates, status |
| Override | Tenant-specific entitlement change with reason, approver and expiry |
| Usage counter | Measured consumption per metric per period |

**Pricing structure recommendation:** base plan fee (monthly/annual, annual discounted) + per-unit components
where cost scales with value (doctors for clinics, beds for hospitals) + add-on modules + consumable packs
(messages, storage). Prices held in **price books** so regional, partner or promotional pricing is possible.
Enterprise is quote-based: a custom plan version or overrides.

## 3. Plan comparison matrix (proposed defaults)

✓ included · ○ add-on · — not available

### 3.1 Modules

| Module | Starter | Professional | Hospital | Enterprise |
|---|---|---|---|---|
| Patient, appointment, OPD, assessment, EMR, diagnosis, prescription | ✓ | ✓ | ✓ | ✓ |
| Queue & tokens, display boards | basic queue | ✓ | ✓ | ✓ |
| Billing & payments | basic | standard | advanced | advanced |
| Reports | basic | standard | standard | advanced |
| Notifications | ✓ (quota) | ✓ (quota) | ✓ (quota) | ✓ (quota) |
| Document & consent management | ✓ | ✓ | ✓ | ✓ |
| Custom roles | — | ✓ | ✓ | ✓ |
| Laboratory | ○ basic | ○ | ✓ | ✓ |
| Pharmacy | ○ | ○ | ✓ | ✓ |
| Radiology | — | ○ | ✓ | ✓ |
| Insurance & TPA | — | ○ | ✓ | ✓ |
| Doctor revenue share | — | ○ | ✓ | ✓ |
| IPD + nursing + ward & bed | — | ○ (day care, bed cap) | ✓ | ✓ |
| Emergency | — | — | ✓ | ✓ |
| Medical records department | — | ○ | ✓ | ✓ |
| Inventory & purchase | — | ○ | ✓ | ✓ central |
| Operation theatre | — | — | ○ | ✓ |
| HR & payroll | — | — | ○ | ✓ |
| Patient portal | ○ | ○ | ○ | ✓ |
| Telemedicine | ○ | ○ | ○ | ○ |
| ABDM integration | ○ | ○ | ✓ | ✓ |
| Advanced analytics | — | — | ○ | ✓ |
| Public API & webhooks | — | — | ○ | ✓ |
| SSO | — | — | — | ✓ |
| Multi-hospital central administration | — | — | — | ✓ |
| Dedicated database | — | — | — | ○ |

### 3.2 Limits (placeholders)

| Metric | Starter | Professional | Hospital | Enterprise |
|---|---|---|---|---|
| Doctors (active prescribers) | 2 | 15 | 75 | Contract |
| Staff users (non-doctor) | 3 | 30 | 300 | Contract |
| Branches | 1 | 2 | 3 | Contract |
| Hospitals | 1 | 1 | 1 | Contract |
| Beds | 0 | 10 (with IPD add-on) | 200 | Contract |
| Monthly patient visits (encounters; emergency visits exempt) | 1,500 | 8,000 | 40,000 | Contract |
| Storage | 10 GB | 100 GB | 1 TB | Contract |
| API calls / month | — | — | 100k (with add-on) | Contract |
| SMS / month | 500 | 3,000 | 15,000 | Contract |
| WhatsApp / month | 500 | 3,000 | 15,000 | Contract |
| Email / month | 2,000 | 20,000 | 100,000 | Contract |
| Audit log online retention | 1 year | 3 years | 5 years | Contract |
| Support | Email/ticket, business hours | + chat | + phone, onboarding assistance | Dedicated manager, SLA |
| Uptime commitment | Best effort (target 99.5%) | 99.5% | 99.5% | 99.9% option |

### 3.3 Enforcement type per metric

| Metric | Enforcement | Behaviour at limit |
|---|---|---|
| Doctors, staff users, branches, beds | **Hard** | Cannot activate one more; existing ones unaffected |
| Monthly patient visits | **Soft** | Warn at 80% and 100%; allow continued visits up to a configured buffer; then block *new non-emergency* visits only |
| Storage | Soft → hard | Warn; then block new uploads (never generated clinical PDFs) |
| SMS/WhatsApp/email | Hard per pack | Stop non-critical messages; OTP and critical messages use reserve; prompt top-up |
| API calls | Rate limit + monthly quota | HTTP 429 with headers |

Emergency registration, clinical documentation of an already-open encounter, viewing records and data export
are **exempt** from all limits.

## 4. Subscription lifecycle

```mermaid
stateDiagram-v2
    [*] --> Trialing: sign-up
    Trialing --> Active: payment / plan chosen
    Trialing --> Expired: trial ends unpaid
    Active --> Active: renewal paid
    Active --> PastDue: renewal payment failed / invoice unpaid
    PastDue --> Active: paid within grace
    PastDue --> Restricted: grace period over
    Restricted --> Active: paid
    Restricted --> Suspended: restriction period over
    Expired --> Active: paid
    Expired --> Suspended
    Suspended --> Active: paid (reactivation)
    Suspended --> Cancelled: tenant exits / retention timeline
    Active --> Cancelled: cancellation at term end
    Cancelled --> Archived: data exported & retention period complete
```

| State | Tenant experience (proposed) |
|---|---|
| Trialing | Full trial plan (default: Professional features, configurable) for N days (default 14–30); trial limits apply |
| Active | Normal |
| PastDue (grace, default 7 days) | Full access; banner and reminders |
| Restricted (default 15 days) | **Read-only for new non-emergency work**: no new appointments/registrations; clinical records viewable; open encounters can be completed; ER allowed; billing can collect payments; export allowed |
| Suspended | Login limited to owner/admin for payment and data export; clinical record read access for treating doctors retained (**OPEN D-10**) |
| Cancelled | Data retained per retention policy; export available on request |
| Archived | Data handed over / retained per legal obligation; then deleted per policy (**OPEN D-10**) |

All durations are configuration on the plan version or the tenant.

## 5. Processes

### 5.1 Plan configuration (Super Admin)

1. Create or edit plan → creates **draft plan version**.
2. Set entitlements (features on/off, limits, enforcement), trial settings, grace durations.
3. Attach prices in one or more price books (monthly, annual; currency INR; tax class).
4. Publish version → available for new subscriptions. Old versions remain bound to existing subscribers.
5. Optional: migrate subscribers to the new version (bulk, scheduled, with notice).

### 5.2 Subscription creation and trial

- Self-service sign-up: owner verifies email/mobile → selects customer type → trial starts on the configured
  trial plan → onboarding wizard creates organization structure.
- Sales-assisted (Hospital/Enterprise): Super Admin creates tenant and subscription with negotiated overrides;
  invoice issued offline or via payment link.
- Trial conversion: choose plan and cycle → pay → Active. Trial data carries over unchanged.

### 5.3 Payment tracking

- Recurring online: payment gateway subscriptions / e-mandate (card, UPI Autopay, NACH) — subject to RBI
  recurring-payment rules handled by the gateway.
- Offline: bank transfer/cheque recorded manually by Super Admin finance with reference and proof.
- SaaS invoices with GST (rate and place-of-supply rules validated by a tax professional).
- Reconciliation via gateway webhooks; idempotent; failed payment → dunning schedule (reminders day 0, 3, 7).

### 5.4 Renewal

Auto-renew by default for recurring payments; manual renewal invoices generated N days before term end for
offline payers. Renewal uses the tenant's current plan version unless migrated.

### 5.5 Upgrade

- Effective **immediately**; new entitlements active at once.
- Charge prorated difference for the remaining term (configurable: prorate or charge from next cycle).
- Moving to Hospital/Enterprise may trigger onboarding tasks (wards, beds, stores) but never data migration.

### 5.6 Downgrade

- Effective at **end of current term** (default) to avoid refunds.
- Pre-check against new limits: if usage exceeds (for example 5 active doctors vs limit 2), the tenant must
  deactivate users/branches/beds before the effective date, or the downgrade is held with notice.
- Modules no longer entitled become **read-only**: historical data visible and exportable; no new records.
- No data is deleted on downgrade.

### 5.7 Expiration, grace, restriction, suspension

Driven by the state machine above via a scheduled job; every transition notifies owner/admins (email, in-app,
SMS) and is audited.

### 5.8 Add-on purchase

Self-service for catalogue add-ons (modules, quantity packs, message packs). Prorated to term end. Message and
storage packs can be one-time (consumable) or recurring.

### 5.9 Usage tracking

| Metric | How measured |
|---|---|
| Doctors / staff | Count of active users with prescriber flag / other active users, evaluated on activation |
| Branches, beds | Count of active records, evaluated on activation |
| Monthly patient visits | Counter incremented when a non-emergency encounter is created (decided in Phase 02, D-12) |
| Storage | Sum of object sizes per tenant, updated on upload/delete, reconciled nightly |
| Messages | Counter per channel incremented on provider acceptance |
| API calls | Gateway counter per API client |

Counters are per tenant, per metric, per period, written through the Usage service; the Entitlement service reads
them (cached) when checking limits. Usage history is retained for billing disputes.

## 6. Tenant-facing screens

- **Subscription & billing** (Owner, Admin): current plan, renewal date, invoices, payment methods, add-on store.
- **Usage**: meters against limits with alerts.
- **Upgrade prompts**: when a user touches a non-entitled feature, show what plan/add-on enables it (to users
  with permission to purchase; others see "contact your administrator").

## 7. Super Admin screens

Plans & versions; module/feature catalogue; price books; add-ons; tenant subscriptions; overrides with expiry;
SaaS invoices & payments; dunning; usage dashboards; trial conversion and churn reports.

## 8. Entitlements vs operational permissions

| | Entitlement | Permission |
|---|---|---|
| Answers | Has the **organization** bought and stayed within it? | May this **user** do this action on this record? |
| Owned by | Super Admin (catalogue), commercial contract | Tenant admins (role assignment) |
| Granularity | Module / feature / quantity | Resource + action + scope + record policy |
| Changes when | Plan, add-on, override, subscription state | Role assignment, role definition |
| Example | "Tenant has Pharmacy module" | "Ravi may finalize pharmacy sales in Branch 2" |

Rules:

1. Both are checked on every API call by shared guards; the UI uses the same results to show/hide features.
2. Removing an entitlement does not change role definitions; permissions to an un-entitled module are simply
   inert (and shown as such in the role editor).
3. Limit checks happen at **activation points** (activating a user, bed, branch; registering a patient), not on
   every read.
4. Background jobs and integrations check entitlements too (for example, no ABDM sync if the module lapsed).

## 9. Decisions

- D-10 (data after cancellation): **decided** — read-only and export for 90 days, then archived; never deleted.
- D-13 (trial): **decided** — 30-day Professional, no card; configurable in platform settings.
- D-11 (pricing and limits): **open** — no prices are seeded; Super Admin enters them in the admin console. The limits
  in §3.2 are seeded as placeholders and change through new plan versions.

## 10. Implementation (Phase 05)

- Catalogue keys live in `@hms/contracts` (`ENTITLEMENT_CATALOGUE`); values live only in the database.
- Payments are recorded manually by platform staff; an online gateway plugs in behind the `PaymentGateway` interface.
- Statuses: trialing, active, past_due, restricted, expired, suspended, cancelled, archived. Read-only: expired,
  restricted, suspended, cancelled. Archived organizations cannot sign in to their workplace; their data is kept.
- Details: [DATABASE_DESIGN.md §6.3](DATABASE_DESIGN.md), [API_DOCUMENTATION.md](API_DOCUMENTATION.md) (Phase 05),
  [phases/PHASE_05_REVIEW.md](phases/PHASE_05_REVIEW.md).
