# Phase 06 – Master Data Management: Review Report

Date: 2026-12-11 · Reviewer: Claude · Scope: [PHASE_06_MASTER_DATA.md](PHASE_06_MASTER_DATA.md)

## 1. Result

**Ready for product-owner approval.** All acceptance criteria pass. As decided (D-08), the product ships **no
ICD-10 or drug data** and no clinical content (MD-11): the platform team imports a licensed list, and each
organization enters its own masters, prices and templates.

| Check | Result |
|---|---|
| Build, type-check, lint, formatting (5 packages, 2 web apps) | Pass |
| Module boundaries (201 modules) | Pass, 0 violations |
| Unit and integration tests | **201 passed** (API 168, contracts 24, permissions 6, UI 3) |
| New Phase 06 tests | 5 rule unit tests (tariff resolution, schedules), 10 master-data integration tests |
| Browser end-to-end tests (Playwright, real emails via Mailpit) | **12 passed** (8 from Phases 04–05, 4 new) |
| OpenAPI | Regenerated: 154 paths (58 new) |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-01 | Every master created, listed, searched, edited, deactivated within scope | `masters.e2e.test.ts` (AC-01: life cycle, unique/immutable codes, references, inactive refused, branch admin read-only), `phase06.spec.ts` | Pass |
| AC-02 | Tariff resolution MD-02/MD-03 | `rules.test.ts`; `masters.e2e.test.ts` (scopes, categories, scheduled change, past and duplicate starts refused) | Pass |
| AC-03 | Code systems: draft import, publish, search, immutability, tenant search, nothing seeded | `masters.e2e.test.ts` (AC-03, incl. direct-SQL update refused by trigger), `phase06.spec.ts` (admin import + tenant pick) | Pass |
| AC-04 | Templates validated, published versions immutable, preview renders every type | `masters.e2e.test.ts` (AC-04, incl. trigger), `phase06.spec.ts` (builder + preview) | Pass |
| AC-05 | Availability MD-09; hours and holidays per branch | `rules.test.ts`; `masters.e2e.test.ts` (outside hours, overlap, hours cannot shrink under availability) | Pass |
| AC-06 | Numbering formats resolved branch → hospital → organization; gap-free | `masters.e2e.test.ts` (hospital override, invalid format refused, rolled-back transaction consumes no number), `phase06.spec.ts` (preview) | Pass |
| AC-07 | Imports all or nothing with row errors | `masters.e2e.test.ts` (AC-07: services and prices) | Pass |
| AC-08 | Browser test of the main flow | `e2e/tests/phase06.spec.ts`: Super Admin publishes an ICD-10 list → owner adds specialty, category, service, price, linked diagnosis → branch hours, holiday, number preview → template designed, previewed, published | Pass |

Screens captured during the browser run: [`phase06-screens/`](phase06-screens/).

## 3. What was built

| Area | Delivered |
|---|---|
| Database (`0004_master_data.sql`) | See [DATABASE_DESIGN.md](../DATABASE_DESIGN.md) §6.4. Forced RLS and tenant foreign keys on every `app` table; triggers keep published code-system and template versions immutable |
| Masters module | Generic `MastersService` for eight masters; `TariffsService`, `DoctorsService`, `SchedulesService`, `TemplatesService`, `TerminologyService`, `ImportsService`; pure rules in `domain/rules.ts` |
| Numbering | `DocumentNumberService` reads `numbering.<type>` (branch → hospital → organization), picks the counter by series, formats `{SEQ:n} {YYYY} {YY} {MM} {FY} {HOSPITAL} {BRANCH}`; formats are validated so a restarting series always contains its period |
| Tenant screens | Master data hub and lists with search, status filter, create/edit, deactivate with reason; prices dialog; CSV import with row errors; code picker; Doctors (profile, availability); Clinical templates (builder, preview, versions); branch hours and holidays; numbering in Settings; department kind/specialty; branch type-change reason |
| Admin screens | Terminology: versions, CSV import in batches of 5,000, publish, discard drafts |
| Permissions | See [ROLE_PERMISSION_MATRIX.md](../ROLE_PERMISSION_MATRIX.md) §13 |

## 4. Issues found during implementation and review

| # | Severity | Issue | Fix |
|---|---|---|---|
| F-01 | Medium | Departments accepted an inactive (or unknown) specialty, breaking MD-04. Found by the new AC-01 test. | Departments service checks the specialty is active on create and on change. |
| F-02 | Medium | The settings page rendered every setting as a text box, which cannot edit the new object-valued numbering formats. | Numbering formats are excluded from the generic list and edited in a dedicated card with validation and a live preview. |
| F-03 | Low | `DocumentNumberService` was first registered in the core module, which cannot see `SettingsService`. | Registered in `SettingsModule`. |
| F-04 | Low | Branch type-change reason stayed in the form after reverting the type, which would have failed validation. | Field unregisters when hidden. |
| F-05 | Low | Code comments cited the wrong rule numbers (templates, imports). | Corrected to MD-06 and MD-10. |

## 5. Known limitations (accepted for this phase)

| Item | Plan |
|---|---|
| No ICD-10 / drug data | By decision D-08; import a licensed list in the admin console when available. |
| Leaves, schedule exceptions, slot generation | Phase 08 (appointments) builds slots from availability, holidays and leaves. |
| Package contents, investigation panels | Phase 12 (lab) and Phase 13 (billing). |
| Doctor availability across branches | Replacing a doctor's availability needs `schedule:edit` on every branch the doctor works in, so a branch admin cannot edit a doctor who also works elsewhere; an organization admin can. Revisit per-branch editing in Phase 08 if needed. |
| Doctor list shows staff email | Visible to staff with `master:view` inside the organization; to be reduced to name and registration if the product owner prefers. |
| Imports run in one request | 2,000 rows per file; larger lists are split in the browser by the user. |

## 6. Decisions needed

| # | Decision | Recommendation |
|---|---|---|
| D-11 | Plan prices and final limits | Enter prices in the admin console; no code change needed. |
| ADR-0017 | Free-tier hosting plan | Still awaiting confirmation (D-18 accepted). |
| Doctor email visibility | Show staff email in the doctor list to all staff? | Keep for now (internal staff); hide if preferred. |

## 7. Next phase

On approval: **Phase 07 – Patient management** (registration, UHID from the `numbering.patient` format, demographics,
consent, duplicate detection, patient categories from Phase 06).
