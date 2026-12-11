# Database Architecture (Multi-Tenant Strategy)

Phase 01 · Status: **PROPOSED** · Last updated: 2026-12-11

This document defines the tenancy model, isolation strategy and core data domains. Table-level design
(columns, indexes, constraints) is produced in Phase 02 as `DATABASE_DESIGN.md` and must conform to this document.

## 1. Tenant hierarchy

```mermaid
flowchart TB
    P[SaaS Platform] --> T1[Organization = Tenant<br/>legal customer, subscription holder]
    T1 --> H1[Hospital / Facility brand]
    T1 --> H2[Hospital 2 - Enterprise only]
    H1 --> B1[Branch<br/>physical location]
    H1 --> B2[Branch 2]
    B1 --> D1[Department]
    B1 --> D2[Department]
    D1 --> U1[Units: OPD rooms, wards, labs,<br/>stores, counters, OT]
```

| Level | Definition | Small-tenant behaviour |
|---|---|---|
| Platform | The SaaS itself; owns plans, reference data | — |
| **Organization (tenant)** | Legal customer; holds subscription; **the isolation boundary** | Always exists |
| Hospital | A brand/facility group under the organization (legal entity may differ: **OPEN D-14**) | One auto-created, hidden |
| Branch | A physical site with its own address, registrations, numbering, stores, counters | One auto-created, hidden |
| Department | Clinical or administrative department in a branch | One default "General" department |
| Unit | Operational place: OPD room, ward, lab, store, billing counter, OT | Created as needed |

Users, roles and patients belong to the **organization**. Operational records (encounters, invoices, stock)
belong to a **branch** (and therefore a hospital and organization).

## 2. Isolation strategy evaluation

| Strategy | Isolation | Cost / ops | Migrations | Cross-tenant platform analytics | Fit |
|---|---|---|---|---|---|
| A. Shared DB, shared schema, `tenant_id` + **Row-Level Security** | Good (DB-enforced) | Lowest | One migration run | Easy | **Default for all tenants** |
| B. Shared DB, schema per tenant | Better | Medium; thousands of schemas strain catalog and migrations | N runs | Harder | Not recommended |
| C. Database per tenant | Strongest | Highest; connection and migration fleet management | N runs | Requires aggregation | **Option for Enterprise** |
| D. Hybrid A + C | Pooled by default; silo on demand | Moderate | Same code, fleet migration tooling | Via events/warehouse | **Recommended** |

**Recommendation (PROPOSED): Hybrid (D).**

- All tenants start in the **pooled** cluster (shared schema, `tenant_id`, RLS).
- Enterprise tenants can be placed on a **dedicated database** (same schema, same code) for contractual,
  performance or residency reasons. A **tenant registry** (platform DB) maps tenant → database cluster; the
  connection layer routes per request.
- Moving a tenant pooled → dedicated is an operational procedure (export by `tenant_id`, import, switch registry
  entry), possible because every tenant-owned row carries `tenant_id` and all keys are UUIDs (no collisions).

## 3. Isolation rules (mandatory)

1. Every tenant-owned table has `tenant_id NOT NULL`, indexed, and is the leading column of most indexes.
2. **PostgreSQL RLS enabled and forced** on every tenant-owned table: policy `tenant_id = current_setting('app.tenant_id')::uuid`.
3. The application connects with a database role **without** `BYPASSRLS` and without table ownership.
4. Tenant context is set per transaction (`SET LOCAL app.tenant_id = ...`) by the request pipeline from the
   authenticated session — never from client-supplied input alone. A query without tenant context returns zero
   rows (fail closed).
5. Foreign keys between tenant tables include `tenant_id` (composite) so a row can never reference another
   tenant's row.
6. Platform tables (plans, reference data, tenant registry) live in a separate `platform` schema; tenant users have
   no access. Platform operations use a distinct, audited role.
7. Hospital/branch/department scoping is enforced in the **application authorization layer** (it varies per user
   and role); RLS guarantees the tenant boundary.
8. Background jobs carry `tenant_id` in the job payload and set the same context before touching data.
9. Automated tests: for every repository/query, a cross-tenant test proves zero leakage. CI fails if a new
   tenant table lacks RLS (schema lint).
10. Object storage keys are prefixed by tenant ID; access only via pre-signed URLs issued after authorization.
11. Caches are keyed by tenant ID.

## 4. Enterprise (multiple hospitals and branches)

| Concern | Approach |
|---|---|
| Patient identity | One patient per organization across all hospitals (UHID organization-wide). History is shared across the organization's hospitals by default and can be restricted per hospital (ADR-0012). |
| Masters | Defined at organization level; overridable at hospital/branch (for example tariffs per branch, formulary per hospital). Resolution order: branch → hospital → organization → platform. |
| Numbering | Formats per branch per document type (for example `BLR1/OP/2026-27/000123`). |
| Stock | Stores per branch; central store at organization or hospital; inter-store transfers are ledger transactions. |
| Users | Role assignments scoped to organization (group roles) or specific hospitals/branches. |
| Reporting | Consolidated across hospitals for group roles; filtered for local roles. |
| Separate legal entities | Each hospital can carry its own legal name, GSTIN and invoice series (**OPEN D-14**). |
| Dedicated database | Available for the whole organization (not per branch). |

## 5. Core data domains (logical)

```mermaid
erDiagram
    ORGANIZATION ||--o{ HOSPITAL : has
    HOSPITAL ||--o{ BRANCH : has
    BRANCH ||--o{ DEPARTMENT : has
    BRANCH ||--o{ UNIT : has
    ORGANIZATION ||--o{ SUBSCRIPTION : holds
    ORGANIZATION ||--o{ USER_MEMBERSHIP : employs
    USER ||--o{ USER_MEMBERSHIP : "member of"
    USER_MEMBERSHIP ||--o{ ROLE_ASSIGNMENT : has
    ROLE ||--o{ ROLE_ASSIGNMENT : "assigned as"
    ORGANIZATION ||--o{ PATIENT : registers
    PATIENT ||--o{ APPOINTMENT : books
    PATIENT ||--o{ ENCOUNTER : has
    APPOINTMENT |o--o| ENCOUNTER : "fulfilled by"
    BRANCH ||--o{ ENCOUNTER : "takes place at"
    ENCOUNTER ||--o{ CLINICAL_DOCUMENT : documents
    ENCOUNTER ||--o{ DIAGNOSIS : records
    ENCOUNTER ||--o{ ORDER : places
    ENCOUNTER ||--o{ PRESCRIPTION : issues
    ORDER ||--o{ RESULT : produces
    ENCOUNTER ||--o{ CHARGE : generates
    PATIENT ||--o{ PATIENT_ACCOUNT : owns
    PATIENT_ACCOUNT ||--o{ CHARGE : collects
    PATIENT_ACCOUNT ||--o{ INVOICE : bills
    INVOICE ||--o{ PAYMENT_ALLOCATION : "paid by"
    PAYMENT ||--o{ PAYMENT_ALLOCATION : allocates
    ENCOUNTER ||--o| ADMISSION : "inpatient details"
    ADMISSION ||--o{ BED_ASSIGNMENT : occupies
```

| Domain | Key entities (logical) | Owner module |
|---|---|---|
| Platform | tenant_registry, plan, plan_version, module, feature, price_book, addon, reference_code_system | A |
| Tenancy & org | organization, hospital, branch, department, unit, setting, workflow_policy | B |
| Identity & access | user (global identity), user_membership (per organization), staff_profile, role, permission, role_assignment, session, mfa_factor, support_access_grant | C / core |
| Subscription | subscription, subscription_item, entitlement_override, usage_counter, saas_invoice, saas_payment | A |
| Patient | patient, patient_identifier (UHID, ABHA, others), patient_contact, related_person, patient_alert, allergy, patient_merge | D |
| Scheduling | schedule_template, schedule_exception, slot (computed or materialized), appointment, waitlist | E / Scheduling |
| Encounter | encounter, encounter_participant, encounter_location_history, queue_entry, token_sequence | Encounter core / F |
| Clinical | clinical_document (+ versions), vitals_observation, diagnosis, problem, template, template_version | G, H, I |
| Orders & results | order, order_item, specimen, result, result_version, report | Order service, K, L |
| Medication | prescription (+ versions), medication_order, medication_administration | J, Q |
| Stock | item, item_batch, store, stock_ledger_entry, stock_balance (derived) | Stock core |
| Pharmacy & supply | dispense, sale, return, indent, purchase_requisition, purchase_order, goods_receipt, vendor | M, T |
| Billing | service, tariff, package, patient_account, charge, invoice, invoice_line, payment, payment_allocation, refund, credit_note, discount_approval, deposit | N |
| Insurance | payer, payer_contract, patient_coverage, preauth, claim, settlement | O |
| Inpatient | admission, bed, bed_assignment, transfer, discharge, discharge_summary | P, R |
| Nursing / OT | nursing_assessment, care_plan, handover, surgery, ot_booking, anaesthesia_record | Q, S |
| HR | employee (extends staff_profile), roster, shift, attendance, leave, payroll_run, payslip | U |
| Documents & consent | document, document_version, consent_template, consent_record | AB |
| Audit | audit_event (append-only, partitioned), access_log, break_glass_event | AD |
| Integration | outbox_event, integration_credential, webhook_subscription, integration_log, abdm_care_context | Z, AE |
| Notification | notification_template, notification_rule, notification_message | X |

## 6. Data integrity conventions

| Convention | Rule |
|---|---|
| Keys | UUIDv7 surrogate keys; business numbers separate and unique per scope |
| Tenant columns | `tenant_id` on every tenant row; `branch_id` on branch-scoped operational rows |
| Standard columns | `created_at`, `created_by`, `updated_at`, `updated_by`, `version` (optimistic lock) |
| Clinical immutability | Finalized clinical/financial records are never updated in place. Amendments insert a new version row; the "current" pointer moves. DB triggers reject updates to finalized rows. |
| Status-driven deletion | Hard delete only for drafts/unused configuration; otherwise `status` (cancelled, entered_in_error, inactive) |
| Reference codes | Store code system + version + code + display text at time of use (ICD-10, drug, LOINC) |
| Money | `amount_minor BIGINT` + `currency` |
| Time | `timestamptz` in UTC; clinical event time (`effective_at`) separate from record time (`recorded_at`) |
| JSONB | Only for template-driven form answers and integration payloads; anything queried or reported is a column |
| Numbering | Numbering service with per-scope counters in DB transaction; gap-free where legally needed (invoices) |

## 7. Audit storage

- `audit_event` is append-only (INSERT-only DB role), partitioned by month, includes tenant, actor, action,
  resource, record ID, before/after diff (for non-PHI fields) or field list (for PHI), IP, user agent, request ID,
  reason (for amendments, break-glass).
- **Tamper evidence:** hash chain per tenant per partition (each event stores hash of previous), periodically
  anchored (hash exported to write-once storage).
- PHI **read** access is logged for clinical resources (who viewed which patient's record).
- Older partitions moved to cheaper storage (S3 with object lock) per retention policy; still queryable on request.

## 8. Scale and performance

| Concern | Approach |
|---|---|
| Large tables (audit, stock ledger, observations, notifications) | Time-based partitioning |
| Hot tenants in pooled cluster | Monitoring per tenant; move to dedicated DB when thresholds crossed |
| Reporting | Read replica; materialized summary tables refreshed by jobs; later analytics store |
| Search | `pg_trgm` GIN indexes on name/mobile; phonetic search for Indian names evaluated in Phase 02 |
| Connection limits | Connection pooling (RDS Proxy / PgBouncer in transaction mode, compatible with `SET LOCAL`) |

## 9. Backup, retention, export

| Item | Approach |
|---|---|
| Backups | Managed automated backups + point-in-time recovery (35 days); daily snapshot copied to DR region; monthly long-term snapshot retained per policy |
| Restore testing | Quarterly restore drill to an isolated environment (synthetic verification queries) |
| Single-tenant recovery | Logical export by `tenant_id` enables restoring one tenant without rolling back others |
| Tenant export | Complete export (structured JSON/CSV + FHIR bundles + documents) on request and at exit |
| Retention | Per record type, per tenant, never below legal minimum; legal hold flag overrides deletion |

## 10. Sensitive identifiers

- **Aadhaar number is not stored.** ABHA is used for national health identity. If a future requirement needs
  Aadhaar, it must use the UIDAI-mandated Aadhaar Data Vault approach and legal review.
- Government IDs captured for registration (if any) stored masked/encrypted at field level; full value visible
  only to permitted roles.
- Mobile numbers and emails are PHI-adjacent; searchable through hashed index plus encrypted value only if Phase
  02 threat model requires (trade-off with search usability).
