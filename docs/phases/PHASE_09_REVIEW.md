# Phase 09 – OPD & Consultation: Review Report

Date: 2026-12-12 · Reviewer: Claude · Scope: [PHASE_09_OPD.md](PHASE_09_OPD.md)

## 1. Result

Approved by the product owner on 2026-12-12. P9-1 taken as recommended: visits are counted and shown only; no
buffer or blocking until plan prices are set.

**Ready for product-owner approval.** All acceptance criteria pass. D-07 (a referral opens a new linked visit) and
R9-1 to R9-12 are implemented as written. Finished visits, issued bills, bill lines and payments are never edited:
corrections are cancellations, entries in error or voids with a reason. No record is deleted.

| Check | Result |
|---|---|
| Build, type-check, lint, formatting (5 packages, 3 web apps) | Pass |
| Module boundaries (257 modules) | Pass, 0 violations |
| Unit and integration tests | **287 passed** (API 238, contracts 40, permissions 6, UI 3) |
| New Phase 09 tests | Visit and billing rule unit tests, 17 OPD integration tests, Phase 08 queue test updated (seen is recorded by the visit), isolation test covers the insert-only bill lines, worker wiring test runs the day-end job |
| Browser end-to-end tests (Playwright) | **15 passed** (14 from Phases 04–08, 1 new) |
| OpenAPI | Regenerated: 234 paths (22 new) |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-01 | Visits from check-in and walk-in; OP-01 | `opd.e2e.test.ts` AC-01 (numbered visit with token, consultation fee posted, linked appointment, second open visit with the same doctor refused, price by patient category, visit counted in monthly usage) | Pass |
| AC-02 | Start, hold, resume, complete; only the assigned doctor | AC-02 (another doctor refused with 409 and the desk with 403, complete refused before start, follow-up date in the past refused, queue and appointment follow to completed and fulfilled) | Pass |
| AC-03 | Cancel, entered in error, reassign; final-status trigger | AC-03 (fee cancelled and token left, refused once started, reassign issues a new token and marks the old one transferred) | Pass |
| AC-04 | Referral | AC-04 (linked visit and token with the other doctor, fee from the chosen visit type, links shown both ways) | Pass |
| AC-05 | Fees, free follow-up, manual charges | AC-05 (free follow-up within `followUpDays` posts no fee, manual charge with 18% GST, `no_tariff`, cancel unbilled charge) | Pass |
| AC-06 | Bills, payments, receipts, immutability | AC-06 (part and full payment, distinct receipt numbers from the receipt series, `over_balance`, void same day, cancel unpaid bill returns charges, issued bill and lines unchanged in the database) | Pass |
| AC-07 | Pay before consult, day end, display board | AC-07 (`payment_required` until paid, unseen visits of earlier days cancelled "not seen", open visits listed, board shows tokens and doctor names only and returns 403 when the feature is off) | Pass |
| AC-08 | Permissions, isolation, read-only, merge | AC-08 (other organization 404, consultation and collection continue in read-only states, merge moves visits, charges, bills and payments; timeline labels) | Pass |
| AC-09 | Browser test | `e2e/tests/phase09.spec.ts`: register → walk-in with visit type and reason → display board → visit page → issue bill → cash payment → receipt print (no app menu) → My patients → start → complete with a review date → patient Visits tab | Pass |

Screens captured during the browser run: [`phase09-screens/`](phase09-screens/) (walk-in, display board, billed
visit, receipt, worklist, complete dialog, finished visit, patient visits).

## 3. What was built

| Area | Delivered |
|---|---|
| Database (`0007_opd_billing.sql`) | See [DATABASE_DESIGN.md](../DATABASE_DESIGN.md) §6.7. Forced RLS, tenant foreign keys, final-status triggers (issued bills may change only status, paid amount and cancellation fields), insert-only bill lines, no `DELETE` grants |
| OPD module | `EncountersService` (visit lifecycle, worklist, referral, reassignment, day end), `QueueDisplayService`, `OpdJobs` (worker, every 15 minutes); opened from the appointments module through a visit port, so appointments do not depend on OPD |
| Billing module (ADJ-05) | `ChargesService` (tariff price snapshot), `BillsService` (issue, cancel, collect, void, list); rules in `domain/rules.ts` (half-up GST per line, bill and visit billing status) |
| Usage | `monthly_visits` gauge: visits opened this month, excluding entered in error (D-12) |
| Web | Visits desk list and open-from-earlier-days view, My patients worklist, visit workspace (patient banner with allergies, reason, follow-up, referral, previous visits, billing card), Bills list with the day's collection by mode, bill and receipt print, waiting-room display board, patient Visits tab, visit links in the queue |
| Permissions | See [ROLE_PERMISSION_MATRIX.md](../ROLE_PERMISSION_MATRIX.md) §16 |
| Settings | `opd.payBeforeConsult`, `opd.freeFollowUpScope`, `opd.closeUnseenVisits`; `feature.queue_display` |

## 4. Issues found during implementation and review

| # | Severity | Issue | Fix |
|---|---|---|---|
| F-01 | High | Visits were not counted towards the plan's monthly visit limit (SUBSCRIPTION_MATRIX §5 says each visit counts). | `monthly_visits` usage gauge from the visits table; tested. |
| F-02 | Medium | The queue's manual "Seen" would close a token whose visit was still open with the doctor. | For a token with a visit, "Seen" is recorded when the doctor completes the visit; the button is hidden and the API answers 409. Phase 08 test updated. |
| F-03 | Medium | Walk-in dialog: if it opened before the day's doctor list loaded, no doctor was selected and "Issue token" stayed disabled. | The first doctor is used until one is chosen. Found by the browser test. |
| F-04 | Medium | After starting a consultation from the worklist, an already-open visit page kept showing "Waiting for doctor". | Worklist and queue actions refresh the cached visit. Found by the browser test. |
| F-05 | Low | Migration re-created two tenant indexes that already existed. | Removed; migration dry-run in a rolled-back transaction before applying. |
| F-06 | Low | The receipt header showed a stray separator when the hospital has no GSTIN. | Fixed. |

## 5. Known limitations (accepted for this phase)

| Item | Plan |
|---|---|
| Clinical notes, vitals, diagnoses, orders | Phase 10 (R9-12); the workspace shows a placeholder. |
| Bills and receipts print as HTML pages | PDF with Phase 11 document generation (R9-11). |
| Discounts, refunds, credit notes, advances, billing reports, insurance | Phase 13 (ADJ-05). A paid bill cannot be cancelled in Phase 09; a same-day payment can be voided first. |
| Monthly visit limit never blocks | The over-limit buffer is not set (decision below). |
| The day-end job loops over every active organization | As for the Phase 08 jobs; per-organization queues in Phase 16 scale work. |
| Display board needs a signed-in browser | A board-only device login is a later option; the page shows no patient data. |

## 6. Decisions needed

| # | Decision | Recommendation |
|---|---|---|
| D-11 | Plan prices and final limits | Enter in the admin console; no code change needed. |
| P9-1 | Monthly visit limit: buffer before new non-emergency visits are refused (SUBSCRIPTION_MATRIX §3.3) | Count and warn only until prices are set; then a buffer of 10% of the plan limit. Blocking a waiting patient is a commercial choice, so it stays off until you decide. |
| P9-2 | `feature.queue_display` on Starter | On for every plan by default; can be turned off for Starter in the admin console ("basic queue" in the matrix). |
