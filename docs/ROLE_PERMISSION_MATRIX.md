# Role & Permission Matrix

Phase 01 · Status: **PROPOSED** · Last updated: 2026-12-11

## 1. Authorization model

A user may perform an action only if **all four checks pass**:

```mermaid
flowchart LR
    Q[Request: user, action, resource, record] --> E{Entitlement<br/>tenant has module<br/>and is within limits?}
    E -- no --> D1[Deny: upgrade message]
    E -- yes --> P{Permission<br/>a role grants<br/>resource:action?}
    P -- no --> D2[Deny]
    P -- yes --> S{Scope<br/>record is in the user's<br/>hospital / branch / department?}
    S -- no --> D3[Deny]
    S -- yes --> R{Record policy<br/>sensitivity, care relationship,<br/>status, consent}
    R -- no --> BG[Deny or offer break-glass]
    R -- yes --> OK[Allow + audit]
```

| Concept | Definition |
|---|---|
| Permission | `resource:action`, for example `prescription:finalize`. Defined by the product, not by tenants. |
| Role | Named set of permissions. Product ships **role templates**; tenants on Professional+ clone and customize. |
| Role assignment | User + role + **scope** (organization, hospital, branch, department) + optional validity dates. |
| Scope | Organization ⊃ hospital ⊃ branch ⊃ department. A role assigned at branch applies to all its departments. |
| Record policy | Rules evaluated on the record: status (final records cannot be edited), sensitivity tags, care relationship, consent, ownership (author-only drafts). |
| Break-glass | Time-limited emergency access to a restricted record with a mandatory reason; alerts the privacy officer; reviewed. |

**Multiple roles:** permissions are the union of all roles valid in the scope of the record. A solo doctor
typically holds Hospital Owner + Doctor + Receptionist + Billing Executive.

**Segregation of duties (configurable):** for example, the user who raises a discount cannot approve it; the user
who creates a purchase order cannot approve it above threshold.

## 2. Actions

| Code | Action | Notes |
|---|---|---|
| V | View | Includes search and list. Viewing PHI is audited. |
| C | Create | |
| E | Edit | Only while record is editable (draft / not finalized). |
| A | Approve | Discounts, refunds, POs, cancellations, amendments of others' records where configured. |
| F | Finalize | Sign/lock: clinical documents, results, invoices, discharge. |
| X | Cancel | With reason; original retained. |
| D | Delete | Only drafts, unused master data, or never-used configuration. **Never** for finalized clinical or financial records. |
| Ex | Export | Download/print beyond the standard patient copy; audited. |

## 3. Roles

| Code | Role | Realm | Default scope |
|---|---|---|---|
| SA | Super Admin | Platform | Platform |
| SSA | SaaS Support Admin | Platform | Platform; tenant data only via approved support grant |
| HO | Hospital Owner | Tenant | Organization |
| HA | Hospital Admin | Tenant | Organization or hospital |
| BA | Branch Admin | Tenant | Branch |
| DH | Department Head | Tenant | Department |
| RC | Receptionist | Tenant | Branch |
| DR | Doctor | Tenant | Branch / department + care relationship |
| NU | Nurse | Tenant | Ward / department |
| LT | Lab Technician | Tenant | Lab unit |
| RD | Radiologist | Tenant | Radiology unit |
| PH | Pharmacist | Tenant | Pharmacy store |
| BE | Billing Executive | Tenant | Branch |
| AC | Accountant | Tenant | Hospital / organization |
| IM | Inventory Manager | Tenant | Store(s) / organization |
| HR | HR Manager | Tenant | Hospital / organization |
| PT | Patient | Patient | Own record and linked family members |

Additional templates expected in implementation (same model, no new mechanics): Pathologist (lab verify),
Radiology Technician, Nursing Supervisor, Insurance Desk, Store Keeper, Purchase Officer, OT Coordinator,
Medical Records Officer, Privacy/Compliance Officer.

## 4. Platform-level matrix

| Resource | SA | SSA |
|---|---|---|
| Tenants (create, suspend, reactivate) | V C E A X | V |
| Plans, modules, add-ons, prices | V C E A X | V |
| Tenant subscriptions & SaaS invoices | V C E A X Ex | V |
| Usage metrics | V Ex | V |
| Reference data releases (ICD-10, drug reference) | V C E F | V |
| Feature flags / announcements | V C E X | V C |
| Support tickets | V A | V C E |
| Tenant PHI | — (only via approved support grant, read-only, time-bound) | — (same) |
| Platform audit log | V Ex | V |

Platform roles are never members of a tenant. Support access creates a temporary, audited, tenant-approved grant.

## 5. Tenant matrix – administration

| Resource | HO | HA | BA | DH | AC | IM | HR |
|---|---|---|---|---|---|---|---|
| Organization profile, hospitals | V E | V E | V | V | V | V | V |
| Branches, departments, units | V C E X | V C E X | V E (own) | V | V | V | V |
| Workflow policies | V E | V E | V E (own) | V | — | — | — |
| Users & role assignments | V C E X | V C E X | V C E X (own branch) | V | — | — | V C E (staff profile) |
| Roles (custom) | V C E D | V C E D | V | V | — | — | — |
| Subscription & add-ons (tenant view) | V A | V | — | — | V | — | — |
| Masters: services & tariffs | V A | V C E A X | V E (overrides) | V E (own dept) | V | — | — |
| Masters: clinical templates | V | V C E | V | V C E | — | — | — |
| Masters: items, vendors | V | V | V | V | V | V C E X | — |
| Integrations, API keys, SSO | V A | V C E X | — | — | — | — | — |
| Audit log | V Ex | V Ex | V (own branch) | — | — | — | — |
| Reports (scope-limited) | V Ex | V Ex | V Ex | V Ex | V Ex | V Ex | V Ex |
| Data import / tenant export | A | C | — | — | — | — | — |

## 6. Tenant matrix – patient and clinical

| Resource | HO | HA | BA | DH | RC | DR | NU | LT | RD | PH | BE | PT |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Patient demographics | V | V | V | V | V C E | V C E | V E | V | V | V | V | V E (limited) |
| Patient merge | A | V A | V A | — | C | — | — | — | — | — | — | — |
| Appointments | V | V | V | V | V C E X | V C E X | V | — | V C E (modality) | — | V | V C X (own) |
| Encounters / check-in / queue | V | V | V | V | V C E X | V C E | V C E | V | V | V | V | V (own) |
| Vitals | V¹ | — | — | V | V | V C E | V C E F | — | — | — | — | V (own) |
| Assessment & clinical notes | V¹ | — | — | V² | — | V C E F | V (nursing: C E F) | — | — | — | — | V (released) |
| Diagnosis | V¹ | — | — | V² | — | V C E F | V | V | V | — | V³ | V (released) |
| Prescription / medication orders | V¹ | — | — | V² | — | V C E F X | V (IPD: C⁴) | — | — | V | — | V (own) |
| Lab orders | V¹ | — | — | V² | V C (as advised) | V C X | V C (collection) | V E X | — | — | V | V (own) |
| Lab results | V¹ | — | — | V² | V (print) | V | V | V C E F⁵ | — | — | — | V (released) |
| Radiology orders / reports | V¹ | — | — | V² | V C | V C X | V | — | V C E F | — | V | V (released) |
| Amend finalized clinical record | — | — | — | A⁶ | — | C (own record) | C (own nursing) | C (own results) | C (own reports) | — | — | — |
| Admissions / discharge | V | V | V | V | V C E | V C E F | V E | — | — | — | V | V (own) |
| Bed board / transfers | V | V | V E | V | V C E | V C | V C E | — | — | — | V | — |
| Nursing notes / MAR | V¹ | — | — | V² | — | V | V C E F | — | — | — | — | — |
| OT schedule & records | V | V | V | V A | V C | V C E F | V C E | — | — | — | V | — |
| Consents | V | V | V | V | V C | V C | V C | — | — | — | V | V C X (own) |
| Clinical export / print | Ex | Ex | Ex | Ex | Ex (patient copy) | Ex | Ex (patient copy) | Ex (reports) | Ex (reports) | — | Ex (bills) | Ex (own) |

## 7. Tenant matrix – pharmacy, finance, supply, HR

| Resource | HO | HA | BA | AC | RC | DR | NU | PH | BE | IM | HR | PT |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Dispensing & pharmacy sales | V | V | V | V | — | — | V | V C E F X | V | V | — | V (own) |
| Pharmacy returns | V A | V A | V A | V | — | — | C (ward returns) | V C F | V | V | — | — |
| Charges | V | V | V | V | V C | C (procedure) | C (ward) | C | V C X | — | — | V (own) |
| Invoices | V | V | V | V Ex | V C F | — | — | V C F (pharmacy bill) | V C E F X | — | — | V (own) |
| Payments & receipts | V | V | V | V Ex | V C | — | — | V C | V C X | — | — | C (online pay) |
| Discounts & waivers | A | A | A (limit) | V | C (limit) | C (request) | — | C (limit) | C (limit) | — | — | — |
| Refunds & credit notes | A | A | A (limit) | V A | C | — | — | C | C | — | — | V (own) |
| Insurance pre-auth & claims | V | V | V | V | V | C (clinical justification) | — | — | V C E F X | — | — | V (own status) |
| Day-end closing | V A | V A | V A | V A F | C | — | — | C | C F | — | — | — |
| Doctor revenue share | V A | V A | V | V C E F | — | V (own) | — | — | — | — | — | — |
| Purchase requisitions / POs | V A | V A | V A (limit) | V | — | — | — | C | — | V C E A X | — | — |
| Goods receipt, transfers, adjustments | V | V | V | V | — | — | C (indent) | C (indent, receipt) | — | V C E A F X | — | — |
| Employees, rosters, attendance | V | V | V (own branch) | V | — | V (own) | V (own) | V (own) | V (own) | V (own) | V C E X | — |
| Payroll | V A | V | — | V F | — | V (own payslip) | V (own payslip) | V (own) | V (own) | V (own) | V C E A F | — |

### Footnotes

1. Owner/Admin clinical visibility is **off by default** (administration ≠ clinical access). It is granted only
   if the owner is also a clinician (Doctor role) or by explicit tenant policy, and is audited.
2. Department Head sees clinical records of their department.
3. Billing sees diagnosis codes only where needed for claims/packages, not full notes.
4. Nurse may enter verbal/telephone medication orders if tenant enables it; they require doctor countersign
   within a configured time.
5. Finalize (authorize) lab results requires the Pathologist/Lab Head template or an explicit verify permission.
6. Department Head approval of amendments is an optional tenant policy for others' records; authors always
   amend their own records through versioning.

## 8. Record-level restrictions

| Restriction | Rule |
|---|---|
| Care relationship (configurable strictness) | Doctors see patients they treat, patients of their department, or all patients in the branch — tenant chooses (**ASSUMPTION A-08**: default = all patients in branch, with audit). |
| Sensitive categories | Records tagged sensitive (for example psychiatry, HIV, reproductive health, VIP, MLC) require care relationship or break-glass. |
| Patient-restricted records | Patient may request restriction of specific records (subject to legal review). |
| Draft ownership | Only the author edits a draft; others see drafts only if policy allows. |
| Finalized records | No edit; amendment only, by author or approved user. |
| Branch boundary | Operational work (check-in, billing, dispensing) is limited to the user's branches. Clinical users can view the patient's organization-wide history unless the organization restricts it per hospital (ADR-0012). |
| Portal release | Patients see only record types the tenant releases (for example prescriptions and verified reports). |
| Platform staff | No access to PHI except through approved, time-bound, audited support grants. |

## 9. Delete policy

| Record type | Delete allowed? |
|---|---|
| Draft clinical documents (never finalized) | Author may discard; discard is audited |
| Finalized clinical records, results, prescriptions | **Never.** Amend or mark entered-in-error |
| Finalized invoices, receipts, credit notes | **Never.** Cancel with credit note |
| Patients | **Never** hard-deleted by tenant users; merge or deactivate. Erasure requests follow legal review |
| Master data in use | Deactivate only |
| Master data never used, configuration drafts | Delete allowed |
| Users | Deactivate only |
| Audit logs | Never (retention policy at platform level) |

## 10. Permission catalogue governance

- Permissions are declared by each module in code and documented here; tenants cannot invent permissions.
- Adding a permission to the product requires updating this matrix and the default role templates.
- Entitlements never grant permissions; permissions never bypass entitlements (see SUBSCRIPTION_MATRIX.md §8).

## 11. Implementation status (Phase 04)

- Permission keys and role templates live in `packages/permissions` (single source for API and web apps). Keys
  implemented so far: organization, hospital, branch, department, settings, user, role, audit and support-access
  permissions; platform keys for tenants, platform staff, platform audit and support requests. Later phases add keys
  and extend the templates; the worker re-applies templates to every tenant at start-up.
- All 14 tenant role templates of the Phase 04 list exist (Hospital Owner included). Clinical roles currently hold
  only view permissions for organization structure; their clinical permissions arrive with the clinical phases.
- Coverage rule as implemented: an assignment covers its own scope and everything below it; **view** permissions
  also cover the ancestors of the assigned scope (a branch user can read their hospital and organization profile),
  never siblings. Records outside the caller's scope return 404.
- Escalation prevention: granting a role requires `user:edit` and every permission of the role at the target scope;
  only owners grant or remove the owner role; the last active owner is protected; custom roles may contain only
  permissions the creator holds organization-wide.
- Support access: read-only (`*:view`) in one tenant for the approved window; write methods are refused; every
  session start is audited with the platform actor.

## 12. Implementation status (Phase 05)

- New tenant keys: `subscription:view` (Hospital Owner, Hospital Admin, Accountant) and `subscription:manage`
  (Hospital Owner only by default; can be granted through a custom role). Hospital Admin holds every other tenant
  permission.
- New platform keys: `platform.plan:view` / `edit`, `platform.subscription:view` / `edit`, `platform.payment:record`,
  `platform.settings:edit`. Super Admin holds all; Support Admin gets `plan:view` and `subscription:view`.
- Subscription entitlements are separate from permissions (§8 of [SUBSCRIPTION_MATRIX.md](SUBSCRIPTION_MATRIX.md)): in
  read-only subscription states the API refuses writes whatever the user's permissions, except subscription actions.

## 13. Implementation status (Phase 06)

- New tenant keys: `master:view` (every role through the base view set), `master:edit` (organization masters; Hospital
  Owner and Hospital Admin, organization-wide only), `tariff:edit` (also Branch Admin, for their branch's prices),
  `schedule:edit` (also Branch Admin: branch hours, holidays, doctor availability), `clinical_template:edit` (also
  Department Head, for templates of their department).
- Doctor profiles use the existing `user:edit`, at organization scope or over every department of the doctor.
- New platform key: `platform.terminology:edit` (Super Admin) for importing and publishing code systems.

## 14. Implementation status (Phase 07)

| Permission | Granted by default to |
|---|---|
| `patient:view` | Branch Admin, Department Head, Receptionist, Doctor, Nurse, Lab Technician, Radiologist, Pharmacist, Billing Executive |
| `patient:create` | Branch Admin, Receptionist, Doctor |
| `patient:edit` (demographics, identifiers, contacts, coverage, consent) | Branch Admin, Receptionist, Doctor, Nurse |
| `patient_summary:edit` (allergies, medications, histories) | Doctor, Nurse |
| `patient_document:create` | Branch Admin, Receptionist, Doctor, Nurse, Lab Technician, Radiologist |
| `patient:merge` (merge, unmerge, retract others' documents) | Branch Admin |
| `privacy_notice:edit` | Organization-wide holders only (Hospital Owner, Hospital Admin) |

- Hospital Owner and Hospital Admin hold all of them. A patient is visible where the user's scope covers the
  patient's registration hospital or a hospital where the patient has records.
- Deviation from §5: Receptionists do **not** merge patients by default. Merging moves clinical records, so it is
  given to Branch Admin and can be granted to others through a custom role.
- A merge needs `patient:merge` covering both patients' registration branches.
- A document can be marked entered in error by its uploader or by a holder of `patient:merge` at the document's
  branch.

## 15. Implementation status (Phase 08)

| Permission | Granted by default to |
|---|---|
| `appointment:view` (day view, appointments, queue, leave, waitlist) | Branch Admin, Department Head, Receptionist, Doctor, Nurse, Billing Executive |
| `appointment:book` (book, reschedule, cancel, check in, no-show, link patient, waitlist) | Branch Admin, Receptionist, Doctor |
| `queue:manage` (walk-in, call, seen, left, returned) | Branch Admin, Receptionist, Doctor, Nurse |
| `notification:view` (patient message log) | Branch Admin |
| `schedule:edit` (Phase 06; also doctor leave and blocks) | Unchanged |

- Hospital Owner and Hospital Admin hold all of them.
- Leave can be recorded by a holder of `schedule:edit` at the branch, or at every branch of the doctor for leave
  that covers all branches.
- The public booking page needs no account: an emailed code proves the address, and the manage link allows only
  viewing and cancelling that booking.

## 16. Implementation status (Phase 09)

| Permission | Granted by default to |
|---|---|
| `encounter:view` (visits, worklist, display board) | Branch Admin, Department Head, Receptionist, Doctor, Nurse, Lab Technician, Radiologist, Pharmacist, Billing Executive |
| `encounter:manage` (cancel, entered in error, move to another doctor) | Branch Admin, Receptionist |
| `consultation:conduct` (start, hold, resume, complete, refer) | Doctor |
| `bill:view` | Branch Admin, Receptionist, Billing Executive, Accountant |
| `charge:create` (add and remove unbilled charges) | Branch Admin, Receptionist, Billing Executive |
| `bill:create` | Branch Admin, Receptionist, Billing Executive |
| `payment:collect` | Branch Admin, Receptionist, Billing Executive |
| `bill:cancel` (cancel unpaid bills, void same-day payments) | Branch Admin, Billing Executive |

- Hospital Owner and Hospital Admin hold all of them.
- `consultation:conduct` acts only on the caller's own visits: a doctor cannot start or complete another doctor's
  visit (R9-2). An owner who practises needs the prescriber flag to be assigned visits.
- Receptionists hold billing by default because small clinics bill at the front desk; a custom role can
  separate them.

## 17. Implementation status (Phase 10)

| Permission | Granted by default to |
|---|---|
| `clinical_document:view` (vitals, notes, patient chart) | Department Head, Doctor, Nurse |
| `vitals:record` (record and correct own vitals) | Doctor, Nurse |
| `clinical_document:write` (write, sign, discard and amend own notes; add addenda) | Doctor |
| `clinical_document:void` (mark signed documents entered in error) | Department Head |

- Hospital Owner and Hospital Admin hold all of them.
- Notes are written only by the visit's doctor; only the author edits, signs, discards or amends (R10-6).
- Receptionists, billing staff, lab, radiology and pharmacy roles cannot read clinical documents.
- Entered in error needs a second person with `clinical_document:void`; the author corrects by amendment (R10-9).

## 18. Implementation status (Phase 11)

| Permission | Granted by default to |
|---|---|
| `prescription:view` (read, print and email signed prescriptions) | Department Head, Doctor, Nurse, Pharmacist |
| `order:view` (see investigation and procedure orders) | Branch Admin, Department Head, Receptionist, Doctor, Nurse, Lab Technician, Radiologist, Billing Executive |
| `order:create` (place and cancel orders) | Branch Admin, Receptionist (as advised), Doctor |

- Hospital Owner and Hospital Admin hold all of them.
- Diagnoses and prescriptions are clinical documents: written and signed by the visit's doctor with
  `clinical_document:write`; signing a prescription also needs a prescriber profile with a registration number.
- Pharmacists read prescriptions but not the rest of the clinical record; receptionists do not read prescriptions.
- Orders placed by the desk record the visit's doctor as the advising doctor.
- Doctors' sets are personal: only the owner sees or changes them.
- Branch Admin gained `order:view` and `order:create` so that branch administrators can still grant the Receptionist
  role (a role can only be granted by someone holding all its permissions).

## 19. Implementation status (Phase 12)

| Permission | Granted by default to |
|---|---|
| `investigation_definition:edit` (definitions and modalities) | Department Head, Radiologist, Pathologist |
| `specimen:collect` (collect samples, print labels) | Nurse, Lab Technician, Pathologist |
| `lab:process` (receive, reject, send out, enter results, start corrections) | Lab Technician, Pathologist |
| `lab_result:verify` (verify and release lab results) | Pathologist |
| `radiology:schedule` (book exams on modalities) | Branch Admin, Receptionist, Radiologist, Radiology Technician |
| `radiology:perform` (start exams) | Radiologist, Radiology Technician |
| `radiology_report:write` (write, finalize and correct reports) | Radiologist |
| `result:view` (read, print and email released results) | Branch Admin, Department Head, Receptionist, Doctor, Nurse, Lab Technician, Radiologist, Pathologist, Radiology Technician |

- New role templates: **Pathologist** (patient, visit and order view, document upload, definitions, collection,
  processing, verification, results) and **Radiology Technician** (patient, visit and order view, scheduling, exams,
  results). The system has 16 role templates.
- Hospital Owner and Hospital Admin hold all of them.
- Acknowledging a critical result also needs `clinical_document:view` (clinicians); the desk can read and print
  results but not acknowledge them.
- Only released results are visible through `result:view`; versions in work are seen by the department through the
  result form (`order:view`).
- Definitions are organization-wide: any holder of `investigation_definition:edit` edits them, whatever the scope.
- Branch Admin gained `result:view` and `radiology:schedule` so that it can still grant the Receptionist role.
- In read-only subscription states the department can finish work already started (R12-17).


## 20. Implementation status (Phase 13A)

| Permission | Granted by default to |
|---|---|
| `bill:discount` (give a discount within the limit, request an approval above it) | Branch Admin, Receptionist, Billing Executive |
| `discount:approve` (approve others' requests, give any discount directly) | Branch Admin, Accountant |
| `credit_note:issue` (issue and cancel credit notes) | Branch Admin, Billing Executive, Accountant |
| `refund:pay` (pay and void refunds of bills and deposits) | Branch Admin, Billing Executive, Accountant |
| `deposit:receive` (receive and void deposits) | Branch Admin, Receptionist, Billing Executive |
| `billing:close_day` (see one's own cash day and close it) | Branch Admin, Receptionist, Billing Executive |
| `finance_report:view` (finance reports, everybody's closings) | Branch Admin, Accountant |
| `revenue_share:manage` (rules, statements, payouts) | Accountant |
| `revenue_share:view_own` (one's own statement) | Doctor |

- Hospital Owner and Hospital Admin hold all of them.
- Nobody approves their own discount request; a holder of `discount:approve` gives the discount directly instead.
- Revenue-share rules are organization data: any holder of `revenue_share:manage` edits them; payouts are checked
  against the hospital scope.
- Settling money already owed (payments, credit notes, refunds, voids, day-end) stays possible in read-only
  subscription states; receiving new deposits and new discount requests do not.

## 21. Implementation status (Phase 13B)

| Permission | Granted by default to |
|---|---|
| `stock:view` (stock, batches, ledger, purchase documents, alerts, stock reports) | Branch Admin, Pharmacist, Inventory Manager, Store Keeper, Purchase Officer |
| `pharmacy:dispense` (dispensing, counter sales, customer returns) | Pharmacist |
| `stock:receive` (goods receipts, purchase returns) | Pharmacist, Inventory Manager, Store Keeper |
| `stock:adjust` (adjustments, write-offs, blocking batches) | Pharmacist, Inventory Manager |
| `purchase:order` (raise, submit, cancel and close purchase orders) | Pharmacist, Inventory Manager, Purchase Officer |
| `purchase:approve` (approve purchase orders) | Inventory Manager |
| `store:manage` (stores, reorder levels, vendors) | Branch Admin, Inventory Manager |

- New role templates: **Store Keeper** (stock view and receipts) and **Purchase Officer** (stock view and purchase
  orders). The system has 18 role templates.
- Hospital Owner and Hospital Admin hold all of them.
- The Pharmacist also gained `bill:discount` (within the limit) and `refund:pay`, so the counter can give
  discounts and refund returns; it already had `payment:collect` and `billing:close_day`.
- Vendors are an organization master: any holder of `store:manage` edits them; stores are checked against the
  branch scope.
- In read-only subscription states customer returns, refunds and blocking batches stay possible; sales, receipts,
  orders and adjustments do not.

## 22. Implementation status (Phase 14A)

| Permission | Granted by default to |
|---|---|
| `ward:manage` (wards and beds) | Branch Admin |
| `ipd:view` (bed board, admissions, inpatient chart, IPD reports, prints) | Branch Admin, Receptionist, Doctor, Nurse, Billing Executive |
| `admission:request` (advise admission on a visit) | Doctor |
| `admission:manage` (admit, assign and transfer beds, doctors and departments, complete discharge, cancel) | Branch Admin, Receptionist |
| `bed:housekeeping` (receive in ward, block, unblock, mark clean) | Branch Admin, Receptionist, Nurse |
| `discharge:initiate` (initiate and revoke discharge) | Doctor |
| `discharge:allow_due` (allow discharge with a balance due) | Branch Admin, Accountant |

- Bed categories are an organization master edited with `master:edit` (they set the bed price through a service).
- Hospital Owner and Hospital Admin hold all of them.
- Access to an admission follows its encounter's department: department-scoped staff (the Nurse template) see the
  admissions and wards of their department.
- Any doctor with `clinical_document:write` may write progress notes and the discharge summary on an inpatient visit
  (not only the treating doctor).
- In read-only subscription states, care of admitted patients continues (bed moves, housekeeping, discharge, bed
  charges and bills); admitting and ward set-up are refused.

## 23. Implementation status (Phase 14B)

| Permission | Granted by default to |
|---|---|
| `medication_order:write` (order, change and stop inpatient medicines) | Doctor |
| `mar:record` (record doses given, held, refused or omitted; mark a dose entry in error) | Nurse, Nursing Supervisor |
| `nursing:chart` (nursing notes, intake and output, shift handovers, nursing station) | Nurse, Nursing Supervisor |
| `ward_supply:issue` (issue medicines to inpatients, take returns, give pharmacy clearance) | Pharmacist |
| `ipd:view` (added) | Pharmacist, Nursing Supervisor |

- New system role template **Nursing Supervisor** (department scope): the Nurse's permissions plus nothing that
  admits, moves or discharges patients (`admission:manage` stays with Branch Admin and Receptionist).
- The medication frequency master is an organization master edited with `master:edit`.
- Ward supply also needs the pharmacy feature (`feature.module.pharmacy`) as well as IPD.
- Hospital Owner and Hospital Admin hold all of them.
- In read-only subscription states, ordering, giving and charting medicines, ward supply and returns, and handovers
  continue for admitted patients.

## 24. Implementation status (Phase 14C)

| Permission | Granted by default to |
|---|---|
| `emergency:view` (emergency board, cases and their history) | Branch Admin, Receptionist, Doctor, Nurse, Nursing Supervisor |
| `emergency:register` (register known and unknown patients, assign bays and the doctor) | Branch Admin, Receptionist, Doctor, Nurse |
| `triage:record` (triage, re-triage, move a case along the board) | Doctor, Nurse, Nursing Supervisor |
| `emergency:dispose` (admit, refer, discharge, record death or LAMA; cancel a case registered in error) | Doctor |
| `mlc:access` (see medico-legal details; each view is audited) | Branch Admin, Doctor, Medical Records Officer |
| `mlc:record` (mark a case medico-legal; amend its details with a reason) | Doctor |
| `triage:configure` (the organization's triage scale) | Hospital Owner and Hospital Admin only |
| `mrd:view` (discharged files, deficiencies, request log) | Branch Admin, Medical Records Officer |
| `mrd:manage` (checklist, file review, deficiencies, reopening, legal hold) | Medical Records Officer |
| `record:release` (log record requests and release or refuse them) | Medical Records Officer |

- New system role template **Medical Records Officer** (branch scope): read access to patients, visits, clinical
  documents, orders, prescriptions, results and admissions, plus `mlc:access`, `mrd:view`, `mrd:manage` and
  `record:release`.
- The medico-legal permission is named `mlc:access`, not `mlc:view`, so that time-limited support access (which takes
  every `:view` permission) does not reveal medico-legal details.
- Any doctor with `clinical_document:write` may write notes on an emergency visit; a doctor sees and resolves the
  deficiencies raised against them (`my-deficiencies`).
- Hospital Owner and Hospital Admin hold all of them.
- In read-only subscription states and over plan limits the emergency department is never stopped (ER-01):
  registering, triage, bays, doctor, MLC, disposition and cancellation continue; so do file review, deficiencies,
  request decisions and legal holds. Triage-scale and checklist set-up are refused.

## 25. Implementation status (Phase 15A)

| Permission | Granted by default to |
|---|---|
| `payer:manage` (payer master and its price list; organization scope) | Hospital Owner and Hospital Admin only |
| `insurance:view` (insurance desk, visit insurance, pre-authorizations, claims, reports) | Branch Admin, Billing Executive, Accountant, Insurance Executive |
| `preauth:manage` (payer on the visit; create, submit, record queries, decisions and enhancements; cancel) | Billing Executive, Insurance Executive |
| `claim:manage` (create, refresh, submit and cancel claims, record queries; bill a payer share above the approved pre-authorization with a reason) | Accountant, Insurance Executive |
| `claim:settle` (settlement entries; move a disallowed amount to the patient or write it off) | Accountant |

- New system role template **Insurance Executive** (branch scope): base views, `patient:view`, `patient:edit`,
  `patient_document:create`, `encounter:view`, `bill:view`, `ipd:view`, `insurance:view`, `preauth:manage`,
  `claim:manage`.
- Payers are listed with `master:view`, like other masters.
- In read-only subscription states pre-authorizations, claims and settlements continue (they collect money); payer
  set-up is refused.

## 26. Implementation status (Phase 15B)

| Permission | Granted by default to |
|---|---|
| `ot:view` (OT list, surgeries, theatres, checklist, register) | Branch Admin, Doctor, Nurse, Nursing Supervisor, Pharmacist, OT Coordinator |
| `ot:configure` (theatres, anaesthesia types, checklist items) | Hospital Owner and Hospital Admin only (anaesthesia types and the checklist at organization scope) |
| `surgery:request` (request and change a surgery) | Doctor |
| `ot:schedule` (book, move and cancel) | Branch Admin, OT Coordinator |
| `ot:record` (checklist, consent, start, times, completion with OT charges) | Doctor, Nurse, Nursing Supervisor, OT Coordinator |
| `ot_supply:issue` (consumables and implants, returns) | Pharmacist, OT Coordinator |

- New system role template **OT Coordinator** (branch scope): base views, `patient:view`, `patient_document:create`,
  `encounter:view`, `clinical_document:view`, `ipd:view`, `stock:view`, `ot:view`, `ot:schedule`, `ot:record`,
  `ot_supply:issue`.
- Package rules need `master:edit`. Operation notes and anaesthesia records need `clinical_document:write` (doctors).
- Surgeries are checked at the visit's department when it has one, otherwise its branch.
- In read-only subscription states surgeries continue (request, booking, checklist, consent, times, completion,
  consumables); OT set-up is refused.

## 27. Implementation status (Phase 15C)

| Permission | Granted by default to |
|---|---|
| `indent:create` (request stock for a department or ward, withdraw own requests) | Branch Admin, Department Head, Nurse, Nursing Supervisor, Lab Technician, Radiology Technician, OT Coordinator |
| `indent:issue` (issue, close or reject indents) | Branch Admin, Pharmacist, Inventory Manager, Store Keeper |
| `stock:transfer` (dispatch and receive transfers) | Branch Admin, Pharmacist, Inventory Manager, Store Keeper |
| `asset:view` (register, schedules, tickets, work) | Branch Admin, Department Head, Inventory Manager, Biomedical Engineer |
| `asset:manage` (register and edit assets, schedules, work records, condemn) | Branch Admin, Biomedical Engineer |
| `asset:report` (report a breakdown) | Branch Admin, Department Head, Receptionist, Doctor, Nurse, Nursing Supervisor, Lab and Radiology Technicians, OT Coordinator, Biomedical Engineer, Housekeeping Supervisor |
| `housekeeping:view` | Branch Admin, Receptionist, Nurse, Nursing Supervisor, Housekeeping Supervisor |
| `housekeeping:manage` (raise, assign, start, complete, cancel tasks) | Branch Admin, Nursing Supervisor, Housekeeping Supervisor |
| `ambulance:view` · `ambulance:manage` | Branch Admin, Receptionist |

- New system role templates **Biomedical Engineer** (branch scope: `asset:view`, `asset:manage`, `asset:report`) and
  **Housekeeping Supervisor** (branch scope: `ipd:view`, `housekeeping:view`, `housekeeping:manage`,
  `asset:report`). Store Keeper gains `indent:issue` and `stock:transfer`.
- General items need `master:edit`; store kinds and departments `store:manage`.
- Assets are checked at their department (else the ward's department, else the branch); indents at the requesting
  department or ward.
- In read-only subscription states indents, transfers, breakdown reports, housekeeping tasks and ambulance trips
  continue; the item master, store set-up and the asset register are refused.

## 28. Implementation status (Phase 15D)

| Permission | Granted by default to |
|---|---|
| `hr:self` (own record, roster, attendance, leave and payslips; request leave; decide the leave of one's team as their reporting manager) | Every template |
| `hr:configure` (shifts, leave types, pay components) | Hospital Owner, Hospital Admin, HR Manager |
| `employee:view` | Hospital Owner, Hospital Admin, Branch Admin, Department Head, HR Manager |
| `employee:manage` (employees, credentials, leaving, linking a login) | Hospital Owner, Hospital Admin, Branch Admin, HR Manager |
| `roster:manage` | Hospital Owner, Hospital Admin, Branch Admin, Department Head, Nursing Supervisor, HR Manager |
| `attendance:manage` (attendance and import, leave entered by HR, leave adjustments) | Hospital Owner, Hospital Admin, Branch Admin, HR Manager |
| `leave:approve` | Hospital Owner, Hospital Admin, Branch Admin, Department Head, Nursing Supervisor, HR Manager |
| `payroll:view` (pay structures, runs, payslips) | Hospital Owner, Hospital Admin, HR Manager |
| `payroll:manage` (pay structures; prepare, recalculate, adjust and cancel runs) | Hospital Owner, Hospital Admin, HR Manager |
| `payroll:approve` (approve runs; their payslips become final) | Hospital Owner, Hospital Admin |

- New system role template **HR Manager** (organization scope): the HR permissions except `payroll:approve`, with
  `user:view`, `user:create`, `user:edit` and `role:view`. HR prepares payroll and the owner or an admin approves it
  (maker-checker).
- An employee is checked at their department; staff without a department at their branch, where only holders at the
  branch or above see them (Q-4). Heads of department and nursing supervisors plan and see their department's staff
  (M9).
- Pay is never part of support access (`payroll:view` is excluded, HR-03); an employee sees only their own payslips of
  approved runs.
- In read-only subscription states self-service, rosters, attendance and leave continue; the employee master, HR
  set-up and payroll are refused.

## 29. Implementation status (Phase 16A)

| Permission | Granted by default to |
|---|---|
| `analytics:view` (management dashboard, report library; aggregate figures, no patient data) | Hospital Owner, Hospital Admin, Branch Admin |
| `report_schedule:manage` (scheduled email reports of the dashboard) | Hospital Owner, Hospital Admin |

- Unlike other view permissions, `analytics:view` does not reach up: a Branch Admin sees their branch's dashboard but
  not the hospital's or the organization's (AN-01).
- Pay figures on the dashboard need `payroll:view` over the whole scope (HR-03), and scheduled emails never carry
  them.
- Only holders of `report_schedule:manage` save the addresses reports are sent to (AN-03).

## 30. Implementation status (Phase 16B)

| Permission | Granted by default to |
|---|---|
| `sso:manage` (single sign-on connection and policy) | Hospital Owner, Hospital Admin |
| `sensitive_record:configure` (which records are sensitive) | Hospital Owner, Hospital Admin, Privacy Officer |
| `privacy:review` (review break-glass and archived-record access) | Hospital Owner, Hospital Admin, Privacy Officer |
| `retention:manage` (archive and restore records) | Hospital Owner, Hospital Admin, Medical Records Officer |
| `organization:export` (the organization's data export) | Hospital Owner only |
| `configuration:copy` (copy configuration between hospitals and branches) | Hospital Owner, Hospital Admin |

- New system role template **Privacy Officer** (organization scope): `privacy:review`, `sensitive_record:configure`,
  `audit:view` and the basic views.
- Break-glass needs only `clinical_document:view` and a reason: it is recorded, audited and reviewed (EN-02). The
  treating team (the visit's doctor, the author, staff assigned at the visit's department) needs no reason.
- With password sign-in off, members enter the organization only through its single sign-on; owners may still use a
  password so the organization is never locked out (R16-20).

## 31. Implementation status (Phase 16C)

| Permission | Granted by default to |
|---|---|
| `integration:manage` (credentials, API clients, webhooks) | Hospital Owner, Hospital Admin |

- Payment links use the billing permissions: `payment:collect` to make one, `bill:view` to see them.
- An API client acts with the permissions its scopes stand for, organization-wide, and is the actor in the audit log:
  `patients:read` (patient view), `appointments:read` (appointment view), `visits:read` (visit view), `bills:read`
  (bill view), `appointments:write` (appointment view and booking).

## 32. Implementation status (Phase 16D)

| Permission | Granted by default to |
|---|---|
| `abdm:view` (care contexts, consents, sharing log) | Hospital Owner, Hospital Admin, Medical Records Officer, Privacy Officer |
| `abdm:request` (request records through ABDM and read those received) | Hospital Owner, Hospital Admin, Doctor |

- FHIR reads use the application's permissions for each record: `patient:view` (patient, allergies, files, coverage),
  `encounter:view`, `clinical_document:view` (diagnoses, vital signs, notes), `prescription:view`, `result:view`,
  `insurance:view` (claims), each against the scope of the record's visit.
- ABHA verification and linking visits use `patient:edit`; analyzers are set up with `investigation_definition:edit`
  and used with `lab:process`; finding a study uses `radiology:perform`; claim and pre-authorization submissions use
  `claim:manage` and `preauth:manage`; image archive, ABDM and NHCX connections use `integration:manage`.
- API scope `lab_results:write` stands for `lab:process`; middleware results stay drafts for the laboratory.

## 33. Implementation status (Phase 16E)

| Permission | Granted by default to |
|---|---|
| `accounting:export` (ledger names, accounting export) | Hospital Owner, Hospital Admin, Accountant |
| `bank_file:export` (bank files, vendor bank details) | Hospital Owner, Hospital Admin |
| `biometric_device:manage` (attendance devices and their punches) | Hospital Owner, Hospital Admin, HR Manager |

- An accountant scoped to a hospital exports that hospital only; the whole organization and the ledger names need
  organization scope. Bank files need organization scope.
- Barcode lookup uses `stock:view` on the store's branch; sending a discharge summary uses `discharge:initiate` and
  its log `ipd:view`. The wristband check is part of the medicine chart (`mar:record`).
- Devices authenticate with their own key (not a user); a device acts only for its branch.

## 34. Implementation status (Phase 16F)

No new permissions. `/metrics` is not a user endpoint: it answers only the operator's `METRICS_TOKEN`. Request budgets
apply per user whatever the role (SECURITY_COMPLIANCE.md §5).

