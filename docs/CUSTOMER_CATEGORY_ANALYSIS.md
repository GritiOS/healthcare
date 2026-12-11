# Customer Category Analysis

Phase 01 · Status: **PROPOSED** · Last updated: 2026-12-11

Module codes refer to [COMPLETE_MODULE_CATALOG.md](COMPLETE_MODULE_CATALOG.md). Plan mapping is proposed and
configurable; see [SUBSCRIPTION_MATRIX.md](SUBSCRIPTION_MATRIX.md).

---

## Category A – Individual Doctor

**Profile.** One doctor, sometimes one assistant. 10–60 patients a day. Consults in a private clinic, or across
2–3 clinics on different days. Often uses a phone or tablet between patients.

**What they need most.** Speed. Fewer clicks than paper. A printable or WhatsApp-able prescription. Patient
history at a glance. Follow-up reminders.

| | Modules |
|---|---|
| **Mandatory** | B Organization (auto-created), C Users, D Patient, E Appointment, F OPD (simplified), G Assessment, H EMR, I Diagnosis, J Prescription, N Billing (basic receipts), X Notifications (basic), Y Reports (basic) |
| **Optional** | V Patient portal, W Telemedicine, K Lab (outsourced order + result upload), Z ABDM (ABHA linking) |
| **Not offered** | IPD, Nursing, Ward, OT, Insurance, Inventory, HR |

**Operational differences**

- One person holds several roles (doctor, front desk, billing). Role switching must not exist as a step: the
  doctor's single login carries all needed permissions.
- Check-in and queue are usually unnecessary; the workflow policy hides them.
- Consultation fee is often collected after consultation; sometimes no bill is issued. Receipt generation is a
  policy, not a mandatory step.
- Doctor practising at several clinics: either one tenant with multiple branches (doctor-owned) or memberships
  in several tenants (clinic-owned). Decided: one global login with a membership per tenant (ADR-0008).
- Mobile-first consultation screen is essential.

---

## Category B – Small Clinic

**Profile.** 2–5 doctors, 1–2 receptionists. 50–200 patients a day. Single location. May dispense medicines
from a small in-house counter. Sends samples to an outside lab.

| | Modules |
|---|---|
| **Mandatory** | Category A set + appointment calendar per doctor, F OPD with tokens and queue, receptionist role, consolidated billing, basic reports |
| **Optional** | M Pharmacy (dispensing), K Lab (outsourced/basic), V Patient portal, W Telemedicine, Z ABDM |
| **Not offered** | IPD, Ward, OT, HR & payroll |

**Operational differences**

- Receptionist registers, books, checks in and bills; doctors only consult.
- Token queue per doctor becomes necessary.
- Owner wants collection reports per doctor and per day; doctor revenue share is common.
- Patient belongs to the clinic, not to an individual doctor; any clinic doctor may see history (configurable).

---

## Category C – Professional / Multispecialty Clinic

**Profile.** 5–30 doctors across specialties, departments such as medicine, paediatrics, gynaecology,
orthopaedics, dental, dermatology. In-house lab and pharmacy common. Possibly a few observation or day-care
beds. 1–2 locations.

| | Modules |
|---|---|
| **Mandatory** | Category B set + departments, doctor rosters, department queues and display screens, specialty templates, K Laboratory, M Pharmacy, advanced billing (packages, discounts with approval), staff management, referrals between departments |
| **Optional** | L Radiology (X-ray / USG), O Insurance (cashless OPD/day care), T Inventory & Purchase, V Portal, W Telemedicine, P IPD (day care / few beds), Y advanced analytics |
| **Not offered** | OT (unless Hospital plan), HR payroll (optional at most) |

**Operational differences**

- Queue management across departments; patient may see two doctors in one visit (cross-referral).
- Lab is a revenue centre: sample collection, barcode labels, result verification, report printing.
- Pharmacy sells both to visit patients and to walk-in customers (**OPEN D-05**: retail counter sales).
- Ultrasound in India requires PCPNDT records (Form F); radiology module must support it if offered.
- Owner needs department-wise revenue, doctor productivity, pending dues.

---

## Category D – Small and Medium Hospital

**Profile.** 10–200 beds, 24×7 operations, emergency department, 1–3 locations. OPD, IPD, ICU, OT, lab,
radiology, pharmacy. Significant insurance/TPA and government-scheme business.

| | Modules |
|---|---|
| **Mandatory** | Full OPD, AC Emergency, P IPD, Q Nursing, R Ward & Bed, K Lab, L Radiology, M Pharmacy, N Billing (deposits, interim/final bill, packages), O Insurance & TPA, T Inventory & Purchase, AF Medical Records |
| **Optional** | S Operation Theatre, U HR & Payroll, V Portal, W Telemedicine, advanced analytics, blood bank, dietary, CSSD |
| **Not offered** | Multi-hospital central administration (Enterprise) |

**Operational differences**

- Shifts and handovers: nursing stations, shared workstations, quick secure re-login.
- Admission requires deposit and consent capture; discharge requires clearance from pharmacy, lab, billing.
- Bed occupancy, census and ward boards are operational dashboards.
- Medico-legal cases (MLC), deaths, DAMA/LAMA, referrals out must be handled formally.
- Insurance: pre-authorization before or during admission, enhancement requests, claim submission, settlement.
- Regulators and accreditors (for example NABH) expect documented processes and record retention.

---

## Category E – Enterprise Hospital / Network

**Profile.** Large multispecialty hospitals and groups with several hospitals and branches, often in multiple
states. Thousands of users. In-house IT team. Existing systems (PACS, ERP, HRMS) to integrate with.

| | Modules |
|---|---|
| **Mandatory** | All Hospital modules, S OT, multi-hospital central administration, centralized masters, central inventory and inter-branch transfers, enterprise reporting, U HR & Payroll (or HRMS integration), Z integrations (API, webhooks, SSO) |
| **Optional** | Dedicated database, custom SLAs, data warehouse export, blood bank and other specialty modules |

**Operational differences**

- Central masters (tariffs, drugs, templates) with hospital- or branch-level overrides.
- Patient identity and history shared across all hospitals in the group, restrictable per hospital (ADR-0012).
- Group-level users (CXO, central purchase, central quality) see across hospitals; local users see their own.
- Procurement centrally negotiated, stock held per hospital store, inter-unit transfers.
- Contractual requirements: SSO, security assessments, audit access, data residency, dedicated infrastructure,
  uptime SLAs, custom integrations.

---

## Cross-category comparison

✓ mandatory · ○ optional · — not offered

| Module | A Doctor | B Small clinic | C Multispecialty | D Hospital | E Enterprise |
|---|---|---|---|---|---|
| Patient, appointment, OPD, EMR, Rx | ✓ | ✓ | ✓ | ✓ | ✓ |
| Queue and tokens | ○ | ✓ | ✓ | ✓ | ✓ |
| Departments and specialties | — | ○ | ✓ | ✓ | ✓ |
| Laboratory | ○ | ○ | ✓ | ✓ | ✓ |
| Radiology | — | — | ○ | ✓ | ✓ |
| Pharmacy | — | ○ | ✓ | ✓ | ✓ |
| Emergency | — | — | — | ✓ | ✓ |
| IPD, nursing, ward & bed | — | — | ○ (day care) | ✓ | ✓ |
| Insurance & TPA | — | — | ○ | ✓ | ✓ |
| Inventory & purchase | — | — | ○ | ✓ | ✓ |
| Operation theatre | — | — | — | ○ | ✓ |
| HR & payroll | — | — | ○ (staff only) | ○ | ✓ |
| Multi-branch | ○ (2–3 clinics) | — | ○ | ○ | ✓ |
| Multi-hospital central admin | — | — | — | — | ✓ |
| Patient portal | ○ | ○ | ○ | ○ | ✓ |
| Telemedicine | ○ | ○ | ○ | ○ | ○ |
| API / SSO / dedicated DB | — | — | — | ○ | ✓ |

## Implications for the design

1. **The smallest customer defines the default UX; the largest defines the data model.** The hierarchy
   (organization → hospital → branch → department) always exists in data but is hidden when it has one node.
2. **Roles are combinable.** A user may hold several roles; permissions are the union within each scope.
3. **Departments are optional for small tenants** but every encounter still records one (a default department).
4. **Upgrade path is configuration only.** Moving A → B → C → D → E never requires data migration.
