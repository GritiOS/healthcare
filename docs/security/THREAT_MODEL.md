# Threat model (STRIDE) — release candidate 1 (R16-62)

Updated 2026-12-19 for the whole platform after Phase 16. Method: STRIDE per trust boundary; each threat names its
mitigation and evidence, and residual risks become findings in [VAPT_FINDINGS.md](VAPT_FINDINGS.md). Review it whenever
a phase adds a boundary (a new integration, a public endpoint, a new kind of user).

## System and trust boundaries

```mermaid
flowchart LR
  Staff[Staff browser] -- HTTPS --> Apps[Static apps: staff, admin, booking]
  Patient[Patient browser] -- HTTPS --> Booking[Booking page]
  Apps -- HTTPS + bearer token --> API
  Booking -- HTTPS, public --> API
  Clients[API clients, analyzers] -- HTTPS + API key --> API
  Devices[Attendance devices] -- HTTPS + device key --> API
  Providers[Payment, SMS, WhatsApp, ABDM, NHCX] -- HTTPS callbacks --> API
  API -- private network --> DB[(PostgreSQL with RLS)]
  API -- private network --> Redis[(Redis)]
  Worker -- private network --> DB
  Worker -- HTTPS --> Providers
  Worker -- HTTPS --> Webhooks[Organizations' webhook receivers]
  DB -- nightly, encrypted --> Offsite[(Off-server backups)]
```

| # | Boundary | Who crosses it |
|---|---|---|
| B1 | Internet → API | Staff apps, the booking page, API clients, devices, provider callbacks |
| B2 | Organization → organization | Every request carries one organization; data of others must stay invisible |
| B3 | Organization users → platform staff | Super Admin and support (separate realm, MFA, time-limited support grants) |
| B4 | API → database and Redis | Least-privilege roles; RLS in the database |
| B5 | Platform → outside systems | Providers, gateways, webhook receivers, image archives |
| B6 | Server → backups | Copies leaving the server |

## Threats and mitigations

| ID | Boundary | STRIDE | Threat | Mitigation and evidence | Residual |
|---|---|---|---|---|---|
| T1 | B1 | Spoofing | Password guessing or stuffing against staff accounts | argon2id; lock after 5 failures for 15 minutes; per-address sign-in limit and general public budget; sign-in failure alert; MFA (enforceable per organization, always for platform staff) | Breached-password list not checked (F-02) |
| T2 | B1 | Spoofing | Stolen access or refresh token | Access tokens live 10 minutes, kept in memory; refresh cookie HttpOnly, Secure, SameSite, rotated, reuse detected and the session revoked | XSS would still read in-memory tokens: strict CSP (T9) |
| T3 | B1 | Spoofing | Forged provider callback (payment paid, ABDM consent) | HMAC signatures checked on raw bodies (16C); ABDM and NHCX callbacks on a secret bridge address per organization (16D) | Gateway JWT and consent signatures not verified yet (16D review §4.3) |
| T4 | B2 | Info. disclosure | One organization reads another's records (IDOR, missing filter) | Row-level security forced on every tenant table with the organization from the token; isolation test suite over every table; object-level scope checks | — |
| T5 | B2 | Elevation | A user acts beyond their role or scope | Permission guard on every endpoint, scope chain checks, deny by default; role and scope tests per phase | — |
| T6 | B3 | Elevation | Support staff change or read beyond what the organization granted | Support grants time-limited, read-only, audited; separate realm with MFA | — |
| T7 | B1 | Tampering | Changing signed clinical records or the audit trail | Finalized records immutable by trigger (ADR-0014); audit append-only for every role and sealed with a hash chain | — |
| T8 | B1 | Repudiation | A user denies an action | Every change writes an audit event with actor, time, request id and organization in the same transaction; record views logged | — |
| T9 | B1 | Tampering / Info. | Cross-site scripting in the apps | React escaping; no user HTML rendered; strict CSP without `unsafe-inline` on all apps, checked in the browser (phase16f) | — |
| T10 | B1 | Tampering | Injection (SQL, CSV formula, XML) | Parameterized SQL only; schema validation; CSV cells neutralised in every export (accounting and bank files fixed in 16F); XML escaped | — |
| T11 | B1 | Denial of service | Request floods, expensive endpoints | Request budgets per user, address and provider (16F); body size limits; reports and exports as background jobs; load tested at 4× peak | No WAF or edge rate limiting (F-06) |
| T12 | B1 | Info. disclosure | Malicious uploads or downloads | Size limits, storage quota, content sniffing, encrypted storage outside the web root, downloads only through authorized endpoints | No antivirus scan of uploads (F-10) |
| T13 | B4 | Elevation | A compromised API process takes over the database | Application roles without superuser, BYPASSRLS, CREATE or ownership; deletes only where designed; verified by test (16F) | Database traffic not encrypted inside the VM (F-01) |
| T14 | B5 | Info. disclosure | SSRF through webhook or archive addresses | https and public addresses only in production; private addresses refused | — |
| T15 | B5 | Info. disclosure | Provider credentials leaked | Encrypted vault, write-only (never returned), connection tests; secrets only from the environment; gitleaks in CI | Key rotation procedure missing (F-03) |
| T16 | B5 | Info. disclosure | Health records shared through ABDM without consent | Sharing only under a valid consent artefact for its visits, types and dates (IO-01), encrypted end to end, every share and refusal logged | Sandbox and certification pending (P16-3) |
| T17 | B6 | Info. disclosure | Backups stolen | Encrypted with AES-256 before leaving the server (when the passphrase is set), checksummed | Encryption is opt-in until configured; required before real data (DEPLOYMENT_STRATEGY.md §3a) |
| T18 | B6 | Denial of service | Data loss (disk failure, ransomware, mistake) | Nightly dumps, WAL archiving (RPO about 10 minutes), off-server copies, timed restore drill (7 s locally), backup-age alert | Off-server copy and WAL archiving to be enabled on the real server |
| T19 | B1 | Tampering | Compromised dependency or image | Lockfile, dependency audit, CodeQL, image scan in CI | Images not signed, no SBOM (F-04) |
