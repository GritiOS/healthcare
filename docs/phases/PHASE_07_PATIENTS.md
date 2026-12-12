# Phase 07 – Patient Management

Status: **Done** (approved 2026-12-12) · Date: 2026-12-11 · Roadmap row 07 · Modules: D (patients), Documents service (ADJ-08)

## 1. Objective

Register each person once per organization with a UHID, find them quickly at any branch, keep demographics,
contacts, identifiers, coverage, a patient-level clinical summary (allergies, current medications, histories) and
documents, record the privacy notice, and handle duplicates safely. Visits, appointments and clinical documents
attach to this record from Phase 08 onwards.

## 2. Product-owner decisions (2026-12-11)

| # | Decision |
|---|---|
| P7-1 | Documents: one storage interface with two drivers — VM disk (default, encrypted) and S3-compatible (for example Cloudflare R2). Changing driver is configuration. |
| P7-2 | Registration needs name, sex and date of birth **or** estimated age. Mobile optional. "Unknown patient" registration (temporary name) allowed and completed later. |
| P7-3 | Duplicates: warnings during registration, merge with reason, reversible unmerge, full audit. |
| P7-4 | DPDP privacy notice: each organization writes and versions its own notice (none shipped). Reception records the patient's answer with the notice version. Declining never blocks treatment. |
| — | ADR-0017 free-tier hosting accepted; Phase 06 approved. Further routine choices follow the recommended option (product owner instruction). |

## 3. Scope

1. Patient registration with UHID from the `numbering.patient` format (Phase 06), registration branch, patient category.
2. Demographics: name, sex, birth date (exact or estimated), mobile, alternate mobile, email, address, blood group,
   marital status, occupation, preferred language; unknown-patient flag.
3. Identifiers: ABHA number, ABHA address, passport, voter ID, driving licence, PAN, other. **Aadhaar is not stored**
   (SECURITY_COMPLIANCE.md). One active identifier of a type and value per organization.
4. Contacts / related persons with relationship, emergency and guardian flags.
5. Coverage (insurance) information as text: payer, policy and member numbers, validity. Payer master and claims: Phase 13.
6. Clinical summary: allergy status (unknown, none known, has allergies), allergies, current medications (optional
   link to the medicine master), medical, surgical, family and social history. Free text with optional coding — no
   clinical content is supplied by the product.
7. Documents: upload (PDF, JPEG, PNG, WebP; 10 MB), list, download, mark entered-in-error with reason. Never deleted.
8. Privacy notice: draft → published → retired versions per organization; consent records per patient (append-only).
9. Search by UHID (also merged UHIDs), mobile, identifier or name (similarity), sent in a POST body so PHI never appears in URLs.
10. Duplicate check (name similarity, birth year, mobile, identifiers) before registration; registration refuses
    likely duplicates unless the user confirms.
11. Merge and unmerge with reason; merged record points to the survivor and its UHID still finds the survivor.
12. Timeline from the audit trail (registration, changes, summary, documents, consent, merges; visits from Phase 08).
13. PHI access logging: opening a patient record and downloading a document are audited.
14. Storage usage counted against `limit.storage_gb` (soft limit).
15. Web: Patients search, registration with duplicate warnings, patient record (overview, clinical summary, documents,
    consent, timeline), merge/unmerge, privacy notice editor.

Deferred: patient portal and OTP login (unscheduled, ADJ-07), ABHA creation/verification (Phase 16), photo capture,
ID-card printing (Phase 11 PDF service), emergency registration during read-only subscription states (with ER, Phase 09),
erasure requests (legal review).

## 4. Rules

| # | Rule |
|---|---|
| PT-01 | One patient per organization; UHID is issued once, never reused or changed, unique per organization. |
| PT-02 | Patients are never deleted. Merged patients keep their record with a pointer to the survivor. |
| PT-03 | Birth date is exact or estimated (flagged). Age is always computed, never stored. |
| PT-04 | Unknown patients need only a temporary name; completing them clears the flag and is audited. |
| PT-05 | Identifiers: one active value per type in the organization; Aadhaar is refused. |
| PT-06 | Summary entries (allergies, medications, histories) are corrected by editing (audited) or marked entered-in-error with a reason; never deleted. Recording an allergy sets the status to "has allergies"; "none known" is refused while active allergies exist. |
| PT-07 | Documents are immutable files; entered-in-error hides them from default lists but keeps the file. Content type is checked from the file bytes. |
| PT-08 | Privacy notice versions are immutable once published; one published version at a time; consent records are append-only and reference the version shown. |
| PT-09 | Merge moves every linked record of the merged patient to the survivor and records what moved; unmerge moves exactly those records back. A patient cannot be merged twice or into a merged patient. Later modules register their linked records with the merge service. |
| PT-10 | Search and duplicate checks are POST requests; PHI never goes into URLs or logs. |
| PT-11 | Viewing a patient record or document is audited (PHI access log). |
| PT-12 | Demographics and the clinical summary are visible organization-wide to holders of `patient:view` (identity is shared, ADR-0012). Documents follow `patients.historyVisibility`: with `hospital`, documents uploaded at other hospitals are hidden. |

## 5. Permissions

| Key | Meaning | Default roles |
|---|---|---|
| `patient:view` | Search and view patients | Owner, Hospital Admin, Branch Admin, Department Head, Receptionist, Doctor, Nurse, Lab Technician, Radiologist, Pharmacist, Billing Executive |
| `patient:create` | Register patients (at a branch in scope) | Owner, Hospital Admin, Branch Admin, Receptionist, Doctor |
| `patient:edit` | Edit demographics, identifiers, contacts, coverage; record consent | Owner, Hospital Admin, Branch Admin, Receptionist, Doctor, Nurse |
| `patient_summary:edit` | Allergies, medications, histories | Owner, Hospital Admin, Doctor, Nurse |
| `patient_document:create` | Upload documents, mark own uploads entered-in-error | Owner, Hospital Admin, Branch Admin, Receptionist, Doctor, Nurse, Lab Technician, Radiologist |
| `patient:merge` | Merge and unmerge | Owner, Hospital Admin, Branch Admin |
| `privacy_notice:edit` | Write and publish the privacy notice | Owner, Hospital Admin |

Deviation from ROLE_PERMISSION_MATRIX §6: receptionists do not merge (no request/approval flow yet); they see
duplicate warnings and ask an administrator.

## 6. Acceptance criteria

| # | Criterion |
|---|---|
| AC-01 | Registration with exact or estimated birth date and unknown patients; UHID from the numbering format; demographics, identifiers, contacts, coverage edited with optimistic locking and audit. |
| AC-02 | Search by UHID, merged UHID, mobile, identifier and name; nothing PHI in URLs. |
| AC-03 | Duplicate warnings and refusal without confirmation; identifier uniqueness; Aadhaar refused. |
| AC-04 | Clinical summary rules PT-06. |
| AC-05 | Documents upload/download on both storage drivers, type check, size limit, entered-in-error, storage usage, visibility PT-12. |
| AC-06 | Privacy notice versions and consent records PT-08. |
| AC-07 | Merge and unmerge PT-09 with audit and timeline. |
| AC-08 | PHI view logging; tenant isolation; permissions per §5. |
| AC-09 | Browser test of register → duplicate warning → summary → document → consent → merge. |
