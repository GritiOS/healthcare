# Patient Workflow

Phase 01 · Status: **PROPOSED** · Last updated: 2026-12-11

This document defines the patient lifecycle, the status models of the main records, who acts at each stage, and
the exceptions. Clinical content (triage categories, assessment templates, normal ranges, consent wording) is
**tenant configuration**; the product does not define clinical protocols.

## 1. Core concepts

| Concept | Meaning | Owner module |
|---|---|---|
| **Patient** | A person registered with the organization (UHID). Lives across all encounters. | D |
| **Appointment** | A reserved slot with a doctor/resource. Does not mean the patient arrived. | E |
| **Encounter** | One episode of care: OPD visit, ER case, inpatient stay, day care, tele-consultation. Type-specific details hang off one shared record. | Encounter core (F/P/AC/W use it) |
| **Queue entry** | The patient's place in a service-point queue (doctor, vitals, lab collection, pharmacy, billing). Independent of encounter status. | F |
| **Clinical document** | Vitals, assessment, notes, diagnosis, prescription, discharge summary. Draft → Final → Amended. | G, I, J, P |
| **Order** | Request for lab, radiology, procedure, medication, diet. Own status model. | Order service |
| **Charge / Invoice / Payment** | Financial items on the patient account. Own status model. | N |

**Principle:** encounter status, queue status, order status and billing status are **separate state machines**.
Mixing them into a single "visit status" is the most common HMS design error; it breaks as soon as a patient
pays partially, waits for a lab result, or sees two doctors.

Encounter statuses align with FHIR `Encounter.status` (R4) so interoperability mapping is direct.

## 2. Status models

### 2.1 Appointment

```mermaid
stateDiagram-v2
    [*] --> Requested: online request (if approval policy on)
    [*] --> Booked: staff or auto-confirmed booking
    Requested --> Booked: confirmed
    Requested --> Cancelled: rejected
    Booked --> Rescheduled: moved (new appointment linked)
    Booked --> Cancelled: by patient / clinic
    Booked --> CheckedIn: patient arrives
    Booked --> NoShow: session end + grace, no arrival
    CheckedIn --> Fulfilled: encounter finished
    Rescheduled --> [*]
    Cancelled --> [*]
    NoShow --> [*]
    Fulfilled --> [*]
```

| Transition | Responsible | Rules |
|---|---|---|
| Book | Receptionist, Patient (portal), Doctor | Slot capacity and overbooking policy |
| Cancel | Receptionist, Patient (within policy window), Doctor | Reason mandatory; refund policy if prepaid |
| Reschedule | Receptionist, Patient | Original kept as "Rescheduled" linked to new |
| Check-in | Receptionist, kiosk/Scan & Share (later) | Creates Encounter (status Arrived) and Queue entry |
| No-show | System job | Configurable grace; can be reverted by staff same day |

### 2.2 Encounter (all types)

```mermaid
stateDiagram-v2
    [*] --> Planned: admission request / scheduled tele-visit
    [*] --> Arrived: check-in or walk-in registration
    Planned --> Arrived
    Planned --> Cancelled
    Arrived --> Triaged: ER triage or nursing vitals (optional step)
    Arrived --> InProgress: doctor opens consultation
    Triaged --> InProgress
    InProgress --> OnHold: awaiting results / sent for investigation
    OnHold --> InProgress: patient returns to doctor
    InProgress --> Finished: doctor completes + completion rules met
    Arrived --> Cancelled: left before consultation
    Triaged --> Cancelled: left without being seen
    Finished --> [*]
    Cancelled --> [*]
    Arrived --> EnteredInError
    EnteredInError --> [*]
```

| Status | FHIR | Meaning |
|---|---|---|
| Planned | planned | Expected (admission booked, tele-visit scheduled) |
| Arrived | arrived | Patient physically present / joined |
| Triaged | triaged | Triage or pre-consult assessment done |
| InProgress | in-progress | Under care (IPD stays here until discharge) |
| OnHold | onleave | Temporarily away (investigations; IPD leave) |
| Finished | finished | Care episode complete |
| Cancelled | cancelled | Ended without care (with reason: LWBS, patient left, duplicate) |
| EnteredInError | entered-in-error | Created by mistake; kept for audit |

**Completion rules (configurable per branch):** all clinical documents finalized or explicitly left as draft
with reason; billing settled or marked credit (policy); follow-up decision recorded. IPD finishing is driven by
discharge (section 5).

### 2.3 Clinical document

```mermaid
stateDiagram-v2
    [*] --> Draft
    Draft --> Final: author signs
    Draft --> Discarded: author discards (draft only, audited)
    Final --> Amended: new version with reason (previous kept)
    Amended --> Amended: further amendment
    Final --> EnteredInError: wrong patient / wrong record, with reason and approval
```

Final and amended versions are **never deleted or overwritten**. Addenda (additional information without changing
original content) are attached to the final version.

### 2.4 Order (lab / radiology / procedure)

```mermaid
stateDiagram-v2
    [*] --> Ordered
    Ordered --> Scheduled: radiology/procedure slot booked
    Ordered --> Collected: sample collected (lab)
    Scheduled --> InProgress
    Collected --> Received: lab accession
    Received --> Rejected: sample rejected (reason)
    Rejected --> Collected: recollection
    Received --> InProgress
    InProgress --> ResultEntered
    ResultEntered --> Verified: authorized by permitted user
    Verified --> Reported: released to doctor / patient
    Reported --> Corrected: amended result (previous kept)
    Ordered --> Cancelled: before processing (reason; charge reversal)
```

### 2.5 Prescription and medication order

Draft → Signed (issued) → Partially dispensed → Dispensed; Signed → Cancelled (only if not dispensed);
Signed → Superseded (new version). IPD medication orders additionally: Active → Held → Stopped/Completed, and
feed the MAR.

### 2.6 Invoice and payment

```mermaid
stateDiagram-v2
    [*] --> Open: charges accumulating (IPD / multi-department)
    [*] --> Draft: OPD bill being prepared
    Open --> Draft: final bill prepared
    Draft --> Finalized: bill number issued
    Finalized --> PartiallyPaid
    Finalized --> Paid
    PartiallyPaid --> Paid
    Finalized --> Cancelled: reason + approval, credit note issued
    Paid --> Refunded: full / partial refund via credit note
```

Billing status is reported on the encounter as a **derived** value (Unbilled / Billed / Partially paid / Paid /
Credit), never as an encounter status.

---

## 3. OPD workflow (scheduled appointment)

```mermaid
flowchart LR
    R[Registration] --> A[Appointment] --> CI[Check-in] --> V[Encounter created]
    V --> VT[Vitals]
    VT --> C[Consultation]
    C --> AS[Assessment] --> DX[Diagnosis]
    DX --> INV[Investigation orders]
    DX --> RX[Prescription]
    INV -.results.-> C
    RX --> B[Billing] --> P[Payment] --> VC[Visit completion] --> FU[Follow-up]
```

| # | Stage | Responsible | Inputs / actions | Status effects | Configurable policy |
|---|---|---|---|---|---|
| 1 | Registration | Receptionist, Patient (portal) | Search first (duplicate check), quick or full registration, ABHA link | Patient created | Mandatory fields; ABHA prompt |
| 2 | Appointment | Receptionist, Patient, Doctor | Select doctor, slot, type; advance payment optional | Appointment Booked | Online booking; prepayment |
| 3 | Check-in | Receptionist | Verify identity, update details, collect registration/consult fee if policy | Appointment CheckedIn; Encounter Arrived; Queue entry Waiting | Pay-before-consult; token format |
| 4 | Visit creation | System | Encounter linked to appointment, doctor, department, payer | — | Free follow-up window detection |
| 5 | Vitals | Nurse / assistant | Vitals and pre-consult questions | Encounter Triaged (optional) | Vitals step on/off; mandatory set |
| 6 | Consultation | Doctor | Calls patient from worklist | Encounter InProgress; Queue InConsultation | — |
| 7 | Assessment | Doctor | Complaints, history, examination (template) | Clinical documents Draft | Template per department |
| 8 | Diagnosis | Doctor | ICD-10 provisional/final | Draft | Coding mandatory or optional |
| 9 | Investigation | Doctor | Orders; patient sent to lab/radiology | Orders Ordered; Encounter OnHold (if waiting) | Order sets |
| 10 | Prescription | Doctor | Drugs, advice, follow-up date; sign | Prescription Signed; documents Final | Print/share on sign |
| 11 | Billing | Billing / Receptionist | Charges from consult, orders, pharmacy consolidated | Invoice Finalized | Bill at check-in or at end |
| 12 | Payment | Billing | Payment modes; receipts | Invoice Paid / PartiallyPaid | Credit allowed for categories |
| 13 | Visit completion | Doctor / System | Completion rules checked | Encounter Finished; Appointment Fulfilled | Auto-complete on sign + payment |
| 14 | Follow-up | Receptionist / System | Book follow-up; reminder scheduled | New Appointment Booked | Free follow-up days |

**Patient returning with results the same day:** encounter goes OnHold → InProgress; doctor adds an addendum
or, if documents are still draft, completes them. Results arriving after encounter finished are attached to the
order and surface on the doctor's "results to review" list; reviewing them may create a follow-up encounter.

## 4. Walk-in workflow

```mermaid
flowchart LR
    R[Search / register] --> T[Walk-in token] --> CI[Check-in] --> C[Consultation] --> AS[Assessment] --> DX[Diagnosis] --> RX[Prescription] --> B[Billing] --> X[Completion]
```

Differences from scheduled OPD:

- No appointment record; encounter is created directly with source = walk-in. Token and queue entry are issued
  at the same time (one action at the desk).
- Queue position follows the configured mix of appointments and walk-ins (for example, interleave or
  appointment-first).
- For a solo doctor with check-in disabled, "start consultation" on a new patient creates the encounter
  directly.

## 5. IPD workflow

```mermaid
flowchart TB
    AR[Admission request<br/>from OPD / ER / direct] --> AD[Admission<br/>consent, deposit, payer]
    AD --> BA[Bed allocation]
    BA --> IA[Initial assessment<br/>nursing + doctor]
    IA --> DC[Doctor consultation & orders]
    DC --> NC[Nursing care]
    NC --> MA[Medication administration - MAR]
    DC --> INV[Investigations]
    NC --> DR[Daily rounds]
    DR --> DC
    DR --> DP[Discharge planning]
    DP --> FB[Final billing & clearances]
    FB --> DS[Discharge summary - finalized]
    DS --> D[Discharge]
```

**Admission status (sub-status of an inpatient Encounter)**

| Admission status | Encounter status | Responsible | Notes |
|---|---|---|---|
| Requested | Planned | Doctor | Admission advice with expected date, ward class, estimate |
| Admitted | InProgress | Admission desk | Consent captured; deposit per policy; payer and pre-auth details; wristband printed |
| Bed assigned | InProgress | Admission desk / nursing | Bed board updated; bed charges start per rule |
| Under treatment | InProgress | Doctor, Nurse | Rounds, orders, MAR, nursing notes |
| On leave | OnHold | Doctor | Approved leave; bed retained or released per policy |
| Discharge planned | InProgress | Doctor | Expected discharge date; triggers clearances |
| Discharge initiated | InProgress | Doctor | Discharge order; summary drafted |
| Clearance | InProgress | Pharmacy, lab, nursing, billing | Returns, pending orders resolved, final bill |
| Discharged | Finished | Admission desk / nursing | Bed released to housekeeping; summary final; patient leaves |
| Cancelled | Cancelled | Admission desk | Admission reversed before care; charges reversed |

**Discharge types:** normal, on request, DAMA/LAMA (with signed acknowledgement), referred/transferred out,
absconded, death (with death record and, where applicable, MLC procedures). Each requires its own documents,
configured by the hospital.

**Transfers:** bed, ward, department and treating-doctor transfers are events on the inpatient encounter, each
with time, reason and user, and each may change tariffs from the transfer time.

## 6. Emergency workflow

```mermaid
flowchart LR
    ER[Emergency registration<br/>known or unknown patient] --> TR[Initial triage<br/>tenant-defined categories]
    TR --> CA[Clinical assessment]
    CA --> ET[Emergency treatment & orders]
    ET --> DRV[Doctor review]
    DRV --> ADM[Admission → IPD]
    DRV --> REF[Referral out]
    DRV --> DIS[Discharge]
    DRV --> DTH[Death]
    DRV --> LAMA[LAMA / DAMA]
```

| Stage | Responsible | Rules |
|---|---|---|
| Registration | Receptionist / ER nurse | Minimal data; unknown patient allowed ("Unknown Male ~40y" + temporary UHID). **Never blocked** by billing, plan limits or missing data. MLC flag if applicable. |
| Triage | ER nurse / doctor | Scale and categories configured by the hospital (for example a five-level scale); product records category, time, user. |
| Assessment & treatment | ER doctor, ER nurse | Same clinical documents and order service as OPD/IPD. |
| Doctor review | ER doctor / specialist | Disposition decision recorded with time. |
| Disposition | ER doctor | Admit: encounter converts to inpatient (same encounter chain, linked). Refer: referral letter. Discharge: summary + prescription. Death / LAMA: specific documents. |

Billing in ER is **deferred** by default (charges accumulate on an open account); collection happens at
disposition according to policy.

## 7. Exceptions and edge cases

| Situation | Handling |
|---|---|
| Duplicate patient registered | Merge tool; losing record marked merged with pointer; encounters re-linked; fully audited; unmerge supported |
| Wrong patient selected for a note/order | Document/order marked EnteredInError with reason and approval; re-entered on correct patient |
| Appointment no-show | System marks NoShow; prepayment handled per refund policy |
| Doctor unavailable after booking | Bookings listed for reassignment or reschedule; patients notified; never silently cancelled |
| Patient leaves before consultation | Encounter Cancelled (reason LWBS); fees refunded per policy |
| Patient leaves before paying | Invoice remains Finalized/unpaid; outstanding shown on next visit |
| Partial payment / credit | Invoice PartiallyPaid; credit allowed only for permitted categories |
| Refund | Credit note + refund payment with approval; original invoice unchanged |
| Bill cancellation after payment | Cancellation with approval and credit note; refund recorded |
| Investigation result after visit finished | Attached to order; listed for doctor review; optional follow-up encounter |
| Sample rejected | Order Rejected → recollection; patient notified |
| Cross-referral to another doctor same day | New encounter linked to the original (referral) or additional practitioner on same encounter (**OPEN D-07**) |
| Transfer to another branch | Patient identity shared; new encounter at target branch; records visible per access rules |
| Encounters open at day end | Policy: auto-finish if documents signed; otherwise flag on "incomplete encounters" list for doctor |
| Amendment after finalization | New version with reason; original retained and viewable |
| Death in ER/IPD | Death record, cause documentation per hospital configuration; records locked to restricted amendment |
| Medico-legal case | MLC flag; restricted access and amendment; police intimation details recorded; extended retention |
| Readmission | New inpatient encounter linked to previous; readmission interval report |
| Subscription lapsed | Clinical read access and ER never blocked; new non-emergency registrations may be restricted (see SUBSCRIPTION_MATRIX.md) |
| Network outage at clinic | No offline mode (ADR-0013); drafts auto-saved, requests retried idempotently on reconnect, connection status shown |

## 8. Responsibility summary

| Stage | Receptionist | Nurse | Doctor | Lab/Rad | Pharmacist | Billing |
|---|---|---|---|---|---|---|
| Registration | ● | ○ (ER) | ○ (solo) | ○ (walk-in lab) | ○ (OTC) | |
| Appointment/check-in | ● | | ○ | | | |
| Vitals/triage | | ● | ○ | | | |
| Consultation, assessment, diagnosis | | | ● | | | |
| Orders, prescription | | ○ (verbal orders, IPD, needs countersign) | ● | | | |
| Sample/imaging/results | | ○ (collection) | | ● | | |
| Dispensing | | | | | ● | |
| Billing/payment | ● | | ○ (solo) | | ○ | ● |
| Admission/discharge | ● (desk) | ● | ● | | ○ clearance | ● clearance |

● primary · ○ secondary / configuration-dependent
