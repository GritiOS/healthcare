-- 0003 Subscription engine: plans, versions, entitlements, prices, add-ons, subscriptions, overrides, usage,
-- SaaS invoices and payments, platform settings. Platform tables (no tenant RLS); tenants read their own
-- subscription through the API only. See docs/SUBSCRIPTION_MATRIX.md and docs/phases/PHASE_05_SUBSCRIPTIONS.md.

CREATE TABLE platform.plans (
  id           uuid PRIMARY KEY,
  code         text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  name         text NOT NULL,
  description  text,
  is_public    boolean NOT NULL DEFAULT true,
  sort_order   integer NOT NULL DEFAULT 0,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_plans_code ON platform.plans (code);

CREATE TABLE platform.plan_versions (
  id                uuid PRIMARY KEY,
  plan_id           uuid NOT NULL REFERENCES platform.plans (id),
  number            integer NOT NULL,
  status            text NOT NULL CHECK (status IN ('draft', 'published', 'retired')),
  grace_days        integer NOT NULL DEFAULT 7 CHECK (grace_days BETWEEN 0 AND 90),
  restricted_days   integer NOT NULL DEFAULT 15 CHECK (restricted_days BETWEEN 0 AND 180),
  notes             text,
  published_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  version           integer NOT NULL DEFAULT 1,
  UNIQUE (plan_id, number)
);
-- Only one draft per plan.
CREATE UNIQUE INDEX ux_plan_versions_one_draft ON platform.plan_versions (plan_id) WHERE status = 'draft';

CREATE TABLE platform.plan_entitlements (
  plan_version_id  uuid NOT NULL REFERENCES platform.plan_versions (id) ON DELETE CASCADE,
  key              text NOT NULL CHECK (key ~ '^(feature|limit)\.[a-z][a-z0-9_.]*$'),
  value            jsonb NOT NULL,
  PRIMARY KEY (plan_version_id, key)
);

CREATE TABLE platform.addons (
  id           uuid PRIMARY KEY,
  code         text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  name         text NOT NULL,
  description  text,
  kind         text NOT NULL CHECK (kind IN ('module', 'quantity', 'consumable')),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_addons_code ON platform.addons (code);

-- Module add-ons: {"enabled": true}. Quantity add-ons: {"add": n} per purchased unit.
CREATE TABLE platform.addon_entitlements (
  addon_id  uuid NOT NULL REFERENCES platform.addons (id) ON DELETE CASCADE,
  key       text NOT NULL CHECK (key ~ '^(feature|limit)\.[a-z][a-z0-9_.]*$'),
  value     jsonb NOT NULL,
  PRIMARY KEY (addon_id, key)
);

CREATE TABLE platform.prices (
  id               uuid PRIMARY KEY,
  plan_version_id  uuid REFERENCES platform.plan_versions (id),
  addon_id         uuid REFERENCES platform.addons (id),
  billing_cycle    text NOT NULL CHECK (billing_cycle IN ('monthly', 'annual', 'one_time')),
  currency         text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor     bigint NOT NULL CHECK (amount_minor >= 0),
  tax_rate_bp      integer NOT NULL DEFAULT 1800 CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  effective_from   timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((plan_version_id IS NULL) <> (addon_id IS NULL))
);
CREATE INDEX ix_prices_plan ON platform.prices (plan_version_id, billing_cycle, effective_from DESC);
CREATE INDEX ix_prices_addon ON platform.prices (addon_id, billing_cycle, effective_from DESC);

CREATE TABLE platform.subscriptions (
  id                         uuid PRIMARY KEY,
  tenant_id                  uuid NOT NULL REFERENCES platform.tenants (id),
  plan_version_id            uuid NOT NULL REFERENCES platform.plan_versions (id),
  status                     text NOT NULL CHECK (status IN
                               ('trialing', 'active', 'past_due', 'restricted', 'expired', 'suspended', 'cancelled', 'archived')),
  is_trial                   boolean NOT NULL DEFAULT false,
  trial_ends_at              timestamptz,
  billing_cycle              text CHECK (billing_cycle IN ('monthly', 'annual')),
  currency                   text NOT NULL DEFAULT 'INR',
  amount_minor               bigint,
  tax_rate_bp                integer,
  current_period_start       timestamptz,
  current_period_end         timestamptz,
  cancel_at_period_end       boolean NOT NULL DEFAULT false,
  cancelled_at               timestamptz,
  pending_plan_version_id    uuid REFERENCES platform.plan_versions (id),
  pending_billing_cycle      text CHECK (pending_billing_cycle IN ('monthly', 'annual')),
  pending_amount_minor       bigint,
  pending_tax_rate_bp        integer,
  pending_hold_reason        text,
  status_changed_at          timestamptz NOT NULL DEFAULT now(),
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  version                    integer NOT NULL DEFAULT 1
);
-- One current subscription per tenant (history rows are archived).
CREATE UNIQUE INDEX ux_subscriptions_current ON platform.subscriptions (tenant_id) WHERE status <> 'archived';

CREATE TABLE platform.subscription_addons (
  id               uuid PRIMARY KEY,
  subscription_id  uuid NOT NULL REFERENCES platform.subscriptions (id),
  addon_id         uuid NOT NULL REFERENCES platform.addons (id),
  quantity         integer NOT NULL CHECK (quantity > 0),
  amount_minor     bigint NOT NULL,
  tax_rate_bp      integer NOT NULL,
  billing_cycle    text NOT NULL CHECK (billing_cycle IN ('monthly', 'annual', 'one_time')),
  starts_at        timestamptz NOT NULL DEFAULT now(),
  ends_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_subscription_addons_sub ON platform.subscription_addons (subscription_id);

CREATE TABLE platform.entitlement_overrides (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES platform.tenants (id),
  key          text NOT NULL CHECK (key ~ '^(feature|limit)\.[a-z][a-z0-9_.]*$'),
  value        jsonb NOT NULL,
  reason       text NOT NULL,
  approved_by  uuid NOT NULL,
  expires_at   timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_overrides_tenant ON platform.entitlement_overrides (tenant_id, key) WHERE revoked_at IS NULL;

-- Period counters (period 'YYYY-MM'; '' for running totals such as storage bytes).
CREATE TABLE platform.usage_counters (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants (id),
  metric      text NOT NULL CHECK (metric ~ '^[a-z][a-z0-9_]*$'),
  period      text NOT NULL DEFAULT '',
  value       bigint NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, metric, period)
);

CREATE TABLE platform.saas_invoice_sequences (
  financial_year  text PRIMARY KEY,
  next_value      bigint NOT NULL DEFAULT 1
);

CREATE TABLE platform.saas_invoices (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES platform.tenants (id),
  subscription_id  uuid NOT NULL REFERENCES platform.subscriptions (id),
  number           text NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('subscription', 'renewal', 'upgrade', 'addon', 'manual')),
  status           text NOT NULL CHECK (status IN ('issued', 'paid', 'void')),
  issued_at        timestamptz NOT NULL DEFAULT now(),
  due_at           timestamptz NOT NULL,
  period_start     timestamptz,
  period_end       timestamptz,
  currency         text NOT NULL,
  subtotal_minor   bigint NOT NULL,
  tax_minor        bigint NOT NULL,
  total_minor      bigint NOT NULL,
  paid_minor       bigint NOT NULL DEFAULT 0,
  lines            jsonb NOT NULL,
  issuer           jsonb NOT NULL,
  customer         jsonb NOT NULL,
  void_reason      text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  version          integer NOT NULL DEFAULT 1,
  CHECK (paid_minor >= 0 AND paid_minor <= total_minor)
);
CREATE UNIQUE INDEX ux_saas_invoices_number ON platform.saas_invoices (number);
CREATE INDEX ix_saas_invoices_tenant ON platform.saas_invoices (tenant_id, issued_at DESC);
CREATE INDEX ix_saas_invoices_open ON platform.saas_invoices (subscription_id, due_at) WHERE status = 'issued';

CREATE TABLE platform.saas_payments (
  id                  uuid PRIMARY KEY,
  invoice_id          uuid NOT NULL REFERENCES platform.saas_invoices (id),
  tenant_id           uuid NOT NULL REFERENCES platform.tenants (id),
  amount_minor        bigint NOT NULL CHECK (amount_minor > 0),
  method              text NOT NULL CHECK (method IN ('bank_transfer', 'upi', 'cheque', 'cash', 'card', 'gateway')),
  reference           text NOT NULL,
  received_at         timestamptz NOT NULL,
  recorded_by         uuid NOT NULL,
  gateway_payment_id  text,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_saas_payments_invoice ON platform.saas_payments (invoice_id);

CREATE TABLE platform.platform_settings (
  key         text PRIMARY KEY CHECK (key ~ '^[a-z][A-Za-z0-9_.]*$'),
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     integer NOT NULL DEFAULT 1
);

GRANT SELECT, INSERT, UPDATE ON platform.plans, platform.plan_versions, platform.plan_entitlements, platform.addons,
  platform.addon_entitlements, platform.prices, platform.subscriptions, platform.subscription_addons,
  platform.entitlement_overrides, platform.usage_counters, platform.saas_invoice_sequences, platform.saas_invoices,
  platform.saas_payments, platform.platform_settings TO platform_user;
GRANT DELETE ON platform.plan_entitlements, platform.addon_entitlements TO platform_user;

-- Entitlement value for the current tenant from the subscription engine (SR-02). Order: active override,
-- plan version + add-ons of the current subscription, platform default. Only the current tenant can be read.
CREATE FUNCTION platform.subscription_entitlement(p_tenant uuid, p_key text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_override jsonb;
  v_base jsonb;
  v_sub uuid;
  v_version uuid;
  v_add numeric := 0;
  v_enabled boolean := false;
BEGIN
  IF p_tenant IS DISTINCT FROM app.current_tenant_id() THEN
    RETURN NULL;
  END IF;
  SELECT o.value INTO v_override FROM platform.entitlement_overrides o
   WHERE o.tenant_id = p_tenant AND o.key = p_key AND o.revoked_at IS NULL AND (o.expires_at IS NULL OR o.expires_at > now())
   ORDER BY o.created_at DESC LIMIT 1;
  IF v_override IS NOT NULL THEN
    RETURN v_override;
  END IF;
  SELECT s.id, s.plan_version_id INTO v_sub, v_version FROM platform.subscriptions s
   WHERE s.tenant_id = p_tenant AND s.status <> 'archived';
  IF v_version IS NOT NULL THEN
    SELECT e.value INTO v_base FROM platform.plan_entitlements e WHERE e.plan_version_id = v_version AND e.key = p_key;
    SELECT coalesce(sum((ae.value ->> 'add')::numeric * sa.quantity), 0),
           coalesce(bool_or((ae.value ->> 'enabled')::boolean), false)
      INTO v_add, v_enabled
      FROM platform.subscription_addons sa
      JOIN platform.addon_entitlements ae ON ae.addon_id = sa.addon_id AND ae.key = p_key
     WHERE sa.subscription_id = v_sub AND sa.starts_at <= now() AND (sa.ends_at IS NULL OR sa.ends_at > now());
    IF p_key LIKE 'limit.%' THEN
      IF v_base IS NULL THEN
        v_base := (SELECT d.value FROM platform.entitlement_defaults d WHERE d.key = p_key);
      END IF;
      IF v_base IS NULL THEN
        RETURN NULL;
      END IF;
      IF v_base -> 'limit' = 'null'::jsonb THEN
        RETURN v_base;
      END IF;
      RETURN jsonb_build_object('limit', (v_base ->> 'limit')::numeric + v_add);
    END IF;
    IF v_enabled THEN
      RETURN '{"enabled": true}'::jsonb;
    END IF;
    IF v_base IS NOT NULL THEN
      RETURN v_base;
    END IF;
  END IF;
  RETURN (SELECT d.value FROM platform.entitlement_defaults d WHERE d.key = p_key);
END $$;
REVOKE ALL ON FUNCTION platform.subscription_entitlement(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.subscription_entitlement(uuid, text) TO app_user, platform_user;

-- Subscription status of the current tenant (used by the realm guard to enforce read-only states).
CREATE FUNCTION platform.subscription_status(p_tenant uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$ SELECT coalesce(
          (SELECT s.status FROM platform.subscriptions s WHERE s.tenant_id = p_tenant AND s.status <> 'archived'),
          (SELECT 'archived' FROM platform.subscriptions s WHERE s.tenant_id = p_tenant LIMIT 1))
        WHERE p_tenant = app.current_tenant_id() $$;
REVOKE ALL ON FUNCTION platform.subscription_status(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.subscription_status(uuid) TO app_user, platform_user;

-- ---------------------------------------------------------------------------
-- Initial catalogue (configuration, editable in the admin console). Entitlement values are the proposed defaults
-- of SUBSCRIPTION_MATRIX.md §3 — placeholders until D-11 is decided. No prices are seeded (D-11).
-- ---------------------------------------------------------------------------
INSERT INTO platform.plans (id, code, name, description, sort_order) VALUES
  ('01a2a000-0000-7000-8000-000000000001', 'starter', 'Starter', 'Individual doctors and small clinics', 1),
  ('01a2a000-0000-7000-8000-000000000002', 'professional', 'Professional', 'Multi-doctor and multispecialty clinics', 2),
  ('01a2a000-0000-7000-8000-000000000003', 'hospital', 'Hospital', 'Small and medium hospitals', 3),
  ('01a2a000-0000-7000-8000-000000000004', 'enterprise', 'Enterprise', 'Large hospitals and hospital networks', 4);

INSERT INTO platform.plan_versions (id, plan_id, number, status, published_at, notes) VALUES
  ('01a2a000-0000-7000-8000-000000000011', '01a2a000-0000-7000-8000-000000000001', 1, 'published', now(), 'Initial version (placeholder limits)'),
  ('01a2a000-0000-7000-8000-000000000012', '01a2a000-0000-7000-8000-000000000002', 1, 'published', now(), 'Initial version (placeholder limits)'),
  ('01a2a000-0000-7000-8000-000000000013', '01a2a000-0000-7000-8000-000000000003', 1, 'published', now(), 'Initial version (placeholder limits)'),
  ('01a2a000-0000-7000-8000-000000000014', '01a2a000-0000-7000-8000-000000000004', 1, 'published', now(), 'Initial version (placeholder limits)');

INSERT INTO platform.plan_entitlements (plan_version_id, key, value)
SELECT v.id, e.key, e.value::jsonb
FROM (VALUES
  ('starter', 'limit.doctors', '{"limit": 2}'), ('starter', 'limit.staff_users', '{"limit": 3}'),
  ('starter', 'limit.hospitals', '{"limit": 1}'), ('starter', 'limit.branches', '{"limit": 1}'),
  ('starter', 'limit.beds', '{"limit": 0}'), ('starter', 'limit.monthly_visits', '{"limit": 1500}'),
  ('starter', 'limit.storage_gb', '{"limit": 10}'), ('starter', 'feature.custom_roles', '{"enabled": false}'),
  ('professional', 'limit.doctors', '{"limit": 15}'), ('professional', 'limit.staff_users', '{"limit": 30}'),
  ('professional', 'limit.hospitals', '{"limit": 1}'), ('professional', 'limit.branches', '{"limit": 2}'),
  ('professional', 'limit.beds', '{"limit": 0}'), ('professional', 'limit.monthly_visits', '{"limit": 8000}'),
  ('professional', 'limit.storage_gb', '{"limit": 100}'), ('professional', 'feature.custom_roles', '{"enabled": true}'),
  ('hospital', 'limit.doctors', '{"limit": 75}'), ('hospital', 'limit.staff_users', '{"limit": 300}'),
  ('hospital', 'limit.hospitals', '{"limit": 1}'), ('hospital', 'limit.branches', '{"limit": 3}'),
  ('hospital', 'limit.beds', '{"limit": 200}'), ('hospital', 'limit.monthly_visits', '{"limit": 40000}'),
  ('hospital', 'limit.storage_gb', '{"limit": 1000}'), ('hospital', 'feature.custom_roles', '{"enabled": true}'),
  ('enterprise', 'limit.doctors', '{"limit": null}'), ('enterprise', 'limit.staff_users', '{"limit": null}'),
  ('enterprise', 'limit.hospitals', '{"limit": null}'), ('enterprise', 'limit.branches', '{"limit": null}'),
  ('enterprise', 'limit.beds', '{"limit": null}'), ('enterprise', 'limit.monthly_visits', '{"limit": null}'),
  ('enterprise', 'limit.storage_gb', '{"limit": null}'), ('enterprise', 'feature.custom_roles', '{"enabled": true}')
) AS e(plan, key, value)
JOIN platform.plans p ON p.code = e.plan
JOIN platform.plan_versions v ON v.plan_id = p.id AND v.number = 1;

INSERT INTO platform.addons (id, code, name, description, kind) VALUES
  ('01a2a000-0000-7000-8000-000000000021', 'extra_doctors_5', '5 additional doctors', 'Adds 5 to the doctor limit per unit', 'quantity'),
  ('01a2a000-0000-7000-8000-000000000022', 'extra_branch', 'Additional branch', 'Adds 1 to the branch limit per unit', 'quantity');
INSERT INTO platform.addon_entitlements (addon_id, key, value) VALUES
  ('01a2a000-0000-7000-8000-000000000021', 'limit.doctors', '{"add": 5}'),
  ('01a2a000-0000-7000-8000-000000000022', 'limit.branches', '{"add": 1}');

INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('limit.beds', '{"limit": null}', 'Default bed limit when no subscription applies'),
  ('limit.monthly_visits', '{"limit": null}', 'Default monthly visit limit when no subscription applies'),
  ('limit.storage_gb', '{"limit": null}', 'Default storage limit when no subscription applies'),
  ('limit.sms_monthly', '{"limit": null}', 'Default monthly SMS quota when no subscription applies'),
  ('limit.whatsapp_monthly', '{"limit": null}', 'Default monthly WhatsApp quota when no subscription applies'),
  ('limit.email_monthly', '{"limit": null}', 'Default monthly email quota when no subscription applies'),
  ('limit.api_calls_monthly', '{"limit": null}', 'Default monthly API call quota when no subscription applies')
ON CONFLICT (key) DO NOTHING;

INSERT INTO platform.platform_settings (key, value) VALUES
  ('trial', '{"planCode": "professional", "days": 30}'),
  ('billing.issuer', '{"legalName": "", "gstin": "", "address": "", "email": ""}'),
  ('billing.paymentInstructions', '{"text": "Bank transfer details will be provided by the platform team."}'),
  ('billing.exitReadOnlyDays', '{"days": 90}'),
  ('billing.invoiceDueDays', '{"days": 7}');
