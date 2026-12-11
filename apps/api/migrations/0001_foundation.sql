-- 0001 Foundation: roles, schemas, tenancy helpers, tenant registry, organization structure,
-- settings, numbering, outbox and audit. See docs/DATABASE_DESIGN.md.

-- Roles (cluster-wide; created NOLOGIN, login is granted per environment outside migrations).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user NOLOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_user') THEN
    CREATE ROLE platform_user NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

CREATE SCHEMA platform;
CREATE SCHEMA app;
CREATE SCHEMA audit;

GRANT USAGE ON SCHEMA app, audit, platform TO app_user, platform_user;

-- ---------------------------------------------------------------------------
-- Tenant context helpers
-- ---------------------------------------------------------------------------

-- Current tenant from the transaction-local setting. NULL when unset (fail closed).
CREATE FUNCTION app.current_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

-- Migration helper: enable and force RLS with the standard tenant policy.
CREATE FUNCTION app.enable_tenant_rls(tbl regclass) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON %s USING (tenant_id = (SELECT app.current_tenant_id())) '
    'WITH CHECK (tenant_id = (SELECT app.current_tenant_id()))', tbl);
END $$;
REVOKE ALL ON FUNCTION app.enable_tenant_rls(regclass) FROM PUBLIC;

-- Template trigger for finalized records (ADR-0014). Arguments:
--   TG_ARGV[0] comma-separated final status values
--   TG_ARGV[1] comma-separated columns that may still change after finalization (may be empty)
CREATE FUNCTION app.prevent_finalized_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  final_statuses text[] := string_to_array(TG_ARGV[0], ',');
  mutable_cols text[] := coalesce(string_to_array(nullif(TG_ARGV[1], ''), ','), '{}');
  old_doc jsonb;
  new_doc jsonb;
BEGIN
  IF (to_jsonb(OLD) ->> 'status') = ANY (final_statuses) THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'finalized record cannot be deleted' USING ERRCODE = 'P0001', HINT = 'immutable_record';
    END IF;
    old_doc := to_jsonb(OLD) - mutable_cols - 'updated_at' - 'updated_by' - 'version';
    new_doc := to_jsonb(NEW) - mutable_cols - 'updated_at' - 'updated_by' - 'version';
    IF old_doc IS DISTINCT FROM new_doc THEN
      RAISE EXCEPTION 'finalized record cannot be modified' USING ERRCODE = 'P0001', HINT = 'immutable_record';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

-- Enforces that platform-schema rows written inside a tenant transaction belong to that tenant.
CREATE FUNCTION platform.enforce_row_tenant() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM app.current_tenant_id() THEN
    RAISE EXCEPTION 'tenant_id does not match the transaction tenant context' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Platform: tenant registry
-- ---------------------------------------------------------------------------
CREATE TABLE platform.tenants (
  id                 uuid PRIMARY KEY,
  slug               text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  display_name       text NOT NULL,
  customer_category  text NOT NULL CHECK (customer_category IN
                       ('individual_doctor', 'small_clinic', 'multispecialty_clinic', 'hospital', 'enterprise')),
  status             text NOT NULL CHECK (status IN ('active', 'suspended', 'deactivated')),
  status_reason      text,
  status_changed_at  timestamptz,
  database_cluster   text NOT NULL DEFAULT 'pooled',
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_tenants_slug ON platform.tenants (slug);
GRANT SELECT, INSERT, UPDATE ON platform.tenants TO platform_user;

-- Status of the tenant in the current context (used by the tenant guard). Only the current tenant can be read.
CREATE FUNCTION platform.tenant_status(p_tenant uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$ SELECT t.status FROM platform.tenants t
        WHERE t.id = p_tenant AND p_tenant = app.current_tenant_id() $$;
REVOKE ALL ON FUNCTION platform.tenant_status(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.tenant_status(uuid) TO app_user, platform_user;

-- ---------------------------------------------------------------------------
-- Platform: configurable default entitlements (interim until Phase 05, ADJ-04)
-- ---------------------------------------------------------------------------
CREATE TABLE platform.entitlement_defaults (
  key          text PRIMARY KEY CHECK (key ~ '^(feature|limit)\.[a-z][a-z0-9_.]*$'),
  value        jsonb NOT NULL,
  description  text NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.entitlement_defaults TO platform_user;

INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('limit.hospitals', '{"limit": null}', 'Maximum active hospitals per tenant (null = unlimited). Replaced by plans in Phase 05.'),
  ('limit.branches',  '{"limit": null}', 'Maximum active branches per tenant (null = unlimited). Replaced by plans in Phase 05.');

CREATE FUNCTION platform.entitlement_value(p_tenant uuid, p_key text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$ SELECT d.value FROM platform.entitlement_defaults d
        WHERE d.key = p_key AND p_tenant = app.current_tenant_id() $$;
REVOKE ALL ON FUNCTION platform.entitlement_value(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.entitlement_value(uuid, text) TO app_user, platform_user;

-- ---------------------------------------------------------------------------
-- Platform: transactional outbox (application role may only insert)
-- ---------------------------------------------------------------------------
CREATE TABLE platform.outbox_events (
  id              uuid PRIMARY KEY,
  tenant_id       uuid,
  event_type      text NOT NULL,
  aggregate_type  text NOT NULL,
  aggregate_id    text NOT NULL,
  payload         jsonb NOT NULL,
  request_id      text,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz,
  attempts        integer NOT NULL DEFAULT 0,
  last_error      text
);
CREATE INDEX ix_outbox_events_unpublished ON platform.outbox_events (occurred_at) WHERE published_at IS NULL;
CREATE TRIGGER trg_outbox_events_tenant BEFORE INSERT ON platform.outbox_events
  FOR EACH ROW EXECUTE FUNCTION platform.enforce_row_tenant();
GRANT INSERT ON platform.outbox_events TO app_user;
GRANT SELECT, INSERT, UPDATE ON platform.outbox_events TO platform_user;

-- ---------------------------------------------------------------------------
-- App: organization structure (tenant data, forced RLS)
-- ---------------------------------------------------------------------------
CREATE TABLE app.organizations (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL CHECK (tenant_id = id),
  legal_name        text NOT NULL,
  display_name      text NOT NULL,
  contact_email     text NOT NULL,
  contact_phone     text NOT NULL,
  website           text,
  address_line1     text NOT NULL,
  address_line2     text,
  city              text NOT NULL,
  district          text,
  state             text NOT NULL,
  postal_code       text NOT NULL,
  country           text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid,
  version           integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_organizations_tenant_id ON app.organizations (tenant_id);
SELECT app.enable_tenant_rls('app.organizations');

CREATE TABLE app.hospitals (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES app.organizations (id),
  code                 text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name                 text NOT NULL,
  legal_entity_name    text,
  gstin                text CHECK (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  registration_number  text,
  contact_email        text,
  contact_phone        text,
  address_line1        text,
  address_line2        text,
  city                 text,
  district             text,
  state                text,
  postal_code          text,
  country              text,
  is_default           boolean NOT NULL DEFAULT false,
  is_active            boolean NOT NULL DEFAULT true,
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  updated_by           uuid,
  version              integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_hospitals_address_complete CHECK (
    (address_line1 IS NULL AND city IS NULL AND state IS NULL AND postal_code IS NULL AND country IS NULL)
    OR (address_line1 IS NOT NULL AND city IS NOT NULL AND state IS NOT NULL AND postal_code IS NOT NULL AND country IS NOT NULL))
);
CREATE UNIQUE INDEX ux_hospitals_tenant_id_id ON app.hospitals (tenant_id, id);
CREATE UNIQUE INDEX ux_hospitals_tenant_id_code ON app.hospitals (tenant_id, lower(code));
CREATE UNIQUE INDEX ux_hospitals_tenant_id_default ON app.hospitals (tenant_id) WHERE is_default;
SELECT app.enable_tenant_rls('app.hospitals');

CREATE TABLE app.branches (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL,
  hospital_id          uuid NOT NULL,
  code                 text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name                 text NOT NULL,
  type                 text NOT NULL CHECK (type IN ('clinic', 'hospital', 'diagnostic_centre', 'pharmacy', 'day_care')),
  registration_number  text,
  hfr_id               text,
  contact_email        text,
  contact_phone        text,
  address_line1        text,
  address_line2        text,
  city                 text,
  district             text,
  state                text,
  postal_code          text,
  country              text,
  is_default           boolean NOT NULL DEFAULT false,
  is_active            boolean NOT NULL DEFAULT true,
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  updated_by           uuid,
  version              integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_branches_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT ck_branches_address_complete CHECK (
    (address_line1 IS NULL AND city IS NULL AND state IS NULL AND postal_code IS NULL AND country IS NULL)
    OR (address_line1 IS NOT NULL AND city IS NOT NULL AND state IS NOT NULL AND postal_code IS NOT NULL AND country IS NOT NULL))
);
CREATE UNIQUE INDEX ux_branches_tenant_id_id ON app.branches (tenant_id, id);
CREATE UNIQUE INDEX ux_branches_tenant_id_code ON app.branches (tenant_id, lower(code));
CREATE UNIQUE INDEX ux_branches_tenant_id_default ON app.branches (tenant_id) WHERE is_default;
CREATE INDEX ix_branches_tenant_id_hospital_id ON app.branches (tenant_id, hospital_id);
SELECT app.enable_tenant_rls('app.branches');

-- ---------------------------------------------------------------------------
-- App: settings overrides and numbering counters
-- ---------------------------------------------------------------------------
CREATE TABLE app.settings (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES app.organizations (id),
  scope_type  text NOT NULL CHECK (scope_type IN ('organization', 'hospital', 'branch')),
  scope_id    uuid NOT NULL,
  key         text NOT NULL,
  value       jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  version     integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_settings_scope_key ON app.settings (tenant_id, scope_type, scope_id, key);
SELECT app.enable_tenant_rls('app.settings');

CREATE TABLE app.number_sequences (
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  scope_type     text NOT NULL CHECK (scope_type IN ('organization', 'hospital', 'branch')),
  scope_id       uuid NOT NULL,
  document_type  text NOT NULL,
  period         text NOT NULL DEFAULT '',
  next_value     bigint NOT NULL DEFAULT 1 CHECK (next_value > 0),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, scope_type, scope_id, document_type, period)
);
SELECT app.enable_tenant_rls('app.number_sequences');

GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA app TO app_user, platform_user;
GRANT DELETE ON app.settings TO app_user, platform_user;

-- ---------------------------------------------------------------------------
-- Audit: append-only, partitioned by month
-- ---------------------------------------------------------------------------
CREATE TABLE audit.events (
  id             uuid NOT NULL,
  tenant_id      uuid,
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  actor_type     text NOT NULL CHECK (actor_type IN ('platform_user', 'user', 'patient', 'system')),
  actor_id       text,
  actor_label    text,
  action         text NOT NULL,
  resource_type  text NOT NULL,
  resource_id    text,
  branch_id      uuid,
  request_id     text,
  ip             inet,
  user_agent     text,
  reason         text,
  changes        jsonb,
  content_hash   text NOT NULL,
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);
CREATE TABLE audit.events_default PARTITION OF audit.events DEFAULT;
CREATE INDEX ix_audit_events_tenant_occurred ON audit.events (tenant_id, occurred_at);
CREATE INDEX ix_audit_events_resource ON audit.events (tenant_id, resource_type, resource_id);

ALTER TABLE audit.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON audit.events FOR SELECT
  USING (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY tenant_insert ON audit.events FOR INSERT
  WITH CHECK (tenant_id IS NOT DISTINCT FROM (SELECT app.current_tenant_id()));
CREATE POLICY platform_read ON audit.events FOR SELECT TO platform_user USING (true);
GRANT SELECT, INSERT ON audit.events TO app_user, platform_user;

CREATE FUNCTION audit.reject_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit events are append-only' USING ERRCODE = 'P0001', HINT = 'immutable_record';
END $$;
CREATE TRIGGER trg_audit_events_append_only BEFORE UPDATE OR DELETE ON audit.events
  FOR EACH ROW EXECUTE FUNCTION audit.reject_mutation();

-- Creates monthly partitions from the current month to months_ahead months ahead. Idempotent.
CREATE FUNCTION audit.ensure_partitions(months_ahead integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  start_month date := date_trunc('month', now())::date;
  m date;
  part_name text;
  created integer := 0;
BEGIN
  FOR i IN 0..months_ahead LOOP
    m := (start_month + make_interval(months => i))::date;
    part_name := format('events_y%sm%s', to_char(m, 'YYYY'), to_char(m, 'MM'));
    IF to_regclass(format('audit.%I', part_name)) IS NULL THEN
      EXECUTE format('CREATE TABLE audit.%I PARTITION OF audit.events FOR VALUES FROM (%L) TO (%L)',
                     part_name, m, (m + interval '1 month')::date);
      created := created + 1;
    END IF;
  END LOOP;
  RETURN created;
END $$;
REVOKE ALL ON FUNCTION audit.ensure_partitions(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.ensure_partitions(integer) TO platform_user;

SELECT audit.ensure_partitions(3);
