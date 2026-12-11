# Product Requirements

Phase 01 · Status: **PROPOSED** (awaiting approval) · Last updated: 2026-12-11

## 1. Product vision

A subscription-based, multi-tenant Hospital Management platform that runs a single-doctor practice and a
multi-hospital network on **one codebase, one deployment pipeline and one data model**. Each customer
switches on the modules its plan allows, shapes them with configuration, and never sees functionality it
does not use.

**Positioning:** a fast, workflow-first clinical and operational system for Indian healthcare providers, built to
interoperate with the national digital health ecosystem (ABDM) and with FHIR from day one, and sold as SaaS
with transparent, configurable plans.

**What success looks like**

| Dimension | Target (to be confirmed with business) |
|---|---|
| Onboarding | A solo doctor can sign up, configure and see the first patient in under 30 minutes without assistance |
| Daily efficiency | OPD consultation documented and prescription printed in under 3 minutes for a routine visit |
| Scale | One platform serving hundreds of tenants, from 1 user to thousands of users per tenant |
| Commercial | Upgrades from Starter to Professional to Hospital without data migration or re-implementation |
| Trust | No cross-tenant data exposure; every clinical record traceable to an author and time |

## 2. Problem statement

- Small providers use paper, spreadsheets or single-purpose apps; data is lost when they grow.
- Hospital HMS products are heavy, on-premise, expensive to implement and slow for daily users.
- Growing organizations are forced to change software when they add doctors, beds or branches.
- ABDM, FHIR and data-protection obligations are hard for small providers to meet on their own.

## 3. Target customers

| Category | Customer | Primary buyer | Primary daily users | Proposed plan |
|---|---|---|---|---|
| A | Individual doctor | Doctor | Doctor (often also front desk and billing) | Starter |
| B | Small clinic (2–5 doctors) | Owner doctor | Receptionist, doctors | Starter / Professional |
| C | Multi-doctor / multispecialty clinic | Owner / managing partner | Reception, doctors, lab, pharmacy, billing | Professional |
| D | Small and medium hospital (≈10–200 beds) | Owner / administrator | All clinical and administrative staff | Hospital |
| E | Large hospital and hospital networks | CXO / IT head / group administrator | All roles across hospitals and branches | Enterprise |

Detailed analysis: [CUSTOMER_CATEGORY_ANALYSIS.md](CUSTOMER_CATEGORY_ANALYSIS.md).

## 4. Requirement catalogue

Priority: **M** = mandatory for the product, **S** = should have, **C** = could have / later.
IDs are stable; later documents and tests reference them.

### 4.1 Hospital operational requirements

| ID | Requirement | Pri |
|---|---|---|
| OPS-01 | Register patients once per organization with a unique identifier (UHID) and detect duplicates | M |
| OPS-02 | Schedule doctors, rooms and services with slots, leaves and overbooking rules | M |
| OPS-03 | Manage the waiting queue with tokens, priorities and live status for staff and patients | M |
| OPS-04 | Support scheduled, walk-in, emergency, inpatient, day-care and tele-consultation encounters | M |
| OPS-05 | Manage admissions, bed allocation, transfers and discharge | M (Hospital+) |
| OPS-06 | Operate lab, radiology and pharmacy departments with order-to-result / order-to-dispense tracking | M (by plan) |
| OPS-07 | Manage stock, purchase, stores and expiry across branches | S |
| OPS-08 | Schedule and run operation theatres | S (Hospital+) |
| OPS-09 | Run 24×7 operations with shifts, handovers and shared workstations | M (Hospital+) |
| OPS-10 | Print or share prescriptions, bills, reports, labels and wristbands | M |

### 4.2 Clinical requirements

| ID | Requirement | Pri |
|---|---|---|
| CLN-01 | Record vitals, chief complaints, history, examination and assessment with specialty templates | M |
| CLN-02 | Record diagnoses coded in ICD-10 (provisional and final) | M |
| CLN-03 | Order investigations and receive results back into the patient record | M |
| CLN-04 | Write prescriptions from a drug master with dose, frequency, duration and instructions | M |
| CLN-05 | Show complete longitudinal patient history across encounters | M |
| CLN-06 | Finalize (sign) clinical records; after finalization only amend or addend, never overwrite | M |
| CLN-07 | Record allergies, alerts and problem lists that surface during ordering and prescribing | M |
| CLN-08 | Nursing documentation, medication administration record (MAR) and care plans for inpatients | M (Hospital+) |
| CLN-09 | Discharge summary generated from inpatient record and reviewed by the treating doctor | M (Hospital+) |
| CLN-10 | Configurable triage categories for emergency (supplied by the hospital, not invented by the product) | M (Hospital+) |
| CLN-11 | Clinical decision support limited to configurable alerts (allergy, duplicate order); no treatment recommendations | S |

### 4.3 Administrative requirements

| ID | Requirement | Pri |
|---|---|---|
| ADM-01 | Configure organization, hospitals, branches, departments, rooms and services | M |
| ADM-02 | Manage users, roles and permissions with branch and department scope | M |
| ADM-03 | Configure workflow policies (for example, pay-before-consult, vitals mandatory) per branch | M |
| ADM-04 | Maintain masters: services, tariffs, drugs, lab tests, templates | M |
| ADM-05 | Full audit trail of data access and changes | M |
| ADM-06 | Medical records department functions: record retrieval, release of information, retention | S |
| ADM-07 | Staff management, attendance, rosters; payroll for larger customers | S |

### 4.4 Financial requirements

| ID | Requirement | Pri |
|---|---|---|
| FIN-01 | Charge capture from every department into one patient account (no department-specific invoicing logic) | M |
| FIN-02 | OPD bills, IPD interim and final bills, advances/deposits, refunds and credit notes | M |
| FIN-03 | Multiple payment modes (cash, card, UPI, online link, insurance, corporate credit) and split payments | M |
| FIN-04 | Tariffs by branch, patient category, payer and package | M |
| FIN-05 | Discounts and waivers with approval limits | M |
| FIN-06 | Insurance/TPA pre-authorization, claims, settlement and denial tracking | S (Hospital+) |
| FIN-07 | Tax handling per item (GST applicability is configuration, validated by a tax professional) | M |
| FIN-08 | Day-end cash closing, collection reports, doctor revenue-share calculation | S |
| FIN-09 | Export to accounting systems (for example Tally) | C |

### 4.5 SaaS business requirements

| ID | Requirement | Pri |
|---|---|---|
| SAAS-01 | Self-service sign-up with free trial | M |
| SAAS-02 | Plans, add-ons, prices and limits configured by Super Admin, never coded into modules | M |
| SAAS-03 | Monthly and annual billing, upgrades, downgrades, renewals, grace periods, suspension | M |
| SAAS-04 | Usage metering (doctors, staff, branches, beds, patients, storage, messages, API calls) | M |
| SAAS-05 | Tenant-specific contract overrides for enterprise customers | M |
| SAAS-06 | Platform support tools with time-bound, tenant-approved, audited access to tenant data | M |
| SAAS-07 | Tenant data export on request and on exit | M |
| SAAS-08 | Platform analytics: tenants, churn, usage, revenue | S |

### 4.6 Scalability and non-functional requirements

| ID | Requirement | Target (proposed) |
|---|---|---|
| NFR-01 | Availability | 99.5% monthly for pooled tenants; 99.9% contractual option for Enterprise |
| NFR-02 | Interactive response time | p95 < 500 ms for common reads/writes under normal load |
| NFR-03 | Data loss tolerance (RPO) | ≤ 15 minutes |
| NFR-04 | Recovery time (RTO) | ≤ 4 hours for full region failure |
| NFR-05 | Tenant growth | Add tenants without code or schema change; move a large tenant to dedicated database without code change |
| NFR-06 | Security | OWASP ASVS Level 2 as design target; see [SECURITY_COMPLIANCE.md](SECURITY_COMPLIANCE.md) |
| NFR-07 | Data residency | Production data stored in India (**ASSUMPTION A-02**) |
| NFR-08 | Devices | Desktop browsers for staff; responsive tablet/mobile for doctors and nurses; patient mobile web first |
| NFR-09 | Accessibility | WCAG 2.1 AA for staff and patient interfaces |
| NFR-10 | Localization | English UI at launch; architecture ready for Indian languages (**OPEN D-09**) |

## 5. One platform for every customer size

Separate applications per customer segment are explicitly rejected: they multiply cost, fragment data and
block upgrades. The platform instead adapts through **six configuration layers**, each with a single owner:

```mermaid
flowchart TB
    L1["Entitlements<br/>What the tenant has bought<br/>(modules, add-ons, limits)"]
    L2["Organization structure<br/>Hospitals, branches, departments<br/>(auto-created and hidden for small tenants)"]
    L3["Workflow policies<br/>Decision points configured per branch<br/>(pay-before-consult, vitals mandatory, token rules)"]
    L4["Roles and permissions<br/>What each user may do, and where"]
    L5["Templates and masters<br/>Clinical forms, print layouts, tariffs, drug formulary"]
    L6["UI composition<br/>Menus, dashboards and screens assembled from layers 1–5"]
    L1 --> L2 --> L3 --> L4 --> L5 --> L6
```

| Layer | Example: solo doctor | Example: 150-bed hospital |
|---|---|---|
| Entitlements | OPD, EMR, prescription, basic billing | All Hospital-plan modules plus OT add-on |
| Structure | One hidden hospital, branch and department | 1 hospital, 2 branches, 20 departments, 8 wards |
| Workflow policies | No check-in step; consult then bill | Registration fee before consult; triage in ER; deposit before admission |
| Roles | One user holds Owner + Doctor + Front desk + Billing | 25 role assignments with branch and department scopes |
| Templates | General medicine template | Specialty templates per department |
| UI | Single-screen consultation workspace | Role-specific workspaces per department |

**Design decision (PROPOSED):** configurable workflows are delivered as **named policy settings at known
decision points**, not as a general-purpose workflow/BPM engine. A BPM engine would let customers build flows
the clinical and billing modules cannot guarantee, and is expensive to test. New decision points are added to
the product deliberately.

## 6. Scope boundaries

**In scope:** everything in [COMPLETE_MODULE_CATALOG.md](COMPLETE_MODULE_CATALOG.md), delivered in the
sequence in [DEVELOPMENT_ROADMAP.md](DEVELOPMENT_ROADMAP.md).

**Out of scope (unless approved later):**

- Building a PACS or DICOM image archive (integrate with third-party PACS instead).
- Clinical decision support that recommends diagnoses, drugs or treatments.
- Being a payment aggregator or holding customer funds.
- Full general-ledger accounting (export to accounting systems instead).
- Medical device software (SaMD) functions.
- Markets outside India at launch (**ASSUMPTION A-01**).

## 7. Related documents

Assumptions, open decisions and risks are consolidated in [PHASE_01_VALIDATION.md](PHASE_01_VALIDATION.md).
