# Rules for AI assistants (Cursor, Claude and others)

This repository is a multi-tenant Hospital Management SaaS. Before changing anything:

1. Read `docs/README.md`, the current phase's instructions in `docs/phases/`, and the documents they reference.
2. Follow `docs/ARCHITECTURE_DECISIONS.md` and `docs/DEVELOPMENT_STANDARDS.md`. Do not change an architecture
   decision without a new ADR approved by the product owner.
3. Implement only the approved scope of the current phase. Do not start the next phase.
4. Inspect existing code first; reuse shared services (`apps/api/src/platform`, shared modules). Never duplicate a
   module or service.
5. Every tenant table: `tenant_id`, forced RLS, composite foreign keys. Never take the tenant from request input.
6. Every endpoint: permission and entitlement declared and enforced in the backend, with tests.
7. Never update or delete finalized clinical or financial records; use versioned amendments or reversing documents.
8. Never put PHI, secrets, tokens or OTPs in logs, errors, URLs, tests or fixtures. Use synthetic data only.
9. Never hard-code plan names, limits, prices, clinical rules, triage scales or drug advice.
10. Update `docs/` (API, database design, changelog, implementation status) in the same change.
11. If a business requirement is missing or ambiguous, stop and ask; do not assume.
