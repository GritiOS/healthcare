# Phase 06 – Master Data Management: Implementation Instructions

Status: **Approved for implementation 2026-12-11** · Implementer: Claude Code · Review: `PHASE_06_REVIEW.md`

## 1. Objective

One place for the reference data every later module uses (module AA in
[COMPLETE_MODULE_CATALOG.md](../COMPLETE_MODULE_CATALOG.md)): specialties, the department master, doctor profiles,
working hours and holidays, visit types, billing categories, services and investigations, tax codes, patient
categories, tariffs, the medicine formulary, diagnosis lists, clinical templates and document numbering. Platform
terminology (ICD-10, drug reference) gets versioned code systems with an importer. **The product ships no clinical
content**: no diagnoses, drugs, templates or protocols are seeded.

## 2. Product-owner decisions (2026-12-11)

| Decision | Answer |
|---|---|
| Phase 05 | Approved |
| D-08 Terminology source | Build versioned code systems and a CSV importer; ship **no** ICD-10 or drug data. Super Admin imports licensed files when available. Hospitals can maintain their own medicines and diagnosis terms now. |
| Branch type change | Allowed after use, with a mandatory reason; audited. Visits (Phase 09) store the branch type they had at the time. |
| D-18 Real patient data | Only on paid production hosting. Free tier is for development, demos and pilots with test data. |

## 3. Scope

### In scope

| # | Item |
|---|---|
| 1 | Platform code systems (`icd10`, `drug_reference`) with versions (draft → published → superseded), bulk import, publish, search |
| 2 | Specialties (organization master) |
| 3 | Department master: extends the Phase 04 department (kind, specialty, description) |
| 4 | Doctor profiles for prescribers: registration council and number, qualifications, specialties, departments, default consultation minutes |
| 5 | Branch working hours (weekly sessions), branch holidays, doctor weekly availability per branch (slot length, validity dates) |
| 6 | Visit (consultation/appointment) types: category, default duration, follow-up validity, linked service |
| 7 | Tax codes (rate, SAC/HSN), billing categories, services (consultation, procedure, lab and radiology investigations, bed, package, other) with investigation details |
| 8 | Patient categories and tariffs per service: organization → hospital → branch, optional patient category, effective dates; resolution endpoint |
| 9 | Medicine formulary (generic, brand, form, strength, route, schedule, tax), optionally linked to a drug-reference code |
| 10 | Diagnosis list (tenant terms), optionally linked to an ICD-10 code; stores code, version and display |
| 11 | Clinical template engine: templates with immutable published versions; definition = sections and typed fields; preview |
| 12 | Document numbering formats per document type (setting at organization/hospital/branch) and a document-number service |
| 13 | Bulk import (validated, all-or-nothing) for services, medicines and tariffs; CSV in the web app |
| 14 | Branch type change requires a reason |
| 15 | Web screens for every master; admin Terminology screen |

### Out of scope

| Item | Where |
|---|---|
| Appointment slots, leaves, schedule exceptions | Phase 08 (uses availability and holidays from here) |
| Packages contents, payer/insurance tariffs, discounts | Phase 13 (billing) / insurance module |
| Stock items, vendors, batches | Phase 13 (pharmacy) / Phase 15 |
| Template use in consultations | Phase 10 |
| LOINC, SNOMED CT | Later (D-08 follow-up) |

## 4. Rules

| ID | Rule |
|---|---|
| MD-01 | Organization masters are created once for the organization; tariffs may be overridden per hospital or branch. |
| MD-02 | Tariff resolution for a service at a branch and time: branch → hospital → organization; a row for the patient's category beats a general row at the same scope; latest effective row wins. No tariff → the service cannot be billed (Phase 13 refuses). |
| MD-03 | A new tariff never edits an old one: it closes the previous row at its own start date. Past bills keep their price. |
| MD-04 | Masters in use are deactivated, never deleted. Inactive entries cannot be chosen for new records but still display on old ones. Only drafts (templates, code-system versions) can be deleted. |
| MD-05 | Codes are unique per organization (case-insensitive) and immutable after creation. |
| MD-06 | Published template versions and code-system versions are immutable; changes create a new version. Records will store the version used. |
| MD-07 | References to terminology store code system, version and display text at time of use. |
| MD-08 | Only one draft per template and per code system. Publishing a code-system version supersedes the previous one; superseded versions stay searchable by version. |
| MD-09 | Doctor availability must fall inside the branch's working hours on that weekday and must not overlap another availability row of the same doctor on the same weekday (any branch). |
| MD-10 | Imports validate every row and either save all rows or none; the response lists row errors. |
| MD-11 | No clinical content is generated or seeded by the product. |

## 5. Permissions

| Key | Meaning | Default roles |
|---|---|---|
| `master:view` | View all masters | Every staff role (base view) |
| `master:edit` | Create, edit, deactivate organization masters | Owner, Hospital Admin |
| `tariff:edit` | Set tariffs at a scope | Owner, Hospital Admin, Branch Admin (own branch) |
| `schedule:edit` | Working hours, holidays, doctor availability | Owner, Hospital Admin, Branch Admin (own branch) |
| `clinical_template:edit` | Create and publish clinical templates | Owner, Hospital Admin, Department Head (own department) |
| `platform.terminology:edit` | Import and publish code systems | Super Admin |

Doctor profiles are edited with `user:edit` (they extend the staff profile).

## 6. Acceptance criteria

| # | Criterion |
|---|---|
| AC-01 | Every master can be created, listed, searched, edited and deactivated through API and web screens, within the user's scope. |
| AC-02 | Tariff resolution follows MD-02/MD-03 (tested with overlapping scopes, categories and dates). |
| AC-03 | Code systems: import into a draft, publish, search; published versions immutable; tenant search works; no terminology data is seeded. |
| AC-04 | Clinical templates: definitions validated, published versions immutable, preview renders every field type. |
| AC-05 | Doctor availability rules MD-09; holidays and hours stored per branch. |
| AC-06 | Numbering: format setting resolved branch → hospital → organization; numbers are gap-free per series. |
| AC-07 | Imports are all-or-nothing with row errors. |
| AC-08 | Browser test covers the main master-data flow. |
