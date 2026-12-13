# Phase 15A – Insurance and TPA: Review Report

Date: 2026-12-13 · Design: [PHASE_15_HOSPITAL_OPERATIONS.md](PHASE_15_HOSPITAL_OPERATIONS.md) §4–§6 · Previous part:
[PHASE_14C_REVIEW.md](PHASE_14C_REVIEW.md)

## 1. Result

Part 15A is complete and ready for product-owner review. All acceptance criteria AC-1 to AC-7 pass. Part 15B
(operation theatre) starts only after approval.

| Check | Result |
|---|---|
| Build, type-check, lint, formatting (5 packages, 3 web apps) | Pass |
| Module boundaries | Pass, 0 violations |
| Unit and integration tests | **485 passed (API 400, contracts 76, permissions 6, UI 3)** |
| New Phase 15A tests | 14 integration tests (`insurance.e2e.test.ts`); a billing rules unit test for TDS, moved and written-off amounts; the isolation test covers the new insert-only `preauth_events`, `claim_events`, `claim_bills` and `claim_settlements`; the RBAC test counts the new Insurance Executive template |
| Browser end-to-end tests (Playwright) | **24 passed (23 from Phases 04–14C, 1 new)** |
| OpenAPI | Regenerated: 439 paths (21 new) |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-1 | Payers and coverage link | TPA, insurer administered by the TPA, corporate and scheme; duplicate code `409`; a TPA for a corporate `422`; billing and insurance roles cannot set up payers (`403`); list by kind; deactivation; a coverage linked to a payer takes its name, free-text coverage still allowed, neither `422` | Pass |
| AC-2 | Payer on a visit | Set with a reason (missing `422`, stale `If-Match` `412`, unchanged `409`); new charges priced from the payer's price list, earlier charges unchanged; cleared again; audit `encounter.payer_changed` with the reason | Pass |
| AC-3 | Pre-authorization life cycle and cap | Draft edited, submitted, query and answer, partial approval, enhancement and approval, rejection of an enhancement, cancellation only without an approval; decided amount above what is open `422`; events for every step; the visit view lists the pre-authorizations; the bill's payer share above the approved amount `422 over_approval`, with a reason but without `claim:manage` `403`, with both allowed and audited `bill.payer_over_approval` | Pass |
| AC-4 | Claims and settlement | Claim from the visit's issued bills; second live claim `409`; nothing to claim `409`; submission with payer reference, query and answer; settlement above outstanding `422`, a disallowed amount without its action and reason `422`, without `claim:settle` `403`; partial settlement with TDS; final settlement with a disallowed amount moved to the patient (patient then owes it and pays it) or written off; payer payments on the bills oldest first; rejected claim; refresh and cancel of a draft; a cancelled claim frees its bills | Pass |
| AC-5 | Reports | Pre-authorizations, claims, receivables ageing (claimed and unclaimed payer shares) and settlements with totals; CSV; unknown report `404` | Pass |
| AC-6 | Permissions, isolation, entitlement, read-only, merge | Roles per §6; another tenant gets `404` and an empty payer list; read-only subscription: pre-authorizations, claims and settlements continue, payer set-up refused; `feature.module.insurance` off refuses the desk (`403 entitlement-required`); patient merge moves pre-authorizations, claims and documents | Pass |
| AC-7 | Browser test | `e2e/tests/phase15a.spec.ts`: TPA and insurer set up on the Payers screen → insured patient admitted → stay billed to the insurer with a reason → pre-authorization saved, submitted, partly approved, enhanced and approved (₹45,000) → surgery charged, bill issued from the inpatient chart with ₹40,000 on the payer within the approval shown on the form → claim made and submitted → ₹20,000 + ₹2,000 TDS settled, receivables ageing shows ₹18,000 → ₹13,000 settled with ₹5,000 disallowed and moved to the patient → patient pays ₹5,000 → receivables ageing clear. Screens in [phase15a-screens](phase15a-screens/) | Pass |

## 3. What was built

| Area | Delivered |
|---|---|
| Database (`0016_insurance.sql`) | See [DATABASE_DESIGN.md](../DATABASE_DESIGN.md) §6.16 |
| Insurance module (new) | `PayersService`, `PreauthService` (with the visit view and payer of the visit), `ClaimsService` (claims and settlements), `InsuranceReportsService`; five controllers; tables registered for patient merge |
| Billing | Payer TDS, moved and written-off amounts in the balance rules; payer price list through the visit's coverage; approved cap and audited override when issuing; `settlePayer` for claim settlements |
| Patients and OPD | Coverage linked to a payer; payer of the visit (`payer_coverage_id`) with a reason |
| Contracts | `insurance.ts`; coverage, visit, bill and issue-bill schemas extended; numbering `preauth` and `claim`; document types `preauth` and `claim` |
| Web | Payers, Insurance desk (pre-authorizations, claims, reports with CSV), pre-authorization and claim pages, settlement dialog, Insurance card on the visit and inpatient chart, payer on the coverage form, cap and override on the bill form, bill form from the inpatient chart |
| Permissions | See [ROLE_PERMISSION_MATRIX.md](../ROLE_PERMISSION_MATRIX.md) §25; new template Insurance Executive |
| Platform | API responses carry `Cache-Control: no-store` |

## 4. Issues found during implementation and review

| # | Issue | Resolution |
|---|---|---|
| 1 | The browser kept showing the visit's insurance card without a newly saved pre-authorization. The API sets `ETag` to the visit version; a new pre-authorization does not change it, so the browser revalidated and got `304` with the old body. Any composite view could be affected. | Every API response now carries `Cache-Control: no-store` (also keeps patient data out of browser caches); the integration test checks the header and the listed pre-authorization; API_DOCUMENTATION §8 explains that the `ETag` is for `If-Match` only. |
| 2 | The inpatient chart's "Issue bill" issued at once, so no payer share could be entered for an insured inpatient. | It opens the bill form (payer share, cap, discount); the Phase 14A browser test was updated for the extra click. |
| 3 | A balance rule test expected the wrong figures. | The rules were right; the expectations were corrected. |
| 4 | A patient-coverage lookup built its `IN` list with string SQL. | Replaced by a bound `ANY(uuid[])` parameter. |
| 5 | The billing executive holds `preauth:manage` per §6, so the first draft of the permissions test expected a `403` it could not get. | The test uses the accountant for the refusal. |

## 5. Choices taken (recommended options)

- The payer of a visit is stored on the encounter; a bill of the visit proposes it.
- Pre-authorizations and claims need a coverage linked to an active payer; free-text coverages still allow a payer
  share on a bill.
- The approved cap applies once any pre-authorization of the visit is past draft; without one the payer share is not
  capped.
- A claim closes when nothing is outstanding: rejected (nothing received or deducted as TDS), settled (nothing
  disallowed) or partly settled. TDS counts as settled on the bill; it is not posted to accounts (Phase 16).
- Payers are listed with `master:view`; payer set-up is organization-scoped (`payer:manage`).
- Insurance documents are patient documents linked to the pre-authorization or claim.

No deviation from the design.

## 6. Open decisions

| # | Decision | Owner |
|---|---|---|
| P15-1 | Statutory payroll (PF, ESI, professional tax, TDS, Form 16, bank files): none shipped; payroll in 15D computes only the hospital's own components. | Product owner (legal/compliance) |
| P15-2 | Blood bank: not built in Phase 15 (separately licensed, safety-critical). | Product owner (legal/scope) |
| P15-3 | Electronic claims (NHCX, PM-JAY TMS, TPA portals): claims are tracked in the product and submitted outside it; electronic exchange in Phase 16. | Product owner (integration) |
| P15-4 | Surgical, anaesthesia and blood consent wording: the hospital's own signed form is recorded (15B). | Product owner (legal) |
| P15-5 | Which plans include insurance, OT, stores and HR: entitlements enabled by default; plans can turn them off. | Product owner (pricing) |
| P14-1 … P14-4 · P13-1 · P13-2 · P11-1 · P12-1 · D-15 | As before. | Product owner |

## 7. Next

Part 15B – operation theatre, after approval of Part 15A.
