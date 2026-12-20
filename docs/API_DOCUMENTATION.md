# API Documentation

Status: **Standards DECIDED in Phase 02** · Endpoint reference: generated from code from Phase 03 onwards
Last updated: 2026-12-11

## 1. Scope

This document defines the conventions every API endpoint must follow. The endpoint reference is the OpenAPI 3.1
specification generated from the code (`/api/docs` in non-production environments; committed as
`docs/openapi/openapi.json` on every change). A module's phase document lists its endpoints in a summary table,
linking to the generated reference.

## 2. API families

| API | Base path | Consumers | Authentication |
|---|---|---|---|
| Authentication | `/api/v1/auth` | All web apps | Public (login, MFA, refresh, password, invitations) or any access token (own account) |
| Application API | `/api/v1` | Staff web app, booking page | Bearer access token, tenant workplace |
| Platform API | `/api/v1/platform` | Admin console | Bearer access token, platform workplace (MFA mandatory) |
| Patient API | `/api/v1/patient` | Booking page / portal | Bearer access token (patient realm) |
| Public integration API | `/api/ext/v1` | Enterprise integrations (Phase 16) | OAuth 2.0 client credentials |
| FHIR API | `/fhir/r4` | ABDM, external health apps (Phase 16) | OAuth 2.0 / ABDM gateway auth |
| Webhooks inbound | `/hooks/{provider}` | Payment gateways, messaging, ABDM callbacks | Provider signature verification |
| Device connector | `/api/connector/v1` | On-premise connector (Phase 12/16) | Connector credential |

## 3. Tenant, branch and user context

- The **tenant** is taken only from the access token (`tid` claim). It is never accepted from a URL, body or
  header for tenant-realm APIs.
- The **active branch** is sent in the `X-Branch-Id` header for branch-scoped operations; the server verifies the
  user has a role assignment covering that branch. Endpoints that are organization-wide ignore it.
- Platform APIs act on a tenant named in the path (`/platform/tenants/{tenantId}`) and are separately authorized
  and audited.

## 4. Resource design

| Rule | Example |
|---|---|
| Plural nouns, kebab-case | `/api/v1/patients`, `/api/v1/appointment-types` |
| Nested only for strong ownership, max one level | `/api/v1/patients/{patientId}/allergies` |
| IDs are UUIDs; business numbers are fields | `{"id": "0193…", "uhid": "HSP-000123"}` |
| State transitions are **action endpoints**, not status patches | `POST /api/v1/encounters/{id}/check-in`, `POST /api/v1/clinical-documents/{id}/finalize` |
| Amendments are explicit | `POST /api/v1/clinical-documents/{id}/amendments` with `reason` |
| Cancellations are explicit with reason | `POST /api/v1/invoices/{id}/cancel` |
| Search with filters | `GET /api/v1/patients?query=ravi&mobile=98…` |
| Long-running work returns a job | `202 Accepted` + `Location: /api/v1/jobs/{jobId}` |

HTTP methods: `GET` read, `POST` create or action, `PATCH` partial update of editable (draft) resources,
`PUT` only for full replacement of settings documents, `DELETE` only where the delete policy allows
(ROLE_PERMISSION_MATRIX.md §9).

## 5. Data formats

| Item | Convention |
|---|---|
| JSON field names | camelCase |
| Enum values | lower_snake_case strings (`in_progress`) |
| Timestamps | ISO 8601 UTC with `Z` (`2026-12-11T09:30:00Z`); clinical times carry both `effectiveAt` and `recordedAt` |
| Dates without time | `YYYY-MM-DD` (date of birth, holidays) |
| Money | `{ "amountMinor": 50000, "currency": "INR" }` — never floating point |
| Coded values | `{ "system": "icd-10", "version": "2019", "code": "J06.9", "display": "…" }` |
| Nulls | Omit unknown optional fields or send `null`; never empty string for "unknown" |
| Localized text | API returns codes and keys; display text localized by the client except stored clinical text |

## 6. Responses

- Single resource: the resource object (no envelope).
- Collections: `{ "data": [...], "page": { "nextCursor": "…", "limit": 50 } }`.
- Pagination: cursor-based (`?cursor=…&limit=50`, max 200). Offset pagination only for admin reports.
- Sorting: `?sort=createdAt` / `?sort=-createdAt`. Allowed fields documented per endpoint.
- Every response carries `X-Request-Id`; editable resources return `ETag` (version).

## 7. Errors (RFC 9457 problem details)

```json
{
  "type": "/problems/validation-failed",
  "title": "Validation failed",
  "status": 422,
  "detail": "One or more fields are invalid.",
  "instance": "/api/v1/patients",
  "requestId": "01J…",
  "errors": [{ "field": "mobile", "code": "invalid_format", "message": "Mobile number must have 10 digits." }]
}
```

| Status | Problem type | When |
|---|---|---|
| 400 | `bad-request` | Malformed request |
| 401 | `unauthenticated` | Missing/expired token |
| 403 | `permission-denied` | Role/scope/record policy denies |
| 403 | `entitlement-required` | Tenant plan lacks the module/feature (includes `module` / `feature`) |
| 403 | `subscription-restricted` | Subscription state blocks new work (Phase 05) |
| 403 | `tenant-inactive` | Tenant is suspended, deactivated or unknown |
| 404 | `not-found` | Not found **or** not visible to the caller (never reveal existence across tenants/scopes) |
| 409 | `conflict` / `invalid-state-transition` | Duplicate, business rule or illegal transition |
| 409 | `limit-exceeded` | Usage limit reached (includes `metric`, `limit`, `current`) |
| 412 | `version-mismatch` | `If-Match` does not match current version |
| 422 | `validation-failed` | Field validation |
| 428 | `precondition-required` | Missing `If-Match` or `Idempotency-Key` where required |
| 429 | `rate-limited` | Rate limit; `Retry-After` header |
| 500 | `internal-error` | Unexpected; no internal details exposed |

Error messages never contain PHI beyond what the caller submitted.

## 8. Concurrency and idempotency

- Updates and actions on editable resources require `If-Match: "<version>"`; mismatch → 412.
- Every API response carries `Cache-Control: no-store` (Phase 15A): the `ETag` is the version used for `If-Match`,
  not a cache validator — a composite view can change without its parent version changing.
- All `POST` creates and payment/financial actions accept `Idempotency-Key` (UUID); required for payments,
  invoice finalization, dispensing and any call from the booking page. Keys retained 24 hours per tenant.
- Inbound webhooks de-duplicated by provider event ID.

## 9. Security conventions

- TLS only; HSTS. Access tokens (JWT HS256, 10 minutes) in the `Authorization: Bearer` header; they carry the user,
  session and selected workplace (tenant and membership) but no permissions, so revocation and role changes apply
  immediately. Refresh token in an `HttpOnly; Secure; SameSite=Strict` cookie scoped to `/api/v1/auth`, rotated on
  every use with reuse detection. Cookie-authenticated endpoints (`/auth/refresh`, `/auth/logout`) require the header
  `X-HMS-CSRF: 1` and an allowed `Origin` (ADR-0018).
- Workplace flow: `POST /auth/login` (→ MFA steps if required) returns an identity token; `POST /auth/workplace`
  returns a workplace-scoped token. Tenant endpoints refuse identity and platform tokens.
- Every endpoint declares its required permission and (where relevant) feature entitlement in code; the generated
  OpenAPI shows them as `x-permission` and `x-entitlement` extensions.
- Object-level authorization on every record access.
- Rate limits per user, tenant and client; response headers `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`.
- No PHI in URLs or query strings except opaque IDs and search terms sent over POST search endpoints when the
  term is an identifier (`POST /api/v1/patients/search`).
- Sensitive actions (amend, cancel, refund, break-glass, export) require a `reason` field and are audited.

## 10. Versioning and deprecation

- Major version in the path (`/v1`). Additive changes (new fields, endpoints, enum values documented as
  extensible) do not change the version.
- Breaking changes require a new version; old version supported at least 6 months for external APIs, with
  `Deprecation` and `Sunset` headers.
- Internal frontends are deployed with the API and may move in lock-step, but must not rely on undocumented fields.

## 11. Documentation requirements per endpoint

Summary, description, request/response schemas with examples (synthetic data only), required permission,
entitlement, idempotency requirement, possible problem types, audit behaviour.

## 12. Endpoint reference

Generated per phase into [`openapi/openapi.json`](openapi/openapi.json) (OpenAPI 3.1; each operation carries
`x-permission`). CI fails if the committed file is out of date. Problem `type` values are relative URIs
`/problems/<type>`.

### Phase 03

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/api/v1/platform/tenants` | `platform.tenant:create` | Registers tenant + organization + default hospital + default branch; `Idempotency-Key` supported |
| GET | `/api/v1/platform/tenants` | `platform.tenant:view` | `status`, `search`, cursor pagination |
| GET | `/api/v1/platform/tenants/{tenantId}` | `platform.tenant:view` | |
| PATCH | `/api/v1/platform/tenants/{tenantId}` | `platform.tenant:edit` | `If-Match` required |
| POST | `/api/v1/platform/tenants/{tenantId}/suspend` · `/reactivate` · `/deactivate` | `platform.tenant:status` | `reason` and `If-Match` required |
| GET | `/api/v1/organization` | `organization:view` | |
| PATCH | `/api/v1/organization` | `organization:edit` | `If-Match` required |
| GET | `/api/v1/hospitals` | `hospital:view` | `isActive`, cursor pagination |
| POST | `/api/v1/hospitals` | `hospital:create` | Limit `hospitals` enforced |
| GET / PATCH | `/api/v1/hospitals/{id}` | `hospital:view` / `hospital:edit` | |
| POST | `/api/v1/hospitals/{id}/activate` · `/deactivate` | `hospital:edit` | Deactivate requires `reason` |
| GET | `/api/v1/branches` | `branch:view` | `hospitalId`, `isActive`, cursor pagination |
| POST | `/api/v1/branches` | `branch:create` | Limit `branches` enforced |
| GET / PATCH | `/api/v1/branches/{id}` | `branch:view` / `branch:edit` | `hospitalId` cannot change |
| POST | `/api/v1/branches/{id}/activate` · `/deactivate` | `branch:edit` | Deactivate requires `reason` |
| GET | `/api/v1/settings?scopeType=&scopeId=` | `settings:view` | Effective values with source |
| PUT | `/api/v1/settings/{key}` | `settings:edit` | `If-Match` required when an override exists |
| DELETE | `/api/v1/settings/{key}?scopeType=&scopeId=` | `settings:edit` | Removes override; `If-Match` required |
| GET | `/health/live`, `/health/ready` | Public | |

### Phase 04

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/api/v1/auth/login` · `/mfa/verify` · `/mfa/enroll` | Public | Returns the next step or an identity token; rate-limited |
| POST | `/api/v1/auth/refresh` · `/logout` | Refresh cookie + `X-HMS-CSRF` | Rotation, reuse detection |
| POST | `/api/v1/auth/password/forgot` · `/password/reset` | Public | Always 202 for forgot; single-use links |
| POST | `/api/v1/auth/invitations/inspect` · `/invitations/accept` | Public | Token in body |
| GET / PATCH | `/api/v1/auth/me` | Any session | User, workplace, permissions with scopes |
| GET / POST | `/api/v1/auth/workplaces` · `/auth/workplace` | Any session | List; select or switch |
| POST | `/api/v1/auth/password/change` | Any session | Signs out other sessions |
| POST | `/api/v1/auth/mfa/totp/setup` · `/confirm` · `/disable` | Any session | Disable refused where MFA is required |
| GET / DELETE | `/api/v1/auth/sessions` · `/sessions/{id}` | Any session | Own sessions |
| GET | `/api/v1/auth/login-events` | Any session | Own sign-in activity |
| GET / POST / PATCH | `/api/v1/departments`, `/departments/{id}`, `/activate`, `/deactivate` | `department:*` | Scope-checked |
| GET | `/api/v1/users`, `/users/{id}` | `user:view` | Scope-filtered |
| POST | `/api/v1/users/invitations` · `/users/{id}/invitations` | `user:create` | Escalation-checked |
| PATCH | `/api/v1/users/{id}` | `user:edit` | `If-Match` |
| POST | `/api/v1/users/{id}/suspend` · `/reactivate` | `user:edit` | Reason, `If-Match`; suspension revokes sessions |
| POST / DELETE | `/api/v1/users/{id}/role-assignments[/{assignmentId}]` | `user:edit` | Owner and last-owner rules |
| GET | `/api/v1/permissions`, `/roles`, `/roles/{id}` | `role:view` | |
| POST / PATCH / DELETE | `/api/v1/roles[/{id}]` | `role:create` / `role:edit` / `role:delete` | Custom roles only |
| GET / POST | `/api/v1/support-access`, `/{id}/approve` · `/reject` · `/revoke` | `support_access:approve` | Organization-wide |
| GET | `/api/v1/audit-events` | `audit:view` | Scope-filtered, newest first |
| GET / POST / PATCH | `/api/v1/platform/users[/{userId}]` | `platform.user:*` | Last Super Admin protected |
| POST | `/api/v1/platform/tenants/{tenantId}/support-access` | `platform.support:request` | 15–480 minutes |
| GET | `/api/v1/platform/support-access` | `platform.support:request` | Own requests |
| GET | `/api/v1/platform/audit/events` · `/audit/integrity` | `platform.audit:view` | Chain verification |

### Phase 05

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/api/v1/signup` | Public | Starts a trial; owner gets an invitation; rate-limited per IP and email; 202 |
| GET | `/api/v1/subscription` · `/subscription/plans` | `subscription:view` | Plan, status, usage, features, outstanding, payment instructions; purchasable plans and add-ons |
| POST | `/api/v1/subscription/change` | `subscription:manage` | Convert, upgrade (now, prorated invoice) or downgrade (period end); `If-Match`; 409 lists usage violations |
| POST | `/api/v1/subscription/addons` | `subscription:manage` | Prorated add-on invoice |
| POST | `/api/v1/subscription/cancel` · `/undo-cancel` | `subscription:manage` | At period end; `If-Match` |
| GET | `/api/v1/subscription/invoices[/{id}]` | `subscription:view` | Own invoices only |
| GET / POST / PATCH | `/api/v1/platform/plans[/{id}]`, `/plans/{id}/versions` | `platform.plan:view` / `edit` | One draft per plan |
| PATCH / PUT / POST | `/api/v1/platform/plan-versions/{id}`, `/entitlements`, `/publish`, `/prices` | `platform.plan:edit` | Drafts only, except prices; publish needs `If-Match` |
| GET / POST / PATCH / PUT | `/api/v1/platform/addons[/{id}]`, `/entitlements`, `/prices` | `platform.plan:view` / `edit` | Grants frozen once sold |
| GET | `/api/v1/platform/tenants/{tenantId}/subscription` | `platform.subscription:view` | Subscription, overrides, invoices |
| POST | `/api/v1/platform/tenants/{tenantId}/subscription/change` · `/extend-trial` · `/cancel` | `platform.subscription:edit` | Reason required for trial/cancel; change may skip the invoice |
| POST | `/api/v1/platform/tenants/{tenantId}/overrides` · `/platform/overrides/{id}/revoke` | `platform.subscription:edit` | Reason required |
| GET | `/api/v1/platform/invoices[/{id}]` | `platform.subscription:view` | Filter by status, tenant |
| POST | `/api/v1/platform/invoices/{id}/payments` · `/void` | `platform.payment:record` | `If-Match`; over-payment refused |
| POST | `/api/v1/platform/subscriptions/run-lifecycle` | `platform.subscription:edit` | Runs the hourly job now |
| GET / PUT | `/api/v1/platform/settings[/{key}]` | `platform.subscription:view` / `platform.settings:edit` | Trial, issuer, payment instructions, due days, exit period |

In read-only subscription states every other tenant write returns `403` with type `/problems/subscription-restricted`
and `subscriptionStatus`. `/auth/me` includes `subscriptionStatus`.

### Phase 06

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/api/v1/masters/{resource}[/{id}]` | `master:view` | `resource`: `specialties`, `service-categories`, `patient-categories`, `tax-codes`, `services`, `visit-types`, `medicines`, `diagnosis-terms`; `search`, `isActive`, cursor |
| POST / PATCH | `/api/v1/masters/{resource}[/{id}]` | `master:edit` (organization-wide) | Codes unique per organization (case-insensitive) and immutable; references must be active; `If-Match` on PATCH |
| POST | `/api/v1/masters/{resource}/{id}/deactivate` · `/activate` | `master:edit` | Reason required to deactivate; never deleted |
| GET | `/api/v1/tariffs` · `/tariffs/resolve` | `master:view` | Current prices by default; resolve: branch → hospital → organization, patient category first, latest start |
| POST | `/api/v1/tariffs` | `tariff:edit` at the scope | Closes the previous price at the new start; no past start (5 min tolerance); same start → 409 |
| GET | `/api/v1/doctors[/{membershipId}]` | `master:view` | Prescribers with profiles; filter by specialty, department, branch, search |
| PUT | `/api/v1/doctors/{membershipId}/profile` | `user:edit` (organization or every department involved) | Prescribers only (409 otherwise); `If-Match` optional on first save |
| GET / PUT | `/api/v1/doctors/{membershipId}/availability` | `master:view` / `schedule:edit` at every branch | Replaces all rows; MD-09 errors as `rows.{i}.startsAt` |
| GET / PUT | `/api/v1/branches/{id}/hours` | `master:view` / `schedule:edit` | Overlapping sessions refused; 409 if existing availability would fall outside |
| GET / POST | `/api/v1/branches/{id}/holidays` | `master:view` / `schedule:edit` | One per branch and date; `year` filter |
| DELETE | `/api/v1/branches/holidays/{id}` | `schedule:edit` | 204 |
| GET / POST / PATCH | `/api/v1/clinical-templates[/{id}]` | `master:view` / `clinical_template:edit` (department or organization) | Create starts an empty draft v1 |
| POST | `/api/v1/clinical-templates/{id}/drafts` · `/deactivate` · `/activate` | `clinical_template:edit` | One draft at a time, copied from the published version |
| PUT / DELETE | `/api/v1/template-versions/{id}` | `clinical_template:edit` | Drafts only; `If-Match` on PUT; the only version cannot be discarded |
| POST | `/api/v1/template-versions/{id}/publish` | `clinical_template:edit` | Needs at least one field; the previous version is retired; `If-Match` |
| GET | `/api/v1/terminology/{icd10\|drug_reference}/search` | `master:view` | Published version (or `versionId` of a superseded one); code prefix or words |
| GET | `/api/v1/numbering/preview` | `settings:view` at the branch | Next number without consuming it |
| POST | `/api/v1/imports/services` · `/medicines` · `/tariffs` | `master:edit` / `tariff:edit` | Up to 2,000 rows; all or nothing; errors as `rows.{i}.{field}` |
| GET | `/api/v1/platform/code-systems` | `platform.terminology:edit` | Systems with versions |
| POST | `/api/v1/platform/code-systems/{system}/versions` | `platform.terminology:edit` | Draft with label and source/licence note; one draft per system |
| POST | `/api/v1/platform/code-systems/versions/{id}/codes` · `/publish` | `platform.terminology:edit` | Batches of 5,000 into drafts only; publish supersedes the previous version (`If-Match`) |
| DELETE | `/api/v1/platform/code-systems/versions/{id}` | `platform.terminology:edit` | Drafts only |

Changed: department create/update accept `kind`, `specialtyId`, `description`; branch PATCH requires `reason` when the
type changes (audited as `branch.type_changed`); settings gain `numbering.<documentType>`.

### Phase 07

Patient data is PHI: identifiers never appear in URLs (search is a `POST`), file downloads are sent with
`Cache-Control: no-store`, and every record or document view is audited.

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/api/v1/patients` | `patient:create` at the branch | UHID from `numbering.patient`; minimal fields; age or birth date; unknown-patient registration; `409 possible_duplicate` with candidates unless `confirmNotDuplicate` (override audited) |
| POST | `/api/v1/patients/search` | `patient:view` | UHID (a merged UHID returns the surviving record), mobile, identifier or name (trigram); visible hospitals only |
| POST | `/api/v1/patients/duplicate-check` | `patient:view` | Candidates with score and reasons (identifier, mobile, similar name, birth year, sex) |
| GET / PATCH | `/api/v1/patients/{id}` | `patient:view` / `patient:edit` | GET audited as `patient.viewed`; PATCH needs `If-Match`; completing an unknown patient is audited as `patient.identified`; UHID and registration branch never change |
| POST | `/api/v1/patients/{id}/identifiers` · `/identifiers/{identifierId}/deactivate` | `patient:edit` | ABHA number/address, passport, PAN, voter ID, driving licence, other; **Aadhaar refused**; active value unique per organization |
| POST / PATCH | `/api/v1/patients/{id}/contacts[/{contactId}]` · `/coverages[/{coverageId}]` | `patient:edit` | Emergency contacts, guardians; insurance or scheme details (claims: Phase 13) |
| GET | `/api/v1/patients/{id}/summary` | `patient:view` | Allergy status (unknown / none known / has allergies), allergies, medications, histories |
| PUT | `/api/v1/patients/{id}/summary/allergy-status` | `patient_summary:edit` | "No known allergies" refused while active allergies exist |
| POST / PATCH | `/api/v1/patients/{id}/summary/{kind}[/{entryId}]` | `patient_summary:edit` | `kind`: `allergies`, `medications`, `history`; `If-Match` on PATCH |
| POST | `/api/v1/patients/{id}/summary/{kind}/{entryId}/entered-in-error` | `patient_summary:edit` | Reason required; entry kept and shown struck through |
| GET / POST | `/api/v1/patients/{id}/documents` | `patient:view` / `patient_document:create` | Multipart, 10 MB, PDF/JPEG/PNG/WebP checked by content; storage limit enforced (warning at 90 %); stored encrypted |
| GET | `/api/v1/patients/{id}/documents/{documentId}/content` | `patient:view` | Audited as `patient.document_viewed`; `no-store` |
| POST | `/api/v1/patients/{id}/documents/{documentId}/entered-in-error` | Uploader, or `patient:merge` at the document's branch | File kept |
| GET / POST | `/api/v1/patients/{id}/consents` | `patient:view` / `patient:edit` | Records the patient's answer against the published notice version; declining never blocks care |
| GET | `/api/v1/patients/{id}/merges` · `/timeline` | `patient:view` | Timeline from the audit log (view events excluded), merged records included |
| POST | `/api/v1/patient-merges` | `patient:merge` covering both registration branches | Survivor, merged patient, reason; linked rows moved and recorded |
| POST | `/api/v1/patient-merges/{id}/unmerge` | `patient:merge` | Moves the recorded rows back; refused if the survivor was later merged |
| GET | `/api/v1/privacy-notices` · `/current` | `privacy_notice:edit` / `patient:view` | All versions; the published notice |
| POST / PATCH / DELETE | `/api/v1/privacy-notices[/{id}]` | `privacy_notice:edit` (organization) | One draft at a time; edits and delete on drafts only |
| POST | `/api/v1/privacy-notices/{id}/publish` | `privacy_notice:edit` | Retires the previous version; published text immutable |

A file over 10 MB returns `422` with `errors[].field = file`, `code = too_large`.

### Phase 08

Times are ISO 8601 instants; dates are calendar dates in the branch time zone (`general.timeZone`). Every state
change needs `If-Match`. Notes carry no clinical content.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/api/v1/schedule/day?branchId&date[&doctorId]` | `appointment:view` at the branch | Doctors working that day, sessions with overbooking counts, leave and blocks, slots (`capacity`, `booked`, `available`, `unavailableReason` past/leave/block), holiday |
| GET | `/api/v1/schedule/online-booking-link` | `appointment:view` | The organization's public booking URL and whether the plan includes it |
| GET / POST | `/api/v1/appointments` | `appointment:view` / `appointment:book` | List needs `branchId` or `patientId` (`from`, `to`, `doctorId`, `status`, cursor). Book: `409 slot_full`, `409 overbook_limit` (with `overbook.reason`), `409 already_booked` (one per patient per doctor per day), `422` `not_a_slot`/`past`/`leave`/`block`/`holiday`/`too_far`; optional `waitlistEntryId` closes that entry |
| GET / PATCH | `/api/v1/appointments/{id}` | `appointment:view` / `appointment:book` | PATCH notes or visit type |
| POST | `/api/v1/appointments/{id}/confirm` · `/reject` | `appointment:book` | Online requests; reject needs a reason |
| POST | `/api/v1/appointments/{id}/reschedule` | `appointment:book` | New appointment linked both ways; the original becomes *Rescheduled* |
| POST | `/api/v1/appointments/{id}/cancel` | `appointment:book` | Reason required; final |
| POST | `/api/v1/appointments/{id}/check-in` | `appointment:book` | Appointment day only, patient linked; issues a token (optional `priority.reason`) |
| POST | `/api/v1/appointments/{id}/link-patient` | `appointment:book` | Online bookings only |
| POST | `/api/v1/appointments/{id}/no-show` · `/undo-no-show` | `appointment:book` | After the start time; undo on the same day |
| GET | `/api/v1/queue?branchId[&date][&doctorId]` | `appointment:view` | Entries with positions in the branch's `queue.order` |
| POST | `/api/v1/queue/walk-in` | `queue:manage` | `409 already_in_queue` if the patient already holds an open token with the doctor today |
| POST | `/api/v1/queue/{id}/call` · `/complete` · `/left` · `/return` | `queue:manage` | Today's queue only |
| GET / POST | `/api/v1/doctor-leaves` | `appointment:view` / `schedule:edit` | Create returns the leave and the `affected` appointments (none cancelled) |
| GET | `/api/v1/doctor-leaves/{id}` · POST `/{id}/cancel` | `appointment:view` / `schedule:edit` | |
| GET / POST | `/api/v1/waitlist` · POST `/{id}/cancel` | `appointment:view` / `appointment:book` | Filter by `date` and `doctorId` (includes the doctor's departments) |
| GET | `/api/v1/notifications` | `notification:view` | Delivery log with masked recipients |
| GET | `/api/v1/public/booking/{slug}` · `/slots` | Public | Branches and opted-in doctors; slots show only start time and availability |
| POST | `/api/v1/public/booking/{slug}/email-code` · `/email-code/verify` | Public | 6-digit code, 10 minutes, 5 attempts, rate-limited; returns a 30-minute booking token |
| POST | `/api/v1/public/booking/{slug}/appointments` | Public (booking token) | `409 too_many_bookings`; returns a manage token |
| GET | `/api/v1/public/booking/manage` · POST `/manage/cancel` | Public (`X-Booking-Manage-Token` header) | Follows clinic reschedules; cancellation until `booking.cancelCutoffHours` |

With a read-only subscription, new bookings (staff and online) are refused; cancellation, check-in, no-show and
queue actions still work (AP-11).

In Phase 09, check-in and walk-ins also open a visit (`encounterId` on the queue entry; `reason`, and `visitTypeId`
for walk-ins). `POST /queue/{id}/complete` returns `409` for a token with a visit: the doctor completes the visit.

### Phase 09

Amounts are integers in paise. Every state change on a visit or bill needs `If-Match`, except `refer`, charge,
bill-issue, payment and void, which create new records. With a read-only subscription, visits, billing and payments
keep working (patient care is not blocked).

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/api/v1/visits?branchId[&date][&doctorId][&status]` or `?patientId` | `encounter:view` | Day list (default today in the branch zone) with `billingStatus`; `isMine` marks the caller's visits |
| GET | `/api/v1/visits/worklist?branchId[&date]` | `encounter:view` | The signed-in doctor's visits |
| GET | `/api/v1/visits/open?branchId` | `encounter:view` | Visits still open from earlier days (R9-9) |
| GET / PATCH | `/api/v1/visits/{id}` | `encounter:view` | Opening is audited; PATCH changes the reason for the visit while it is open |
| POST | `/api/v1/visits/{id}/start` · `/hold` · `/resume` · `/complete` | `consultation:conduct`, assigned doctor only | Start: visit day only; `409 payment_required` when `opd.payBeforeConsult` is on and the fee is unpaid. Hold needs a reason. Complete takes `followUp` (`none`, or a date after the visit day with optional advice) and fulfils the appointment |
| POST | `/api/v1/visits/{id}/refer` | `consultation:conduct`, assigned doctor | D-07: new linked visit and token with the other doctor, same day; `note` required (201) |
| POST | `/api/v1/visits/{id}/cancel` · `/entered-in-error` | `encounter:manage` | Open visits; reason required; `409` while a bill is valid; unbilled charges are cancelled and the token leaves the queue |
| POST | `/api/v1/visits/{id}/reassign` | `encounter:manage` | Waiting visits only; old token *transferred*, new token with the other doctor |
| GET | `/api/v1/visits/{id}/billing` | `bill:view` | Charges, bills with payments, unbilled amount and balance |
| POST | `/api/v1/visits/{id}/charges` | `charge:create` | `serviceId`, `quantity`; price from the tariff for the patient's category (`422 no_tariff`) (201) |
| POST | `/api/v1/visits/{id}/bills` | `bill:create` | Bills every unbilled charge; `409` when there is none (201) |
| POST | `/api/v1/charges/{id}/cancel` | `charge:create` | Unbilled charges only; reason required |
| GET | `/api/v1/bills?branchId[&date]` · `/bills/{id}` | `bill:view` | Day list; one bill with lines, issuer snapshot and payments |
| POST | `/api/v1/bills/{id}/cancel` | `bill:cancel` | Unpaid bills only; charges become unbilled again |
| POST | `/api/v1/bills/{id}/payments` | `payment:collect` | `amountMinor`, `mode` (cash, card, upi, bank_transfer, other), `reference` unless cash; `422 over_balance`; issues a receipt number (201) |
| POST | `/api/v1/payments/{id}/void` | `bill:cancel` | Same day only; reason required |
| GET | `/api/v1/queue-display?branchId[&doctorId]` | `encounter:view`; feature `feature.queue_display` | Token numbers and doctor names only (OP-12) |

### Phase 10

Clinical documents are versioned: drafts change with `If-Match`; signed versions are never changed (amend creates
the next version, addenda are appended). Reading is audited. With a read-only subscription, documentation keeps
working.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/api/v1/clinical-settings/{branchId}` | `clinical_document:view` | `temperatureUnit` and the organization's `vitalRanges` for the branch |
| GET | `/api/v1/visits/{id}/documents[?includeClosed=true]` | `clinical_document:view` | Current versions (drafts, signed, entered in error) with BMI, flags and addenda |
| POST | `/api/v1/visits/{id}/vitals` | `vitals:record` | Open visits; `values` within physical limits, both blood-pressure values or neither, optional `recordedAt` (not in the future); saved signed (201) |
| POST | `/api/v1/visits/{id}/documents` | `clinical_document:write`, visit doctor | `consultation_note` (`409 note_exists` if one is current) or `template_note` with a published `templateVersionId` (`422 not_published`); draft (201) |
| GET | `/api/v1/patients/{id}/clinical-documents[?kind][&limit]` | `clinical_document:view` | Signed documents across visits (the chart) |
| GET | `/api/v1/clinical-documents/{id}` | `clinical_document:view` | The version and all versions of the document |
| PATCH | `/api/v1/clinical-documents/{id}` | author, draft only | `content` (partial answers allowed for templates) |
| POST | `/api/v1/clinical-documents/{id}/sign` · `/discard` | author, draft only | Sign checks the content in full (`422 empty` for an empty note); discard needs a reason |
| POST | `/api/v1/clinical-documents/{id}/amend` | author, signed only | `reason` and new `content`; `422 unchanged`; returns the new version (201) |
| POST | `/api/v1/clinical-documents/{id}/addenda` | `clinical_document:write` | Signed versions only (201) |
| POST | `/api/v1/clinical-documents/{id}/entered-in-error` | `clinical_document:void` | Signed versions only; reason required |

Changed: `POST /api/v1/visits/{id}/complete` answers `409 drafts_open` (with `drafts`) while unsigned notes exist,
unless `draftsReason` is given. `POST /api/v1/patients/{id}/documents` accepts `encounterId`.

### Phase 11

Diagnosis and prescription are clinical document kinds and use the Phase 10 document endpoints (create, edit, sign,
amend, history). PDFs are rendered from signed versions on every request and are never stored; printing is audited.

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/api/v1/visits/{id}/documents` | `clinical_document:write`, visit doctor | Also `kind: diagnosis` (`content.entries`: `code {versionId, code}`, `termId` or `text`; `type`; `certainty`; `note`) and `kind: prescription` (`content.items`, `advice`, `reviewDate`); one current each per visit (`409 diagnosis_exists` / `prescription_exists`). Drafts of prescriptions carry `alerts` |
| POST | `/api/v1/clinical-documents/{id}/sign` | author, draft only | Optional `allergyReason`. Diagnosis: `422 primary`, `422 coding_required`. Prescription: `422 empty`, `422 controlled`, `409 registration_missing`, `409 allergy_alert` (with `alerts`); returns `documentNumber` |
| POST | `/api/v1/clinical-documents/{id}/amend` | author, signed only | Optional `allergyReason`; prescriptions keep their number |
| GET | `/api/v1/visits/{id}/prescription` | `prescription:view` | The visit's current signed prescription |
| GET | `/api/v1/patients/{id}/prescriptions[?limit]` | `prescription:view` | Signed prescriptions across visits |
| GET | `/api/v1/clinical-documents/{id}/pdf` | `prescription:view` | `application/pdf`, `no-store`; signed and superseded versions only (`409` for drafts) |
| POST | `/api/v1/clinical-documents/{id}/share` | `prescription:view` | `{channel: "email"}`; current signed version; `409 no_email`, `409 opted_out`; 202 `{queued, recipient}` (masked) |
| GET · POST | `/api/v1/visits/{id}/orders` | `order:view` · `order:create` | `items[] {serviceId, priority, clinicalNote}` of lab, radiology or procedure services (`422 not_orderable`); open or completed visits; numbered and charged at the tariff (`charge: null` when not priced). Blocked in read-only subscription states |
| GET | `/api/v1/patients/{id}/orders[?limit]` | `order:view` | Orders across visits |
| POST | `/api/v1/orders/{id}/cancel` | `order:create` | `If-Match`, reason; cancels the unbilled charge; `409 order_billed` |
| GET · POST | `/api/v1/doctor-sets[?kind]` | `clinical_document:write` | The caller's own prescription and order sets; `409 duplicate_name` |
| PATCH | `/api/v1/doctor-sets/{id}` | `clinical_document:write`, owner | `If-Match`; `name`, `items`, `isActive` |
| GET | `/api/v1/bills/{id}/pdf` · `/api/v1/payments/{id}/receipt` | `bill:view` | Bill and receipt PDFs |

### Phase 12

Laboratory and radiology processing. Processing endpoints need the module entitlement
(`feature.module.laboratory` / `feature.module.radiology`, `403 entitlement_required`); reading results and attaching
files do not. Released results are never changed: a correction is a new version. PDFs are rendered on each request,
never stored; viewing and printing results are logged. Endpoints marked *read-only OK* still work in read-only
subscription states (R12-17).

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/api/v1/investigation-services[?kind]` | `master:view` | Lab and radiology services with their published and draft definition versions |
| GET · POST | `/api/v1/services/{id}/investigation-definitions` | `master:view` · `investigation_definition:edit` | Versions; POST starts a draft copied from the published version or the free-text fallback (`409 draft_exists`) |
| PUT | `/api/v1/investigation-definitions/{id}` | `investigation_definition:edit` | `If-Match`; `{definition}` lab (`sampleType`, `container`, `method`, `parameters[]`) or radiology (`preparation`, `durationMinutes`, `sections[]`); drafts only; `422 kind_mismatch` |
| POST | `/api/v1/investigation-definitions/{id}/publish` | `investigation_definition:edit` | `If-Match`; retires the previous published version |
| GET · POST | `/api/v1/modalities[?branchId]` | `master:view` · `investigation_definition:edit` | Code unique per branch (`409 duplicate_code`); `slotMinutes` 5–480 |
| PATCH | `/api/v1/modalities/{id}` | `investigation_definition:edit` | `If-Match`; name, type, slot, `isActive` |
| GET | `/api/v1/modalities/{id}/schedule?date` | `order:view` | `{timeZone, data[]}` bookings of the day in the branch time zone |
| GET | `/api/v1/lab/worklist` · `/api/v1/radiology/worklist` | `order:view` | `branchId`, `status` (comma list; default open statuses), `from`, `to`, `search`, `limit`; items carry the patient, `overdue` and the version in work |
| POST | `/api/v1/lab/collect` | `specimen:collect` | `{orderIds, collectedAt?}` lab orders of one visit (`422 mixed_visits`, `422 not_collectable`); one specimen per sample type; 201 specimens |
| GET | `/api/v1/visits/{id}/specimens` | `order:view` | Specimens of a visit |
| GET | `/api/v1/specimens/labels?ids` | `specimen:collect` | Label PDF, one 50 × 25 mm label per specimen with a Code 128 barcode |
| POST | `/api/v1/specimens/{id}/receive` · `/reject` | `lab:process` | `If-Match`; reject needs a reason and returns the orders to collection (`409 specimen_in_process` once results are in work); read-only OK |
| POST | `/api/v1/lab/orders/{id}/send-out` | `lab:process` | `If-Match`; `{externalLab}`; received orders only |
| POST | `/api/v1/lab/orders/{id}/results` | `lab:process` | `{content, reason?}`; starts the result (`409 result_exists`) or, with a reason, a correction of the released one (`422 not_correction`); values checked against the definition (`422 not_number`, `not_a_choice`, `decimals`); read-only OK |
| PATCH | `/api/v1/lab/results/{id}` | `lab:process` | `If-Match`; save in work (an entered result returns to draft); read-only OK |
| POST | `/api/v1/lab/results/{id}/submit` · `/verify` | `lab:process` · `lab_result:verify` | `If-Match`; verify releases the result, supersedes the previous version and emails the critical notice; `409 self_verification` when `lab.allowSelfVerification` is off; read-only OK |
| POST | `/api/v1/radiology/orders/{id}/schedule` | `radiology:schedule` | `If-Match`; `{modalityId, start}`; length from the definition or the slot; `409 slot_taken`; emails the patient |
| POST | `/api/v1/radiology/orders/{id}/start` | `radiology:perform` | `If-Match`; ordered or scheduled exams; read-only OK |
| POST · PATCH | `/api/v1/radiology/orders/{id}/reports` · `/api/v1/radiology/reports/{id}` | `radiology_report:write` | As lab results; `{sections[], impression, imageLink?}` (https only); read-only OK |
| POST | `/api/v1/radiology/reports/{id}/finalize` | `radiology_report:write` | `If-Match`; releases the report; read-only OK |
| GET | `/api/v1/orders/{id}/result-form` | `order:view` | Definition (or fallback), patient, age in days, previous values for delta checks, versions visible to the caller |
| GET | `/api/v1/orders/{id}/results` · `/api/v1/visits/{id}/results` · `/api/v1/patients/{id}/results[?kind,limit]` | `result:view` | Released (final and superseded) versions only |
| GET | `/api/v1/results/critical` | `result:view` | Critical results of the caller's orders not yet acknowledged |
| POST | `/api/v1/results/{id}/acknowledge` | `result:view` + clinician (`clinical_document:view`) | `{note?}`; `409 already_acknowledged`; read-only OK |
| GET | `/api/v1/results/{id}/pdf` · `/api/v1/visits/{id}/lab-report` | `result:view` | `application/pdf`, `no-store` |
| POST | `/api/v1/results/{id}/share` | `result:view` | `{channel: "email"}`; final version; `409 no_email`, `409 opted_out`; 202 |
| GET · POST | `/api/v1/orders/{id}/attachments` | `order:view` · `patient_document:create` | Multipart `file`, `title`; PDF or image up to 10 MB, stored as a patient document (`lab_report` or `imaging`) |

Changed: order responses carry `dueAt`, `specimen`, `externalLab`, `modality`, `scheduledStart`, `scheduledEnd`,
`startedAt`, `reportedAt` and the released `result` summary; `POST /api/v1/orders/{id}/cancel` answers
`409 order_in_process` after receipt or exam start.


### Phase 13A

Billing completion: discounts with approval, payer share, credit notes, refunds, deposits, day-end closing, finance
reports, revenue share and direct visits. Issued bills are never changed: a credit note reverses value and a refund
pays it back. Deposits, the payer share, direct visits and revenue share need `feature.billing.advanced` or
`feature.revenue_share` (`403 entitlement_required`); the rest is part of billing. Money endpoints refuse to record
or void money once the cashier's day at the branch is closed (`409 invalid_transition`). Endpoints marked
*read-only OK* still work in read-only subscription states, so money already owed can be settled.

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/api/v1/visits/direct` | `encounter:manage` | `{branchId, patientId, departmentId?, referringDoctor?, reason?}`; a visit of type `direct` without doctor or token; 201 |
| POST | `/api/v1/visits/{id}/close-direct` | `encounter:manage` | `If-Match`; arrived → finished; read-only OK |
| POST | `/api/v1/visits/{id}/bills` (changed) | `bill:create` | Optional body `{discount?: {kind: percent\|amount, value, reason, approvalId?}, payer?: {coverageId, amountMinor}}`; a discount above `billing.discountLimitPercent` needs an approved request for the patient or `discount:approve`; spread over lines before tax |
| POST | `/api/v1/bills/{id}/payments` (changed) | `payment:collect` | `payer: true` records the payer share; read-only OK |
| POST | `/api/v1/bills/{id}/deposit-payments` | `payment:collect` | `{depositId, amountMinor}` up to the patient share and the deposit balance; read-only OK |
| GET · POST | `/api/v1/bills/{id}/credit-notes` | `bill:view` · `credit_note:issue` | POST `{reason, full?, lines?: [{lineNo, amountMinor}]}` value before tax per line, tax reversed in proportion; never more than is left on a line (BL-03); numbered `numbering.credit_note`; read-only OK |
| POST | `/api/v1/bills/{id}/refunds` | `refund:pay` | `{amountMinor, mode, reference?, reason}` up to the refund due; numbered `numbering.refund`; read-only OK |
| GET | `/api/v1/credit-notes/{id}` · `/pdf` | `bill:view` | Credit note and its PDF |
| POST | `/api/v1/credit-notes/{id}/cancel` | `credit_note:issue` | `If-Match`, reason; same day only and nothing refunded since; read-only OK |
| GET | `/api/v1/deposits?patientId` | `bill:view` | `{balanceMinor, data[]}` at hospitals the caller can see |
| POST | `/api/v1/deposits` | `deposit:receive` | `{branchId, patientId, amountMinor, mode, reference?, note?}`; numbered `numbering.deposit`; 201 |
| GET | `/api/v1/deposits/{id}` · `/pdf` | `bill:view` | Deposit and its receipt PDF |
| POST | `/api/v1/deposits/{id}/void` | `deposit:receive` | Reason; unused deposits on the day received; read-only OK |
| POST | `/api/v1/deposits/{id}/refunds` | `refund:pay` | As bill refunds, up to the unused balance; read-only OK |
| GET | `/api/v1/refunds/{id}` · `/pdf` | `bill:view` | Refund and its voucher PDF |
| POST | `/api/v1/refunds/{id}/void` | `refund:pay` | Reason; same day, day not closed; read-only OK |
| GET | `/api/v1/discount-approvals?branchId[&patientId,status]` | `bill:view` | Requests of the last 7 days; `expired` once the day ends |
| POST | `/api/v1/discount-approvals` | `bill:discount` | `{branchId, patientId, encounterId?, maxAmountMinor, reason}`; valid until the end of the day |
| POST | `/api/v1/discount-approvals/{id}/decision` | `discount:approve` | `If-Match`; `{decision: approve\|reject, note?}`; nobody decides their own request |
| GET | `/api/v1/cash-day?branchId[&date]` | `billing:close_day` | The caller's totals by mode (in and out), expected cash and the closing if any |
| POST | `/api/v1/cash-closings` | `billing:close_day` | `{branchId, date, countedCashMinor, note?}`; once per cashier, branch and day (`409 conflict`); not for a future date; read-only OK |
| GET | `/api/v1/cash-closings?branchId&from&to` | `bill:view` | Everybody's closings with `finance_report:view`, otherwise the caller's own |
| GET | `/api/v1/finance-reports/{kind}?branchId&from&to[&format=csv]` | `finance_report:view` | `collection`, `bills`, `credit_notes`, `refunds`, `outstanding`, `gst`, `deposits`; at most 366 days; CSV in rupees with a BOM and formula-injection guard; CSV exports are audited |
| GET · POST · PUT | `/api/v1/revenue-share/rules[/{id}]` | `revenue_share:manage` | `{doctorId, serviceId?, categoryId?, basis: percent\|fixed, percentBp?, amountMinor?, effectiveFrom, effectiveTo?}`; PUT needs `If-Match`; the most specific rule applies (service, then category, then all), latest start first |
| GET | `/api/v1/revenue-share/statement?doctorId&from&to` | `revenue_share:manage` | Accrual lines, payouts and the balance up to the end of the period |
| GET | `/api/v1/revenue-share/my-statement?from&to` | `revenue_share:view_own` | The caller's own statement |
| POST | `/api/v1/revenue-share/payouts` | `revenue_share:manage` | `{doctorId, hospitalId, periodFrom, periodTo, amountMinor, mode (incl. cheque), reference?, note?}`; read-only OK |
| POST | `/api/v1/revenue-share/payouts/{id}/void` | `revenue_share:manage` | `If-Match`, reason; read-only OK |

Changed: bills carry `discountMinor`, `discountReason`, `payer`, `creditedMinor`, `refundedMinor`,
`patientBalanceMinor`, `refundDueMinor`, `creditNotes[]`, `refunds[]`, status `credited`, and lines carry
`discountMinor`, `creditedMinor`, `creditedTaxMinor`; payments carry mode `deposit`, `depositId` and `payer`; visits
carry `type`, nullable `doctor` and `referringDoctor`; charges carry the attributed `doctor`; orders carry
`referringDoctor`. Cancelling a bill is refused once it has payments or credit notes.

### Phase 13B

Pharmacy, stock and purchase. Every endpoint needs `feature.module.pharmacy` (`403 entitlement_required`). Stock
changes only through documents (goods receipts, sales, returns, adjustments), each posting insert-only movements; a
batch never goes below zero (`422 validation`, code `stock`). Batches are sold first-expiry-first-out, skipping
blocked batches and those on or past their expiry date. Medicines sell at MRP, tax included: the tax is worked back
from the price. Pharmacy bills are bills of kind `pharmacy` (numbered `numbering.pharmacy_bill`) and use the bill
payment, refund and PDF endpoints of Phases 09 and 13A; they cannot be cancelled or credited directly, only through
returns. Endpoints marked *read-only OK* still work in read-only subscription states.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/api/v1/stores[?branchId]` | `stock:view` | Stores at branches the caller can see |
| POST · PATCH | `/api/v1/stores[/{id}]` | `store:manage` | `{branchId, code, name}`; code unique per branch (`409 conflict`); PATCH `If-Match`, `{name?, isActive?}` |
| GET | `/api/v1/vendors` | `stock:view` | Organization vendor master |
| POST · PATCH | `/api/v1/vendors[/{id}]` | `store:manage` | `{code, name, gstin?, drugLicence?, contactName?, phone?, email?, address?}`; PATCH `If-Match`, also `isActive` |
| PUT | `/api/v1/reorder-levels` | `store:manage` | `{storeId, medicineId, reorderLevel}` |
| GET | `/api/v1/stock?storeId[&search,medicineId,all]` | `stock:view` | By medicine: on hand, available (not expired, not blocked), reorder level, batches |
| GET | `/api/v1/stock-alerts?storeId` | `stock:view` | Expired and near-expiry batches (`pharmacy.nearExpiryDays`), medicines below their reorder level |
| GET | `/api/v1/stock/batches/{id}/ledger` | `stock:view` | The batch and its movements with running balance |
| POST | `/api/v1/stock/batches/{id}/block` · `/unblock` | `stock:adjust` | `If-Match`, reason; blocking is read-only OK (recalls) |
| GET · POST | `/api/v1/purchase-orders[?storeId,status]` | `stock:view` · `purchase:order` | POST `{storeId, vendorId, expectedDate?, note?, lines: [{medicineId, quantity, rateMinor, taxRateBp}]}`; numbered `numbering.purchase_order`; draft |
| GET · PATCH | `/api/v1/purchase-orders/{id}` | `stock:view` · `purchase:order` | PATCH `If-Match`, drafts only |
| POST | `/api/v1/purchase-orders/{id}/submit` · `/approve` · `/cancel` · `/close` | `purchase:order` (approve: `purchase:approve`) | `If-Match`; draft → submitted → approved → partly received → closed; cancel (reason) before anything is received; close (reason) a partly received order; self-approval per `purchase.allowSelfApproval` |
| GET | `/api/v1/purchase-orders/{id}/pdf` | `stock:view` | Not for drafts (`409`) |
| GET · POST | `/api/v1/goods-receipts[?storeId,from,to]` · `/{id}` | `stock:view` · `stock:receive` | POST `{storeId, vendorId, purchaseOrderId?, vendorInvoiceNo, vendorInvoiceDate, lines: [{medicineId, poLineNo?, batchNo, expiryDate, quantity, freeQuantity, rateMinor, taxRateBp, mrpMinor}]}`; posted at once; against an approved or partly received order of the same store and vendor, never more than ordered; expired batches refused; a vendor's invoice number once only (`409`); a repeat batch number must match expiry, MRP and tax (`422 batch_differs`) |
| GET · POST | `/api/v1/purchase-returns[?storeId,from,to]` | `stock:view` · `stock:receive` | POST `{storeId, vendorId, goodsReceiptId?, reason, lines: [{batchId, quantity}]}`; valued at the batch purchase rate |
| GET · POST | `/api/v1/stock-adjustments[?storeId,from,to]` | `stock:view` · `stock:adjust` | POST `{storeId, note?, lines: [{batchId, kind: count\|damage\|expiry, quantity, reason}]}`; count is a signed correction, damage and expiry write off (negative) |
| GET | `/api/v1/stock-reports/{kind}?storeId[&from,to,format=csv]` | `stock:view` | `stock`, `ledger`, `expiry`, `reorder`, `sales`, `purchases`, `h1_register`; CSV as finance reports, audited |
| GET | `/api/v1/pharmacy/queue?branchId` | `pharmacy:dispense` | Signed prescriptions of the last 7 days not fully dispensed and not closed |
| GET | `/api/v1/pharmacy/prescriptions/{id}?storeId` | `pharmacy:dispense` | Current signed version: lines with prescribed and dispensed units and stock, earlier bills, closure |
| POST | `/api/v1/pharmacy/prescriptions/{id}/close` | `pharmacy:dispense` | Reason; the rest will not be dispensed |
| GET · POST | `/api/v1/pharmacy/sales?storeId[&date]` | `pharmacy:dispense` | POST `{storeId, prescriptionId? \| patientId? \| customer?: {name, phone?}, prescriber?: {name, registrationNumber}, lines: [{medicineId, quantity, prescriptionItem?, substituteReason?, excessReason?}], discount?}`; Schedule X and narcotic medicines refused (P11-1); Schedule H and H1 need a prescription or a prescriber (PH-02); a substitute or more than prescribed needs a reason (PH-03); walk-in customers cannot use discount approvals |
| POST | `/api/v1/pharmacy/bills/{id}/returns` | `pharmacy:dispense` | `{reason, lines: [{lineNo, quantity, damaged}]}` within `pharmacy.returnDays`; credit note in proportion, stock back to the batch, damaged units written off; read-only OK |

Changed: bills carry `kind`, nullable `encounterNumber` and `patient`, `customer`, `storeId`, `prescriptionId`,
`prescriber`; lines carry `medicineId`, `batch`, `schedule`, `prescriptionItem`, `substituteReason`,
`returnedQuantity`. Visit billing (`forEncounter`, revenue share) ignores pharmacy bills.

### Phase 14A

Wards, beds and IPD. Every endpoint needs `feature.module.ipd` (`403 entitlement_required`). An admission opens an
encounter of type `ipd` (the inpatient visit): notes, orders, results, charges, bills and payments use the visit
endpoints of Phases 09–13 on that encounter (`/api/v1/visits/{encounterId}/…`). OPD lists, the worklist and the
OPD actions (start, end, reassign) exclude inpatient visits. Endpoints marked *read-only OK* still work in
read-only subscription states.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET · POST · PATCH | `/api/v1/bed-categories[/{id}]` | `ipd:view` · `master:edit` | `{code, name, serviceId}`: an active service of kind `bed` (its tariff is the daily price); PATCH `If-Match`, `{name?, serviceId?, isActive?}`; duplicate code `409` |
| GET · POST · PATCH | `/api/v1/wards[?branchId]` · `/{id}` | `ipd:view` · `ward:manage` | `{branchId, departmentId?, code, name}`; the department must be in the branch; closing refused while a bed is reserved or occupied |
| GET | `/api/v1/beds?branchId[&wardId,status,categoryId]` | `ipd:view` | Beds with the admission holding them |
| GET | `/api/v1/beds/board?branchId` | `ipd:view` | Counts by status and every visible ward with its beds |
| POST · PATCH | `/api/v1/beds[/{id}]` | `ward:manage` | `{wardId, code, room?, categoryId}`; activation checks `limit.beds` (`409 limit_exceeded`); deactivation only of a free or blocked bed |
| POST | `/api/v1/beds/{id}/block` · `/unblock` · `/clean` | `bed:housekeeping` | `If-Match`; block (reason) from available or cleaning; clean: cleaning → available; read-only OK |
| GET · POST | `/api/v1/admission-requests?branchId[&status]` | `ipd:view` · `admission:request` | POST `{encounterId, doctorId?, departmentId?, bedCategoryId?, expectedDate, reason, estimateNote?}` on an OPD or direct visit; one open request per visit (`409 request_exists`) |
| POST | `/api/v1/admission-requests/{id}/cancel` | `admission:manage`, or the requesting doctor | `If-Match`, reason; read-only OK |
| GET | `/api/v1/admissions[?branchId,patientId,encounterId,status,from,to]` | `ipd:view` | `status=open`: admitted or discharge initiated |
| POST | `/api/v1/admissions` | `admission:manage` | `{branchId, patientId, requestId?, doctorId, departmentId, bedId?, admittedAt?, expectedDischargeDate?, attendant?, consentObtained, reason?}`; one open admission per patient per hospital (`409 admission_open`); numbered `numbering.admission`; a bed given here is reserved |
| GET · PATCH | `/api/v1/admissions/{id}` | `ipd:view` · `admission:manage` | Detail: admission, bed stays, events, billing summary, clearances (audited `admission.viewed`); PATCH `If-Match`, `{expectedDischargeDate?, attendant?}`; read-only OK |
| POST | `/api/v1/admissions/{id}/bed` · `/receive` | `admission:manage` · `bed:housekeeping` | `If-Match`; assign an available bed (reserved); the ward receives the patient (reserved → occupied); read-only OK |
| POST | `/api/v1/admissions/{id}/transfer-bed` · `/transfer-doctor` · `/transfer-department` | `admission:manage` | `If-Match`, `{bedId \| doctorId \| departmentId, reason}`; the old bed goes to cleaning; read-only OK |
| POST | `/api/v1/admissions/{id}/discharge/initiate` · `/revoke` | `discharge:initiate` | `If-Match`; `{type: normal\|on_request\|dama\|referred\|absconded\|death, expectedAt?, referredTo?, damaAcknowledged?, deathAt?, note?}`; revoke with a reason; read-only OK |
| POST | `/api/v1/admissions/{id}/discharge/allow-due` | `discharge:allow_due` | `If-Match`, `{amountMinor, reason}`; read-only OK |
| POST | `/api/v1/admissions/{id}/discharge/complete` | `admission:manage` | `If-Match`; posts the final bed days, then needs the clearances in `ipd.dischargeClearances` (`409 clearances_pending`); closes the stay, bed to cleaning, ends the visit; read-only OK |
| POST | `/api/v1/admissions/{id}/cancel` | `admission:manage` | `If-Match`, reason; refused once a note is signed, an order placed or a bill issued; read-only OK |
| POST | `/api/v1/admissions/{id}/bed-charges` | `charge:create` | Posts the complete bed days to date (all days once discharge is initiated); `{posted}`; read-only OK |
| POST | `/api/v1/admissions/{id}/bills` | `bill:create` | As `POST /visits/{id}/bills`, after posting the bed days (`409 bed_tariff_missing` without a price); read-only OK |
| GET | `/api/v1/admissions/{id}/admission-form` · `/wristband` · `/discharge-summary` | `ipd:view` | PDFs (A4, 50×25 mm label with Code 128 IP number, A4 with a draft banner until signed); audited |
| GET | `/api/v1/admissions/reports/{kind}?branchId[&from,to,format=csv]` | `ipd:view` | `census`, `movement`, `occupancy`, `length_of_stay`; default period the last 30 days; CSV as finance reports |

Changed: visits carry type `ipd` and source `admission`; clinical documents accept `progress_note` (`{note}`) and
`discharge_summary` (eight optional text sections; signing needs at least one); charges carry origin `bed`.

### Phase 14B

Nursing and inpatient medication. Every endpoint needs `feature.module.ipd`; ward supply also needs
`feature.module.pharmacy`. Writes on an admission need it open (admitted or discharge initiated). Actual times
(`actualAt`, default now) may not be in the future or before admission; an entry later than `nursing.lateEntryMinutes`
is kept and flagged with its minutes late. Every write below is *read-only OK*.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET · POST · PATCH | `/api/v1/medication-frequencies[/{id}]` | signed in · `master:edit` | `{code, name, times: ["HH:MM", …]}` (1–24, sorted, de-duplicated); PATCH `If-Match`, `{name?, times?, isActive?}`; duplicate code `409` |
| GET | `/api/v1/admissions/{id}/medication-orders` | `ipd:view` | Orders with status `active`, `stopped` or `completed` and units supplied |
| POST | `/api/v1/admissions/{id}/medication-orders` | `medication_order:write` | `{orders: [{medicineId? \| medicineName?, dose, route, frequencyId? \| prn+prnIndication, startAt?, endAt? \| durationDays?, instructions?}]}` (1–30); start not before admission |
| POST | `/api/v1/medication-orders/{id}/change` | `medication_order:write` | `If-Match`; the order's fields and a `reason`: stops the order and writes a replacement |
| POST | `/api/v1/medication-orders/{id}/stop` | `medication_order:write` | `If-Match`, `{reason}` |
| GET | `/api/v1/admissions/{id}/mar?date&days` | `ipd:view` | Medication administration record for 1–7 local days: each order's due doses with state `due`, `overdue`, `given`, `held`, `refused`, `omitted`, and as-needed doses |
| POST | `/api/v1/admissions/{id}/administrations` | `mar:record` | `{orderId, scheduledAt?, outcome: given\|held\|refused\|omitted, actualAt?, dose? (given), batchId?, reason? (not given)}`; one entry per scheduled dose (`409`); a batch must have been supplied for the order |
| POST | `/api/v1/administrations/{id}/error` | `mar:record` | `{reason}`: marks the entry entered in error once; the dose can then be recorded again |
| GET · POST | `/api/v1/admissions/{id}/intake-output` | `ipd:view` · `nursing:chart` | List with daily intake, output and balance; POST `{kind, route, volumeMl, note?, actualAt?}` |
| POST | `/api/v1/intake-output/{id}/error` | `nursing:chart` | `{reason}` |
| GET · POST | `/api/v1/admissions/{id}/nursing-notes` | `ipd:view` · `nursing:chart` | POST `{kind: assessment\|care_plan\|note, text, actualAt?}`; the audit log keeps the kind, never the text |
| POST | `/api/v1/nursing-notes/{id}/error` | `nursing:chart` | `{reason}` |
| GET · POST | `/api/v1/wards/{id}/handovers[?from,to]` | `ipd:view` · `nursing:chart` | POST `{shiftDate, shift: morning\|evening\|night, note}` |
| GET | `/api/v1/wards/{id}/station?hoursAhead` | `ipd:view` | Nursing station: patients of the ward with doses overdue and due in the next 0–24 hours (default 2) and samples to collect |
| GET | `/api/v1/ward-supply/queue?branchId` | `ward_supply:issue` | Open admissions with active orders and units still to supply |
| GET · POST | `/api/v1/admissions/{id}/ward-supplies` | `ipd:view` · `ward_supply:issue` | POST `{storeId, lines: [{orderId, quantity}]}`; batches picked first-expiry-first, stock `ward_issue`, one medicine charge per line at MRP (tax inclusive); numbered `numbering.ward_supply`; resets pharmacy clearance |
| POST | `/api/v1/ward-supply-lines/{id}/return` | `ward_supply:issue` | `{quantity, reason}`; only while the line's charge is unbilled (`409`): cancels it and charges the units kept; stock `ward_return` |
| POST | `/api/v1/admissions/{id}/pharmacy-clearance` | `ward_supply:issue` | `If-Match`; the pharmacist reconciles the admission's supplies (event `pharmacy_cleared`) |

Changed: discharge clearances add `nursing` (no due dose left unrecorded and a handover for the ward since
admission) and `pharmacy` (nothing supplied, or cleared since the last issue); completing a discharge stops the active
orders; cancelling an admission is refused once a medicine was ordered; charges carry origin `medicine` with
`service: null` and `medicineId`; stock movements carry kinds `ward_issue` and `ward_return`.

### Phase 14C

Emergency department and medical records. Emergency endpoints need `feature.module.emergency`; medical-records
endpoints need `feature.module.ipd`. Every write marked *read-only OK* is allowed in read-only subscription states;
emergency registration is never refused for plan limits or billing (ER-01).

| Method | Path | Access | Notes |
|---|---|---|---|
| GET · POST · PATCH | `/api/v1/triage-categories[/{id}]` | `emergency:view` · `triage:configure` (organization) | `{code, name, colour: "#RRGGBB", sortOrder 0–99, targetMinutes 0–1440}`; PATCH `If-Match`, also `isActive`; duplicate code `409` |
| GET | `/api/v1/emergency/board?branchId` | `emergency:view` | `{counts, cases, bays}`: open cases, untriaged first, then by triage order and arrival; `overTarget` when still without a doctor past the target |
| GET | `/api/v1/emergency/cases?branchId[&status=open\|all\|<status>,from,to,patientId,encounterId]` | `emergency:view` | Default `open` |
| POST | `/api/v1/emergency/cases` | `emergency:register` | `{branchId, patientId \| unknown: {sex, approximateAge?, description?}, arrivalMode, broughtBy?, complaint, arrivedAt?, triageCategoryId?}`; opens an `emergency` visit (`in_progress`, no doctor, outside the monthly visit gauge); an unknown patient is registered as "Unknown male ~40 y (description)"; `409 emergency_open` when the patient already has an open case in the hospital; read-only OK |
| GET | `/api/v1/emergency/cases/{id}` | `emergency:view` | `{case, events}`; MLC details and amendment reasons only with `mlc:access`, each such view audited (`emergency.mlc_viewed`) |
| POST | `/api/v1/emergency/cases/{id}/triage` · `/status` | `triage:record` | `If-Match`; `{categoryId, note?}` (history kept) · `{status: under_treatment\|awaiting_disposition}`; read-only OK |
| POST | `/api/v1/emergency/cases/{id}/bay` · `/doctor` | `emergency:register` | `If-Match`; `{bayId \| null}` (a bed of an emergency ward of the branch; the bay left goes to cleaning) · `{doctorId}` (moves a waiting or triaged case to under treatment); read-only OK |
| POST · PATCH | `/api/v1/emergency/cases/{id}/mlc` | `mlc:record` | `If-Match`; mark `{mlcNumber?, policeStation?, policeIntimatedAt?, policeOfficer?, note?}` once; amend the same fields (null clears) with a `reason`; read-only OK |
| POST | `/api/v1/emergency/cases/{id}/dispose` | `emergency:dispose` | `If-Match`; `{disposition: admitted, doctorId, departmentId, bedId?, consentObtained, attendant?}` creates the admission (source `emergency`) · `referred {referredTo}` · `discharged` · `death {deathAt}` (after arrival, not in the future) · `lama {lamaAcknowledged: true}`; `note?`; frees the bay, finishes the visit; read-only OK |
| POST | `/api/v1/emergency/cases/{id}/cancel` | `emergency:dispose` | `If-Match`, `{reason}`; refused once a note is signed or an order placed; the visit becomes entered in error; read-only OK |
| GET · POST · PATCH | `/api/v1/medical-records/checklist[/{id}]?branchId` | `mrd:view` · `mrd:manage` | `{branchId, label, sortOrder}`; PATCH `If-Match`, also `isActive` |
| GET | `/api/v1/medical-records/files?branchId[&status,from,to]` · `/files/{admissionId}` | `mrd:view` | Discharged admissions (default the last 30 days) with status `pending`, `incomplete` or `complete`, checklist, facts (discharge summary signed, draft documents), deficiencies |
| POST | `/api/v1/medical-records/files/{admissionId}/check` · `/complete` | `mrd:manage` | `If-Match` once the file exists; `{itemId, checked}`; completing needs every active item checked, no open deficiency and a signed discharge summary (`409 file_incomplete`); read-only OK |
| POST | `/api/v1/medical-records/files/{admissionId}/reopen` · `/deficiencies` | `mrd:manage` | `If-Match`, `{reason}` · `{doctorId, description}` (not on a complete file); read-only OK |
| GET | `/api/v1/medical-records/deficiencies?branchId[&doctorId,state]` · `/my-deficiencies?branchId[&state]` | `mrd:view` · `clinical_document:write` | With age in days; default `open` |
| POST | `/api/v1/medical-records/deficiencies/{id}/resolve` | `clinical_document:write` | `{note}`; by the doctor it was raised against, or a holder of `mrd:manage`; once; read-only OK |
| GET · POST | `/api/v1/medical-records/requests` | `mrd:view` · `record:release` | `{branchId, patientId, requesterName, requesterKind, purpose, itemsRequested}`; read-only OK |
| POST | `/api/v1/medical-records/requests/{id}/decide` | `record:release` | `{decision: released, itemsReleased, note?}` or `{decision: refused, note}`; once (`409`); read-only OK |
| POST | `/api/v1/patients/{id}/legal-hold` · `/legal-hold/release` | `mrd:manage` | `{reason}`; a patient on legal hold cannot be merged (`409`); read-only OK |

Changed: visits carry type and source `emergency`; wards carry `kind` (`inpatient` default, `emergency`); beds carry
`emergencyCase`; the bed board and admission bed choices exclude emergency bays (`422 emergency_bay`); admissions carry
source `emergency`; patients carry `legalHold`; any doctor may write notes on an emergency visit.

### Phase 15A

Insurance and TPA. Endpoints need `feature.module.insurance`. Writes marked *read-only OK* are allowed in read-only
subscription states.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/api/v1/payers[?kind,active]` · `/payers/{id}` | `master:view` | Payer with its TPA and price list |
| POST · PATCH | `/api/v1/payers[/{id}]` | `payer:manage` (organization) | `{code, name, kind, tpaId?, contactPerson?, email?, phone?, address?, claimNote?, creditDays?, priceCategoryId?}`; PATCH `If-Match`, also `isActive`; duplicate code `409`; a TPA only for an insurer or scheme (`422`); a TPA named by other payers keeps its kind |
| GET | `/api/v1/visits/{id}/insurance` | `insurance:view` | `{encounterId, encounterStatus, payer, coverages, cap, preauthorizations, claims, version}`; `cap` = approved, billed to the payer and available, once a pre-authorization is past draft |
| PUT | `/api/v1/visits/{id}/payer` | `preauth:manage` | `If-Match`, `{coverageId \| null, reason}` while the visit is open; audited `encounter.payer_changed`; read-only OK |
| GET · POST | `/api/v1/preauthorizations?branchId[&status,payerId,encounterId]` | `insurance:view` · `preauth:manage` | POST `{encounterId, coverageId, requestedMinor, diagnosis, treatment, expectedDays?}`: open visit, coverage linked to an active payer; read-only OK |
| GET · PATCH | `/api/v1/preauthorizations/{id}` | `insurance:view` · `preauth:manage` | `{preauthorization, events, documents}`; PATCH `If-Match` while draft |
| POST | `/api/v1/preauthorizations/{id}/submit` · `/query` · `/decision` · `/enhancements` · `/cancel` | `preauth:manage` | `If-Match`; submit `{note?, payerReference?}` (draft, or answers a query) · query `{note}` · decision `{approvedMinor (0 rejects, ≤ requested − approved), payerReference?, note?}` · enhancement `{amountMinor, note}` (approved or partly approved, open visit) · cancel `{reason}` (nothing approved); read-only OK |
| POST | `/api/v1/preauthorizations/{id}/documents` · `/claims/{id}/documents` | `preauth:manage` · `claim:manage` | `{documentId}`: a document of the same patient; read-only OK |
| GET · POST | `/api/v1/claims?branchId[&status,payerId,encounterId]` | `insurance:view` · `claim:manage` | POST `{encounterId, coverageId}`: claims the open payer share of the visit's issued bills not in another live claim; second live claim `409`; nothing to claim `409`; read-only OK |
| GET | `/api/v1/claims/{id}` | `insurance:view` | `{claim (with bills, outstandingMinor, daysOutstanding), settlements, events, documents}` |
| POST | `/api/v1/claims/{id}/refresh` · `/submit` · `/query` · `/cancel` | `claim:manage` | `If-Match`; refresh while draft · submit `{note?, payerReference?}` · query `{note}` · cancel `{reason}` while draft; read-only OK |
| POST | `/api/v1/claims/{id}/settlements` | `claim:settle` | `If-Match`; `{receivedMinor, tdsMinor, disallowedMinor, disallowedAction?, reason?, payerReference?, settledOn}`; total ≤ outstanding; received money is recorded as payer payments on the claim's bills, oldest first (cash day open); disallowed moved to the patient or written off (audited); closes the claim when nothing is outstanding; read-only OK |
| GET | `/api/v1/insurance-reports/{kind}?branchId,from,to[,format=csv]` | `insurance:view` | `preauthorizations`, `claims`, `receivables` (ageing by payer as of `to`), `settlements` |

Changed: patient coverages take `payerId` (the name is taken from the payer) and carry `payer`; visits carry `payer`;
issuing a bill with a payer share above the approved pre-authorization needs `overrideReason` and `claim:manage`
(`422 over_approval` without it); bills carry payer `tdsMinor`, `movedMinor`, `writtenOffMinor`; API responses carry
`Cache-Control: no-store`.

### Phase 15B

Operation theatre. Endpoints need `feature.module.ot`. Writes marked *read-only OK* are allowed in read-only
subscription states.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET · POST · PATCH | `/api/v1/theatres?branchId` · `/theatres[/{id}]` | `ot:view` · `ot:configure` | `{branchId, code, name, serviceId?}`; PATCH `If-Match` `{name?, serviceId?, isActive?}`; duplicate code `409` |
| GET · POST · PATCH | `/api/v1/anaesthesia-types[/{id}]` | `ot:view` · `ot:configure` (organization) | `{code, name, serviceId?}`; PATCH `If-Match`, also `isActive` |
| GET · POST · PATCH | `/api/v1/ot-checklist-items[/{id}]` | `ot:view` · `ot:configure` (organization) | `{label, sortOrder?, isMandatory?}`; PATCH `If-Match`, also `isActive` |
| GET · PUT | `/api/v1/packages/{serviceId}` | `ot:view` · `master:edit` | `{items: [{serviceId, quantity \| null}]}` replaces the included services (others deactivated); a service of kind `package` only; no package inside a package (`422`) |
| GET | `/api/v1/surgeries?branchId[&date,theatreId,status,encounterId,patientId]` | `ot:view` | With `date`, the OT list of that local day (booked start), ordered by start |
| POST | `/api/v1/surgeries` | `surgery:request` | `{encounterId, procedureServiceId? \| procedureName, side, urgency, plannedMinutes, surgeonId, assistantId?, anaesthetistId?, anaesthesiaTypeId?, packageServiceId?, notes?}`: open visit; returns the detail; read-only OK |
| GET · PATCH | `/api/v1/surgeries/{id}` | `ot:view` · `surgery:request` | `{surgery, checklist, documents, supplies, charges, events}`; PATCH `If-Match` while requested or booked (a booking keeps its slot only if it still fits); read-only OK |
| POST | `/api/v1/surgeries/{id}/schedule` · `/cancel` | `ot:schedule` | `If-Match`; schedule `{theatreId, start, reason?}` (reason needed to move a booking), overlap of theatre, surgeon or anaesthetist `409 slot_taken`, doctor on leave `409 on_leave` · cancel `{reason}` while requested or booked, not while consumables are kept; read-only OK |
| POST | `/api/v1/surgeries/{id}/checklist` · `/consent` | `ot:record` | checklist `{itemId, note?}` once per item (`409`) · consent `{documentId?, note?}` once, document of the same patient; while requested or booked; read-only OK |
| POST | `/api/v1/surgeries/{id}/start` · `/times` · `/complete` | `ot:record` | `If-Match`; start needs consent and every active mandatory item (`409`, OT-01) · times `{inTheatreAt?, anaesthesiaStartAt?, incisionAt?, closureAt?, outOfTheatreAt?}` in order and not in the future, while running · complete `{charges: [{serviceId, role, quantity?, doctorId?}]}` needs the out-of-theatre time and a signed operation note; posts the package charge and the charges (included services at zero); read-only OK |
| GET · POST | `/api/v1/surgeries/{id}/supplies` | `ot:view` · `ot_supply:issue` | POST `{storeId, lines: [{medicineId, quantity, batchId?, isImplant?, serialNumber?}]}`: store of the surgery's branch, FEFO unless a batch is chosen, implant one at a time with serial; each line charged at MRP; booked, running or completed surgery; read-only OK |
| POST | `/api/v1/ot-supply-lines/{id}/return` | `ot_supply:issue` | `{quantity, reason}` while the line's charge is unbilled; the charge is replaced by one for the units kept; read-only OK |
| GET | `/api/v1/surgeries/register?branchId,from,to[,format=csv]` | `ot:view` | OT register by local date of the in-theatre time (else booked start), at most one year |

Changed: clinical documents take kinds `operation_note` and `anaesthesia_record` with `content.surgeryId` (one current
document of each kind per surgery, `409 operation_note_exists`/`anaesthesia_record_exists`; any doctor with
`clinical_document:write` writes them); charges carry origin `ot`; stock movements `ot_issue` and `ot_return`;
numbering document types `surgery` and `ot_supply`.

### Phase 15C

General stores, assets, housekeeping and ambulance. Items, indents, transfers, assets, housekeeping and ambulance
endpoints need `feature.module.stores`; the stock core (stock, purchasing, receipts, returns, adjustments, reports)
opens with `feature.module.pharmacy` or `feature.module.stores`. Writes marked *read-only OK* are allowed in read-only
subscription states.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET · POST · PATCH | `/api/v1/items[/{id}]` | `master:view` · `master:edit` | `{code, name, unit, category?, hsnCode?, taxCodeId?, batchTracked = false}`; PATCH `If-Match`, also `isActive`; duplicate code `409` |
| POST · PATCH | `/api/v1/stores[/{id}]` (changed) | `store:manage` | Also `kind` (`pharmacy`, `central`, `department`, `ot`) and `departmentId` (department stores only) |
| — | Stock core (changed) | as Phase 13B | Purchase order, goods receipt, purchase return, adjustment and reorder lines take `itemId` instead of `medicineId`; item lines carry no MRP; an item that is not batch-tracked needs no batch or expiry (batched as `<GRN>/<line>`). Stock rows and reports name the article and its unit; report `consumption` by department |
| GET | `/api/v1/indents?storeId \| departmentId \| wardId[&status,open]` · `/indents/{id}` | `master:view` (filtered by access) | Detail with lines and issues |
| GET | `/api/v1/indents/stores?branchId` | `indent:create` | Active stores a requester may ask |
| POST | `/api/v1/indents` | `indent:create` (at the department or ward) | `{storeId, departmentId \| wardId, note?, lines: [{medicineId \| itemId, quantity}]}`; store of the same branch; read-only OK |
| POST | `/api/v1/indents/{id}/issue` · `/close` | `indent:issue` (at the store) | `If-Match`; issue `{lines: [{indentLineId, quantity, batchId?}]}` up to what is outstanding, FEFO unless a batch is chosen, stock movement `indent_issue` booked to the department · close `{reason}` (rejects while nothing is issued); read-only OK |
| POST | `/api/v1/indents/{id}/cancel` | `indent:create` | `If-Match` `{reason}` while submitted; read-only OK |
| GET | `/api/v1/transfers?storeId[&status]` · `/transfers/{id}` | `stock:view` | Sent and received by the store |
| POST | `/api/v1/transfers` | `stock:transfer` (at the sending store) | `{fromStoreId, toStoreId, note?, lines: [{medicineId \| itemId, quantity, batchId?}]}`; FEFO; `transfer_out`; read-only OK |
| POST | `/api/v1/transfers/{id}/receive` | `stock:transfer` (at the receiving store) | `If-Match` `{lines: [{lineId, receivedQuantity, discrepancyReason?}]}`; a short line needs a reason (ST-02); `transfer_in`; read-only OK |
| GET | `/api/v1/assets?branchId[&kind,status,q]` · `/assets/{id}` | `asset:view` | Detail with schedules, tickets and work history |
| GET | `/api/v1/assets/reportable?branchId[&kind,q]` | `asset:report` | Assets in the caller's areas that can be reported or booked |
| GET | `/api/v1/assets/maintenance-due?branchId[&until]` | `asset:view` | Schedules due in 30 days, with an overdue flag |
| POST · PATCH | `/api/v1/assets[/{id}]` | `asset:manage` | `{branchId, name, kind, category?, departmentId?, wardId?, theatreId?, locationNote?, serialNo?, make?, model?, registrationNo?, vendorId?, purchaseDate?, costMinor?, warrantyUntil?, amcUntil?, amcVendorId?}`; PATCH `If-Match` |
| POST | `/api/v1/assets/{id}/condemn` | `asset:manage` | `If-Match` `{reason}`; refused with open tickets or booked trips (`409`); stops schedules |
| POST · PATCH | `/api/v1/assets/{id}/schedules` · `/asset-schedules/{id}` | `asset:manage` | `{kind: preventive \| calibration, everyDays, nextDue?, note?}` (next due defaults to today plus the interval); one active schedule per kind (`409`); PATCH `If-Match` `{everyDays?, nextDue?, note?, isActive?}` |
| POST | `/api/v1/assets/{id}/tickets` | `asset:report` | `{problem, outOfService?}`; out of service sets `under_repair`; read-only OK |
| GET · POST | `/api/v1/asset-tickets?branchId[&status]` · `/asset-tickets/{id}/cancel` | `asset:view` · `asset:manage` | Cancel `If-Match` `{reason}` while open |
| POST | `/api/v1/assets/{id}/work` | `asset:manage` | `{kind, ticketId?, doneOn, action, parts?, costMinor?, downtimeMinutes?, vendorId?}`; breakdown work names and resolves its ticket (other work none); preventive or calibration work moves the schedule's next due |
| GET | `/api/v1/housekeeping-tasks?branchId[&open,status,from,to]` | `housekeeping:view` | With average turnaround of tasks done |
| POST | `/api/v1/housekeeping-tasks` | `housekeeping:manage` | `{branchId, kind: area_cleaning \| other, wardId?, area, description?, assignedTo?}`; read-only OK |
| POST | `/api/v1/housekeeping-tasks/{id}/assign` · `/start` · `/done` · `/cancel` | `housekeeping:manage` | `If-Match`; assign `{assignedTo \| null}` · done on a bed task makes the bed available · cancel `{reason}`, not for bed tasks (`409`); read-only OK |
| GET | `/api/v1/ambulance-trips?branchId[&date,status,vehicleId]` · `/{id}` | `ambulance:view` | |
| POST | `/api/v1/ambulance-trips` | `ambulance:manage` | `{branchId, vehicleId, patientId?, encounterId? (needs the patient), pickup, dropoff, driverId? \| driverName?, scheduledAt, serviceId?, note?}`; vehicle an ambulance in use (`422`/`409`); read-only OK |
| POST | `/api/v1/ambulance-trips/{id}/start` · `/complete` · `/cancel` | `ambulance:manage` | `If-Match`; start `{startOdometer}` not below the vehicle's last reading (`422`), vehicle not on another trip (`409`) · complete `{endOdometer, charge = true}` ≥ start; posts the charge (origin `ambulance`) when a service and an open visit are set · cancel `{reason}`; read-only OK |

Changed: stock movement kinds `indent_issue`, `transfer_out`, `transfer_in`; charge origin `ambulance`; numbering
document types `indent`, `stock_transfer`, `asset`, `asset_ticket`, `ambulance_trip`; ambulance trips appear on the
patient timeline and move with a patient merge.

### Phase 15D

HR. Every endpoint needs `feature.module.hr`. Writes marked *read-only OK* are allowed in read-only subscription
states (self-service, rosters, attendance and leave); the employee master, HR set-up and payroll are refused. Action
endpoints answer `200`.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET · POST · PATCH | `/api/v1/employees[/{id}]` | `employee:view` · `employee:manage` | List `?branchId,departmentId,status=active\|left\|all,q`; create `{membershipId \| fullName (+phone, email), branchId, departmentId?, designation, employmentType, joinedOn, reportsTo?, bankAccount?, bankIfsc?, bankName?, emergencyContactName?, emergencyContactPhone?}`; a staff user once (`409`); PATCH `If-Match` (the name and contact of a staff user come from the login, `422`; reporting loops `422`); detail with credentials; the bank account is shown as its last four digits |
| POST | `/api/v1/employees/{id}/leaving` · `/link` | `employee:manage` | `If-Match`; leaving `{leftOn, reason}`; link `{membershipId}` for someone without a login |
| POST · PATCH | `/api/v1/employees/{id}/credentials` · `/employee-credentials/{id}` | `employee:manage` | `{kind, title, number?, authority?, issuedOn?, expiresOn?}`; PATCH `If-Match`, also `isActive` |
| GET | `/api/v1/employee-credentials/expiring?branchId` | `employee:view` | Active credentials of current staff expired or expiring within `hr.credentialAlertDays` |
| GET · POST | `/api/v1/employees/{id}/leave-balances?year` · `/leave-adjustments` | `employee:view` · `attendance:manage` | Adjustment `{leaveTypeId, year, days (± half days), reason}`; read-only OK |
| GET · PUT | `/api/v1/employees/{id}/pay` | `payroll:view` · `payroll:manage` | `{lines: [{componentId, amountMinor \| rateBp}]}`; listed components are set, others stop |
| GET · POST · PATCH | `/api/v1/shifts[/{id}]` | `roster:manage` (list; at the branch or one of its departments) · `hr:configure` | `{branchId, code, name, startsAt, endsAt, lateGraceMinutes?}`; PATCH `If-Match`, also `isActive` |
| GET · PUT | `/api/v1/rosters` | `roster:manage` | GET `?branchId,departmentId?,from,to` (six weeks at most): employees the caller covers, shifts, entries; PUT `{entries: [{employeeId, date, shiftId? \| weeklyOff?}]}` (neither clears the day); read-only OK |
| GET | `/api/v1/attendance/day?branchId,departmentId?,date` · `/month?branchId,departmentId?,year,month` | `attendance:manage` | Day: rostered shift, approved leave and entry per employee; month: counts (branch holidays are paid days off) |
| POST · PATCH | `/api/v1/attendance[/{id}]` | `attendance:manage` | `{employeeId, date, status, inTime?, outTime?, note?}` (local HH:MM; an out time before the in time is the next day); one entry per day (`409`); not in the future; PATCH `If-Match`; `409 payroll_locked` once the month is paid for the employee; read-only OK |
| POST | `/api/v1/attendance/import` | `attendance:manage` | `{branchId, csv}` with columns employee, date (YYYY-MM-DD or DD/MM/YYYY), status (P, A, HD, L, WO, H), in, out; every row is checked first, errors per line (`422`); a day already marked is replaced; read-only OK |
| GET · POST · PATCH | `/api/v1/leave-types[/{id}]` | `hr:self` · `hr:configure` | `{code, name, yearlyDays, carryForwardMax?, isPaid?, prorated?}` |
| GET | `/api/v1/leave-requests?branchId[&status,employeeId,from,to]` | `hr:self` | Requests the caller may decide: as a leave approver over the employee, or as their reporting manager |
| POST | `/api/v1/leave-requests` | `attendance:manage` | HR enters leave `{employeeId, leaveTypeId, from, to, halfDay?, reason}`; read-only OK |
| POST | `/api/v1/leave-requests/{id}/approve` · `/reject` · `/cancel` | `hr:self` (approver or manager) | `If-Match`; approve `{note?}`, reject and cancel `{note}`; nobody decides their own leave (`409`); read-only OK |
| GET · POST · PATCH | `/api/v1/pay-components[/{id}]` | `payroll:view` · `hr:configure` | `{code, name, kind, calc: fixed \| percent, percentOf?, prorated?, sortOrder?}`; percentages of fixed components only; a component in use keeps its calculation (`409`) |
| GET · POST | `/api/v1/payroll-runs?branchId[&year]` · `/payroll-runs` | `payroll:view` · `payroll:manage` | Create `{branchId, year, month}` once the month has begun; one live run per branch and month (`409`); detail with payslips, adjustments and `withoutPayslip` |
| POST | `/api/v1/payroll-runs/{id}/recalculate` · `/adjustments` · `/cancel` | `payroll:manage` | `If-Match`; adjustment `{employeeId, kind, label, amountMinor, reason}`; cancel `{reason}`; draft runs only |
| POST | `/api/v1/payroll-adjustments/{id}/remove` | `payroll:manage` | `If-Match` with the run's version |
| POST | `/api/v1/payroll-runs/{id}/approve` | `payroll:approve` | `If-Match`; once the month is over (`409 month_not_over`); works out the payslips again; refused with a negative net pay (`409`); final (HR-02) |
| GET | `/api/v1/payslips/{id}` · `/payslips/{id}/pdf` | `payroll:view` | The PDF states that no statutory deduction is computed |
| GET · POST | `/api/v1/me/hr/employee` · `/roster?from,to` · `/attendance?year,month` · `/leave?year` · `/payslips[/{id}[/pdf]]` · `/leave-requests[/{id}/cancel]` | `hr:self` | Own record (`employee: null` without one); payslips of approved runs only; approved leave is given back only before it starts (`409`); read-only OK |

Changed: numbering document types `employee` and `payroll_run`; settings `hr.credentialAlertDays`, `hr.alertEmail` and
`payroll.unmarkedDays`; worker job `hr-credential-alerts` every six hours (not while HR is turned off).

### Phase 16A

Analytics. Every endpoint needs `feature.module.analytics`. Figures are aggregates of the records of the scope's
branches (AN-01), money from issued documents only (AN-02); no patient-identifiable data is returned (R16-10).

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/api/v1/analytics/dashboard?scopeType,scopeId?,from,to[,format=csv]` | `analytics:view` at the scope or above | `scopeType` `organization` (no `scopeId`), `hospital` or `branch`; at most 366 days. Returns `current` and `previous` figures (activity, clinical, money, staff) for the range and the range of the same length before, `trend` (daily, weekly from Monday beyond 92 days: OPD visits, admissions, collected), `byDepartment`, `byPayer` (`self` for the patient share, then the payer kind) and `comparison` (hospitals for the organization, branches for a hospital). A grant held below the scope does not reach up: `403`. `payrollCostMinor` is null without `payroll:view` over the whole scope (HR-03). `format=csv` downloads it and is audited (`analytics.exported`) |
| GET · POST · PATCH | `/api/v1/report-schedules[/{id}]` | `report_schedule:manage` (and `analytics:view` at the scope) | `{name, scopeType, scopeId?, frequency: daily \| weekly \| monthly, recipients: 1–20 emails}`; PATCH `If-Match`: `name`, `frequency`, `recipients`, `isActive` (pause and resume). Sent at 07:00 in the scope's time zone: daily the day before, weekly on Monday the previous Monday to Sunday, monthly on the 1st the previous month |
| POST | `/api/v1/report-schedules/{id}/send` | `report_schedule:manage` | Sends the last whole period now (a test send); `200` with the send |
| GET | `/api/v1/report-schedules/{id}/sends` | `report_schedule:manage` | The latest 50 sends: period, recipients, time |

Each send is logged in `report_sends` and emailed to every recipient (template `analytics.report`) with the figures as
text and the dashboard CSV attached. Scheduled emails never carry pay figures. While a plan has analytics turned off,
due reports are not sent and their next run moves on.

### Phase 16B

Enterprise and security. Single sign-on needs `feature.module.sso` (Enterprise plan); the rest is available on every
plan.

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/api/v1/auth/sso/start` | public | `{email, tenantId?}`: finds the organization by the email's domain and returns `redirectUrl` to its identity provider (authorization code with PKCE S256, state and nonce kept 10 minutes); `404` when no organization uses the domain |
| POST | `/api/v1/auth/sso/callback` | public | `{code, state}` from the provider: the code is exchanged, the ID token's signature (provider keys), issuer, audience, expiry and nonce are checked, and the verified email must belong to an active member of the organization at one of its domains (EN-01); sets the refresh cookie like a password sign-in; MFA is the provider's |
| GET · PUT | `/api/v1/sso-connection` | `sso:manage` (organization-wide) | `{issuer, clientId, clientSecret? (write-only), domains, passwordSignIn, isEnabled}`; the issuer must answer discovery; a domain used by another organization is `409 domain_taken`. With `passwordSignIn: false`, entering the organization from a password session answers `403 sso_required`, except for owners |
| GET · POST · PATCH | `/api/v1/sensitive-rules[/{id}]` | `sensitive_record:configure` (organization-wide to change) | `{kind: department \| template \| diagnosis_code, departmentId \| templateId \| codePrefix, label}`; PATCH `If-Match`: `label`, `isActive` |
| POST | `/api/v1/patients/{id}/break-glass` | `clinical_document:view` | `{reason}` (5–500): the caller reads the patient's restricted records for an hour; audited (`record_access.break_glass`) |
| GET | `/api/v1/patients/{id}/record-access` | `patient:view` | The caller's open break-glass and archived-record access, and whether the record is archived |
| POST | `/api/v1/patients/{id}/archived-access` | `patient:view` | `{reason}`: opens an archived record for 24 hours; audited |
| GET · POST | `/api/v1/record-access?purpose,reviewed=no\|yes\|all` · `/record-access/{id}/review` | `privacy:review` (organization-wide) | Review `{outcome: appropriate \| inappropriate, note?}`, once, never by the person concerned |
| GET · POST | `/api/v1/retention/due` · `/retention/archive` · `/retention/archived` · `/retention/archived/{patientId}/restore` | `retention:manage` | Due: patients past `retention.outpatientYears`, `inpatientYears` or `medicoLegalYears` from their last visit (the longest that applies; 0 = no limit), legal holds shown; archive `{patientIds, reason}` skips held, archived and not-due records; restore `{reason}` |
| GET · POST | `/api/v1/organization/exports` · `/organization/exports/{id}/file` | `organization:export` (owner) | Patients, visits, clinical document index, bills and payments as CSV files in a ZIP, stored encrypted; downloadable for 24 hours (`409` after); audited; allowed in read-only subscription states (D-10) |
| GET · POST | `/api/v1/configuration-copies` · `/configuration-copies/preview` | `configuration:copy` at both scopes | `{sourceType: hospital \| branch, sourceId, targetId, parts}`: settings and tariffs between hospitals or branches; departments, opening hours, upcoming holidays and shifts between branches. The preview lists what is added, changed or the same; the copy is logged |

Clinical documents carry `restricted`: a sensitive record outside the caller's treating team (the visit's doctor, the
author, staff assigned at the visit's department) comes without content, template, addenda or alerts, and amending,
adding an addendum, marking it entered in error, printing or sharing it answers `403 break_glass_required`.
Dispensing pharmacists keep reading prescriptions. Reading an archived patient answers `403 archived` until
archived-record access is opened, and archived patients are left out of patient search.

### Phase 16C

Integration platform. API clients and webhooks need `feature.module.api` (Enterprise plan); the credentials vault,
payment links and SMS and WhatsApp are available on every plan. All management endpoints need `integration:manage`
organization-wide.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET · PUT | `/api/v1/integrations/credentials` | `integration:manage` | PUT one provider: `razorpay {keyId, keySecret?, webhookSecret?}`, `msg91 {authKey?, senderId, templates}`, `whatsapp_cloud {accessToken?, phoneNumberId, appSecret?, templates}`, `isEnabled`. Secrets are write-only (IN-10): responses carry `secretsSaved` (names) and `callbackUrl` |
| POST | `/api/v1/integrations/credentials/{provider}/test` | `integration:manage` | A harmless call with the saved credentials; `{ok, message}` is kept on the credentials |
| GET · POST | `/api/v1/api-clients` · `/api-clients/{id}/revoke` | `integration:manage` | `{name, scopes: patients:read \| appointments:read \| visits:read \| bills:read \| appointments:write, expiresAt?}`; the key `hms_<prefix>_<secret>` is returned once |
| GET · POST | `/api/ext/v1/patients` · `/appointments` · `/visits` · `/bills` | API key (`Authorization: Bearer hms_…`) with the scope | Lists `?updatedSince,limit,cursor` ordered by last change; `POST /appointments` `{branchId, doctorId, patientId, startsAt, visitTypeId?, notes?}` books under the desk's rules with the client as the audit actor. 120 requests a minute per client and the plan's `limit.api_calls_monthly`; `401` for a missing, wrong, expired or revoked key; `403` without the scope or the plan feature |
| GET · POST · PATCH | `/api/v1/webhooks[/{id}]` | `integration:manage` | `{url (https, public addresses only), events, description?}`; the signing secret is returned once; PATCH `If-Match` (`isActive` pauses) |
| GET · POST | `/api/v1/webhooks/{id}/deliveries` · `/webhooks/{id}/test` · `/webhook-deliveries/{id}/redeliver` | `integration:manage` | Delivery log (latest 100); a `webhook.test` event now; a new delivery of the same event now |
| GET · POST | `/api/v1/bills/{id}/payment-links` | `bill:view` · `payment:collect` | A Razorpay link for the patient balance |
| POST | `/api/v1/integration-callbacks/razorpay/{tenantId}/{token}` | public, signed | `payment_link.paid` with `X-Razorpay-Signature` (HMAC-SHA256 of the raw body with the webhook secret); the payment is recorded once with mode `online` (IN-12) |
| POST · GET | `/api/v1/integration-callbacks/msg91/{tenantId}/{token}` · `/whatsapp/{tenantId}/{token}` | public | MSG91 delivery reports; WhatsApp verification (`hub.verify_token` = the token) and statuses with `X-Hub-Signature-256` |

Webhook events: `patient.registered`, `appointment.booked`, `appointment.cancelled`, `visit.completed`, `bill.issued`,
`payment.received`, `result.verified`, `patient.discharged`. Each is posted as `{id, type, occurredAt, data}` where
`data` holds identifiers only, with headers `X-HMS-Event`, `X-HMS-Delivery` and `X-HMS-Signature: t=<unix>,v1=<hex
HMAC-SHA256 of "<t>.<body>">`. Failed deliveries are retried after 1, 2, 4 … minutes (at most an hour apart) until 24
hours after the event; the worker job `webhook-deliveries` runs every 30 seconds.

### Phase 16D

Interoperability. ABDM needs `feature.module.abdm`, the laboratory interface `feature.module.laboratory`, image links
`feature.module.radiology` and the exchange `feature.module.insurance`. Connections for the image archive (`dicomweb
{baseUrl, viewerUrl, token?}`), ABDM (`abdm {clientId, clientSecret?, hipId, hipName, hiuId?, cmId}`) and NHCX (`nhcx
{participantCode, username, password?, privateKey?}`) are saved through `/api/v1/integrations/credentials`.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/api/fhir/r4/metadata` | `patient:view` | CapabilityStatement (`application/fhir+json`) |
| GET | `/api/fhir/r4/Patient/{id}/$everything` | `patient:view` and each record's permission | Searchset of what the caller may read (`?_type=` to narrow), with referenced practitioners and organizations; logged as patient access |
| GET | `/api/fhir/r4/{type}/{id}` · `/api/fhir/r4/{type}?patient=` | as above | Patient, Practitioner, Organization, Encounter, Condition, AllergyIntolerance, Observation, DiagnosticReport, MedicationRequest, DocumentReference, Claim, Coverage |
| GET · POST · PATCH | `/api/v1/lab/analyzers[/{id}]` | `lab:process` · `investigation_definition:edit` | `{branchId, code, name, codeMap, isActive}`; PATCH `If-Match` |
| GET · POST | `/api/v1/lab/analyzers/{id}/messages` | `lab:process` | POST `{message}` (HL7 ORU^R01, MLLP framing accepted): `{outcome, entered[], skipped[], ack}`; results are entered for verification (IO-02) |
| GET | `/api/v1/lab/analyzers/{id}/worklist` | `lab:process` | ORM^O01 messages (text) |
| POST | `/api/ext/v1/lab/analyzers/{code}/messages` | API key with `lab_results:write` | As above; results stay drafts |
| GET · POST | `/api/v1/imaging/orders/{id}/study` | `order:view` · `radiology:perform` | POST finds the study by accession number (QIDO-RS) and links it; `{studyInstanceUid, viewerUrl, archiveConnected}` |
| GET | `/api/v1/abdm/patients/{id}` | `patient:view` | ABHA identifiers with their verification, care contexts, `connected` |
| POST | `/api/v1/abdm/patients/{id}/abha/verify-document` · `/abha/otp` · `/abha/otp/verify` · `/care-contexts/link` | `patient:edit` | Card check `{identifierId}`; OTP `{abhaNumber}` then `{txnId, otp}` (profile differences returned); HIP-initiated linking |
| GET · POST | `/api/v1/abdm/patients/{id}/consent-requests` | `abdm:request` | `{purpose, hiTypes, dateFrom, dateTo, expiresAt}` |
| GET | `/api/v1/abdm/consents/{id}/records` | `abdm:request` | Received documents, read-only until the consent ends |
| GET | `/api/v1/abdm/consents` · `/api/v1/abdm/transfers` | `abdm:view` | Consent artefacts; log of every share and refusal (IO-01) |
| POST | `/api/v1/abdm-bridge/{tenantId}/{token}/api/v3/…` · `/data-push` | public (bridge address) | Gateway callbacks: link token, care context result, consent notifications (HIP and HIU), health information requests, consent request and fetch results; data pushed by an HIP. Answer `202` |
| GET | `/api/v1/claims/{id}/fhir` · `/api/v1/preauthorizations/{id}/fhir` | `insurance:view` | NHCX claim bundle |
| GET · POST | `/api/v1/claims/{id}/nhcx` · `/api/v1/preauthorizations/{id}/nhcx` | `insurance:view` · `claim:manage` / `preauth:manage` | Submissions; POST sends through the exchange (needs the payer's `nhcxCode`) |
| POST | `/api/v1/nhcx-bridge/{tenantId}/{token}/claim/on_submit` · `/preauth/on_submit` | public (bridge address) | The payer's answer as a JWE to the organization's key |

### Phase 16E

Operations integrations. Bank files for payroll and attendance devices need `feature.module.hr`.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET · PUT | `/api/v1/accounting/ledgers` | `accounting:export` (PUT organization-wide) | `{ledgers: {key: name}}`; keys never saved use their default name |
| GET | `/api/v1/accounting/preview` | `accounting:export` | `?from&to&hospitalId?` (at most 366 days; hospital required for a hospital-scoped user): vouchers by type, totals, earlier exports of the period |
| GET | `/api/v1/accounting/export` | `accounting:export` | As above with `format=csv\|tally`: the file; logged and audited; nothing else changes (OP-01) |
| GET | `/api/v1/accounting/exports` | `accounting:export` | Export log |
| GET | `/api/v1/payroll-runs/{id}/bank-file/preview` · `/bank-file` | `bank_file:export` (organization) | Approved runs only (409 otherwise); preview shows the last four digits; the file is CSV (name, account, IFSC, amount, reference) |
| POST | `/api/v1/bank-files/vendor/preview` · `/bank-files/vendor` | `bank_file:export` (organization) | `{goodsReceiptIds}`: one payee per vendor; vendors without bank details are left out and listed |
| GET | `/api/v1/bank-files` | `bank_file:export` | Bank file log |
| GET · PUT | `/api/v1/vendors/{id}/bank` | `bank_file:export` | `{bankAccount, bankIfsc}` both or neither; reads give the last four digits |
| GET · POST | `/api/v1/biometric-devices` | `biometric_device:manage` | POST `{branchId, code, name}` returns the device key once |
| POST | `/api/v1/biometric-devices/{id}/deactivate` · `/activate` | `biometric_device:manage` | |
| GET | `/api/v1/biometric-devices/{id}/punches` | `biometric_device:manage` | Punch log with outcomes and reasons |
| POST | `/api/device/v1/punches` | device key (`Authorization: Bearer hmsdev_…`) | `{punches: [{employee, at}]}` (at most 1000): `{accepted, duplicates, refused[], days}`; 120 requests a minute per device |
| GET | `/api/v1/stores/{id}/barcode` | `stock:view` | `?code=`: `{match: medicine\|batch\|none, medicine, batch}` with the batch to use first |
| POST | `/api/v1/admissions/{id}/discharge-summary/share` | `discharge:initiate` | `{channels: [email, whatsapp], email?}`; the summary must be signed (409); `{data, abdm: linked\|not_applicable}` |
| GET | `/api/v1/admissions/{id}/discharge-summary/shares` | `ipd:view` | Sharing log |

### Phase 16F

Production readiness. No new business endpoints.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/metrics` | `Authorization: Bearer <METRICS_TOKEN>` | Prometheus text format; 404 when `METRICS_TOKEN` is not set, 401 for any other token; not in the OpenAPI document |

Every endpoint now draws on a request budget per group (SECURITY_COMPLIANCE.md §5). Over budget, the answer is 429
`/problems/rate-limited` with `retryAfter` in the body and a `Retry-After` header (seconds).

