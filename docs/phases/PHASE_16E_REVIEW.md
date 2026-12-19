# Phase 16E – Operations integrations: Review Report

Date: 2026-12-19 · Design: [PHASE_16_ENTERPRISE_INTEGRATIONS.md](PHASE_16_ENTERPRISE_INTEGRATIONS.md) §9 · Previous
part: [PHASE_16D_REVIEW.md](PHASE_16D_REVIEW.md) (approved)

## 1. Result

**Complete; approved under the product owner's standing approval of 2026-12-18** to complete the roadmap through
Phase 16. Every acceptance criterion passes (§2). No bug in earlier work was found. One bug in the new screens was found
by the browser test and fixed before delivery (§4.1, [bug register](../BUG_REGISTER.md)).

Checks run on 2026-12-19:

| Check | Result |
|---|---|
| Formatting (`prettier --check .`) | Pass |
| Build, type-check and lint | Pass (20 tasks; module boundaries, no violations) |
| Unit and integration tests | **657 passed**, 1 skipped (API 557 in 61 files, contracts 91, permissions 6, UI 3). The skipped test needs a local S3 storage server and is not related to this part. |
| OpenAPI | Regenerated: 626 paths, 18 new |
| Browser tests | **All 32 passed**, `phase16e.spec.ts` included |

Tests ran against PostgreSQL 16 (CI uses 17).

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-E1 | Accounting export | Day books on the organization's local dates as vouchers: bills (Sales: patient or payer receivable against income and output tax), credit notes, payments (Receipt by payment mode; from the deposit a Journal against advances), deposits, refunds, payer settlements (bank, TDS, write-off), goods receipts (Purchase) and approved payroll runs (Journal). Every voucher balances or the export refuses. Ledger names set by the organization. Tally XML (Import Data envelope) or a CSV journal; each export logged and audited; a period exported before is flagged; nothing else changes (OP-01). A hospital accountant exports their hospital only. Tests: `operations.e2e.test.ts` AC-E1 (3), voucher unit tests (3). Browser: a UPI bill previewed as balanced vouchers, a ledger renamed, the journal downloaded and logged. | **Pass** |
| AC-E2 | Bank files | Approved payroll runs (409 before approval) and chosen goods receipts (one payee per vendor) as a bulk-payment CSV: name, account, IFSC, amount, reference. Accounts are decrypted only into the file; previews, screens and the audit trail show the last four digits. People and vendors without bank details are left out and listed. Vendor bank details are saved encrypted, both or neither. Each file logged. Tests: AC-E2 (2), including that the audit trail never holds an account number. Browser: salaries and a vendor paid by files. | **Pass** |
| AC-E3 | Biometric devices | Devices registered per branch with a key shown once (stored as a hash); punches pushed to `/api/device/v1/punches` with that key (rate limited, needs `feature.module.hr`); the first and last punch of a day become the attendance (source `device`), not overwriting a manual absence, leave or half day; duplicates counted; punches by unknown numbers, outside employment or in the future refused and logged (OP-02); a switched-off device is refused. Tests: AC-E3 (1). Browser: a device registered on screen, punches pushed with its key, accepted and refused punches seen. | **Pass** |
| AC-E4 | Barcode scanning | A medicine's pack barcode (GTIN/EAN, unique in the organization) or a batch number found in a store with the batch to use first (FEFO) and its stock; keyboard-wedge scan box in the pharmacy counter sale (adds the medicine, a second scan adds a unit); the wristband (admission number) checked on the medicine chart before giving medicines. Tests: AC-E4 (1). Browser: the barcode scanned into a counter sale twice and an unknown code refused; a wrong and a right wristband. | **Pass** |
| AC-E5 | Discharge summary sharing | Only a signed summary is sent (409 otherwise); email to the patient (or a given address) with the PDF; WhatsApp notice when WhatsApp is set up; every send logged; when ABDM is connected and the patient's ABHA is verified, the admission is announced to ABDM as a care context (16D). Tests: AC-E5 (1), reading the PDF attachment of the email. Browser: the summary sent from the admission and seen in its log. | **Pass** |
| AC-E6 | Permissions, isolation, entitlement | New permissions `accounting:export` (Owner, Admin, Accountant), `bank_file:export` (Owner, Admin; organization scope), `biometric_device:manage` (Owner, Admin, HR Manager). Another organization sees nothing; payroll bank files and devices need `feature.module.hr`. Tests: AC-E6 (1); the isolation test covers the four new insert-only tables. | **Pass** |
| AC-E7 | Browser test | `e2e/tests/phase16e.spec.ts`: accounting preview, ledger name and journal → salary and vendor bank files → device registered and punches seen → barcode counter sale → wristband check → discharge summary sent. Screens in [phase16e-screens](phase16e-screens/). | **Pass** |

## 3. What was built

- **Module** `modules/operations`: voucher building and the Tally XML, CSV journal and bank CSV formats in
  `domain/vouchers.ts`; `AccountingService`, `BankFilesService`, `DevicesService` with its device guard, and
  `BarcodeService`.
- **Other modules**: medicines carry a barcode; attendance accepts the source `device`; the IPD module renders the signed
  summary PDF and adds `DischargeShareService`, which uses the notification service and ABDM linking from 16D.
- **Database**: migration `0025_operations` (§6.24 of the database design); three permissions.
- **Screens**: Accounting export (ledger names, preview, download, export log); Bank files (salaries, vendor payments,
  vendor bank details, file log, branch and store choice); Attendance devices (register, key shown once, punch log,
  switch off); scan boxes on the counter sale and the medicine chart; the barcode field on medicines; "Send summary to
  patient" on the admission.

## 4. Findings

### 4.1 Bugs

None in earlier work. In the new code, the browser test found that the Bank files screen asked for payroll runs and goods
receipts without the branch and store the API requires, so both lists stayed empty. Fixed before delivery: the screen
now picks the branch (and the store for vendor payments), with a choice when there is more than one.

### 4.2 Decided while building

- Cancelled bills are left out of the day book (they were never income); a credit note is the reversal of a bill.
- A payment from the patient's deposit is a Journal (advances to receivable), not a Receipt, so cash is not counted twice.
- Making a bank file does not mark anything as paid: the bank's confirmation is outside the platform (OP-01).
- Device punches follow the CSV import's rules, so the two sources give the same attendance.
- The wristband check warns and does not block; the nurse decides.

### 4.3 Limits and residual risks

- **Accounting**: purchase returns and stock adjustments are not exported; the ledger names must match the accounting
  software exactly, or the import creates new ledgers. Tally XML was checked against its import format, not imported
  into a running Tally.
- **Bank files**: one generic CSV layout (P16-8); a bank's own format needs that bank's specification.
- **Devices**: devices (or their vendor software) must push to the device API; makers' own protocols are not built.
- **Barcodes**: scanning is on the counter sale and the medicine chart; goods receipt and indent issue can use the
  lookup through the API but have no scan box yet. Two medicines cannot share a barcode (the save is refused).
- **Discharge summary**: WhatsApp sends a notice without the PDF; the email is sent by the worker, which the browser
  test does not run (the integration test checks the email and its PDF).

## 5. Choices taken while building

Recorded in the design's *Part E – implementation notes*.

## 6. Open decisions

P16-8 (bank file formats) stays open: the generic CSV is built; a bank-specific format is added when a bank is chosen.

## 7. Next

Part 16F: production readiness (load tests, hardening, VAPT readiness, backup and disaster recovery, monitoring, release
checklist). It is the last part of Phase 16 and of the roadmap.
