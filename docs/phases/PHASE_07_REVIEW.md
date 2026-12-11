# Phase 07 – Patient Management: Review Report

Date: 2026-12-11 · Reviewer: Claude · Scope: [PHASE_07_PATIENTS.md](PHASE_07_PATIENTS.md)

## 1. Result

**Ready for product-owner approval.** All acceptance criteria pass. Decisions P7-1 to P7-4 are implemented as chosen
(storage interface, minimal fields + unknown patient, detect + merge + unmerge, organization notice + recorded answer).
Aadhaar is not stored, no patient record is deleted, and no clinical content is shipped.

| Check | Result |
|---|---|
| Build, type-check, lint, formatting (5 packages, 2 web apps) | Pass |
| Module boundaries (218 modules) | Pass, 0 violations |
| Unit and integration tests | **222 passed** (API 189, contracts 24, permissions 6, UI 3) |
| New Phase 07 tests | 4 rule unit tests (estimated birth date, identifiers, duplicate score, content sniffing), 1 storage test (encryption, no overwrite, path escape), 16 patient integration tests |
| Browser end-to-end tests (Playwright) | **13 passed** (12 from Phases 04–06, 1 new) |
| OpenAPI | Regenerated: 181 paths (27 new) |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-01 | Registration (exact/estimated birth date, unknown patient), UHID, edits with locking and audit | `patients.e2e.test.ts` (AC-01: UHID format, estimated date, unknown → identified, stale `If-Match` 412, immutable UHID by trigger) | Pass |
| AC-02 | Search by UHID, merged UHID, mobile, identifier, name; no PHI in URLs | `patients.e2e.test.ts` (AC-02), `phase07.spec.ts` (search, merged UHID) | Pass |
| AC-03 | Duplicate warning and confirmation; identifier uniqueness; Aadhaar refused | `rules.test.ts`; `patients.e2e.test.ts` (AC-03: 409 with candidates, audited override, duplicate ABHA refused, 12-digit value refused) | Pass |
| AC-04 | Clinical summary PT-06 | `patients.e2e.test.ts` (AC-04: "no known allergies" refused with active allergies, entered in error final by trigger) | Pass |
| AC-05 | Documents on both drivers, type check, size limit, entered in error, usage, visibility | `storage.test.ts`; `patients.e2e.test.ts` (AC-05: local and S3-compatible, spoofed type, 10 MB → 422, limit block and 90 % warning, uploader-only retraction, other hospital hidden) | Pass |
| AC-06 | Privacy notice versions and consent | `patients.e2e.test.ts` (AC-06: one draft, publish retires previous, published immutable, consent needs a published notice, decline recorded) | Pass |
| AC-07 | Merge and unmerge PT-09 | `patients.e2e.test.ts` (AC-07: rows moved and restored, both branches needed, merged patient read-only, unmerge refused after a chained merge, timeline) | Pass |
| AC-08 | PHI view logging, tenant isolation, permissions | `patients.e2e.test.ts` (AC-08: `patient.viewed` / `patient.document_viewed`, other tenant 404, role checks) | Pass |
| AC-09 | Browser test of the main flow | `e2e/tests/phase07.spec.ts`: sign-up → publish notice → register → duplicate warning and confirm → allergy → document upload → consent → merge → timeline → merged-UHID search | Pass |

Screens captured during the browser run: [`phase07-screens/`](phase07-screens/) (privacy notice, search, duplicate
warning, clinical summary, documents, consent, merge dialog, timeline).

## 3. What was built

| Area | Delivered |
|---|---|
| Database (`0005_patients.sql`) | See [DATABASE_DESIGN.md](../DATABASE_DESIGN.md) §6.5. Forced RLS and tenant foreign keys; triggers keep UHID, finalized summary entries, published notices, consents and retracted documents immutable; no `DELETE` grant on patient data |
| Storage platform | `FileStorage` over a `BlobDriver` interface: local disk (atomic, never overwrites) or S3-compatible (`If-None-Match`); AES-256-GCM with the key bound as associated data |
| Patients module | `PatientsService` (register, search, duplicates, edits), `SummaryService`, `DocumentsService`, `PrivacyService`, `MergeService` with a `PatientLinkRegistry` for later phases; pure rules in `domain/rules.ts` |
| Web | Patients search, registration with live duplicate check, patient record tabs (overview, clinical summary, documents, privacy consent, timeline), edit and merge dialogs, Privacy notice editor |
| Permissions | See [ROLE_PERMISSION_MATRIX.md](../ROLE_PERMISSION_MATRIX.md) §14 |
| Deployment | `files` volume and `STORAGE_*` / `S3_*` settings in the compose file and `.env.example` ([DEPLOYMENT_STRATEGY.md](../DEPLOYMENT_STRATEGY.md) §2) |

## 4. Issues found during implementation and review

| # | Severity | Issue | Fix |
|---|---|---|---|
| F-01 | High | The first local driver used `rename`, which silently replaces an existing file — a document could be overwritten. | Writes go to a temporary file and are published with `link`, which fails if the target exists. |
| F-02 | Medium | Migration failed: medicines had no `(tenant_id, id)` unique key for the composite foreign key from current medications. | Added `ux_medicines_tenant_id_id`. |
| F-03 | Medium | An oversized upload returned a generic 400 from the upload middleware. | `ProblemFilter` maps it to `422` with `file` / `too_large`, shown next to the file field. |
| F-04 | Low | Integration tests registered look-alike names and tripped duplicate detection. | Tests use random distinct names; detection itself unchanged. |
| F-05 | Low | Ambiguous "Date of birth" label (radio and field) and a React warning on native inputs. | Radio renamed "Exact date"; accessibility attributes passed explicitly. |

## 5. Known limitations (accepted for this phase)

| Item | Plan |
|---|---|
| Storage usage is counted after the database commit | If the commit fails after the file is written, an orphan encrypted file may remain; the nightly reconciliation specified in [SUBSCRIPTION_MATRIX.md](../SUBSCRIPTION_MATRIX.md) (not yet scheduled) and an orphan-file cleanup job are planned with Phase 16 operations. |
| S3 driver tested with SeaweedFS | The MinIO image is no longer on Docker Hub; SeaweedFS's S3 API is used for the test. Recheck against the chosen production store. |
| Every record and document view is audited | Audit volume grows with use; the timeline hides view events. Retention per [SECURITY_COMPLIANCE.md](../SECURITY_COMPLIANCE.md). |
| No scanning of uploaded files for malware | Only PDF and images are accepted, checked by content; antivirus scanning with production hosting. |
| Patient portal login, appointments | Phase 08. Clinical encounters link to patients from Phase 09 and register with the merge service. |
| Insurance claims | Coverage details only; claims in Phase 13. |
| ABHA (ABDM) verification | Numbers are stored and format-checked only; ABDM integration in Phase 16. |

## 6. Decisions needed

| # | Decision | Recommendation |
|---|---|---|
| D-11 | Plan prices and final limits (incl. storage) | Enter in the admin console; no code change needed. |
| Doctor email visibility | Show staff email in the doctor list to all staff? | Keep for now (internal staff). |
| Receptionist merge | Receptionists cannot merge by default (deviation from §5 of the role matrix) | Keep with Branch Admin; grant through a custom role if needed. |

## 7. Next phase

On approval: **Phase 08 – Appointment management** (slots from availability, holidays and leaves; booking by
reception, walk-in and online; tokens and queue; reminders through the first notification channel).
