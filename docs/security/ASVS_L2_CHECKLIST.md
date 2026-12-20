# OWASP ASVS 4.0.3 Level 2 checklist (R16-62)

Self-assessment of the platform against every section of the Application Security Verification Standard 4.0.3 at
Level 2, with the evidence a VAPT auditor can check. It prepares for the independent test (P16-6); it does not replace
it. Status: **Met**, **Partly** (gap named), **Open** (not met yet, tracked in [VAPT_FINDINGS.md](VAPT_FINDINGS.md)) or
**N/A**. Reviewed 2026-12-19 for release candidate 1.

Summary: 67 sections — 52 Met, 8 Partly, 0 Open, 7 N/A. The gaps are tracked as findings F-01 to F-09.

## V1 Architecture, design and threat modeling

| Section | Status | Evidence |
|---|---|---|
| V1.1 Secure development lifecycle | Met | Phase design → review → product-owner approval (AGENTS.md, docs/phases); threat model [THREAT_MODEL.md](THREAT_MODEL.md); CI gates on every pull request (.github/workflows) |
| V1.2 Authentication architecture | Met | One authentication path for all staff (`modules/access`, `platform/auth`); least-privilege database roles verified by `production.e2e.test.ts` |
| V1.4 Access control architecture | Met | Deny by default: global `AuthenticationGuard` and `PermissionGuard`, `@Public()` the explicit exception; scope chain checks in `AccessService`; PostgreSQL row-level security per organization (ADR-0006) |
| V1.5 Input and output architecture | Met | Zod contracts shared by API and apps (`packages/contracts`); `ZBody`/`ZQuery` on every endpoint; problem details for errors |
| V1.6 Cryptographic architecture | Met | AES-256-GCM field and file encryption with a key from the environment (`platform/crypto`), argon2id passwords, HMAC-signed webhooks; key handling in SECURITY_COMPLIANCE.md §8 |
| V1.7 Errors, logging and auditing architecture | Met | Structured logs without bodies or credentials (`platform/logging.ts`); append-only, sealed audit trail (`platform/audit`) |
| V1.8 Data protection and privacy architecture | Met | Data classification and consent (SECURITY_COMPLIANCE.md §7–8); sensitive categories and break-glass (16B); retention and legal hold (14C, 16B) |
| V1.9 Communications architecture | Partly | TLS at the edge (Caddy, automatic certificates). Inside the single VM, API ↔ PostgreSQL and Redis use the private Docker network without TLS (F-01) |
| V1.10 Malicious software architecture | Met | Locked dependencies (`pnpm-lock.yaml`, `--frozen-lockfile`), dependency audit, CodeQL, image scan in CI |
| V1.11 Business logic architecture | Met | Business rules in domain modules with tests (rule IDs such as BR-, PH-, OP- in phase documents); state machines refuse invalid transitions (`invalid-state-transition`) |
| V1.12 Secure file upload architecture | Met | Uploads go to encrypted storage outside the web root, served only through authorized API calls (`platform/storage`) |
| V1.14 Configuration architecture | Met | Configuration validated at start-up (`platform/config/env.ts`); production refuses insecure cookies, log mail, private webhooks |

## V2 Authentication

| Section | Status | Evidence |
|---|---|---|
| V2.1 Password security | Partly | At least 12 characters, up to 128, any characters (`packages/contracts/src/auth.ts`); no forced rotation. Passwords are not checked against a breached-password list (F-02) |
| V2.2 General authenticator security | Met | Account lock after 5 failures for 15 minutes and per-address limits (`auth.service.ts`); sign-in events logged; MFA available and enforceable per organization (`security.mfaRequired`), always for platform staff |
| V2.3 Authenticator lifecycle | Met | Invitations with single-use, expiring, hashed tokens; users set their own password |
| V2.4 Credential storage | Met | argon2id, 19 MiB, t=2, p=1 (`passwords.ts`) |
| V2.5 Credential recovery | Met | Reset by single-use emailed token (hashed, expiring), same answer whether the account exists or not, rate limited per address and per email |
| V2.6 Look-up secret verifier | N/A | No recovery codes |
| V2.7 Out-of-band verifier | N/A | SMS or email are not used as authenticators |
| V2.8 One-time verifier | Met | TOTP (RFC 6238), ±1 step, a step never accepted twice (`platform/crypto/totp.ts`) |
| V2.9 Cryptographic verifier | N/A | No hardware keys or client certificates |
| V2.10 Service authentication | Met | API clients and devices use high-entropy keys stored as hashes, scoped and revocable (16C, 16E); secrets for providers in the encrypted vault, write-only |

## V3 Session management

| Section | Status | Evidence |
|---|---|---|
| V3.1 Fundamental session security | Met | Tokens never in URLs (PDFs are fetched as blobs: `usePdf`) |
| V3.2 Session binding | Met | New session and tokens at every sign-in; refresh token rotated on each use |
| V3.3 Session termination | Met | Sign-out revokes the session (`SessionRevocations`); access tokens live 10 minutes; users see and end their sessions (`/auth/sessions`); password change ends other sessions |
| V3.4 Cookie-based session management | Met | Refresh cookie `HttpOnly`, `Secure` outside local, `SameSite` strict by default, path-limited; CSRF header on refresh and sign-out |
| V3.5 Token-based session management | Met | Short-lived signed JWT access tokens kept in memory only (no localStorage); refresh token reuse detected and logged (`refresh_token_reuse`) |
| V3.7 Defenses against session exploits | Met | Sensitive changes need the current password (password change, MFA disable) |

## V4 Access control

| Section | Status | Evidence |
|---|---|---|
| V4.1 General access control design | Met | Enforced on the server only; deny by default; every record fetched within the caller's organization (RLS) and checked against scope (`AccessService.assert`) |
| V4.2 Operation-level access control | Met | Object-level checks on every id (IDOR tests in each phase's integration tests and `isolation.test.ts`); optimistic concurrency with `If-Match` |
| V4.3 Other access control considerations | Met | Administrative and platform functions in a separate realm with MFA (`RealmGuard`); support access time-limited, read-only and audited (Phase 05) |

## V5 Validation, sanitization and encoding

| Section | Status | Evidence |
|---|---|---|
| V5.1 Input validation | Met | Schemas with types, lengths, formats and allow-lists on every body and query; unknown fields stripped |
| V5.2 Sanitization and sandboxing | Met | No HTML from users is rendered; React escapes output; PDF generation server-side from data, not markup |
| V5.3 Output encoding and injection prevention | Met | Parameterized SQL only (Drizzle and `pg` parameters); every CSV export prefixes formula-like cells (reports, organization export, and since 16F the accounting and bank files: BUG_REGISTER.md); XML escaped in the Tally export; strict CSP on the apps |
| V5.4 Memory, string and unmanaged code | N/A | TypeScript on Node.js; no unmanaged code of our own |
| V5.5 Deserialization prevention | Met | JSON only, validated by schemas; no object deserialization of untrusted formats; XML (Tally) is produced, never parsed |

## V6 Stored cryptography

| Section | Status | Evidence |
|---|---|---|
| V6.1 Data classification | Met | SECURITY_COMPLIANCE.md §8: identifiers, bank accounts, provider secrets and files encrypted at field level; health data under RLS and audit |
| V6.2 Algorithms | Met | AES-256-GCM with random IVs, argon2id, SHA-256 for token hashes, HMAC-SHA256 signatures, RSA-OAEP-256 / A256GCM for NHCX |
| V6.3 Random values | Met | `crypto.randomBytes` for tokens and keys (256 bits) |
| V6.4 Secret management | Partly | Secrets only from the environment (`.env`, not in git; gitleaks in CI). No key rotation procedure for `DATA_ENCRYPTION_KEY` yet (F-03) |

## V7 Error handling and logging

| Section | Status | Evidence |
|---|---|---|
| V7.1 Log content | Met | No bodies, query strings, passwords, tokens or cookies in logs (redaction in `logging.ts`) |
| V7.2 Log processing | Met | Authentication events and access to patient records recorded in the audit trail with actor, time, organization and request id |
| V7.3 Log protection | Met | Audit events append-only even for the table owner and sealed with a hash chain (`AuditSealer`, `platform-services.test.ts`) |
| V7.4 Error handling | Met | Problem details without stack traces or internals; 5xx logged with request id (`problem.filter.ts`) |

## V8 Data protection

| Section | Status | Evidence |
|---|---|---|
| V8.1 General data protection | Met | `Cache-Control: no-store` on all API responses; backups encrypted (`backup.sh`); documents encrypted at rest |
| V8.2 Client-side data protection | Met | No patient data or tokens stored in the browser beyond memory; downloads are blobs revoked after use |
| V8.3 Sensitive private data | Met | Access to records logged and reviewable (14C, 16B); consent and privacy notice (Phase 07); export and erasure of received ABDM records (16D) |

## V9 Communication

| Section | Status | Evidence |
|---|---|---|
| V9.1 Client communication security | Met | HTTPS only (Caddy, automatic certificates, TLS 1.2+); HSTS on API and apps |
| V9.2 Server communication security | Partly | Outbound calls to providers over HTTPS with certificate checks; webhooks refuse private addresses in production. Database and Redis traffic stays on the private Docker network without TLS (F-01) |

## V10 Malicious code

| Section | Status | Evidence |
|---|---|---|
| V10.1 Code integrity | N/A | Level 3 only |
| V10.2 Malicious code search | Met | CodeQL security queries on every pull request and weekly; code review per phase |
| V10.3 Application integrity | Partly | Images are built in CI and scanned; images are not signed and no SBOM is published yet (F-04) |

## V11 Business logic

| Section | Status | Evidence |
|---|---|---|
| V11.1 Business logic security | Met | Steps in order (state machines), limits per user and address (request budgets, `production.e2e.test.ts`), idempotency keys on payments, race-safe numbering and limits (`platform-services.test.ts`) |

## V12 Files and resources

| Section | Status | Evidence |
|---|---|---|
| V12.1 File upload | Met | Size limits per upload, quota per organization, content checked by its bytes (PDF/JPEG/PNG sniffing in `patients/domain/rules.ts`) |
| V12.3 File execution | Met | Files are stored under generated names, never executed or served from a path |
| V12.4 File storage | Met | Outside the web root, encrypted, per organization |
| V12.5 File download | Met | Through authorized endpoints with `Content-Disposition` and the stored content type |
| V12.6 SSRF protection | Met | Webhook and DICOMweb addresses must be https and public in production (`WEBHOOKS_ALLOW_PRIVATE` refused outside local) |

## V13 API and web service

| Section | Status | Evidence |
|---|---|---|
| V13.1 Generic web service security | Met | Same validation, authentication and authorization on every API, external API included; OpenAPI kept in step by CI |
| V13.2 RESTful web service | Met | Methods per action, JSON content type enforced, CORS allow-list (`bootstrap.ts`), CSRF header for cookie calls |
| V13.3 SOAP web service | N/A | No SOAP |
| V13.4 GraphQL | N/A | No GraphQL |

## V14 Configuration

| Section | Status | Evidence |
|---|---|---|
| V14.1 Build and deploy | Partly | Reproducible builds from the lockfile, one image promoted through environments, least-privilege runtime (non-root user). Deployments to the VM are manual (F-05) |
| V14.2 Dependency | Partly | `pnpm audit --audit-level high` and image scan gate CI; components not inventoried as an SBOM (F-04) |
| V14.3 Unintended security disclosure | Met | API docs off in production; `X-Powered-By` and `Server` removed; no stack traces; source maps not published |
| V14.4 HTTP security headers | Met | API: helmet (HSTS, nosniff, CSP, frame-ancestors, referrer policy). Apps: strict CSP without `unsafe-inline`, `X-Frame-Options: DENY`, `Permissions-Policy` (`packages/ui/src/security-headers.ts`); checked by `production.e2e.test.ts` and `phase16f.spec.ts` |
| V14.5 HTTP request header validation | Partly | Methods limited by routing; request ids accepted only in a safe format; `trust proxy` set to one hop. No WAF in front of the API (F-06) |

## Gaps outside a single section

| Finding | Area |
|---|---|
| F-07 | No DAST scan of staging yet (planned before each release, SECURITY_COMPLIANCE.md §12) |
| F-08 | Independent VAPT not done (P16-6) |
| F-09 | Incident response tabletop exercise not held |
