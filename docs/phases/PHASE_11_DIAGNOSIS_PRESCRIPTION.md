# Phase 11 – Diagnosis & Prescription

Status: **Done** (approved 2026-12-12) · Date: 2026-12-12 · Roadmap row 11 · Modules: I (Diagnosis), J (Prescription), Order
service (investigation and procedure orders, ADJ-09), PDF rendering (ADJ-08), sharing through the notification
service

## 1. Objective

Let the visit's doctor record coded or free-text diagnoses, write and sign a prescription, and order investigations
and procedures; print the signed prescription as a PDF in the organization's layout and email it to the patient.
Orders are recorded, printed and charged to the visit; laboratory and radiology processing is Phase 12. Bills and
receipts also gain PDF downloads (R9-11).

## 2. Decisions

| # | Decision |
|---|---|
| — | Phase 10 approved 2026-12-12 (R10-14 deferral accepted). Routine choices follow the recommended option (product-owner instruction). |
| — | No drug, dose or diagnosis content is shipped and nothing is recommended (D-08, PRODUCT_REQUIREMENTS out-of-scope list). Medicines, diagnosis terms and code systems are the organization's own (Phase 06). |
| P11-1 | **Open (legal):** Schedule X and narcotic medicines on electronic prescriptions. Until NDPS and Schedule X rules are validated, the product refuses them on e-prescriptions (the doctor writes them by hand). |

Recommended options taken (routine):

| # | Choice |
|---|---|
| R11-1 | Diagnosis and prescription are new kinds in the Phase 10 clinical document store (R10-1): drafts, signing with a hash, amendment into a new version, addenda and entered in error work exactly as for notes. One current diagnosis document and one current prescription per visit. |
| R11-2 | A diagnosis entry is a code from a published code-system version (ICD-10 once imported, D-08), a term from the organization's diagnosis list, or free text; with type primary or secondary and certainty provisional, confirmed or differential, and a note. The code-system version is stored with the code. Free text is refused at signing when `diagnosis.codingRequired` is on (off by default). Exactly one primary diagnosis is required to sign. |
| R11-3 | A prescription line: medicine from the organization's list or typed, generic name (always printed), brand, form, strength, dose, frequency (free text, e.g. 1-0-1), timing (before food, after food, with food, empty stomach, bedtime), duration (number of days, weeks or months, or "continue"), route and instructions. Plus general advice and an optional review date. No dose or frequency is suggested by the product. |
| R11-4 | Signing a prescription needs the prescriber flag and a registration number on the doctor's profile (catalog J). The prescription number (`numbering.prescription`) is given at the first signature and kept by later versions. |
| R11-5 | Safety checks, computed from the patient's record and shown while writing: a line that matches an active medication allergy (same medicine, or the allergy substance found in the generic or brand name) blocks signing unless the doctor gives a reason, which is stored with the signed content; the same generic twice and an unknown allergy status are warnings only. These are record matches, not clinical advice. |
| R11-6 | Investigation and procedure orders are their own records with their own status (PATIENT_WORKFLOW §2.4): *ordered* or *cancelled* in Phase 11; Phase 12 adds processing statuses. Each order is for one lab, radiology or procedure service, numbered from `numbering.lab_order` (lab) or `numbering.service_order` (radiology and procedures, new). |
| R11-7 | An order posts a charge to the visit at the tariff price (ADJ-05/09). Without a tariff the order is recorded without a charge and marked *not priced*. Cancelling needs a reason and cancels the unbilled charge; a billed order cannot be cancelled until refunds exist (Phase 13). |
| R11-8 | Orders are placed on open or completed visits (the desk often enters the advice after the consultation) by holders of `order:create`: the visit's doctor, or the desk entering a doctor's written advice (role matrix "as advised"); the visit's doctor is recorded as the advising doctor. |
| R11-9 | Doctors keep personal **sets**: named prescription sets and order sets, applied to a visit in one step and editable afterwards. Organization-wide favourites for diagnoses are the Phase 06 diagnosis list. |
| R11-10 | The prescription PDF is rendered on the server from the signed version (never stored, so it always matches the record): organization, hospital and branch header; doctor name, qualifications and registration; patient name, UHID, age and sex; visit number and date; latest vitals; diagnoses (setting `prescription.showDiagnosis`); medicines; investigations advised (the visit's orders); advice; review date; electronic signature line with time, version and hash. A4 or A5 (`print.paperSize`); footer note (`print.footerNote`). Superseded versions print with a "replaced" banner. |
| R11-11 | Print language: English (D-09 technical part). Other languages can be added to the layout later without data changes. |
| R11-12 | Sharing: email only (SMS and WhatsApp wait for D-15). A user with view access sends the signed prescription PDF to the patient's recorded email on request; refused when the patient opted out of email (Phase 08). The message is queued in the notification service, counts towards the email quota, and the PDF is rendered at sending time. |
| R11-13 | Bill and receipt PDFs use the same renderer (R9-11). |
| R11-14 | Access follows ROLE_PERMISSION_MATRIX §6: clinicians (Department Head, Doctor, Nurse) and pharmacists read, print and email signed prescriptions through `prescription:view`; only clinicians read the rest of the record (`clinical_document:view`); receptionists do not (a custom role can add it). |

## 3. Scope

1. **Diagnosis document** on the visit: entries (R11-2), draft → sign → amend; code search in the published
   ICD-10 version or any published system; diagnosis-list terms; free text.
2. **Prescription document**: lines (R11-3), advice, review date; safety checks (R11-5); sign with number (R11-4);
   amend; Schedule X / narcotic refused (P11-1).
3. **Orders** (`app.service_orders`): place one or many from services of kind lab, radiology or procedure, with
   priority (routine or urgent) and a clinical note; charge posting (R11-7); cancel; list per visit and patient.
4. **Doctor sets** (`app.doctor_sets`): create, rename, change, deactivate; apply to a visit.
5. **PDF rendering** (platform service): prescription, bill, receipt.
6. **Share** the prescription by email (R11-12).
7. **Web**: Diagnosis card, Prescription pad, Investigations card on the visit page; sets management; print and
   email buttons; Prescriptions and Orders on the patient Clinical record tab; bill and receipt PDF links.
8. **Merge and timeline** for orders; documents already move (Phase 10).

## 4. Rules

| # | Rule |
|---|---|
| RX-01 | Diagnosis and prescription documents are written only by the visit's doctor on open visits; amendments and addenda as Phase 10. |
| RX-02 | A signed prescription is never changed; an amendment is the next version with a reason, keeps the number and replaces the previous version for printing. |
| RX-03 | Signing a prescription needs at least one line, the prescriber flag and a registration number; allergy matches need a reason (R11-5). |
| RX-04 | Schedule X and narcotic medicines cannot be prescribed electronically (P11-1). |
| RX-05 | Signing a diagnosis needs at least one entry and exactly one primary; free text is refused when coding is required. |
| OR-01 | Orders only for active lab, radiology or procedure services, on open visits. |
| OR-02 | Cancelling an order needs a reason and is refused once its charge is billed. |
| OR-03 | Orders are never deleted; status changes are audited. |
| PR-01 | PDFs are rendered from signed records only; reading a PDF is audited as a view. |
| SH-01 | Email sharing goes only to the patient's recorded email and respects the email opt-out. |

## 5. Permissions

| Permission | Meaning | Default roles |
|---|---|---|
| `prescription:view` | Read, print and email signed prescriptions | Department Head, Doctor, Nurse, Pharmacist |
| `order:view` | See orders | Branch Admin, Department Head, Receptionist, Doctor, Nurse, Lab Technician, Radiologist, Billing Executive |
| `order:create` | Place and cancel orders | Branch Admin, Receptionist (as advised), Doctor |

Diagnosis and prescription writing use `clinical_document:write` (Doctor). Owner and Hospital Admin hold all keys.

## 6. Settings

| Key | Default | Meaning |
|---|---|---|
| `diagnosis.codingRequired` | `false` | Free-text diagnoses are refused at signing |
| `prescription.showDiagnosis` | `true` | Print diagnoses on the prescription |
| `print.paperSize` | `A4` | `A4` or `A5` for prescriptions |
| `print.footerNote` | empty | Text printed at the foot of prescriptions |
| `numbering.service_order` | `{BRANCH}/OR/{YY}{MM}/{SEQ:5}` | Radiology and procedure order numbers |

## 7. Acceptance criteria

| # | Criterion |
|---|---|
| AC-01 | Diagnosis: code from a published version (version stored), diagnosis-list term, free text; one primary to sign; coding-required setting; amend. |
| AC-02 | Prescription: lines validated, Schedule X refused, allergy match needs a reason, duplicate and unknown allergy status warn; signing needs registration; number at first signature kept on amendment. |
| AC-03 | Orders: lab, radiology and procedure orders numbered and charged at the tariff; no tariff → not priced; cancel cancels the unbilled charge; billed order cannot be cancelled; desk orders as advised. |
| AC-04 | Doctor sets: personal, applied to a visit. |
| AC-05 | PDF: prescription renders from the signed version with the doctor's registration, a superseded version carries the banner, a draft has no PDF; bill and receipt PDFs. |
| AC-06 | Email share: queued to the patient's email with the PDF; opted-out patient refused; no email recorded refused. |
| AC-07 | Permissions (pharmacist reads and prints, receptionist cannot read prescriptions, billing sees orders), isolation, read-only subscription, merge moves orders, timeline. |
| AC-08 | Browser test: diagnosis with a code → prescription from a set with an allergy warning and reason → sign → investigation order (charged on the bill) → print PDF → email → complete. |
