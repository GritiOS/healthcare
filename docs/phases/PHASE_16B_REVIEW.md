# Phase 16B – Enterprise and Security: Review Report

Date: 2026-12-19 · Design: [PHASE_16_ENTERPRISE_INTEGRATIONS.md](PHASE_16_ENTERPRISE_INTEGRATIONS.md) §6 · Previous
part: [PHASE_16A_REVIEW.md](PHASE_16A_REVIEW.md) (approved)

## 1. Result

**Complete; approved under the product owner's standing approval of 2026-12-18** to complete the roadmap through
Phase 16. Every acceptance criterion passes (§2). No bug in earlier work was found ([bug register](../BUG_REGISTER.md)).

Checks run on 2026-12-19:

| Check | Result |
|---|---|
| Formatting (`prettier --check .`) | Pass |
| Build (6 packages) | Pass |
| Type-check (9 tasks) | Pass |
| Lint (9 tasks; module boundaries: 413 modules, no violations) | Pass |
| Unit and integration tests | **609 passed**, 1 skipped (API 509 in 54 files, contracts 91, permissions 6, UI 3). The skipped test needs a local S3 storage server and is not related to this part. |
| OpenAPI | Regenerated: 557 paths, 18 new |
| Browser tests | **All 29 passed**, `phase16b.spec.ts` included |

Tests ran against PostgreSQL 16 (CI uses 17).

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-B1 | SSO sign-in and policy | OpenID Connect per organization: the issuer is checked by discovery, the client secret is stored encrypted and never returned, a domain belongs to one organization. Sign-in by email domain with PKCE, state and nonce; the ID token's signature, issuer, audience, expiry and nonce are verified against the provider's keys; the verified email must be an active member's at one of the domains, and no account is ever created (EN-01). With password sign-in off, password sessions cannot enter the organization (`sso_required`) but owners can; the policy lifts while the plan has SSO off. Tests: `enterprise.e2e.test.ts` AC-B1 (3) against a local provider: unknown email, other domain, forged signature, wrong nonce and a replayed code are refused. Browser: set up on screen, then an invited admin signs in through the provider. | **Pass** |
| AC-B2 | Configuration copy | Settings and tariffs between hospitals or branches; departments, opening hours, upcoming holidays and shifts between branches. The preview shows what is added, changed or the same; the copy applies it (tariffs as new tariffs: the current one ends now), logs it and audits it; a second preview shows nothing left to copy. Tests: AC-B2 (2). Browser: copied to a new branch. | **Pass** |
| AC-B3 | Sensitive categories and break-glass | Rules by department, template or diagnosis code. Outside the treating team (visit doctor, author, staff assigned at the visit's department) a sensitive record shows who and when but no content, in the visit, the patient chart, prescription lists, PDFs and shares; amending, addenda and entered-in-error are refused until a reason is declared. Break-glass opens the patient's records for an hour, is audited with its reason and listed for review once (EN-02). Tests: AC-B3 (2). Browser: the admin sees the note restricted, declares a reason and reads it; the owner reviews the access. | **Pass** |
| AC-B4 | Retention and archiving | Periods per kind (outpatient, inpatient, medico-legal) are the organization's settings, 0 = no limit, none shipped. Records past their period are listed; legal holds are listed but never archived; archived patients leave search and open for 24 hours with a reason; restore brings them back; nothing is deleted (EN-03). Tests: AC-B4 (1). Browser: a four-year-old record archived and opened again with a reason. | **Pass** |
| AC-B5 | Organization export | Owner only: patients, visits, clinical document index (no content), bills and payments as CSV files in a ZIP built with Node's zlib, stored encrypted, downloadable for 24 hours, audited on creation and download. Tests: AC-B5 (1) reads the ZIP back; ZIP and CSV unit tests (2); the ZIP was also checked once with Python's `zipfile`. Browser: exported and downloaded. | **Pass** |
| AC-B6 | Permissions, isolation, entitlement | Every endpoint declares a permission; SSO needs `feature.module.sso` (Enterprise plan); another organization sees none of the rules, access log, exports or copies and gets `404` for our records; the isolation test covers the new tables, the insert-only ones included. Tests: AC-B6 (1) and checks throughout the file. | **Pass** |
| AC-B7 | Browser test | `e2e/tests/phase16b.spec.ts`: SSO set up on screen → Psychiatry marked sensitive → an invited admin signs in through a local identity provider → the psychiatry note is restricted → break-glass with a reason → the owner reviews it → a record archived and reopened → configuration copied to a new branch → the organization exported. Screens in [phase16b-screens](phase16b-screens/). | **Pass** |

## 3. What was built

- **Authentication** (`modules/access`): `SsoService` with discovery, PKCE and ID-token verification on Node's own
  crypto (`domain/oidc.ts`); sign-in policy when a workplace is chosen; the connection screen.
- **Clinical record** (`modules/clinical`): `SensitiveRecordsService` (rules, the restriction check, break-glass);
  restricted documents described without content.
- **Patients** (`modules/patients`): `RecordAccessService` (break-glass and archived-record access, privacy review)
  and `RetentionService` (due list, archive, restore).
- **Enterprise** (`modules/enterprise`, new): organization export and configuration copy.
- **Database**: migration `0022_enterprise`; three retention settings; permissions `sso:manage`,
  `sensitive_record:configure`, `privacy:review`, `retention:manage`, `organization:export` (owner only),
  `configuration:copy`; role template Privacy Officer.
- **Screens**: Single sign-on, Sensitive records, Record access review, Retention, Copy configuration, Data export;
  the restricted and archived notices; "Sign in with single sign-on" and the callback page.

## 4. Findings

### 4.1 Bugs in earlier work

None found.

### 4.2 Found and fixed while building 16B

- Restricted documents still offered "Add addendum" and "Entered in error"; the screen hides them and the API refuses
  them until break-glass.
- The export first used a storage key with a dot, which the storage service refuses; it now uses the documents' key
  form.
- The new "Sign in with single sign-on" button made the browser tests' sign-in helper ambiguous; it now clicks the
  exact "Sign in".

### 4.3 Limits and residual risks

- **SSO**: tested against a local provider that implements the standard endpoints; real providers (Microsoft Entra
  ID, Google Workspace, Okta) need a sandbox check with the organization's own app registration. SAML is not built
  (a later option in R16-20). Changing the policy does not end sessions already in an organization: it applies when a
  workplace is next chosen.
- **Treating team**: defined as the visit's doctor, the author and staff assigned at the visit's department; ward
  nurses outside that department use break-glass. A sensitive diagnosis restricts its own visit, not the patient's
  other visits.
- **Export size**: the ZIP is built in memory in the request, which suits small and medium organizations; very large
  organizations need a background job (16F load tests).
- **Retention** counts from the last visit date and the registration date; it does not look at other activity such
  as bills without a visit.

## 5. Choices taken while building

Recorded in the design's *Part B – implementation notes*.

## 6. Open decisions

None for 16B. P16-1 to P16-8 stay open for the later parts.

## 7. Next

Part 16C: the integration platform (integration credentials, API clients with keys and rate limits, webhooks, the
integration log, online payments through a gateway adapter, SMS and WhatsApp adapters).
