# Phase 04 – Authentication & RBAC: Implementation Instructions

Status: **Implemented, in review** · Approved for implementation 2026-12-11 · Implementer: Claude Code · Review: [PHASE_04_REVIEW.md](PHASE_04_REVIEW.md)

## 1. Objective

Replace the Phase 03 bootstrap access with real authentication, implement role-based access with organization,
hospital, branch and department scopes, and deliver the first user interfaces: a staff web app and a platform
admin console. Permissions are enforced in the backend and reflected in the frontend.

## 2. Scope

### In scope

| # | Item | Source |
|---|---|---|
| 1 | Login and logout with email + password (argon2id); generic errors; lockout; rate limits | Roadmap Phase 04, SECURITY_COMPLIANCE.md §2 |
| 2 | Forgot password and password reset (emailed single-use link), password change | Roadmap |
| 3 | OTP where required: TOTP MFA (authenticator app), mandatory for platform staff and for tenants that require it (setting `security.mfaRequired`) | Roadmap, ADR-0008 |
| 4 | Global staff identity, per-tenant membership, workplace selection and switching; one tenant per token | ADR-0008 (D-03) |
| 5 | Tokens: short-lived JWT access token (10 min); rotating, revocable refresh token in an HttpOnly cookie with reuse detection; sessions list and revoke | Roadmap: session/token management |
| 6 | User management: invite by email, accept invitation, profile, suspend/reactivate, role assignments with scope | Roadmap |
| 7 | Role management: system role templates (from the Phase 04 role list plus Hospital Owner), custom roles, permission catalogue | Roadmap, ADJ-16 |
| 8 | Scoped access: organization, hospital, branch and department assignments; escalation prevention | Roadmap: department/branch-based access |
| 9 | Department entity (minimal: branch, code, name, active) so department scopes can exist | Moved from Phase 06 (see §6) |
| 10 | Platform staff: Super Admin and SaaS Support Admin; platform user invitation; first Super Admin via CLI | Roadmap roles |
| 11 | Support access: Support Admin requests time-boxed, read-only access to a tenant; tenant owner/admin approves | PRODUCT_REQUIREMENTS SAAS-06 |
| 12 | Audit: login events, audit viewer (tenant and platform), hash-chain sealing and verification | Roadmap: audit logs; ADJ-03 |
| 13 | Security hardening deferred from Phase 03: security headers, CORS allowlist, rate limiting, tenant-status cache | PHASE_03_REVIEW O-04, O-05 |
| 14 | Email delivery port (SMTP / log / memory transports) for invitations and password reset | Needed by 2, 6 |
| 15 | Staff web app and admin console (React): login, MFA, workplace selection, password flows, invitations, organization/hospitals/branches/departments/settings screens, users, roles, audit, my account, support approvals; tenant and platform-user management in the console | Phase 03 deferral |
| 16 | Registration (Phase 03 API) gains a first owner who is invited by email | BR-01 extension |

### Out of scope

| Item | Where |
|---|---|
| Patient login (OTP) | Phase 07/08, when patient records and the booking page exist |
| Enterprise SSO (OIDC/SAML) | Phase 16 |
| SMS OTP | Phase 08 notification service |
| Self-service sign-up | Phase 05 |
| Subscription-based doctor/staff limits | Phase 05 engine; Phase 04 checks configurable defaults `limit.doctors`, `limit.staff_users` |

## 3. Authorization model (ROLE_PERMISSION_MATRIX.md §1)

- **Guard:** permission held at *some* scope → otherwise 403.
- **Service:** asserts the permission covers the *target* (organization, hospital, branch or department).
  Lists are filtered to covered records unless the permission is held at organization scope.
- **Coverage:** organization ⊇ hospital ⊇ branch ⊇ department.
- **Escalation prevention:** an actor can assign a role only if they hold every permission of that role at a scope
  covering the assignment scope; only owners grant or remove the Hospital Owner role; the last active owner cannot
  lose it. Custom roles may contain only permissions the creator holds at organization scope.
- **Platform realm:** permissions come from the platform role (Super Admin, Support Admin).
- **Support access:** read-only (`*:view` permissions) in one tenant for the approved period; every action audited
  with the platform actor.

## 4. Business rules

| ID | Rule |
|---|---|
| AR-01 | Login errors never reveal whether an email exists. 5 failed attempts lock the account for 15 minutes. |
| AR-02 | Passwords: 12–128 characters, not in the common-password list, not containing the email name. |
| AR-03 | Reset and invitation links are single-use, stored hashed, expire (reset 30 min, invitation 7 days). |
| AR-04 | Access token 10 min; session idle timeout 30 min (refresh window); absolute session 12 h. |
| AR-05 | Refresh token reuse revokes the whole session. Logout, password change/reset and membership suspension revoke sessions immediately. |
| AR-06 | MFA is required for platform staff and for any user whose tenant sets `security.mfaRequired`; a user with MFA enrolled always uses it. |
| AR-07 | A suspended membership cannot select that workplace; a disabled identity cannot log in. |
| AR-08 | Doctors (prescribers) and staff users are counted on activation against `limit.doctors` / `limit.staff_users`. |
| AR-09 | System roles cannot be edited or deleted; custom roles can be deleted only when unassigned. |
| AR-10 | Support access lasts at most 8 hours, is read-only, and can be revoked at any time by the tenant. |
| AR-11 | Audit seals chain each tenant's events in order; verification reports the first broken link. |

## 5. Tests and acceptance criteria

| # | Criterion |
|---|---|
| AC-01 | Login, MFA, refresh rotation, reuse detection, logout, lockout and rate limits work as specified. |
| AC-02 | Forgot/reset and change password work; links are single-use and expire. |
| AC-03 | Invitation creates membership and assignments; acceptance works for new and existing identities. |
| AC-04 | Workplace selection issues tenant-scoped tokens; switching works; suspended memberships are refused. |
| AC-05 | Scoped permissions: branch- and department-scoped users can act only inside their scope (API tests per Phase 03 endpoint). |
| AC-06 | Escalation prevention and owner rules hold. |
| AC-07 | Support access is read-only, time-boxed, revocable and audited. |
| AC-08 | Audit viewer filters; seals verify; tampering is detected. |
| AC-09 | Frontend hides navigation and actions the user lacks; backend still refuses direct calls. |
| AC-10 | End-to-end browser tests cover login → workplace → manage hospital/branch, and a restricted user's view. |

## 6. Deviations requested

| Item | Reason |
|---|---|
| Minimal department entity built in Phase 04 | Department-based access (Phase 04) cannot exist without departments. Phase 06 extends the same table (specialty, etc.); no second department master. |
| Cloud: AWS replaced by free tiers | Product owner instruction 2026-12-11. ADR-0017 proposes a free-tier hosting plan; needs confirmation. |
