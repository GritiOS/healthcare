# Phase 14C – Emergency department and medical records: Review Report

Date: 2026-12-13 · Design: [PHASE_14_IPD_NURSING.md](PHASE_14_IPD_NURSING.md) §11–§13 · Previous part:
[PHASE_14B_REVIEW.md](PHASE_14B_REVIEW.md)

## 1. Result

Part 14C is complete and ready for product-owner review. All acceptance criteria AC-C1 to AC-C7 pass. With it, Phase
14 (IPD, nursing and emergency) is fully built. Phase 15 (hospital operations) starts only after approval.

| Check | Result |
|---|---|
| Build, type-check, lint, formatting (5 packages, 3 web apps) | Pass |
| Module boundaries | Pass, 0 violations |
| Unit and integration tests | **468 passed (API 385, contracts 74, permissions 6, UI 3)** |
| New Phase 14C tests | 17 integration tests (`emergency.e2e.test.ts`); the isolation test covers the new insert-only `emergency_events`; the RBAC test counts the new Medical Records Officer template |
| Browser end-to-end tests (Playwright) | **23 passed (22 from Phases 04–14B, 1 new)** |
| OpenAPI | Regenerated: 418 paths (27 new) |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-C1 | Emergency registration | Known patient opens an `emergency` visit (in progress, no doctor) outside the monthly visit gauge; a second open case for the patient `409 emergency_open`; neither or both of patient and unknown `422`; a future arrival `422`; an unknown patient registered by a nurse as "Unknown male ~40 y (red shirt)" with a UHID and optional triage; registration and triage succeed with the visit limit at 0 and the subscription expired, while triage-scale set-up is refused | Pass |
| AC-C2 | Triage and board | Triage scale: duplicate code `409`, bad colour `422`, nurse `403`, inactive category refused; triage and re-triage kept in the history; stale `If-Match` `412`; board order untriaged → red → yellow → green; over-target flag; bays only from an emergency ward (inpatient bed `422`), a held bay `409`, the left bay goes to cleaning; admission into an emergency bay `422`; the IPD board omits bays; doctor assignment moves the case to under treatment; any doctor writes a note and orders on the emergency visit; cancellation then refused | Pass |
| AC-C3 | Dispositions | Nurse cannot dispose (`403`); admitted creates an IPD admission (source `emergency`, bed reserved) and finishes the visit, bay to cleaning; disposing twice `409`; referred with destination, discharged, death (before arrival `422`), LAMA (without acknowledgement `422`); disposed cases leave the open list; cancellation sets the visit entered in error | Pass |
| AC-C4 | MLC restrictions and audit | Receptionist cannot mark (`403`); doctor marks once (second `409`), amends only with a reason; the receptionist and the board see `isMlc` without details or reasons; the doctor sees them; the audit log holds `mlc_marked`, `mlc_amended` and exactly one `mlc_viewed` (only views with `mlc:access` count) | Pass |
| AC-C5 | File completeness, deficiencies, release log, legal hold | Checklist only for `mrd:manage`; doctors cannot list files (`403`); first check creates the file, later checks need `If-Match`; completion refused with an open deficiency and with an unsigned summary (`409 file_incomplete`), allowed once signed; no deficiency on a complete file; reopen needs a reason; the doctor sees and resolves their own deficiency (another doctor `404`, twice `409`); request logged, refused-without-note `422`, released once (`409` after), database update of the decision blocked; legal hold blocks a merge (`409`) until released | Pass |
| AC-C6 | Permissions, isolation, entitlement, merge | Emergency and records tables registered for patient merge; merging the unknown patient into the real record moves the case; another tenant gets `404`; `feature.module.emergency` off refuses the board (`403 entitlement-required`) | Pass |
| AC-C7 | Browser test | `e2e/tests/phase14c.spec.ts`: emergency ward added on Ward set-up → triage scale entered → unknown patient registered (brought by police) → triaged Immediate, bay E1, board shows him in the bay → doctor assigned → marked medico-legal → order on the emergency visit, which links back to the case → admitted to GW-1 → identified and merged with the real record, the case shows his name → checklist item added in Medical records. Screens in [phase14c-screens](phase14c-screens/) | Pass |

## 3. What was built

| Area | Delivered |
|---|---|
| Database (`0015_emergency_records.sql`) | See [DATABASE_DESIGN.md](../DATABASE_DESIGN.md) §6.15 |
| IPD module | `EmergencyService` (triage scale, register, board, triage, bay, doctor, status, MLC, disposition, cancel), `MedicalRecordsService` (checklist, files, deficiencies, requests); three controllers; bays via `WardsService.setBay`; admission from emergency |
| OPD module | Emergency visits (open, assign doctor, finish, cancel); OPD lists and the visit gauge exclude them |
| Patients | Legal hold (place, release, blocks merge); registration under `emergency:register` for unknown patients |
| Contracts | `emergency.ts`, `records.ts`; visit, ward, bed, admission and patient schemas extended |
| Web | Emergency board and case pages, Triage scale, Medical records (files, deficiencies, requests, checklist), file review, My record deficiencies; ward kind on Ward set-up; legal hold on the patient record; an emergency visit links to its case and is run from it |
| Permissions | See [ROLE_PERMISSION_MATRIX.md](../ROLE_PERMISSION_MATRIX.md) §24; new template Medical Records Officer |

## 4. Issues found during implementation and review

| # | Issue | Resolution |
|---|---|---|
| 1 | The column name `by` in the events table is a reserved word. | Renamed `recorded_by` (and `recorded_at`). |
| 2 | Branch admins could no longer grant the Receptionist role once it gained `emergency:register`. | Branch Admin holds `emergency:register` (a branch admin can grant only what they hold). |
| 3 | A medico-legal permission ending in `:view` would be given to support staff with time-limited access. | Named `mlc:access`. |
| 4 | The emergency visit page offered OPD actions (start, complete, advise admission). | The page hides them for emergency visits and links to the case. |
| 5 | Progress notes are inpatient-only; the integration test first used one on an emergency visit. | Emergency visits use the consultation note (as OPD); any doctor may write it. |
| 6 | A doctor resolving another doctor's deficiency got `404`, not `403`. | Kept: like other scope checks, the deficiency is not revealed. |
| 7 | The visit page had no way to find the case of an emergency visit. | The case list accepts `encounterId`. |

## 5. Choices taken (recommended options)

- Emergency and medical records live in the IPD module (shared wards, beds and admissions).
- Bays are beds of an emergency ward: they count toward `limit.beds`, are never offered for admission and go to
  cleaning when the patient leaves.
- An emergency visit starts in progress without a doctor; charges stay on it and are billed there; disposition is not
  blocked by payment.
- An admit disposition creates the admission directly under `emergency:dispose`.
- The triage scale is an organization master (`triage:configure`); no scale is shipped.
- Medical records is gated by the IPD feature; a file is complete with all items checked, no open deficiency and a
  signed discharge summary; deficiencies are resolved by the responsible doctor.
- Legal hold blocks merging only. Request decisions are set once.
- Unknown patients keep their temporary identity on the merged record (ER-02).
- A case can be cancelled as registered in error only before care is signed or ordered.

**Deviations from the design**

| # | Design | Built | Why |
|---|---|---|---|
| R14-43 | Referral with a letter | Destination and note only | No letter template; can follow with the print work |
| R14-44 | Permission `mlc:view` | `mlc:access` | Support access takes every `:view` permission |
| R14-45 | Checklist examples such as "all results reviewed" | The hospital enters its own items; the signed summary and draft documents are read from the record | No clinical content shipped |

## 6. Open decisions

| # | Decision | Owner |
|---|---|---|
| P14-1 · P14-2 · P14-3 | Death certificate, statutory MLC forms, consent and DAMA/LAMA wording. | Product owner (legal) |
| P14-4 | Trial plan bed limit (bays count toward it). | Product owner (pricing) |
| P13-1 · P13-2 | GST formats; statutory drug registers. | Product owner (tax, legal) |
| P11-1 · P12-1 | Schedule X and narcotics refused; PCPNDT Form F not built. | Product owner (legal) |
| D-15 | SMS/WhatsApp provider. | Product owner |

## 7. Next

Phase 15 – hospital operations, after approval of Part 14C.
