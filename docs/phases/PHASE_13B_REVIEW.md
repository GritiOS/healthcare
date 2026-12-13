# Phase 13B – Pharmacy, stock and purchase: Review Report

Date: 2026-12-13 · Design: [PHASE_13_BILLING_PHARMACY.md](PHASE_13_BILLING_PHARMACY.md) · Previous part:
[PHASE_13A_REVIEW.md](PHASE_13A_REVIEW.md)

## 1. Result

Part 13B is complete and ready for product-owner review. All acceptance criteria AC-B1 to AC-B7 pass. With 13A
already approved, this completes Phase 13.

Approved by the product owner on 2026-12-13. P13-1 and P13-2 stay open as tax and legal items.

| Check | Result |
|---|---|
| Build, type-check, lint, formatting (5 packages, 3 web apps) | Pass |
| Module boundaries | Pass, 0 violations |
| Unit and integration tests | **397 passed (API 318, contracts 70, permissions 6, UI 3)** |
| New Phase 13B tests | 2 inventory rule unit tests (tax on purchase lines, prescribed units), 13 integration tests (`pharmacy.e2e.test.ts`), schema drift and isolation checks cover the new tables |
| Browser end-to-end tests (Playwright) | **20 passed (19 from Phases 04–13A, 1 new)** |
| OpenAPI | Regenerated: 343 paths (27 new) |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-B1 | Stores, vendors, reorder levels; purchase order with approval; goods receipt with batches; purchase return | `pharmacy.e2e.test.ts`: stores, vendors and reorder levels only for `store:manage` (duplicate store code 409); purchase order draft → submitted → approved by the Inventory Manager, PDF refused for drafts; received in two parts (partly received, then closed), never more than ordered, expired batch and duplicate vendor invoice refused, a repeat batch number must match expiry, MRP and tax; free quantity in stock; return to the vendor at the purchase rate; self-approval refused when `purchase.allowSelfApproval` is off | Pass |
| AC-B2 | Dispensing from the queue | Queue of signed prescriptions; first-expiry-first-out across two batches; partial dispensing keeps the prescription in the queue as partly dispensed; substitute and more than prescribed refused without a reason; pharmacy bill numbered `…/PH/…` at MRP with the tax worked back; payment; closing the rest with a reason removes it from the queue | Pass |
| AC-B3 | Counter sale | Walk-in customer with name and phone; Schedule H and H1 refused without a prescription or prescriber, sold with one; narcotic refused; expired and blocked batches never sold (`stock` error with the available quantity); 3 × ₹9 at 5% discount = ₹22.90 + ₹2.75 tax| Pass |
| AC-B4 | Returns, adjustments, ledger | Return of 2 of 4 units: credit note ₹16.07 + ₹1.93, stock back to the batch; damaged units returned then written off; refund of the amount due; count corrections and damage write-offs with reasons, below zero refused; every batch quantity equals the sum of its ledger | Pass |
| AC-B5 | Alerts and reports | Expired, near-expiry and below-reorder alerts; all seven stock reports as JSON and CSV (stock, ledger, expiry, reorder, sales, purchases, H1 register with prescriber); CSV export audited | Pass |
| AC-B6 | Permissions, isolation, entitlement, read-only | Role checks per endpoint; another organization's store and batch 404; `feature.module.pharmacy` off refuses every pharmacy endpoint while OPD billing works; read-only subscription refuses sales, receipts and adjustments but allows returns, refunds and blocking a batch; insert-only tables have no update grant | Pass |
| AC-B7 | Browser test | `e2e/tests/phase13b.spec.ts`: the owner adds a store and a vendor, receives Dolo and Cetzine without a PO → the pharmacist dispenses a signed prescription, Dolo for the out-of-stock Crocin with a reason → ₹35 collected → 2 Cetzine returned and ₹6 refunded → the stock report shows 40 and 17 left, CSV download, and the batch ledger shows receipt, sale and return. Screens in [phase13b-screens](phase13b-screens/) | Pass |

## 3. What was built

| Area | Delivered |
|---|---|
| Database (`0012_pharmacy_stock.sql`) | See [DATABASE_DESIGN.md](../DATABASE_DESIGN.md) §6.12 |
| Inventory module (stock and procurement cores, ADJ-10) | `StoresService` (stores, vendors, reorder levels), `StockService` (batches, FEFO allocation with row locks, posting with the below-zero guard, ledger, alerts, blocking), `PurchasingService` (orders, approval, receipts, returns), `AdjustmentsService`, `StockReportsService` (seven reports, CSV), purchase-order PDF; shared `PharmacyController` with the entitlement check |
| Pharmacy module | `PharmacyService`: queue, prescription view with dispensed units and stock, closure, sales (prescription, registered patient or walk-in; schedule, substitute and excess rules), sales list, customer returns |
| Billing module | Pharmacy bills (`issuePharmacy`: MRP with tax included, discount spread over the gross), returns through credit notes in proportion with quantities and the damaged flag, nullable patient and visit on bills, payments, credit notes and refunds; visit billing and revenue share ignore pharmacy bills; bill PDF handles walk-in customers |
| Contracts | `inventory.ts`, `pharmacy.ts`; bill schemas extended |
| Web | Pharmacy (queue, dispense dialog, counter sale, today's bills with payment, return, refund, PDF), Stock (alerts, stock by medicine, batches, ledger, adjust, block and unblock, reorder level), Purchasing (orders, receipts, returns to vendors), Stock reports with CSV, Pharmacy setup (stores, vendors); bills and prints show walk-in customers and the prescriber |
| Permissions | See [ROLE_PERMISSION_MATRIX.md](../ROLE_PERMISSION_MATRIX.md) §21 |
| Settings | `numbering.pharmacy_bill`, `numbering.purchase_order`, `numbering.goods_receipt`, `numbering.purchase_return`, `numbering.stock_adjustment`, `pharmacy.nearExpiryDays` (90), `pharmacy.returnDays` (30), `purchase.allowSelfApproval` (on) |

## 4. Issues found during implementation and review

| # | Issue | Resolution |
|---|---|---|
| 1 | The queue failed with an ambiguous column in the dispensed-units subquery. | Column qualified; covered by the queue test. |
| 2 | Closing one dialog and opening another in the same step (payment after dispensing, ledger after batches) closed the second one again: the first dialog's close event arrived late and called `onClose`. | `Dialog` calls `onClose` only when the user closes it (found by the browser test). |
| 3 | The billing integration test failed between 18:30 and 24:00 UTC: revenue-share statements use the organization's time zone, the test assumed UTC. Pre-existing. | The test sets the organization time zone. |
| 4 | A literal byte-order mark in the CSV controller tripped the lint rule on irregular whitespace. | Written as an escape. |
| 5 | The web would have hidden the Pharmacy page, returns and batch blocking in read-only states although the API allows them. | `pharmacy:dispense` and `stock:adjust` added to the read-only allow-list; the pages hide new sales, dispensing and adjustments themselves. |
| 6 | Revenue-share accrual assumed every bill line comes from a charge. | Lines without a charge (pharmacy) are skipped. |
| 7 | The refunds report joined patients with an inner join and lost walk-in refunds. | Left join with the customer name. |
| 8 | The role test still expected 16 system roles; Phase 13B adds Store Keeper and Purchase Officer. | Test updated to 18. |

## 5. Choices taken (recommended options)

- Goods receipts are posted when saved (no draft receipt); a correction is a return to the vendor or an adjustment.
- A batch counts as expired on its expiry date; near expiry follows `pharmacy.nearExpiryDays`.
- A repeat batch number from a vendor must match the existing batch's expiry, MRP and tax.
- No receipt beyond the ordered quantity; free quantity is outside the order.
- Purchase-order lines are stored as JSON on the order; receipts are separate insert-only documents.
- The dispensing queue covers 7 days of signed prescriptions; a prescription leaves it when fully dispensed or
  closed with a reason (closures have their own insert-only table). Returns reduce the dispensed units.
- Damaged returns are posted as a return followed by a write-off, so the ledger shows both.
- Vendors are an organization master edited by `store:manage`.
- The Pharmacist collects payments, closes its day, gives discounts within the limit and pays refunds.
- Walk-in customers cannot use discount approvals (approvals are tied to a registered patient).
- The prescriber on the H1 register comes from the bill (outside prescription) or from the signing doctor's
  profile.
- In read-only states, customer returns, refunds and blocking batches are allowed; sales, receipts, orders and
  adjustments are not.

## 6. Open decisions

| # | Decision | Owner |
|---|---|---|
| P13-1 | GST invoice and credit-note contents and numbering, MRP-inclusive pricing, HSN/SAC, e-invoicing applicability — to be confirmed by a tax professional. All are configuration today. | Product owner (tax, legal) |
| P13-2 | Statutory registers: the Schedule H1 register is a report today; Schedule H and narcotic registers (and their format and retention) are not built. | Product owner (legal) |
| P11-1 | Schedule X and narcotic medicines are refused on e-prescriptions and at the pharmacy. | Product owner (legal) |
| P12-1 | PCPNDT Form F not built. | Product owner (legal) |
| D-11 | Plan defaults: `feature.module.pharmacy`, `feature.billing.advanced` and `feature.revenue_share` are enabled by default until plan limits are set. | Product owner (pricing) |
| D-15 | SMS/WhatsApp provider. | Product owner |

D-05 was taken as recommended: over-the-counter sales to walk-in customers are allowed; holding the drug licence is
the organization's responsibility.

## 7. Next

Phase 14 – IPD, nursing and emergency: [PHASE_14_IPD_NURSING.md](PHASE_14_IPD_NURSING.md).
