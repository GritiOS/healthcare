# Phase 13 – Billing & Pharmacy

Status: **Approved** (13A 2026-12-12, 13B 2026-12-13) · Date: 2026-12-13 · Roadmap row 13 · Modules: N (Billing & payments, completed), M (Pharmacy),
Stock core and procurement core (ADJ-10), payer split (ADJ-11), AG (Doctor revenue share, ADJ-15)

## 1. Objective

Complete billing on top of the Phase 09 charge service and OPD bill: discounts with approval limits, credit notes and
refunds, patient deposits, a payer share on bills, walk-in (direct) visits for patients who come only for tests,
cashier day-end closing, finance reports and doctor revenue share. Then add the pharmacy: a shared stock core with
batches and expiry, purchase orders and goods receipts from vendors, dispensing against prescriptions, counter sales,
returns, adjustments and alerts.

Issued bills are never edited (OP-08): every correction is a credit note, a refund or a cancellation with a reason.
Stock changes only through ledger movements.

## 2. Delivery

The phase is delivered in two parts, each with its own review report and product-owner approval, because together
they are about twice the size of earlier phases:

| Part | Content | Review |
|---|---|---|
| **13A Billing** | §3–§7 below | `PHASE_13A_REVIEW.md` |
| **13B Pharmacy, stock and purchase** | §8–§12 below | `PHASE_13B_REVIEW.md` |

## 3. Decisions

| # | Decision |
|---|---|
| — | Phase 12 approved 2026-12-12 (P12-1 stays open). Routine choices follow the recommended option (product-owner instruction). |
| D-05 | **Taken as recommended:** the pharmacy sells over the counter to walk-in customers as well as to registered patients. Holding the drug licence for retail sale is the organization's responsibility. |
| P13-1 | **Open (tax, legal):** GST treatment validated by a tax professional — invoice and credit-note contents and numbering (one series per hospital per financial year, gap-free), MRP-inclusive pricing for medicines, HSN/SAC codes, e-invoicing applicability. The product makes all of these configuration (tax codes, numbering formats) and ships no rates. |
| P13-2 | **Open (legal):** Schedule H, H1 and narcotic registers (Drugs and Cosmetics Rules, NDPS Act) — formats and retention. Phase 13B records the data an H1 register needs and prints a register report; Schedule X and narcotic medicines are not sold (consistent with P11-1). |

## 4. Part A – routine choices (recommended options taken)

| # | Choice |
|---|---|
| R13-1 | **Discounts** are given when a bill is issued, as a percentage or an amount, with a reason, spread over the lines in proportion to their value (before tax; tax is recalculated on the discounted value). Holders of `bill:discount` may give up to `billing.discountLimitPercent` (default 10 %) of the bill; more needs a **discount approval**: a request (patient, optional visit, maximum amount, reason) approved by a holder of `discount:approve`, valid until the end of the day and used once. Approvers may issue larger discounts directly. |
| R13-2 | **Credit notes** (numbered, `numbering.credit_note`, per hospital and financial year) reverse all or part of an issued bill, per line (amount; quantity for pharmacy lines in 13B), with a reason. Tax is reversed in proportion. Holders of `credit_note:issue`. A credit note is never edited; it can be cancelled the same day with a reason if nothing was refunded against it. |
| R13-3 | **Bill balance** = total − credit notes − payments + refunds. A credit note larger than the unpaid part makes a **refund due**. |
| R13-4 | **Refunds** (numbered, `numbering.refund`; mode and reference as for payments) pay money back against a credit note or a deposit balance; holders of `refund:pay`. Same-day void with a reason, as for payments. |
| R13-5 | Cancelling a **paid** bill (PATIENT_WORKFLOW) = a full credit note plus refunds; the Phase 09 cancel stays for unpaid bills and returns the charges to unbilled. After a full credit note the charges do not return (the services were given); a corrected bill uses new charges. |
| R13-6 | **Deposits (advances)**: money received from a patient before billing (numbered deposit receipt, `numbering.deposit`), shown as the patient's deposit balance; applied to a bill as a payment of mode *deposit*; refundable. Deposits belong to the hospital that received them. |
| R13-7 | **Payer share (ADJ-11)**: when issuing a bill the biller may choose one of the patient's active coverages (Phase 07) and the amount the payer is expected to pay; the rest is the patient share. Payments are marked *patient* or *payer*; each share has its own balance. Credit notes reduce the two shares in proportion. Pre-authorization and claims are Phase 15. |
| R13-8 | **Direct visits** (walk-in patients for tests or procedures, R12-15): a visit of type *direct* without a staff doctor, with an optional referring doctor (name, free text) and no queue token. Orders on it are recorded as advised by the staff user who placed them (orders keep their Phase 11 shape); the referring doctor's name shows on the order, the result and the report from the visit; critical-result notices go to that staff user (the lab phones the referring doctor). Charges on a direct visit have no attributed doctor unless one is chosen for a manual charge. Lab, radiology, billing and the patient record treat it like any visit. |
| R13-9 | **Day-end closing**: each cashier closes their own business day per branch: the system shows expected amounts per mode (payments, deposits, refunds), the cashier enters the counted cash, and the difference and a note are recorded. Payments of a closed day can no longer be voided. Holders of `billing:close_day`; supervisors with `finance_report:view` see all closings. |
| R13-10 | **Reports** (screen and CSV, branch and date range): day collection by mode and cashier; bills register; credit notes and refunds; outstanding (patient and payer shares, ageing 0–30, 31–60, 61–90, 90+ days); GST summary by tax rate and HSN/SAC; deposit balances. Permission `finance_report:view`. |
| R13-11 | **Doctor revenue share (AG)**: rules per doctor for a service, a service category or all services, as a percentage of the discounted taxable value or a fixed amount per unit, with effective dates. Charges record the attributed doctor (consultation: the visit's doctor; order: the advising doctor; manual: the doctor chosen when adding it). Shares accrue when a bill is issued (stored, so later rule changes do not alter them) and are reversed by credit notes and cancellations. Statements per doctor and period; payouts recorded with mode and reference. Billed basis only (collected basis later if needed). Permission `revenue_share:manage`; doctors see their own statement with `revenue_share:view_own`. |
| R13-12 | Entitlements (configuration, never hard-coded): `feature.billing.advanced` (deposits, payer share, direct visits) and `feature.revenue_share`, both enabled by default at platform level; plans and overrides can turn them off (D-11). Basic billing is always available. |
| R13-13 | Read-only subscription states (AP-11): payments, deposits applied to bills, refunds, credit notes, day-end closing and reports keep working (money must be settled); new discounts approvals, direct visits and revenue-share rule changes are refused. |

## 5. Part A – rules

| # | Rule |
|---|---|
| BL-01 | Issued bills, credit notes, payments, refunds and deposits are never updated except for status changes with a reason; nothing is deleted. |
| BL-02 | A discount above the user's limit needs an unused approval for the same patient (and visit, when given) covering the amount, or the approver's own permission. |
| BL-03 | Credit notes cannot exceed what is left of each line (line value − earlier credit notes). |
| BL-04 | Refunds cannot exceed the refund due on the bill or the deposit balance. Payments cannot exceed the share's balance. |
| BL-05 | Numbers are gap-free in their series (numbering service, same transaction). |
| BL-06 | Day-end totals are computed from records, never typed; a closed day locks voids for that cashier, branch and day. |
| BL-07 | Revenue-share accruals are stored at billing time and reversed, never recalculated. |

## 6. Part A – permissions and settings

| Permission | Meaning | Default roles |
|---|---|---|
| `bill:discount` | Discounts within the limit | Branch Admin, Receptionist, Billing Executive |
| `discount:approve` | Approve discounts above the limit; give them directly | Hospital Admin, Branch Admin, Accountant |
| `credit_note:issue` | Issue and cancel credit notes | Branch Admin, Billing Executive, Accountant |
| `refund:pay` | Pay refunds | Branch Admin, Billing Executive, Accountant |
| `deposit:receive` | Receive deposits | Branch Admin, Receptionist, Billing Executive |
| `billing:close_day` | Close one's own day | Branch Admin, Receptionist, Billing Executive |
| `finance_report:view` | Finance reports and all closings | Branch Admin, Accountant |
| `revenue_share:manage` | Rules, statements, payouts | Accountant |
| `revenue_share:view_own` | A doctor's own statement | Doctor |

Owner and Hospital Admin hold all keys.

| Key | Default | Meaning |
|---|---|---|
| `billing.discountLimitPercent` | `10` | Largest discount without approval |
| `numbering.credit_note` | `{HOSPITAL}/CN/{FY}/{SEQ:6}` (financial year, hospital) | Credit notes |
| `numbering.refund` | `{HOSPITAL}/RF/{FY}/{SEQ:6}` (financial year, hospital) | Refunds |
| `numbering.deposit` | `{HOSPITAL}/DP/{FY}/{SEQ:6}` (financial year, hospital) | Deposit receipts |

## 7. Part A – acceptance criteria

| # | Criterion |
|---|---|
| AC-A1 | Discounts: within the limit; above it refused; approval requested, approved, used once; approver direct; tax on the discounted value; reason stored and printed. |
| AC-A2 | Credit notes: partial and full, per line limits, tax reversed, numbering, PDF, same-day cancel; full credit on a paid bill with refund. |
| AC-A3 | Refunds and deposits: deposit received, applied to a bill, balance, refund of the balance; refund limits; void same day; closed day blocks voids. |
| AC-A4 | Payer share: coverage chosen, shares and balances, payer payment, credit note split. |
| AC-A5 | Direct visit: walk-in lab patient with a referring doctor, order, collection, result, bill. |
| AC-A6 | Day-end closing and reports (collection, register, outstanding with ageing, GST summary, CSV). |
| AC-A7 | Revenue share: rules, accrual at billing, reversal by credit note, statement, payout, doctor's own view. |
| AC-A8 | Permissions, isolation, entitlements, read-only behaviour, merge, timeline. |
| AC-A9 | Browser test: discount with approval → bill → payment with deposit → partial credit note and refund → day-end closing → reports. |

## 8. Part B – routine choices (recommended options taken)

| # | Choice |
|---|---|
| R13-20 | **Stock core** (inventory module): stores per branch (kind *pharmacy* now; general stores in Phase 15); the medicine master is the pharmacy item master (stock counted in units: tablets, bottles); per store and item a reorder level. **Batches** per store and item: batch number, expiry, MRP per unit, purchase rate and tax. Quantities change only through **stock movements** (receipt, sale, sale return, purchase return, adjustment, write-off), each with its reference; the batch keeps the running quantity, which never goes below zero. A batch can be **blocked** (recall) with a reason. |
| R13-21 | **Procurement core**: vendors (organization master: GSTIN, drug licence, contact); **purchase orders** (numbered) draft → submitted → approved (holder of `purchase:approve`; self-approval allowed by `purchase.allowSelfApproval`, default on) → partly received → closed, or cancelled; **goods receipts** (numbered) against a purchase order or direct, with vendor invoice number and date, lines with batch, expiry, quantity, free quantity, purchase rate, tax and MRP; posting adds stock and is final. **Purchase returns** (numbered) take stock out to the vendor with a reason. Purchase order PDF. Rate contracts, requisitions and transfers are Phase 15. |
| R13-22 | **Adjustments** (numbered) for counts, damage and expiry write-off, with a reason per line; holders of `stock:adjust`. |
| R13-23 | **Dispensing**: the pharmacy queue lists signed prescriptions of the branch with what is still to dispense. Each line is matched to a stocked medicine (the prescribed one, or a substitute with a reason); batches are chosen first-expiry-first-out among unexpired, unblocked batches; partial dispensing is allowed and the rest stays in the queue. Dispensing issues a **pharmacy bill** at once (numbered `numbering.pharmacy_bill`), linked to the patient, visit and prescription, paid at the counter or left due. |
| R13-24 | **Counter sale** (D-05): the same bill without a prescription, for a registered patient or a walk-in customer (name, optional phone). Schedule H and H1 medicines need a prescription reference (an internal prescription or the prescriber's name and registration number); Schedule X and narcotic medicines are refused (P13-2). |
| R13-25 | **Prices**: medicines sell at MRP per unit, tax included; the taxable value and tax are worked back from the MRP at the medicine's tax rate. Discounts follow R13-1. No line sells above MRP. |
| R13-26 | **Returns from customers** within `pharmacy.returnDays` (default 30) are credit notes with quantities; returned units go back to their batch unless marked damaged (then written off). |
| R13-27 | **Alerts**: near expiry (`pharmacy.nearExpiryDays`, default 90), expired stock, below reorder level, on the pharmacy page and as reports. Expired and blocked batches cannot be sold or dispensed. |
| R13-28 | **Reports**: stock on hand (by batch, value at purchase rate and MRP), stock ledger, expiry, reorder, sales register, purchase register, Schedule H1 register (date, medicine, batch, quantity, patient or customer, prescriber). |
| R13-29 | Entitlement `feature.module.pharmacy`, enabled by default at platform level; plans and overrides can turn it off (D-11). Ward indents (IPD) are Phase 14. |

## 9. Part B – rules

| # | Rule |
|---|---|
| ST-01 | Stock changes only through movements; a batch quantity never goes below zero (check constraint and row lock). |
| ST-02 | Posted goods receipts, purchase returns, adjustments and movements are never changed or deleted. |
| PH-01 | Expired, blocked, Schedule X and narcotic stock is never sold or dispensed. |
| PH-02 | Schedule H/H1 sales record the prescription reference. |
| PH-03 | A dispensed quantity never exceeds the prescribed quantity when one was prescribed, unless a reason is given. |

## 10. Part B – permissions and settings

| Permission | Meaning | Default roles |
|---|---|---|
| `stock:view` | Stock, batches, ledger, alerts | Pharmacist, Inventory Manager, Store Keeper, Purchase Officer, Branch Admin |
| `pharmacy:dispense` | Dispense, counter sale, customer returns | Pharmacist |
| `stock:receive` | Goods receipts and purchase returns | Pharmacist, Inventory Manager, Store Keeper |
| `stock:adjust` | Adjustments, write-offs, blocking batches | Pharmacist, Inventory Manager |
| `purchase:order` | Purchase orders | Pharmacist, Inventory Manager, Purchase Officer |
| `purchase:approve` | Approve purchase orders | Inventory Manager, Hospital Admin |
| `store:manage` | Stores, reorder levels, vendors | Inventory Manager, Branch Admin |

New role templates: **Store Keeper**, **Purchase Officer** (ROLE_PERMISSION_MATRIX §3).

| Key | Default | Meaning |
|---|---|---|
| `pharmacy.nearExpiryDays` | `90` | Near-expiry alert window |
| `pharmacy.returnDays` | `30` | Customer returns accepted within |
| `purchase.allowSelfApproval` | `true` | The person who raised a purchase order may approve it |
| `numbering.pharmacy_bill`, `purchase_order`, `goods_receipt`, `purchase_return`, `stock_adjustment` | per hospital or branch | Document numbers |

## 11. Part B – acceptance criteria

| # | Criterion |
|---|---|
| AC-B1 | Stores, vendors, reorder levels; purchase order with approval; goods receipt with batches; purchase return. |
| AC-B2 | Dispensing from the queue: FEFO batches, substitution with reason, partial dispensing, pharmacy bill, payment. |
| AC-B3 | Counter sale: walk-in customer, H1 needs a prescription reference, X refused, expired and blocked batches refused, MRP and tax. |
| AC-B4 | Returns with credit note and stock back or write-off; adjustments; ledger equals batch quantities. |
| AC-B5 | Alerts and reports, including the H1 register. |
| AC-B6 | Permissions, isolation, entitlement, read-only behaviour. |
| AC-B7 | Browser test: goods receipt → prescription dispensed with a substitute → payment → return → stock report. |

## 12. Out of scope

Packages, IPD bills and ward indents (Phase 14); insurance pre-authorization and claims, general stores, transfers,
requisitions and rate contracts (Phase 15); payment gateway and links, accounting (Tally) export, GST e-invoicing,
analyzer and barcode-scanner integrations (Phase 16).
