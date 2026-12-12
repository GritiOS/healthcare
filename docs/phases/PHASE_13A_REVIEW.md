# Phase 13A – Billing completion: Review Report

Date: 2026-12-12 · Reviewer: Claude · Scope: [PHASE_13_BILLING_PHARMACY.md](PHASE_13_BILLING_PHARMACY.md) §3–§7
(part 13A; pharmacy, stock and purchase follow in 13B)

## 1. Result

Approved by the product owner on 2026-12-12. P13-1 and P13-2 stay open as tax and legal items.

All acceptance criteria AC-A1 to AC-A9 pass. R13-1 to R13-13 are implemented as written; the clarification about
who advises orders on a direct visit is recorded in R13-8. Two decisions stay open as tax and legal items: **P13-1**
(GST invoice and credit-note format, numbering, HSN/SAC, e-invoicing) and **P13-2** (Schedule H/H1/narcotic
registers, which concerns 13B).

Issued bills are never edited (OP-08). Every correction is a credit note, a refund or a cancellation with a reason;
a bill with payments or credit notes can no longer be cancelled. Credit notes, deposits, refunds, closings and
payouts are records of their own with numbers, users and times; voids keep the record and mark it void. Money
amounts are integers in paise throughout; no tax rate is shipped (rates come from the organization's tax codes).

| Check | Result |
|---|---|
| Build, type-check, lint, formatting (5 packages, 3 web apps) | Pass |
| Module boundaries | Pass, 0 violations |
| Unit and integration tests | **374 passed (API 303, contracts 62, permissions 6, UI 3)** |
| New Phase 13A tests | 8 billing rule unit tests (discount spread, tax, balances, status, credit tax and payer part, share), 15 integration tests (`billing.e2e.test.ts`), schema drift check covers the new tables |
| Browser end-to-end tests (Playwright) | **19 passed (18 from Phases 04–12, 1 new)** |
| OpenAPI | Regenerated: 316 paths (27 new) |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-A1 | Discounts | `billing.e2e.test.ts` AC-A1 (10% limit spread over lines, tax on the discounted value, reason stored and on the PDF; above the limit 422; approval requested, approved by another person, used once, second use refused; approver gives a larger discount directly; own request cannot be decided) | Pass |
| AC-A2 | Credit notes | AC-A2 (per-line partial credit on a paid bill, tax reversed in proportion, `…/CN/…` numbering, PDF, refund of the difference; more than is left refused; full credit and refund instead of cancelling a paid bill, charges stay billed; same-day cancel when nothing was refunded) | Pass |
| AC-A3 | Refunds and deposits | AC-A3 (deposit received and numbered, applied to a bill, balance, refund of the balance up to the unused amount, same-day void; void of a used deposit refused) | Pass |
| AC-A4 | Payer share | AC-A4 (coverage chosen, patient and payer shares and balances, payer payment separately, credit note split between the shares) | Pass |
| AC-A5 | Direct visit | AC-A5 (direct visit with a referring doctor, no doctor or token; order advised by the desk user with the referring doctor shown; collection, result, verification; bill; reassign refused; close; lab report printed) | Pass |
| AC-A6 | Day-end closing and reports | AC-A6 (cashier totals by mode, expected cash, closing with the counted cash and difference, second closing 409, voids and new money refused after closing; seven reports on screen and as CSV with the formula guard; outstanding with age in days; GST summary by rate and SAC/HSN; CSV export audited) | Pass |
| AC-A7 | Revenue share | AC-A7 (rules by service, category and all, most specific wins; accrual on bill issue; reversal on credit note and on cancellation; statement and balance; payout and void; the doctor's own statement, others refused) | Pass |
| AC-A8 | Permissions, isolation, entitlements, read-only, merge, timeline | AC-A8 (role checks, other organization 404; `feature.billing.advanced` and `feature.revenue_share` off refuse deposits, payer share, direct visits and revenue share while basic billing works; read-only subscription: payments, credit notes, refunds and closing work, new deposits, approval requests and rules refused; merge registry includes the new tables; timeline resource types registered) | Pass |
| AC-A9 | Browser test | `e2e/tests/phase13a.spec.ts`: receptionist opens a direct visit with a referring doctor and adds two charges → receives a ₹500 deposit → requests a ₹300 discount approval (above the 10% limit) → the owner approves it → bill issued with the approved discount → ₹500 from the deposit and ₹700 cash → the owner issues a ₹400 partial credit note and refunds it → the receptionist closes the day with ₹1,200 counted → collection and credit-note reports, CSV download | Pass |

Screens: [`phase13a-screens/`](phase13a-screens/) (cash desk with an approval request, issue-bill dialog with
discount, visit bill with credit note and refund, closed day, finance report).

## 3. What was built

| Area | Delivered |
|---|---|
| Database (`0011_billing_completion.sql`) | See [DATABASE_DESIGN.md](../DATABASE_DESIGN.md) §6.11 |
| Billing module | `BillsService` (discount check and spread, payer share, issue, cancel rules, collection by share, deposit payments, voids), `CreditNotesService`, `MoneyService` (deposits and refunds), `DiscountsService`, `ClosingsService`, `ReportsService` (seven reports, CSV), `RevenueShareService` (rules, accruals, statements, payouts), `CashDay` (business date and closed-day guard), PDFs for credit notes, deposit receipts and refund vouchers; merge and timeline registration |
| OPD module | Direct visits (create, close), nullable doctor, reassign refused for direct visits, consultation charge attributed to the visit doctor, issue-bill body |
| Orders and diagnostics | Direct-visit orders advised by the placing user, charges without an attributed doctor, referring doctor on orders and printed as "Referred by" on lab reports |
| Contracts | `billing.ts` (approvals, credit notes, deposits, refunds, closings, reports, revenue share); bill, payment, visit and order schemas extended |
| Web | Issue-bill dialog (discount, approval, payer), credit note, refund, pay-from-deposit and payer-payment on the visit; Cash & deposits, Finance reports, Revenue share and My revenue share pages; direct visits on the Visits page; bill print shows discount, credit notes, refunds and payer share |
| Permissions | See [ROLE_PERMISSION_MATRIX.md](../ROLE_PERMISSION_MATRIX.md) §20 |
| Settings | `numbering.credit_note`, `numbering.refund`, `numbering.deposit`, `billing.discountLimitPercent` (default 10%) |

## 4. Issues found during implementation and review

| # | Issue | Resolution |
|---|---|---|
| 1 | A check `payer_paid ≤ payer share − credited payer part` refused credit notes on bills whose payer had already paid. | Changed to `payer_paid ≤ payer share`; the refund due covers the difference. The unreleased migration was corrected in place. |
| 2 | A planned check `paid ≤ net total` would have blocked the state between a credit note and its refund. | Not added; refunds are limited by the refund due instead. |
| 3 | Revenue-share organization checks called an access chain that does not exist for the organization. | Removed; rules are organization data guarded by `revenue_share:manage`, payouts by the hospital scope. |
| 4 | Two patient pickers on one page (Cash & deposits) shared a radio group and unchecked each other. | Each picker has its own group (found by the browser test). |
| 5 | A direct visit showed "Waiting for doctor". | Shown as "Open". |
| 6 | The database isolation test tried to update the new insert-only tables (`credit_note_lines`, `cash_closings`, `revenue_share_accruals`). | Listed with the other append-only tables; isolation still checked by reading. |
| 7 | The Phase 09 browser test expected "Issue bill" to issue at once; it now opens the dialog. | Test updated. |
| 8 | The Phase 08 browser test cannot find a free slot when run between 23:45 and midnight IST (the test doctor's day ends at 23:45). Pre-existing, time-of-day only; passes at any other time. | Noted, not changed. |
| 9 | The web hid payment, credit-note, refund and closing actions in read-only states although the API allows them (R13-13). | Added to the read-only allow-list in `packages/ui`. |

## 5. Choices taken (recommended options)

- A closed cash day blocks the cashier from recording or voiding money for that day at that branch; another
  cashier can still take money. Reopening a day is not offered (a correction is a credit note or refund next day).
- Discount approvals lapse at the end of the day and are listed for 7 days.
- Credit notes can be cancelled only on the day of issue and only if nothing was refunded since.
- Revenue share accrues on the value before tax after discount; fixed-amount rules pay per unit.
- Finance reports cover at most 366 days per run.
- The Receptionist role holds discount (within the limit), deposits and day-end, but not credit notes or refunds;
  Billing Executive, Branch Admin and Accountant issue those.

## 6. Open decisions

| # | Decision | Owner |
|---|---|---|
| P13-1 | GST invoice and credit-note contents and numbering, MRP-inclusive pricing, HSN/SAC, e-invoicing applicability — to be confirmed by a tax professional. All are configuration today. | Product owner (tax, legal) |
| P13-2 | Schedule H, H1 and narcotic registers (13B). | Product owner (legal) |
| P12-1 | PCPNDT Form F not built. | Product owner (legal) |
| P11-1 | Schedule X and narcotic medicines refused on e-prescriptions. | Product owner (legal) |
| D-11 | Plan defaults: `feature.billing.advanced`, `feature.revenue_share` (and `feature.module.pharmacy` in 13B) enabled by default until plan limits are set. | Product owner (pricing) |
| D-15 | SMS/WhatsApp provider. | Product owner |

D-05 was taken as recommended for 13B: over-the-counter retail sales are allowed; the drug licence is the
organization's responsibility.

## 7. Next

After approval: part 13B – pharmacy, stock core and procurement core (migration `0012`), reviewed in
`PHASE_13B_REVIEW.md`.
