# Security & Compliance

Phase 01 · Status: **PROPOSED** · Last updated: 2026-12-11

> **No compliance claim.** Implementing a control does not make the platform or its customers compliant with any
> law or standard. Every item marked _Validation needed_ requires review by qualified legal counsel, a tax
> professional, a security assessor or the relevant certifying body before it is described to customers as met.

## 1. Security architecture overview

| Domain           | Design                                                                                                                             |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Identity         | Global user identity, per-organization membership; patient identities in a separate realm                                          |
| Authentication   | Password (argon2id) + TOTP MFA; OTP for patients; SSO (OIDC/SAML) for Enterprise                                                   |
| Authorization    | Entitlement → permission → scope → record policy (ROLE_PERMISSION_MATRIX.md)                                                       |
| Tenant isolation | PostgreSQL RLS + tenant context per transaction + tenant-prefixed storage + tenant-keyed caches                                    |
| Encryption       | TLS 1.2+ in transit; AES-256 at rest (KMS) for DB, backups, object storage, cache; field-level encryption for selected identifiers |
| Audit            | Append-only, hash-chained audit and PHI access logs                                                                                |
| Integrity        | Finalized clinical and financial records immutable; versioned amendments                                                           |
| Availability     | Multi-AZ, backups, cross-region DR                                                                                                 |
| Secure SDLC      | Threat modelling, code review, SAST, dependency/secret scanning, DAST, annual penetration test                                     |

## 2. Authentication

- Password policy aligned with NIST SP 800-63B (length over complexity, breached-password check).
- MFA mandatory for platform staff and tenant owners/admins; configurable for clinical roles (recommended on).
- Brute-force protection: rate limiting, progressive delay, lockout with admin unlock.
- Patient portal: mobile OTP (+ optional PIN); OTP rate limits; OTP never logged.
- Account recovery verified by MFA or admin; all recovery events audited and notified.

## 3. Authorization

- Deny by default; permission catalogue in code; role templates per release.
- Guards on every API route; record policies in domain services (not only UI).
- Break-glass for restricted records: reason required, time-limited, notification to privacy officer, review queue.
- Support access by platform staff: requested → approved by tenant owner/admin → time-boxed, read-only by
  default → fully audited → visible to tenant.

## 4. Session management

| Setting                 | Default (configurable per tenant within platform bounds)                                              |
| ----------------------- | ----------------------------------------------------------------------------------------------------- |
| Access token lifetime   | 10 minutes (implemented)                                                                              |
| Refresh token           | Rotating, revocable, bound to device/session record                                                   |
| Idle timeout            | 30 minutes via refresh-token expiry (implemented); shorter clinical-workstation lock in a later phase |
| Absolute session        | 12 hours (implemented)                                                                                |
| Shared workstation mode | Quick lock + PIN re-entry (planned with the first clinical screens, Phase 09)                         |
| Concurrent sessions     | Visible to user; admin can revoke                                                                     |
| Logout                  | Server-side revocation of refresh token                                                               |

## 5. API security

- OWASP API Security Top 10 as checklist; OWASP ASVS Level 2 as design target.
- Input validation (schemas) on every endpoint; output encoding; parameterized queries only.
- Object-level authorization on every record fetch (prevents IDOR across branches/tenants).
- Rate limiting per user, per tenant, per API client; WAF at edge (not yet in place: finding F-06).
- Request budgets per endpoint group (Phase 16F, `platform/http/request-rate-limit.guard.ts`); a refused request gets
  429 with `Retry-After`:

  | Group              | Paths                                                                         | Budget (default)                    | Setting                          |
  | ------------------ | ----------------------------------------------------------------------------- | ----------------------------------- | -------------------------------- |
  | Signed-in user     | every authenticated endpoint                                                  | 600 a minute per user               | `RATE_LIMIT_USER_PER_MINUTE`     |
  | Public             | sign-in, password reset, invitations, sign-up, booking page                   | 120 a minute per address            | `RATE_LIMIT_PUBLIC_PER_MINUTE`   |
  | Provider callbacks | `/api/v1/integration-callbacks`, `/api/v1/abdm-bridge`, `/api/v1/nhcx-bridge` | 600 a minute per address            | `RATE_LIMIT_PROVIDER_PER_MINUTE` |
  | API clients        | `/api/ext/*`                                                                  | per key (Phase 16C)                 | —                                |
  | Attendance devices | `/api/device/*`                                                               | 120 a minute per device (Phase 16E) | —                                |
  | Health and metrics | `/health/*`, `/metrics`                                                       | none                                | —                                |

  Narrower limits stay on top: sign-in per address and per account (lock after 5 failures), password reset, sign-up and
  invitations. `RATE_LIMIT_NAMESPACE` separates the budgets of environments that share one Redis. A hospital whose staff share one public address stays far below the public budget (sign-ins and token
  refreshes of 150 staff are about 20 a minute).

- Security headers: the API sends helmet's headers (HSTS, CSP, frame-ancestors, nosniff, referrer policy) and
  `Cache-Control: no-store`; the browser apps ship a strict CSP without `unsafe-inline`, `X-Frame-Options: DENY` and a
  permissions policy (`packages/ui/src/security-headers.ts`, written to each app's `dist/_headers`).
- CORS restricted to known origins; CSRF protection for cookie-based flows; security headers (CSP, HSTS).
- Idempotency keys on payment and create endpoints.
- API clients: OAuth client credentials, scoped, rotatable secrets.

## 6. Clinical record integrity and audit trails

- Draft → Final → Amended model (PATIENT_WORKFLOW.md §2.3); DB triggers block updates to finalized rows.
- Every create, update, finalize, amend, cancel, print, export and PHI view is audited with actor, time, IP,
  device, reason where applicable.
- Electronic signature: finalization by an authenticated user with prescribing/authorizing permission; signature
  image on printouts is presentation, the legal signature is the authenticated, audited finalization event.
  Whether this meets legal requirements for e-prescriptions and certificates (IT Act electronic signature rules)
  — _Validation needed_.
- Patients can receive an access report of who viewed their record (later release).

## 7. Patient consent

| Consent type                       | Captured where                          | Notes                                                     |
| ---------------------------------- | --------------------------------------- | --------------------------------------------------------- |
| Data processing notice / consent   | Registration (staff-assisted or portal) | DPDP notice in plain language; languages per D-09         |
| Treatment/procedure consents       | Admission, procedures, OT               | Content supplied by hospital; signed digitally or scanned |
| Communication (SMS/WhatsApp/email) | Registration, portal                    | Opt-in/out per channel; WhatsApp opt-in mandatory         |
| Health data sharing via ABDM       | ABDM consent manager                    | Consent artefacts stored and honoured                     |
| Research/secondary use             | Explicit, separate                      | Not used by default                                       |
| Guardian/representative            | For minors and incapacitated persons    | Linked related person                                     |

Withdrawal is recorded (not deleted) and enforced prospectively.

## 8. Data protection details

- **Aadhaar:** not stored. ABHA used instead. Any future Aadhaar use requires Aadhaar Act compliance (including
  Aadhaar Data Vault) — _Validation needed_.
- PHI never in logs, URLs, analytics tools, error trackers, or non-production environments.
- Data minimization in notifications and integrations.
- Field-level encryption for government ID numbers and other high-risk identifiers.
- Production access by engineers: just-in-time, approved, audited, via bastion/session manager; no standing access.

## 9. Backup and disaster recovery

| Item                       | Target / approach                                                                                                                                                                                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RPO                        | ≤ 15 min (PITR typically ≈ 5 min)                                                                                                                                                                                                                                                                       |
| RTO                        | ≤ 4 h region failure; ≤ 1 h single-AZ failure (Multi-AZ failover)                                                                                                                                                                                                                                       |
| Backups                    | Automated daily + PITR 35 days; cross-region copies (Hyderabad); encrypted; immutable copies (object lock)                                                                                                                                                                                              |
| Single-VM plan (Phase 16F) | Nightly encrypted dump and documents (`infra/deploy/backup/backup.sh`), WAL archiving with a weekly base backup (`compose.wal.yaml`, RPO about 10 minutes), off-server copies with rclone, backup-age alert; restore and point-in-time restore in RUNBOOK.md; drills in docs/operations/DR_DRILL_LOG.md |
| DR                         | Infrastructure as code; documented runbook; DR drill twice a year                                                                                                                                                                                                                                       |
| Restore tests              | Quarterly; results recorded                                                                                                                                                                                                                                                                             |
| Tenant-level restore       | Logical export/import by tenant                                                                                                                                                                                                                                                                         |

## 10. Data retention

- Retention is configured per record type with a platform minimum; tenants may extend, not shorten below legal
  minimum.
- Clinical records: no automatic deletion in initial releases. Retention durations differ by law, record type and
  state (for example outpatient records, inpatient records, MLC records, records of minors, PCPNDT records,
  controlled-drug registers) — _Validation needed_ to build the retention schedule.
- Legal hold overrides retention.
- After subscription cancellation, data handling follows **OPEN D-10** and contract terms.
- Audit logs: online retention per plan, archived thereafter; never below legal minimum.

## 11. Indian regulatory landscape (to be validated)

| Law / standard                                                                                      | Relevance                                                                                                                  | Product support (planned)                                                                                                                                                              | Validation needed                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Digital Personal Data Protection Act, 2023** and **DPDP Rules, 2025** (phased commencement)       | Hospitals are Data Fiduciaries; the platform is a Data Processor for tenant data (and fiduciary for its own customer data) | Notice & consent capture, purpose tagging, access/correction request workflow, breach detection and notification support, security safeguards, retention controls, processor agreement | Role determination, notice content, consent vs legitimate use for treatment, children's data rules, breach timelines, applicable commencement dates, whether any tenant could be a Significant Data Fiduciary |
| IT Act 2000 and related rules (incl. SPDI Rules 2011 where still applicable during DPDP transition) | Reasonable security practices; electronic records and signatures                                                           | ISO 27001-aligned controls; audit; e-sign approach                                                                                                                                     | Applicability during transition; e-signature validity for prescriptions/certificates                                                                                                                          |
| **CERT-In Directions (April 2022)**                                                                 | Report specified cyber incidents within 6 hours; maintain ICT logs for 180 days in India; time sync                        | Incident response runbook; log retention ≥180 days in India; NTP sync                                                                                                                  | Procedures and contact registration                                                                                                                                                                           |
| **ABDM** policies (Health Data Management Policy, sandbox and certification requirements)           | Required to integrate                                                                                                      | Consent-based sharing, FHIR profiles, security controls                                                                                                                                | NHA certification, security audit                                                                                                                                                                             |
| EHR Standards for India (MoHFW, 2016)                                                               | Recommended standards (ICD-10, LOINC, SNOMED CT, FHIR/HL7, DICOM)                                                          | Coding and interoperability design                                                                                                                                                     | Confirm current guidance                                                                                                                                                                                      |
| Telemedicine Practice Guidelines (2020)                                                             | Teleconsultation conduct, e-prescription rules                                                                             | Tele-consult flow, identification, record keeping                                                                                                                                      | Mapping guideline rules to product flows                                                                                                                                                                      |
| Indian Medical Council (Professional Conduct) Regulations / NMC rules                               | Record keeping and prescription requirements for doctors                                                                   | Registration number on prescription, record retention                                                                                                                                  | Current NMC regulations and retention periods                                                                                                                                                                 |
| Clinical Establishments Act and state rules                                                         | Facility record keeping, displays, standards (state-dependent)                                                             | Configurable records and reports                                                                                                                                                       | State-wise applicability                                                                                                                                                                                      |
| Drugs and Cosmetics Act & Rules (Schedules H, H1, X) / NDPS Act                                     | Pharmacy registers and controlled drugs                                                                                    | Registers, batch tracking                                                                                                                                                              | Register formats, retention periods                                                                                                                                                                           |
| PCPNDT Act                                                                                          | Ultrasound records (Form F)                                                                                                | Form F capture and register                                                                                                                                                            | Form content and reporting rules                                                                                                                                                                              |
| Consumer Protection Act / medical negligence                                                        | Record availability for disputes                                                                                           | Immutable records, audit                                                                                                                                                               | Retention schedule                                                                                                                                                                                            |
| GST law                                                                                             | Tax on taxable goods/services (for example pharmacy, some services); SaaS invoices                                         | Configurable tax per item; GST-compliant invoices                                                                                                                                      | Rates, exemptions, invoice format, e-invoicing applicability                                                                                                                                                  |
| RBI payment rules (recurring e-mandates, payment aggregator rules)                                  | Subscription auto-debit; patient payments                                                                                  | Via licensed gateway; platform does not hold funds                                                                                                                                     | Confirm platform is not acting as a payment aggregator                                                                                                                                                        |
| Aadhaar Act & regulations                                                                           | Restrictions on storing Aadhaar                                                                                            | Not stored                                                                                                                                                                             | Confirm ABHA-only approach                                                                                                                                                                                    |
| **NABH** standards (voluntary accreditation for hospitals)                                          | Customers seeking accreditation need documentation, audit trails, consents                                                 | Configurable consents, audit, MRD, indicators                                                                                                                                          | Customer-side accreditation; product cannot be "NABH certified" as such                                                                                                                                       |
| ISO 27001 / SOC 2 (voluntary)                                                                       | Enterprise procurement expectation                                                                                         | Controls designed in                                                                                                                                                                   | Formal certification audit                                                                                                                                                                                    |
| HIPAA / GDPR                                                                                        | Only if serving US/EU customers                                                                                            | Not in scope                                                                                                                                                                           | Re-assess if markets change                                                                                                                                                                                   |

## 12. Security assurance plan

| Activity                                                                       | When                                |
| ------------------------------------------------------------------------------ | ----------------------------------- |
| Threat model (STRIDE) of platform core and tenancy                             | Phase 02                            |
| Secure coding standards and review checklist                                   | Phase 02                            |
| Automated SAST, dependency, secret, container scanning                         | Every pull request from Phase 03    |
| Cross-tenant isolation test suite                                              | From Phase 03, mandatory gate       |
| DAST against staging                                                           | Before each release                 |
| Independent VAPT (CERT-In empanelled auditor recommended for Indian customers) | Before Release 1 and annually       |
| ABDM security audit                                                            | Before ABDM production go-live      |
| ISO 27001 readiness                                                            | After Release 2 (business decision) |
| Incident response plan and tabletop exercise                                   | Before Release 1                    |

Status at release candidate 1 (Phase 16F): SAST (CodeQL), dependency audit, secret scan (gitleaks) and image scan
(Trivy) run in CI; the isolation and least-privilege role tests gate every pull request; the ASVS Level 2
self-assessment, the threat model and the findings tracker are in [docs/security](security/). DAST, the independent VAPT
and the tabletop exercise are open findings F-07 to F-09.

## 13. Items requiring legal, security or certification validation (summary)

1. DPDP role allocation (fiduciary/processor), notices, consent model, breach process, commencement dates.
2. Clinical record retention schedule by record type and state.
3. Electronic signature validity for prescriptions, certificates and discharge summaries.
4. Controlled-drug prescription and pharmacy register rules.
5. PCPNDT Form F requirements.
6. Telemedicine guideline compliance mapping.
7. GST treatment of services and goods sold through the platform, invoice numbering, e-invoicing.
8. Payment flows: confirming the platform does not act as a payment aggregator.
9. ABDM certification and security audit.
10. Terminology licensing: ICD-10 use and distribution in a commercial product, SNOMED CT (India national
    licence), LOINC, drug database licences.
11. Data processing agreements and customer contract terms (data ownership, exit, retention).
12. Data residency commitments and sub-processor list.

## 14. Hosting note (Phase 04)

The free-tier hosting plan (ADR-0017, proposed) is for development, staging, demonstrations and pilots with synthetic
data. It does not meet the availability, backup and disaster-recovery targets above. Storing real patient data
requires an approved production hosting plan (decision D-18).
