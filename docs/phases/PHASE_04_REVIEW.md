# Phase 04 – Authentication & RBAC: Review Report (Steps 4–6)

Date: 2026-12-11 · Reviewer: Claude · Scope: [PHASE_04_AUTH_RBAC.md](PHASE_04_AUTH_RBAC.md)

## 1. Result

**Ready for product-owner approval.** All acceptance criteria pass. Two decisions are needed (§6): confirmation of the
free-tier hosting plan (ADR-0017) and the production hosting question (D-18).

| Check | Result |
|---|---|
| Build, type-check, lint (5 packages, 2 web apps) | Pass |
| Module boundaries (163 modules) | Pass, 0 violations |
| Unit and integration tests | **154 passed** (API 130, contracts 16, permissions 6, UI 2) |
| Browser end-to-end tests (Playwright, real emails via Mailpit) | **4 passed** |
| OpenAPI | Regenerated; every operation carries `x-permission` (or is public / own-account) |
| Free-tier deployment stack (`infra/deploy`) | Boots locally: migrations, role provisioning, API over HTTPS via Caddy, worker, nightly backup |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-01 | Login, MFA, refresh rotation, reuse detection, logout, lockout, rate limits | `auth.e2e.test.ts` (17 tests) | Pass |
| AC-02 | Forgot/reset/change password; single-use, expiring links | `auth.e2e.test.ts` | Pass |
| AC-03 | Invitations for new and existing identities | `auth.e2e.test.ts`, `rbac.e2e.test.ts` | Pass |
| AC-04 | Workplace selection and switching; suspended memberships refused and signed out | `auth.e2e.test.ts` | Pass |
| AC-05 | Branch- and department-scoped access on every Phase 03/04 endpoint | `rbac.e2e.test.ts` | Pass |
| AC-06 | Escalation prevention, owner rules, custom roles | `rbac.e2e.test.ts` | Pass |
| AC-07 | Support access read-only, time-boxed, revocable, audited | `support-audit.e2e.test.ts` | Pass |
| AC-08 | Audit viewer; seals verify; tampering detected | `support-audit.e2e.test.ts` | Pass |
| AC-09 | Frontend hides what the user lacks; backend still refuses | `e2e/tests/phase04.spec.ts` + API tests | Pass |
| AC-10 | Browser flows: Super Admin → register organization → owner → hospital/branch/invite → restricted branch admin; session restore and sign-out | `e2e/tests/phase04.spec.ts` | Pass |

Screens captured during the browser run: [`phase04-screens/`](phase04-screens/).

## 3. Security design summary

| Control | Implementation |
|---|---|
| Passwords | argon2id (19 MiB, t=2); 12–128 characters; common-password and email-name checks |
| Account enumeration | Same error for unknown email and wrong password; forgot-password always 202; failure counter per email applies to unknown emails too |
| Brute force | 5 failures per email → 15-minute block and account lock; per-IP limit on all public auth endpoints |
| MFA | RFC 6238 TOTP (tested against the RFC vector), secrets AES-256-GCM encrypted, time-step replay protection; mandatory for platform staff and opt-in per organization |
| Tokens | 10-minute HS256 access token without permissions; refresh token HttpOnly cookie, rotated, reuse revokes the session; revocation list checked on every request |
| CSRF | Cookie endpoints need `X-HMS-CSRF: 1` and an allowed Origin |
| Scope enforcement | Guard (permission held somewhere) + service checks on the target; out-of-scope records return 404 |
| Platform staff | No standing tenant access; support access approved by the tenant, read-only, time-boxed, audited |
| Audit | Hash-chain seals per tenant with verification (content and chain) |
| Headers | Helmet, CORS allow-list |

## 4. Issues found during implementation and review (Step 5)

| # | Severity | Issue | Fix |
|---|---|---|---|
| F-01 | High | The worker process failed to start (dependency registered twice); no test covered worker start-up. Found while booting the deployment stack. | Wiring fixed; new test boots the worker module and checks the role-template sync. |
| F-02 | Medium | All dialogs shared one title id, so screen readers could announce an open dialog with a closed dialog's title. Found by the browser tests. | Unique ids per dialog. |
| F-03 | Medium | Empty optional form fields were sent as empty strings and failed validation; validation messages were developer-worded. | Forms convert empty inputs to "not provided" (or "clear" on edit forms); plain-language messages shared by API and web apps. |
| F-04 | Low | Migration created a policy referencing a table before it existed. | Order fixed before the migration was ever applied outside local. |
| F-05 | Low | Users with one workplace had to pick it from a list. | Auto-selected. |
| F-06 | Low | Schema lint flagged foreign keys from tenant tables to global identities. | Rule refined: tenant-to-tenant keys must include `tenant_id`; keys to global tables are allowed. |

## 5. Open items and follow-ups

| # | Item | Proposed handling |
|---|---|---|
| O-01 | Commits are not pushed (GitHub access missing); CI has never run on GitHub. | Product owner connects GitHub; first CI run confirms the pipeline including the new browser-test job. |
| O-02 | Invitation and reset emails are sent inside the request; an SMTP failure after commit returns an error although the invitation exists (it can be re-sent). | Move to the notification service with retries (Phase 08). |
| O-03 | Authenticator set-up shows the key as text only (no QR code). | Add an offline QR renderer with the first UI polish pass. |
| O-04 | Breached-password check uses a small local list. | Optional k-anonymity check against a breach service needs a privacy/legal decision. |
| O-05 | Audit seals skip the newest 10 minutes; a transaction open longer than that would show as an inserted event. | Acceptable; monitored by the verification endpoint. |
| O-06 | If an organization turns on required MFA, users already signed in keep their session until it ends (≤ 12 h). | Acceptable; documented. |
| O-07 | Staff web bundle is 546 kB (one chunk). | Route-based code splitting when clinical screens arrive. |
| O-08 | Clinical role templates hold only view permissions for organization structure. | Expected: clinical permissions arrive with Phases 07–14. |
| O-09 | Phase 03 question still open: may a branch's type change after creation? | Needs an answer before Phase 09. |

## 6. Decisions needed

| ID | Decision | Recommendation |
|---|---|---|
| ADR-0017 | Free-tier hosting plan | Option A: one Oracle Cloud Always Free VM in Mumbai/Hyderabad (API, worker, PostgreSQL, Redis, Caddy via `infra/deploy`), web apps on Cloudflare Pages, free SMTP tier. Verified locally. |
| D-18 | Production hosting for real patient data | Free tiers cannot meet availability, backup and DR targets. Use free tiers for dev, staging and pilots with synthetic data; decide a paid production plan before any real patient data (latest at Phase 16). |

## 7. Deviations from the Phase 04 instructions

| Deviation | Reason | Recorded in |
|---|---|---|
| Minimal department entity in Phase 04 | Department-scoped access needs departments | ADJ-17, DATABASE_DESIGN.md |
| AWS replaced by free-tier plan | Product owner instruction | ADR-0017 (proposed) |
| Patient OTP login not built | No patient records yet | Instructions §2 (out of scope) |
