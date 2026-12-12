# Phase 09 – OPD & Consultation

Status: **Done** (approved 2026-12-12) · Date: 2026-12-12 · Roadmap row 09 · Modules: F (OPD), Encounter core, Charge service and
basic OPD bill/receipt (ADJ-05)

## 1. Objective

Turn every check-in or walk-in into a **visit** (an Encounter of type OPD), run it from arrival through consultation
to completion, let doctors work from their own worklist, show waiting tokens on a display board, and collect the
consultation fee with a numbered bill and receipt. Clinical documents (complaints, vitals, examination, notes, sign
and amend) are Phase 10; diagnosis and prescription are Phase 11. The consultation workspace built here is the frame
they plug into.

## 2. Decisions

| # | Decision |
|---|---|
| — | Phase 08 approved 2026-12-12. Routine choices follow the recommended option (product-owner instruction). |
| D-07 | **Same-day cross-referral creates a new visit linked to the original** (recommended option in PHASE_02_VALIDATION). Each doctor has their own visit, token, documents and charge; the link shows on both. |

Recommended options taken (routine):

| # | Choice |
|---|---|
| R9-1 | Encounter status, queue status and billing status stay separate (PATIENT_WORKFLOW.md §1). Billing status on a visit is derived: none, unbilled, billed, partially paid, paid. |
| R9-2 | Only the visit's assigned doctor runs the consultation. Another doctor takes over after the desk reassigns the visit (allowed before the consultation starts). |
| R9-3 | The consultation fee is posted automatically from the visit type's billed service (Phase 06), priced by tariff resolution (organization → hospital → branch, patient category) at check-in. Without a visit type, service or tariff, no charge is posted and the desk can add one. |
| R9-4 | Free follow-up: if the patient had a finished visit with the same doctor (or department, setting) whose visit type has `followUpDays`, a new visit within that window is marked a free follow-up and no consultation fee is posted. The desk can still add the charge. |
| R9-5 | Tariff amounts are before tax. Tax is added per line from the service's tax code (rate snapshot on the line). Consultations normally have no tax code. |
| R9-6 | Bills are issued (numbered) at once from unbilled charges; there are no draft bills in this phase. An issued bill is never edited. An unpaid bill can be cancelled with a reason; its charges become unbilled again. Refunds and credit notes are Phase 13. |
| R9-7 | Payment modes: cash, card, UPI, bank transfer, other (reference required except cash). A payment cannot exceed the balance. A payment can be voided the same day with a reason (wrong entry); the receipt stays, marked void. |
| R9-8 | Pay-before-consult is a branch setting (`opd.payBeforeConsult`, off by default). When on, the consultation cannot start while the visit has unbilled or unpaid charges. |
| R9-9 | Visits never seen by a doctor (status *arrived*) on an earlier day are cancelled by the day-end job with reason "not seen" (setting `opd.closeUnseenVisits`, on by default). Visits in progress or on hold are never closed automatically; they appear on the **Open visits** list. |
| R9-10 | The queue display board shows token numbers and doctor names only, never patient names. It runs in a signed-in staff browser (full-screen page) and is a subscription feature (`feature.queue_display`, enabled by default; plans may turn it off). |
| R9-11 | Bill and receipt print as an HTML print page (organization, hospital legal name, GSTIN, address). PDF rendering arrives in Phase 11 (ADJ-08). |
| R9-12 | The workspace shows the Phase 07 clinical summary (allergies, medications, histories) with edit links, the reason for visit, previous visits, follow-up and referral. Vitals move with the other clinical documents to Phase 10, as the roadmap places them. |

## 3. Scope

1. **Encounter core** (`app.encounters`): number from `numbering.visit`; type `opd`; organization, hospital, branch
   (branch type snapshot, Phase 06 note), department, assigned doctor, patient, appointment, queue entry, visit type,
   category (new/follow-up), free follow-up link, source (appointment, walk-in, referral), referral link, reason for
   visit, status with timestamps, cancel reason, follow-up decision (none or date + advice).
2. **Visit creation**: appointment check-in (Phase 08) and walk-in tokens create the visit in the same transaction and
   link the queue entry. Desk can also create a visit for a patient directly (token issued).
3. **Status**: arrived → in progress (doctor starts) ⇄ on hold (sent for tests) → finished (doctor completes, follow-up
   decision recorded). Arrived → cancelled (left before consultation, with reason). Arrived → entered in error (wrong
   patient or duplicate, with reason). Finished, cancelled and entered in error are final (database trigger).
4. **Queue link**: starting the consultation calls the patient (queue *called*), completing the visit completes the
   queue entry, cancelling marks it *left*. Reassigning issues a new token for the new doctor and marks the old entry
   *transferred*. Finishing a visit fulfils its appointment.
5. **Doctor worklist**: the signed-in doctor's visits for today (waiting, in consultation, on hold, done) with start,
   resume and open actions.
6. **Consultation workspace**: patient banner (UHID, age, sex, allergies), clinical summary, reason for visit,
   previous visits, hold/resume, refer (D-07), follow-up (date and advice, or none; booking link to Appointments),
   complete. Placeholders name what Phase 10–11 add.
7. **Front desk – Visits**: today's visits by branch with status, doctor, token and billing status; cancel,
   reassign, mark entered in error, open billing. **Open visits** list for earlier days.
8. **Charge service** (`app.charges`): consultation charges (automatic) and manual charges from active services
   priced by tariff; unbilled → billed; unbilled charges can be cancelled with a reason. Later phases post to it.
9. **Bills and receipts** (`app.bills`, `app.bill_lines`, `app.payments`): bill from a visit's unbilled charges
   (number from `numbering.bill`), payment with receipt number (`numbering.receipt`), cancel unpaid bill, void
   payment, print views.
10. **Queue display board**: per branch, optionally per doctor; now calling and next tokens; refreshes every 10 s.
11. **Day-end job** (worker, every 15 minutes): R9-9.
12. Patient record: Visits tab, visit and billing events in the timeline. Patient merge moves visits, charges, bills
    and payments.

Deferred: vitals, notes and clinical documents (Phase 10); diagnosis, prescription, orders, PDF (Phase 11);
discounts, refunds, credit notes, advances, day-end cash closing, billing reports (Phase 13); IPD/ER encounters
(Phase 14); public display without staff sign-in (later, if wanted).

## 4. Rules

| # | Rule |
|---|---|
| OP-01 | A patient has at most one open visit (arrived, in progress, on hold) per doctor per day. |
| OP-02 | Only the assigned doctor starts, holds, resumes, refers from and completes a visit (R9-2); actions need `consultation:conduct` at the branch. |
| OP-03 | Completing needs a follow-up decision (none, or a date not in the past with optional advice). |
| OP-04 | Cancellation and entered-in-error need a reason and are allowed only before the consultation starts. Final visits cannot change (trigger); only `patient_id` may move on merge. |
| OP-05 | Reassignment only while arrived; the new doctor must be an active prescriber at the branch; a new token is issued. |
| OP-06 | Referral (D-07) from an in-progress, on-hold or finished visit of today creates a linked visit for another doctor at the same branch with its own token; the consultation fee follows the chosen visit type. |
| OP-07 | Prices come from tariff resolution at charge time and are stored on the charge; tariff changes never alter existing charges or bills. |
| OP-08 | Issued bills and their lines are never updated; cancellation is a status change with reason, allowed only with no valid payments. Payments are never updated except to void them (same day, reason). |
| OP-09 | Bill and receipt numbers are gap-free within their series (numbering service, same transaction). |
| OP-10 | Pay-before-consult (R9-8). |
| OP-11 | Read-only subscription states (AP-11): check-in, visits, consultation, billing and payments continue (open encounters can be completed; billing can collect payments). |
| OP-12 | The display board and its API return token numbers, doctor names and status only. |

## 5. Permissions

| Key | Meaning | Default roles |
|---|---|---|
| `encounter:view` | Visits, worklist, workspace (read), display board | Branch Admin, Department Head, Receptionist, Doctor, Nurse, Lab Technician, Radiologist, Pharmacist, Billing Executive |
| `encounter:manage` | Create visits at the desk, cancel, reassign, entered in error | Branch Admin, Receptionist |
| `consultation:conduct` | Start, hold, resume, refer, follow-up, complete | Doctor |
| `bill:view` | Charges, bills, payments, print | Branch Admin, Receptionist, Billing Executive, Accountant |
| `charge:create` | Add and cancel unbilled charges | Branch Admin, Receptionist, Billing Executive |
| `bill:create` | Issue bills | Branch Admin, Receptionist, Billing Executive |
| `payment:collect` | Record payments, receipts | Branch Admin, Receptionist, Billing Executive |
| `bill:cancel` | Cancel unpaid bills, void payments | Branch Admin, Billing Executive |

Hospital Owner and Hospital Admin hold all of them. Check-in and walk-in keep their Phase 08 permissions
(`appointment:book`, `queue:manage`).

## 6. Settings and entitlements

| Key | Default | Meaning |
|---|---|---|
| `opd.payBeforeConsult` | false | R9-8 |
| `opd.freeFollowUpScope` | `doctor` | `doctor` or `department` (R9-4) |
| `opd.closeUnseenVisits` | true | R9-9 |
| `feature.queue_display` | enabled | R9-10 |
| `limit.monthly_visits` (Phase 05) | per plan | Every visit opened this month counts, except visits marked entered in error (D-12). Soft limit: shown on the Subscription page; Phase 09 never blocks a visit, because the over-limit buffer has not been set (§6 of the review) |

## 7. Acceptance criteria

| # | Criterion |
|---|---|
| AC-01 | Check-in and walk-in create a numbered visit linked to the appointment and token; OP-01. |
| AC-02 | Start, hold, resume, complete with follow-up; queue and appointment follow; only the assigned doctor (OP-02, OP-03). |
| AC-03 | Cancel, entered in error and reassign rules and final-status trigger (OP-04, OP-05). |
| AC-04 | Referral creates a linked visit with its own token (OP-06). |
| AC-05 | Consultation fee from tariff and patient category; free follow-up; manual charge; cancel unbilled charge. |
| AC-06 | Bill, partial and full payment, receipt numbers, overpayment refused, cancel unpaid bill, void payment, issued bill immutable (OP-07…OP-09). |
| AC-07 | Pay-before-consult; day-end job; display board without patient data and behind the feature. |
| AC-08 | Permissions, tenant isolation, read-only subscription, merge moves visits and bills. |
| AC-09 | Browser test: walk-in → visit → bill and pay → doctor worklist → consultation → complete with follow-up → receipt print; display board. |
