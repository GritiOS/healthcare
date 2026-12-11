# Integration Architecture

Phase 01 · Status: **PROPOSED** · Last updated: 2026-12-11

## 1. Integration principles

1. **Adapter per provider behind a product interface.** Modules call `PaymentPort`, `SmsPort`, `WhatsAppPort`,
   `VideoPort`, `AbdmPort`, never a vendor SDK directly. Switching vendors touches one adapter.
2. **Asynchronous by default.** Outbound calls run in workers from the transactional outbox, with retries,
   exponential backoff, dead-letter queues and idempotency keys.
3. **Inbound webhooks are verified** (signature/HMAC or mutual auth), de-duplicated, stored raw, then processed.
4. **Per-tenant configuration.** Each integration is enabled per tenant (entitlement + settings). Credentials are
   either platform-provided (we are the account holder) or tenant-provided (BYO account), encrypted with KMS and
   write-only in the UI.
5. **PHI minimization.** Send the minimum data; messages contain links rather than clinical content where
   possible; integration logs redact PHI.
6. **Observability.** Every integration call is logged (status, latency, correlation ID) and visible to tenant
   admins in an integration log; failures alert.

```mermaid
flowchart LR
    MOD[Domain module] -->|domain event| OUT[(Outbox)]
    OUT --> RELAY[Outbox relay]
    RELAY --> Q[Job queues]
    Q --> AD1[Payment adapter] --> PG[Payment gateway]
    Q --> AD2[Messaging adapters] --> MSG[SMS / WhatsApp / Email / FCM]
    Q --> AD3[ABDM adapter] --> ABDM[ABDM gateway]
    Q --> AD4[Webhook dispatcher] --> EXT[Customer systems]
    PG -->|webhook| IN[Inbound webhook endpoint] --> VERIFY[Verify + dedupe + store] --> MOD
    ABDM -->|callback| IN
    DEV[Lab analyzers] --> CONN[On-premise connector] -->|HTTPS| API[Platform API]
```

## 2. Integration catalogue

| Integration | Purpose | Classification | Plans | Target release |
|---|---|---|---|---|
| Payment gateway – SaaS billing | Collect subscription fees, e-mandates | **Core** | Platform | R1 |
| Payment gateway – patient payments | Payment links, online portal payments, UPI | **Core** (links); optional (portal) | All | R1–R2 |
| POS / UPI terminals | Card/UPI at counter with auto-reconciliation | Optional | P+ | R3 |
| Email | Account emails, invoices, reports | **Core** | All | R1 |
| SMS | OTP, reminders, alerts | **Core** | All | R1 |
| WhatsApp Business | Prescriptions, reminders, reports links | **Core** (India market expectation) | All (quota) | R1–R2 |
| Firebase Cloud Messaging | Push notifications for mobile apps | Optional (when native apps exist) | All | R4 |
| Lab analyzers | Result import (and order download) | Optional | K add-on/H+ | R3 |
| External reference labs | Send orders, receive results | Optional | All with K | R3+ |
| PACS / radiology systems | Worklist and image viewer links | Optional | L | R3 |
| ABDM | ABHA, HFR/HPR, HIP, HIU, Scan & Share | **Core for Indian market** (**OPEN D-06**) | ○ S/P, ✓ H/E | R2 (M1), R3 (M2), R4 (M3) |
| FHIR R4 API | Interoperability with external apps | Core (internal mapping for ABDM); public API optional | H ○ / E | R2 (internal), R4 (public) |
| Insurance – NHCX | Electronic pre-auth and claims | Optional | O | R4+ |
| TPA/insurer portals, PM-JAY TMS | Claims | Manual workflow first; integrate where APIs exist | O | R3 manual |
| Video provider | Telemedicine | Optional | W | R4 |
| SSO (OIDC/SAML) | Enterprise login | Optional | E | R4 |
| Accounting (Tally export, others) | Financial export | Optional | P+ | R3 |
| Biometric attendance | Attendance import | Optional | U | R4 |
| Public REST API + webhooks | Customer integrations | Optional | H ○ / E | R4 |
| GST e-invoicing (IRP) | Only if a tenant is legally required for B2B invoices | Optional, legal check | — | TBD |

## 3. Integration details

### 3.1 Payment gateways

- **SaaS billing:** an Indian gateway supporting subscriptions and recurring mandates (card, UPI Autopay, NACH).
  Candidates: Razorpay, Cashfree, PayU (selection in Phase 04 based on pricing and API). RBI recurring-payment
  rules (pre-debit notification, additional authentication limits) are implemented by the gateway; our product
  must handle mandate states and failures.
- **Patient payments:** payment links (SMS/WhatsApp), portal checkout, UPI QR. Settlement to the **tenant's own
  merchant account** (tenant-provided credentials or gateway sub-merchant/route accounts) so the platform never
  holds patient funds (**ASSUMPTION A-06**).
- Card data never touches our servers (hosted checkout / tokenization), keeping PCI DSS scope minimal (SAQ A
  type). Validate with the chosen gateway.
- Reconciliation: webhook + periodic settlement report fetch; payment allocated to invoices idempotently.

### 3.2 SMS

- India requires **DLT registration** (TRAI) of the sender entity, header (sender ID) and every template.
- Two models: platform as principal entity with shared templates (fast for small tenants) vs tenant-owned DLT
  registration and sender IDs (hospitals often prefer their own). Support both (**OPEN D-15**).
- OTP via a dedicated route with priority; failover provider for OTP.

### 3.3 WhatsApp

- Meta WhatsApp Cloud API directly or via a BSP. Message templates require approval; user opt-in must be
  recorded (consent module). 24-hour session rules respected.
- Per-tenant WhatsApp business numbers (Enterprise/Hospital) or platform number with tenant branding (Starter),
  subject to Meta policy.
- Clinical documents shared as secure, expiring links or as PDF only when tenant policy allows.

### 3.4 Email

Transactional email service (for example Amazon SES, India region availability to be confirmed) with SPF, DKIM,
DMARC; custom sending domain per tenant for Enterprise.

### 3.5 Firebase Cloud Messaging

For future native patient/doctor apps; payloads contain no PHI (notification says "New report available").

### 3.6 Laboratory devices

- Analyzers communicate via serial/TCP using **ASTM E1394 / CLSI LIS2-A2** or **HL7 v2**, on the hospital LAN.
  A cloud platform cannot reach them directly.
- **On-premise connector** (lightweight agent installed on a lab PC): speaks device protocols locally, buffers
  results when offline, sends them over HTTPS to the platform API with a device credential; downloads orders for
  bidirectional analyzers. Per-device drivers are a significant effort and should be prioritized by customer
  demand. Alternative: integrate with existing third-party middleware.
- Results imported as "device result" pending technician review/verification — never auto-released without a
  verified-by user unless the lab explicitly configures auto-verification rules (lab-defined).

### 3.7 Radiology systems

- **Do not build a PACS.** Integrate with third-party PACS: send orders via **DICOM Modality Worklist** (through
  PACS/broker) or HL7 ORM; receive study-available and report events via HL7 ORU or API; open images through
  viewer URLs / **DICOMweb**.
- On-prem connector reused where the PACS is local.

### 3.8 ABDM

| Capability | Description | Milestone (NHA) |
|---|---|---|
| ABHA | Create/verify ABHA number and address; link to patient | M1 |
| HFR / HPR | Link branches to Health Facility Registry and doctors to Healthcare Professionals Registry | M1 (prerequisite) |
| Scan & Share | Patient scans facility QR; registration and token prefilled | M1 add-on |
| HIP | Create care contexts per encounter; share records (prescription, diagnostic report, discharge summary, OP consult note) as FHIR bundles on consent | M2 |
| HIU | Request consent and fetch patient's records from other facilities | M3 |

- FHIR R4 bundles per **NRCeS ABDM implementation guide** profiles.
- Requires sandbox integration, functional testing and certification/approval by NHA before production use, and
  a security audit per ABDM requirements. Timeline risk (see PHASE_01_VALIDATION.md R-05).
- ABDM adapter isolated so that ABDM API version changes do not ripple into clinical modules.

### 3.9 FHIR

- Internal **FHIR mapping layer** from domain model to FHIR R4 resources (Patient, Encounter, Condition,
  Observation, DiagnosticReport, MedicationRequest, Composition, DocumentReference, etc.) built for ABDM first.
- Public FHIR API (read-first, SMART-on-FHIR style OAuth scopes) for Enterprise in a later release.
- Domain model is **not** FHIR-shaped internally; FHIR is the interchange layer. This keeps workflows simple and
  avoids coupling to FHIR version changes.

### 3.10 Insurance providers

- Initial: manual workflow inside the Insurance module (forms, document checklists, status tracking) because
  most TPAs/insurers use portals.
- **NHCX** (National Health Claims Exchange, FHIR-based) integration when the module matures and market adoption
  is confirmed.
- PM-JAY (Ayushman Bharat) TMS: manual first; evaluate API availability for empanelled hospitals.

### 3.11 External healthcare applications

- Public REST API (OpenAPI) with OAuth 2.0 client credentials, per-client scopes, per-tenant rate limits and
  quotas from entitlements.
- Webhooks: signed payloads, retries, delivery logs, replay.
- Bulk export (scheduled) for data warehouses.

## 4. Integration security

| Control | Rule |
|---|---|
| Credentials | KMS-encrypted, write-only UI, rotation supported, never logged |
| Inbound | Signature verification, timestamp tolerance, replay protection, IP allowlists where vendor supports |
| Outbound webhooks | HMAC signature, TLS only, no PHI unless the client scope allows |
| On-prem connector | Device credential per connector, mutual TLS or signed tokens, revocable, auto-update channel |
| Third-party data processors | Data processing agreements; residency of data handled by vendor verified |

## 5. Decisions needed

D-06 (ABDM priority), D-15 (SMS/WhatsApp sender model), gateway selection (Phase 04), video provider selection
(Telemedicine phase), lab device priority list (Laboratory phase).
