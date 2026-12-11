# Phase 01 Validation

Phase 01 · Status: **ACCEPTED 2026-12-11** · Last updated: 2026-12-11

> Decisions taken after Phase 01 (D-02, D-03, D-04, D-12, cloud) and the current status of every open decision are tracked in [PHASE_02_VALIDATION.md](PHASE_02_VALIDATION.md) §5. The roadmap was replaced by the product owner's 16-phase roadmap.

## 1. Validation checks

### 1.1 Missing hospital workflows

| Checked | Result |
|---|---|
| OPD scheduled, walk-in, IPD, emergency (requested) | Covered in PATIENT_WORKFLOW.md |
| Day care, tele-consultation | Covered via Encounter types (Day care in P, tele in W) |
| Cross-referral within visit, inter-branch transfer, readmission | Covered as exceptions; D-07 open |
| Discharge variants (DAMA/LAMA, death, absconded, referral) | Covered |
| Medico-legal cases | Covered (flag, restricted amendment, retention) |
| Unknown/unidentified emergency patients | Covered |
| Patient merge/unmerge, wrong-patient correction | Covered |
| Direct lab/pharmacy walk-in customers (no doctor visit) | Covered for lab; pharmacy OTC depends on D-05 |
| Health check-up packages (common in Indian hospitals) | **Gap noted** — handled as billing packages + multi-order sets; dedicated flow deferred to post-R3 |
| Mother–baby linkage, birth registration | **Gap noted** — deferred; requires maternity scope decision (post-R3) |
| Death certificate and birth/death reporting to authorities | **Gap noted** — templates via document module; statutory reporting deferred |
| Vaccination/immunization records | **Gap noted** — clinical document templates in R1; schedules post-R2 |

### 1.2 Missing modules

Added during Phase 01 as essential: Master Data & Terminology (AA), Document & Consent (AB), Emergency (AC),
Audit & Compliance (AD), ABDM (AE), MRD (AF), Doctor Revenue Share (AG). Catalogued for later: Blood bank,
Dietary, CSSD, Ambulance, Housekeeping/Biomedical, CRM/Feedback, Day-care session scheduling.

### 1.3 Duplicate functionality

Resolved through shared services (MODULE_DEPENDENCIES.md §4–5): one Encounter core, one Order service, one
Charge service, one Stock core, one Scheduling service, one template engine, one person record for staff.
**No duplicates remain in the catalogue.**

### 1.4 Subscription structure

| Check | Result |
|---|---|
| Plans configurable, versioned, no hard-coded limits | Yes |
| Trials, monthly/annual, add-ons, upgrades, downgrades, renewals, grace, suspension | Yes |
| Usage limits never block emergency care or record access | Yes, explicit exemption list |
| Entitlements separated from permissions | Yes (SUBSCRIPTION_MATRIX.md §8) |
| Numbers validated commercially | **No** — placeholders (D-11, D-12, D-13) |

### 1.5 Patient journey

Separate state machines for appointment, encounter, clinical document, order, prescription and invoice prevent
the common "single visit status" failure. Encounter statuses align to FHIR. All transitions have responsible
roles. **Validated**, subject to D-07 and clinical advisor review of terminology.

### 1.6 Multi-tenant approach

Pooled shared-schema with RLS as default, dedicated database for Enterprise, tenant registry routing, composite
tenant foreign keys, fail-closed context. **Validated** as standard practice for this scale. Residual risk:
RLS misconfiguration and connection-pool context leaks (R-01).

### 1.7 Technical architecture

Modular monolith with enforced boundaries, PostgreSQL, NestJS/TypeScript, React, Redis/BullMQ, S3, AWS India.
**Validated** against drivers in SYSTEM_ARCHITECTURE.md §1. To be confirmed against team skills (D-16).

## 2. Assumptions (must be confirmed or replaced)

| ID | Assumption | Impact if wrong |
|---|---|---|
| A-01 | Launch market is India only | Regulatory, tax, language, ABDM, payment design |
| A-02 | Production data must stay in India | Cloud region choice, vendors (email, monitoring, video) |
| A-03 | AWS is acceptable as cloud provider | Infrastructure design |
| A-04 | Staff primarily use desktop browsers; doctors also use tablets/phones | UX priorities |
| A-05 | First paying customers are clinics (Starter/Professional), so R1 targets OPD | Roadmap order |
| A-06 | Patient payments settle to the hospital's own merchant account; the platform never holds patient funds | Payment regulation exposure |
| A-07 | English-only UI is acceptable for R1; prescriptions may need regional language later | i18n scope |
| A-08 | By default, doctors can view all patients of their branch (with audit); stricter care-relationship mode is optional | Privacy posture |
| A-09 | Clinical content (templates, triage scales, normal ranges, consent text) is supplied by customers or licensed sources | Product scope, liability |
| A-10 | A clinical advisor, legal counsel and security assessor will be available for validation | Release gates |

## 3. Open business decisions

| ID | Decision | Recommendation | Blocks |
|---|---|---|---|
| D-01 | Which customer segment do we launch with? | Clinics first (R1 = Categories A/B) | Phase 02 |
| D-02 | In Enterprise, is patient history shared across all hospitals of the organization by default? | Shared within organization, with hospital-level restriction option | Phase 02 (data model) |
| D-03 | One login for a doctor working at several tenants (global identity)? Same for patients? | Yes for staff (global identity, per-tenant membership); patients per tenant initially | Phase 02 |
| D-04 | Is offline operation required (clinics with poor internet)? | No offline-first in R1; resilient drafts; revisit after pilots | Phase 02 |
| D-05 | Does pharmacy include retail OTC sales to non-patients? | Yes, as Pharmacy feature (common in Indian clinics) | Phase 14 |
| D-06 | ABDM priority and which plans include it | M1 in R2, available to all plans (included H/E, add-on S/P) | Phase 16 |
| D-07 | Same-day cross-referral: new encounter or additional practitioner on same encounter? | New linked encounter per doctor (cleaner billing and records) | Phase 09 |
| D-08 | Drug database and terminology licensing source (ICD-10, drug reference, SNOMED CT) | Evaluate licensed Indian drug database; ICD-10 licence check with WHO | Phase 06 |
| D-09 | Languages for UI and printouts | English R1; Hindi + top regional languages for prescriptions/patient comms in R2 | Phase 02 (i18n framework) |
| D-10 | Data handling after cancellation/suspension (retention, export, deletion, read access) | Read-only export window 90 days, then archive per contract and legal retention | Phase 04 |
| D-11 | Pricing and limit values per plan | Business pricing exercise | Phase 04 |
| D-12 | Definition of "monthly patients" metric | Unique patients with at least one encounter in the month | Phase 04 |
| D-13 | Trial plan and duration | 14-day Professional trial, no card required | Phase 04 |
| D-14 | Can hospitals under one organization be separate legal entities with separate GSTIN/invoice series? | Yes, support at hospital level | Phase 02 (data model) |
| D-15 | SMS/WhatsApp sender model: platform-owned vs tenant-owned | Platform-owned default; tenant-owned for Hospital/Enterprise | Phase 03/05 |
| D-16 | Team size, skills and timeline expectations | Needed for estimation and stack confirmation | Phase 02 |

## 4. Risk assessment

| ID | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R-01 | Cross-tenant data leak (RLS gap, pool context leak, cache key bug) | Medium | Critical | RLS forced + fail-closed context, schema lint, isolation test suite as CI gate, pen-test focus |
| R-02 | Scope creep from "all modules for all segments" | High | High | Release-based roadmap, strict phase gates, catalogue as backlog |
| R-03 | Regulatory misinterpretation (DPDP, retention, e-signatures, PCPNDT, drugs) | Medium | High | Legal validation list (SECURITY_COMPLIANCE.md §13) before relevant releases |
| R-04 | Clinical safety issues from software errors (wrong patient, wrong drug display) | Medium | Critical | Patient banner on every clinical screen, confirmations, clinical advisor review, no clinical recommendations, safety testing |
| R-05 | ABDM certification delays or API changes | Medium | Medium | Isolated adapter, start sandbox early, do not gate R2 sale on certification |
| R-06 | Doctor adoption: UI slower than paper | High | High | Single-screen consultation, favourites, templates, keyboard shortcuts, usability tests with real doctors |
| R-07 | Pooled database noisy-neighbour performance | Medium | Medium | Per-tenant monitoring, query limits, dedicated DB path |
| R-08 | Terminology/drug data licensing cost or restrictions | Medium | Medium | Resolve D-08 before Phase 06 |
| R-09 | Lab device integration effort per analyzer model | High | Medium | Prioritize top devices, consider partner middleware |
| R-10 | Messaging regulations (DLT, WhatsApp policy) block notifications | Medium | Medium | Provider abstraction, DLT setup early, fallbacks |
| R-11 | Connectivity outages at clinics | Medium | High | Resilient UI, autosave drafts; decide offline scope (D-04) |
| R-12 | AI-generated code inconsistency between Claude and Cursor | Medium | Medium | Documentation as source of truth, ADRs, architecture tests, code review checklist |
| R-13 | Data migration from customers' existing systems | High | Medium | Import tools in Phase 06/07; migration service offering |
| R-14 | Single-region outage | Low | High | DR in Hyderabad, tested runbook |

## 5. Phase 02 readiness checklist

| # | Item | Status |
|---|---|---|
| 1 | Phase 01 documents reviewed and approved by product owner | ☐ Pending |
| 2 | D-01 launch segment decided | ☐ Pending |
| 3 | D-02 enterprise patient sharing decided | ☐ Pending |
| 4 | D-03 global identity decided | ☐ Pending |
| 5 | D-04 offline requirement decided | ☐ Pending |
| 6 | D-09 language scope for R1 decided | ☐ Pending |
| 7 | D-14 legal entity per hospital decided | ☐ Pending |
| 8 | D-16 team composition and skills shared; technology stack confirmed | ☐ Pending |
| 9 | Assumptions A-01 to A-10 confirmed or corrected | ☐ Pending |
| 10 | Cloud account/provider confirmed (A-03) | ☐ Pending |
| 11 | Clinical advisor identified for workflow and template validation | ☐ Pending |
| 12 | Legal counsel engaged for DPDP and retention review (can run parallel to Phase 02) | ☐ Pending |

Decisions D-05 to D-08, D-10 to D-13 and D-15 are not needed to start Phase 02; they are needed before the
phases listed against them.
