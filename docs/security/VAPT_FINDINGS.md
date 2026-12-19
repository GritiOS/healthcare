# Security findings tracker (R16-62)

One list for findings from the ASVS self-assessment, the threat model, scans, the independent VAPT and incidents.
Severity: critical, high, medium, low. A release needs no open critical or high finding (RELEASE_CHECKLIST.md).

## Open

| ID | Severity | Source | Finding | Plan | Owner |
|---|---|---|---|---|---|
| F-01 | Low | ASVS V1.9, V9.2 | API ↔ PostgreSQL and Redis traffic is not encrypted inside the single VM (private Docker network) | Enable TLS when the database or Redis moves off the VM; acceptable on one host | Operations |
| F-02 | Medium | ASVS V2.1 | New passwords are not checked against a breached-password list | Add an offline k-anonymity check (Have I Been Pwned range API or a local list) at password set and change | Engineering |
| F-03 | Medium | ASVS V6.4 | No rotation procedure for `DATA_ENCRYPTION_KEY` and `JWT_SECRET` | Key versioning (the cipher already prefixes `v1.`), a re-encryption job, and a documented rotation | Engineering |
| F-04 | Low | ASVS V10.3, V14.2 | Images are not signed; no SBOM is published | cosign signing and a CycloneDX SBOM in the image job | Engineering |
| F-05 | Low | ASVS V14.1 | Deployments to the VM are manual | A deploy job with approval once the server is reachable from CI | Operations |
| F-06 | Medium | ASVS V14.5, threat T11 | No WAF or edge rate limiting in front of the API | Cloudflare (or similar) in front of the API domain with rate rules | Operations |
| F-07 | Medium | Assurance plan | No DAST scan of staging yet | OWASP ZAP baseline scan against staging before each release | Engineering |
| F-08 | High (process) | P16-6 | Independent VAPT not done | CERT-In empanelled auditor before the first customer release; findings added here | Product owner |
| F-09 | Medium (process) | Assurance plan | Incident response tabletop exercise not held | One exercise using RUNBOOK.md "Incident response" before the first customer release | Product owner |
| F-10 | Low | Threat T12 | Uploaded files are not scanned for malware | ClamAV (or a provider scan) before a file is made available | Engineering |

F-08 is a release gate for the first customer release, not for this release candidate.

## Closed

| ID | Severity | Source | Finding | Fixed |
|---|---|---|---|---|
| C-01 | Medium | ASVS V5.3 review (16F) | The accounting CSV journal and the bank file (16E) did not neutralise formula-like cells: a patient or vendor named `=HYPERLINK(…)` would run as a formula when opened in a spreadsheet | 16F: cells prefixed as in every other export; unit tests |
| C-02 | High | Dependency audit (16F) | nodemailer 8 had 3 high and 12 moderate advisories (address parser denial of service, file access bypass); CI's audit step would fail | 16F: nodemailer 10.6.8; `pnpm audit` clean |
| C-03 | Low | Hardening review (16F) | 429 responses gave the retry time only in the body | 16F: `Retry-After` header |

## Incidents

None recorded.
