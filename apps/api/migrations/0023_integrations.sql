-- Phase 16C: integration platform (docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md §7).

-- ------------------------------------------------------------------------------------------------ credentials vault
-- R16-30, IN-10: one set of credentials per organization and provider. Secret fields are encrypted together with the
-- data key and never returned; `settings` holds the non-secret ones. `callback_token` names the organization in the
-- provider's callback address without revealing anything.
CREATE TABLE app.integration_credentials (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL REFERENCES app.organizations (id),
  provider          text NOT NULL CHECK (provider IN ('razorpay', 'msg91', 'whatsapp_cloud')),
  secrets_enc       text NOT NULL,
  secret_names      text[] NOT NULL DEFAULT '{}',
  settings          jsonb NOT NULL DEFAULT '{}',
  is_enabled        boolean NOT NULL DEFAULT true,
  callback_token    text NOT NULL,
  last_tested_at    timestamptz,
  last_test_ok      boolean,
  last_test_message text CHECK (last_test_message IS NULL OR length(last_test_message) <= 300),
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid,
  version           integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_integration_credentials_provider ON app.integration_credentials (tenant_id, provider);
CREATE UNIQUE INDEX ux_integration_credentials_token ON app.integration_credentials (callback_token);
SELECT app.enable_tenant_rls('app.integration_credentials');

-- The platform-owned sender (D-15): used for organizations without their own SMS or WhatsApp credentials.
CREATE TABLE platform.integration_credentials (
  provider          text PRIMARY KEY CHECK (provider IN ('msg91', 'whatsapp_cloud')),
  secrets_enc       text NOT NULL,
  secret_names      text[] NOT NULL DEFAULT '{}',
  settings          jsonb NOT NULL DEFAULT '{}',
  is_enabled        boolean NOT NULL DEFAULT true,
  callback_token    text NOT NULL UNIQUE,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid,
  version           integer NOT NULL DEFAULT 1
);

-- ------------------------------------------------------------------------------------------------ API clients
-- R16-31: kept with the platform tables because a request is matched to its organization by the key's prefix before
-- any tenant context exists. Only a SHA-256 hash of the key is stored; the key is shown once.
CREATE TABLE platform.api_clients (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES platform.tenants (id),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 100),
  key_prefix    text NOT NULL UNIQUE CHECK (key_prefix ~ '^[a-z0-9]{12}$'),
  key_hash      text NOT NULL,
  scopes        text[] NOT NULL CHECK (cardinality(scopes) >= 1 AND scopes <@ ARRAY['patients:read', 'appointments:read',
                  'visits:read', 'bills:read', 'appointments:write']),
  expires_at    timestamptz,
  revoked_at    timestamptz,
  last_used_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid
);
CREATE INDEX ix_api_clients_tenant ON platform.api_clients (tenant_id, created_at DESC);

-- API clients act in the audit log as themselves.
ALTER TABLE audit.events DROP CONSTRAINT events_actor_type_check;
ALTER TABLE audit.events ADD CONSTRAINT events_actor_type_check
  CHECK (actor_type IN ('platform_user', 'user', 'patient', 'system', 'api_client'));

-- ------------------------------------------------------------------------------------------------ webhooks
-- R16-32: subscriptions to domain events, signed with a per-subscription secret (encrypted).
CREATE TABLE app.webhook_subscriptions (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES app.organizations (id),
  url          text NOT NULL CHECK (url ~ '^https?://' AND length(url) <= 500),
  events       text[] NOT NULL CHECK (cardinality(events) >= 1),
  secret_enc   text NOT NULL,
  description  text CHECK (description IS NULL OR length(description) <= 200),
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  version      integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_webhook_subscriptions_tenant_id_id ON app.webhook_subscriptions (tenant_id, id);
SELECT app.enable_tenant_rls('app.webhook_subscriptions');

-- One delivery per subscription and event (a redelivery is a new row), retried with backoff for 24 hours. IN-11: the
-- payload carries identifiers, never clinical text.
CREATE TABLE app.webhook_deliveries (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL REFERENCES app.organizations (id),
  subscription_id   uuid NOT NULL,
  event_id          uuid NOT NULL,
  event_type        text NOT NULL,
  payload           jsonb NOT NULL,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts          integer NOT NULL DEFAULT 0,
  next_attempt_at   timestamptz,
  last_status_code  integer,
  last_error        text CHECK (last_error IS NULL OR length(last_error) <= 300),
  delivered_at      timestamptz,
  redelivery_of     uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_webhook_deliveries_subscription FOREIGN KEY (tenant_id, subscription_id)
    REFERENCES app.webhook_subscriptions (tenant_id, id)
);
CREATE UNIQUE INDEX ux_webhook_deliveries_event ON app.webhook_deliveries (tenant_id, subscription_id, event_id)
  WHERE redelivery_of IS NULL;
CREATE INDEX ix_webhook_deliveries_due ON app.webhook_deliveries (tenant_id, next_attempt_at) WHERE status = 'pending';
CREATE INDEX ix_webhook_deliveries_subscription ON app.webhook_deliveries (tenant_id, subscription_id, created_at DESC);
SELECT app.enable_tenant_rls('app.webhook_deliveries');

-- ------------------------------------------------------------------------------------------------ online payments
-- R16-33: gateway payment links for issued bills. IN-12: a gateway payment is recorded once.
CREATE TABLE app.payment_links (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES app.organizations (id),
  bill_id              uuid NOT NULL,
  provider             text NOT NULL CHECK (provider IN ('razorpay')),
  provider_link_id     text NOT NULL,
  short_url            text NOT NULL,
  amount_minor         bigint NOT NULL CHECK (amount_minor > 0),
  status               text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'cancelled')),
  provider_payment_id  text,
  payment_id           uuid,
  paid_at              timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  CONSTRAINT ck_payment_links_paid CHECK ((status = 'paid') = (provider_payment_id IS NOT NULL)),
  CONSTRAINT fk_payment_links_bill FOREIGN KEY (tenant_id, bill_id) REFERENCES app.bills (tenant_id, id)
);
CREATE UNIQUE INDEX ux_payment_links_provider_link ON app.payment_links (tenant_id, provider, provider_link_id);
CREATE UNIQUE INDEX ux_payment_links_provider_payment ON app.payment_links (tenant_id, provider, provider_payment_id)
  WHERE provider_payment_id IS NOT NULL;
CREATE INDEX ix_payment_links_bill ON app.payment_links (tenant_id, bill_id, created_at DESC);
SELECT app.enable_tenant_rls('app.payment_links');

-- Gateway payments are recorded with the mode `online` (no cashier, no cash desk).
ALTER TABLE app.payments DROP CONSTRAINT payments_mode_check;
ALTER TABLE app.payments ADD CONSTRAINT payments_mode_check
  CHECK (mode IN ('cash', 'card', 'upi', 'bank_transfer', 'other', 'deposit', 'online'));

-- ------------------------------------------------------------------------------------------------ SMS and WhatsApp
-- R16-34: the provider's message id and its delivery receipts.
ALTER TABLE app.notifications ADD COLUMN provider_message_id text;
ALTER TABLE app.notifications ADD COLUMN delivery_status text
  CHECK (delivery_status IS NULL OR delivery_status IN ('sent', 'delivered', 'read', 'failed'));
ALTER TABLE app.notifications ADD COLUMN delivered_at timestamptz;
CREATE INDEX ix_notifications_provider_message ON app.notifications (provider_message_id) WHERE provider_message_id IS NOT NULL;

-- ------------------------------------------------------------------------------------------------ entitlements
INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('feature.module.api', '{"enabled": false}', 'API clients and webhooks (Phase 16C; Enterprise plan and Hospital option)')
ON CONFLICT (key) DO NOTHING;
INSERT INTO platform.plan_entitlements (plan_version_id, key, value)
SELECT v.id, 'feature.module.api', '{"enabled": true}'::jsonb
  FROM platform.plan_versions v JOIN platform.plans p ON p.id = v.plan_id
 WHERE p.code = 'enterprise'
ON CONFLICT (plan_version_id, key) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON app.integration_credentials, app.webhook_subscriptions, app.webhook_deliveries,
  app.payment_links TO app_user, platform_user;
GRANT SELECT, INSERT, UPDATE ON platform.integration_credentials, platform.api_clients TO platform_user;
