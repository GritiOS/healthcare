-- 0002 Identity and access: global staff identities, sessions, platform staff, departments, memberships,
-- roles, scoped role assignments, invitations, support access, audit seals. See docs/DATABASE_DESIGN.md §6.2.

CREATE SCHEMA identity;
GRANT USAGE ON SCHEMA identity TO app_user, platform_user;

-- Context helpers for authentication look-ups performed by platform_user before a tenant is chosen.
CREATE FUNCTION app.current_user_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION app.current_lookup_token() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.lookup_token', true), '') $$;

-- ---------------------------------------------------------------------------
-- Identity (global; written by the authentication service as platform_user)
-- ---------------------------------------------------------------------------
CREATE TABLE identity.users (
  id          uuid PRIMARY KEY,
  email       text NOT NULL CHECK (email = lower(email) AND position('@' IN email) > 1),
  name        text NOT NULL,
  phone       text,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_users_email ON identity.users (email);

-- Tenants see only identities that are members of the current tenant (memberships are tenant-filtered by RLS).
-- RLS is enabled but not forced, so security-definer functions owned by the migrator can look up by email.
ALTER TABLE identity.users ENABLE ROW LEVEL SECURITY;
CREATE POLICY platform_all ON identity.users TO platform_user USING (true) WITH CHECK (true);
-- (tenant_members policy is created after app.memberships below)
GRANT SELECT ON identity.users TO app_user;
GRANT SELECT, INSERT, UPDATE ON identity.users TO platform_user;

CREATE TABLE identity.credentials (
  user_id              uuid PRIMARY KEY REFERENCES identity.users (id),
  password_hash        text NOT NULL,
  password_changed_at  timestamptz NOT NULL DEFAULT now(),
  failed_attempts      integer NOT NULL DEFAULT 0,
  locked_until         timestamptz
);

CREATE TABLE identity.mfa_totp (
  user_id         uuid PRIMARY KEY REFERENCES identity.users (id),
  secret_enc      text NOT NULL,
  confirmed_at    timestamptz,
  last_used_step  bigint NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE identity.sessions (
  id                 uuid PRIMARY KEY,
  user_id            uuid NOT NULL REFERENCES identity.users (id),
  realm              text CHECK (realm IN ('platform', 'tenant')),
  tenant_id          uuid,
  membership_id      uuid,
  support_grant_id   uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  last_seen_at       timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL,
  revoked_at         timestamptz,
  revoke_reason      text,
  ip                 inet,
  user_agent         text
);
CREATE INDEX ix_sessions_user ON identity.sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX ix_sessions_membership ON identity.sessions (membership_id) WHERE revoked_at IS NULL;

CREATE TABLE identity.refresh_tokens (
  id           uuid PRIMARY KEY,
  session_id   uuid NOT NULL REFERENCES identity.sessions (id),
  token_hash   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz
);
CREATE UNIQUE INDEX ux_refresh_tokens_hash ON identity.refresh_tokens (token_hash);

-- Single-use tokens: password reset, MFA challenge after password, MFA enrolment, initial password set-up.
CREATE TABLE identity.action_tokens (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES identity.users (id),
  purpose     text NOT NULL CHECK (purpose IN ('password_reset', 'mfa_challenge', 'mfa_enrollment', 'password_setup')),
  token_hash  text NOT NULL,
  data        jsonb,
  attempts    integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);
CREATE UNIQUE INDEX ux_action_tokens_hash ON identity.action_tokens (token_hash);

CREATE TABLE identity.login_events (
  id           uuid PRIMARY KEY,
  user_id      uuid REFERENCES identity.users (id),
  event        text NOT NULL,
  outcome      text NOT NULL CHECK (outcome IN ('success', 'failure')),
  reason       text,
  ip           inet,
  user_agent   text,
  occurred_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_login_events_user ON identity.login_events (user_id, occurred_at DESC);

GRANT SELECT, INSERT, UPDATE ON identity.credentials, identity.mfa_totp, identity.sessions, identity.refresh_tokens,
  identity.action_tokens, identity.login_events TO platform_user;
GRANT DELETE ON identity.mfa_totp TO platform_user;

-- Finds or creates an identity by email for invitations without revealing other data. Callable by tenant code.
CREATE FUNCTION identity.ensure_user(p_email text, p_name text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_id uuid;
  v_email text := lower(trim(p_email));
BEGIN
  SELECT id INTO v_id FROM identity.users WHERE email = v_email;
  IF v_id IS NULL THEN
    v_id := gen_random_uuid();
    INSERT INTO identity.users (id, email, name) VALUES (v_id, v_email, trim(p_name))
      ON CONFLICT (email) DO NOTHING;
    SELECT id INTO v_id FROM identity.users WHERE email = v_email;
  END IF;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION identity.ensure_user(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.ensure_user(text, text) TO app_user, platform_user;

-- ---------------------------------------------------------------------------
-- Platform staff
-- ---------------------------------------------------------------------------
CREATE TABLE platform.platform_members (
  user_id     uuid PRIMARY KEY REFERENCES identity.users (id),
  role        text NOT NULL CHECK (role IN ('super_admin', 'support_admin')),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     integer NOT NULL DEFAULT 1
);
GRANT SELECT, INSERT, UPDATE ON platform.platform_members TO platform_user;

-- Hash-chain checkpoints over audit events (tamper evidence, AR-11). Platform only.
CREATE TABLE platform.audit_seals (
  id               uuid PRIMARY KEY,
  tenant_key       text NOT NULL,           -- tenant id, or 'platform' for platform-level events
  sequence         integer NOT NULL,
  from_occurred    timestamptz NOT NULL,
  to_occurred      timestamptz NOT NULL,
  last_event_id    uuid NOT NULL,
  event_count      integer NOT NULL,
  prev_chain_hash  text NOT NULL,
  chain_hash       text NOT NULL,
  sealed_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_key, sequence)
);
GRANT SELECT, INSERT ON platform.audit_seals TO platform_user;

-- ---------------------------------------------------------------------------
-- Departments (minimal; extended by the Phase 06 department master)
-- ---------------------------------------------------------------------------
CREATE TABLE app.departments (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL,
  branch_id   uuid NOT NULL,
  code        text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name        text NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  version     integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_departments_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
CREATE UNIQUE INDEX ux_departments_tenant_id_id ON app.departments (tenant_id, id);
CREATE UNIQUE INDEX ux_departments_branch_code ON app.departments (tenant_id, branch_id, lower(code));
SELECT app.enable_tenant_rls('app.departments');

-- ---------------------------------------------------------------------------
-- Memberships, roles, assignments, invitations
-- ---------------------------------------------------------------------------
CREATE TABLE app.memberships (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  user_id        uuid NOT NULL REFERENCES identity.users (id),
  status         text NOT NULL CHECK (status IN ('invited', 'active', 'suspended')),
  status_reason  text,
  is_prescriber  boolean NOT NULL DEFAULT false,
  designation    text,
  employee_code  text,
  joined_at      timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  version        integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_memberships_tenant_id_id ON app.memberships (tenant_id, id);
CREATE UNIQUE INDEX ux_memberships_tenant_user ON app.memberships (tenant_id, user_id);
SELECT app.enable_tenant_rls('app.memberships');
-- The authentication service (platform_user) may read the memberships of the user being authenticated.
CREATE POLICY identity_lookup ON app.memberships FOR SELECT TO platform_user
  USING (user_id = (SELECT app.current_user_id()));

CREATE POLICY tenant_members ON identity.users FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM app.memberships m WHERE m.user_id = users.id));

CREATE TABLE app.roles (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,59}$'),
  name          text NOT NULL,
  description   text,
  is_system     boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  version       integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_roles_tenant_id_id ON app.roles (tenant_id, id);
CREATE UNIQUE INDEX ux_roles_tenant_key ON app.roles (tenant_id, key);
SELECT app.enable_tenant_rls('app.roles');

CREATE TABLE app.role_permissions (
  tenant_id   uuid NOT NULL,
  role_id     uuid NOT NULL,
  permission  text NOT NULL CHECK (permission ~ '^[a-z][a-z_.]*:[a-z_]+$'),
  PRIMARY KEY (tenant_id, role_id, permission),
  CONSTRAINT fk_role_permissions_role FOREIGN KEY (tenant_id, role_id) REFERENCES app.roles (tenant_id, id) ON DELETE CASCADE
);
SELECT app.enable_tenant_rls('app.role_permissions');

CREATE TABLE app.role_assignments (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL,
  membership_id  uuid NOT NULL,
  role_id        uuid NOT NULL,
  scope_type     text NOT NULL CHECK (scope_type IN ('organization', 'hospital', 'branch', 'department')),
  scope_id       uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  CONSTRAINT fk_role_assignments_membership FOREIGN KEY (tenant_id, membership_id) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_role_assignments_role FOREIGN KEY (tenant_id, role_id) REFERENCES app.roles (tenant_id, id)
);
CREATE UNIQUE INDEX ux_role_assignments_unique ON app.role_assignments (tenant_id, membership_id, role_id, scope_type, scope_id);
CREATE INDEX ix_role_assignments_role ON app.role_assignments (tenant_id, role_id);
SELECT app.enable_tenant_rls('app.role_assignments');

CREATE TABLE app.membership_invitations (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL,
  membership_id  uuid NOT NULL,
  token_hash     text NOT NULL,
  expires_at     timestamptz NOT NULL,
  accepted_at    timestamptz,
  revoked_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  CONSTRAINT fk_invitations_membership FOREIGN KEY (tenant_id, membership_id) REFERENCES app.memberships (tenant_id, id)
);
CREATE UNIQUE INDEX ux_invitations_token ON app.membership_invitations (token_hash);
SELECT app.enable_tenant_rls('app.membership_invitations');
-- Invitation acceptance looks up a token before the tenant is known (token bound through app.lookup_token).
CREATE POLICY token_lookup ON app.membership_invitations FOR SELECT TO platform_user
  USING (token_hash = (SELECT app.current_lookup_token()));

CREATE TABLE app.support_access_grants (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES app.organizations (id),
  platform_user_id   uuid NOT NULL REFERENCES identity.users (id),
  reason             text NOT NULL,
  duration_minutes   integer NOT NULL CHECK (duration_minutes BETWEEN 15 AND 480),
  status             text NOT NULL CHECK (status IN ('requested', 'approved', 'rejected', 'revoked')),
  decided_by         uuid,
  decided_at         timestamptz,
  decision_reason    text,
  starts_at          timestamptz,
  ends_at            timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            integer NOT NULL DEFAULT 1
);
CREATE INDEX ix_support_grants_user ON app.support_access_grants (platform_user_id, status);
SELECT app.enable_tenant_rls('app.support_access_grants');
-- Platform staff may see their own grants across tenants while choosing a workplace.
CREATE POLICY identity_lookup ON app.support_access_grants FOR SELECT TO platform_user
  USING (platform_user_id = (SELECT app.current_user_id()));

GRANT SELECT, INSERT, UPDATE ON app.departments, app.memberships, app.roles, app.role_permissions,
  app.role_assignments, app.membership_invitations, app.support_access_grants TO app_user, platform_user;
GRANT DELETE ON app.role_permissions, app.role_assignments, app.roles TO app_user, platform_user;

-- New configurable defaults used by Phase 04 (subscription engine replaces them in Phase 05).
INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('limit.doctors', '{"limit": null}', 'Maximum active prescribers per tenant (null = unlimited). Replaced by plans in Phase 05.'),
  ('limit.staff_users', '{"limit": null}', 'Maximum active non-prescriber users per tenant (null = unlimited). Replaced by plans in Phase 05.'),
  ('feature.custom_roles', '{"enabled": true}', 'Tenants may create custom roles. Replaced by plans in Phase 05.');
