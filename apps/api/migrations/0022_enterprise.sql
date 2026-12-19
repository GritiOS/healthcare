-- Phase 16B: enterprise and security (docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md §6).

-- ------------------------------------------------------------------------------------------------ single sign-on
-- R16-20: one OpenID Connect connection per organization. Kept with the platform tables because sign-in reads it by
-- email domain before anyone is signed in to a tenant. The client secret is encrypted with the data key.
CREATE TABLE platform.sso_connections (
  tenant_id          uuid PRIMARY KEY REFERENCES platform.tenants (id),
  issuer             text NOT NULL CHECK (issuer ~ '^https?://' AND length(issuer) <= 500),
  client_id          text NOT NULL CHECK (length(client_id) BETWEEN 1 AND 300),
  client_secret_enc  text NOT NULL,
  domains            text[] NOT NULL CHECK (cardinality(domains) BETWEEN 1 AND 20),
  -- False: only owners may still sign in to this organization with a password.
  password_sign_in   boolean NOT NULL DEFAULT true,
  is_enabled         boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid,
  version            integer NOT NULL DEFAULT 1
);
CREATE INDEX ix_sso_connections_domains ON platform.sso_connections USING gin (domains);
GRANT SELECT, INSERT, UPDATE ON platform.sso_connections TO platform_user;

-- How a session signed in: SSO sessions may enter an organization whose password sign-in is turned off.
ALTER TABLE identity.sessions ADD COLUMN auth_method text NOT NULL DEFAULT 'password'
  CHECK (auth_method IN ('password', 'sso'));
ALTER TABLE identity.sessions ADD COLUMN sso_tenant_id uuid;

INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('feature.module.sso', '{"enabled": false}', 'Single sign-on with the organization''s identity provider (Phase 16B; Enterprise plan)')
ON CONFLICT (key) DO NOTHING;
INSERT INTO platform.plan_entitlements (plan_version_id, key, value)
SELECT v.id, 'feature.module.sso', '{"enabled": true}'::jsonb
  FROM platform.plan_versions v JOIN platform.plans p ON p.id = v.plan_id
 WHERE p.code = 'enterprise'
ON CONFLICT (plan_version_id, key) DO NOTHING;

-- ------------------------------------------------------------------------------------------------ sensitive records
-- R16-22: records of visits in a sensitive department or with a sensitive diagnosis, and documents written with a
-- sensitive template, are hidden outside the treating team unless a reason is declared (break-glass).
CREATE TABLE app.sensitive_rules (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  kind           text NOT NULL CHECK (kind IN ('department', 'template', 'diagnosis_code')),
  department_id  uuid,
  template_id    uuid,
  code_prefix    text CHECK (code_prefix IS NULL OR code_prefix ~ '^[A-Z0-9.]{1,10}$'),
  label          text NOT NULL CHECK (length(btrim(label)) BETWEEN 2 AND 100),
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  version        integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_sensitive_rules_department CHECK ((kind = 'department') = (department_id IS NOT NULL)),
  CONSTRAINT ck_sensitive_rules_template CHECK ((kind = 'template') = (template_id IS NOT NULL)),
  CONSTRAINT ck_sensitive_rules_code CHECK ((kind = 'diagnosis_code') = (code_prefix IS NOT NULL)),
  CONSTRAINT fk_sensitive_rules_department FOREIGN KEY (tenant_id, department_id) REFERENCES app.departments (tenant_id, id),
  CONSTRAINT fk_sensitive_rules_template FOREIGN KEY (tenant_id, template_id) REFERENCES app.clinical_templates (tenant_id, id)
);
CREATE UNIQUE INDEX ux_sensitive_rules_tenant_id_id ON app.sensitive_rules (tenant_id, id);
CREATE UNIQUE INDEX ux_sensitive_rules_department ON app.sensitive_rules (tenant_id, department_id) WHERE kind = 'department';
CREATE UNIQUE INDEX ux_sensitive_rules_template ON app.sensitive_rules (tenant_id, template_id) WHERE kind = 'template';
CREATE UNIQUE INDEX ux_sensitive_rules_code ON app.sensitive_rules (tenant_id, code_prefix) WHERE kind = 'diagnosis_code';
SELECT app.enable_tenant_rls('app.sensitive_rules');

-- R16-22 and R16-23: insert-only log of break-glass and archived-record access, each with its reason (EN-02).
CREATE TABLE app.record_access_requests (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  patient_id     uuid NOT NULL,
  membership_id  uuid NOT NULL,
  purpose        text NOT NULL CHECK (purpose IN ('break_glass', 'archived')),
  reason         text NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 500),
  granted_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  CONSTRAINT ck_record_access_requests_window CHECK (expires_at > granted_at),
  CONSTRAINT fk_record_access_requests_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_record_access_requests_member FOREIGN KEY (tenant_id, membership_id) REFERENCES app.memberships (tenant_id, id)
);
CREATE UNIQUE INDEX ux_record_access_requests_tenant_id_id ON app.record_access_requests (tenant_id, id);
CREATE INDEX ix_record_access_requests_active ON app.record_access_requests (tenant_id, membership_id, patient_id, expires_at);
CREATE INDEX ix_record_access_requests_time ON app.record_access_requests (tenant_id, granted_at DESC);
SELECT app.enable_tenant_rls('app.record_access_requests');

-- The privacy officer's review of each access, once (insert-only).
CREATE TABLE app.record_access_reviews (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES app.organizations (id),
  request_id   uuid NOT NULL,
  outcome      text NOT NULL CHECK (outcome IN ('appropriate', 'inappropriate')),
  note         text CHECK (note IS NULL OR length(note) <= 500),
  reviewed_by  uuid NOT NULL,
  reviewed_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_record_access_reviews_request FOREIGN KEY (tenant_id, request_id) REFERENCES app.record_access_requests (tenant_id, id)
);
CREATE UNIQUE INDEX ux_record_access_reviews_request ON app.record_access_reviews (tenant_id, request_id);
SELECT app.enable_tenant_rls('app.record_access_reviews');

-- ------------------------------------------------------------------------------------------------ retention
-- R16-23 and EN-03: archiving takes a patient's records out of everyday lists; nothing is deleted. A legal hold
-- (Phase 14C) stops archiving.
ALTER TABLE app.patients ADD COLUMN archived_at timestamptz;
ALTER TABLE app.patients ADD COLUMN archived_by uuid;
ALTER TABLE app.patients ADD COLUMN archive_reason text
  CHECK (archive_reason IS NULL OR length(btrim(archive_reason)) BETWEEN 3 AND 500);
ALTER TABLE app.patients ADD CONSTRAINT ck_patients_archive CHECK ((archived_at IS NULL) = (archive_reason IS NULL));

-- ------------------------------------------------------------------------------------------------ organization export
-- R16-24: an owner's export of the organization's data as CSV files in a ZIP, kept for 24 hours (insert-only).
CREATE TABLE app.organization_exports (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  file_key      text NOT NULL,
  file_name     text NOT NULL,
  size_bytes    bigint NOT NULL CHECK (size_bytes >= 0),
  counts        jsonb NOT NULL,
  requested_by  uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);
CREATE INDEX ix_organization_exports_time ON app.organization_exports (tenant_id, created_at DESC);
SELECT app.enable_tenant_rls('app.organization_exports');

-- ------------------------------------------------------------------------------------------------ configuration copy
-- R16-21: insert-only log of configuration copied between hospitals or branches.
CREATE TABLE app.configuration_copies (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES app.organizations (id),
  source_type  text NOT NULL CHECK (source_type IN ('hospital', 'branch')),
  source_id    uuid NOT NULL,
  target_id    uuid NOT NULL,
  parts        text[] NOT NULL CHECK (cardinality(parts) >= 1),
  summary      jsonb NOT NULL,
  copied_by    uuid,
  copied_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_configuration_copies_target CHECK (source_id <> target_id)
);
CREATE INDEX ix_configuration_copies_time ON app.configuration_copies (tenant_id, copied_at DESC);
SELECT app.enable_tenant_rls('app.configuration_copies');

GRANT SELECT, INSERT, UPDATE ON app.sensitive_rules TO app_user, platform_user;
GRANT SELECT, INSERT ON app.record_access_requests, app.record_access_reviews, app.organization_exports,
  app.configuration_copies TO app_user, platform_user;
