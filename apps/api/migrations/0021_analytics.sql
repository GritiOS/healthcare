-- Phase 16A: scheduled dashboard reports (docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md R16-9, AN-03). The
-- dashboard itself reads the records of earlier phases and stores nothing.

CREATE TABLE app.report_schedules (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 100),
  scope_type     text NOT NULL CHECK (scope_type IN ('organization', 'hospital', 'branch')),
  -- The organization itself, a hospital or a branch.
  scope_id       uuid NOT NULL,
  frequency      text NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly')),
  recipients     text[] NOT NULL CHECK (cardinality(recipients) BETWEEN 1 AND 20),
  is_active      boolean NOT NULL DEFAULT true,
  next_run_at    timestamptz NOT NULL,
  last_sent_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  version        integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_report_schedules_scope CHECK (scope_type <> 'organization' OR scope_id = tenant_id)
);
CREATE UNIQUE INDEX ux_report_schedules_tenant_id_id ON app.report_schedules (tenant_id, id);
CREATE INDEX ix_report_schedules_due ON app.report_schedules (next_run_at) WHERE is_active;
SELECT app.enable_tenant_rls('app.report_schedules');

-- Insert-only log of what was sent; the summary and CSV are kept for the email and for the log.
CREATE TABLE app.report_sends (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  schedule_id   uuid NOT NULL,
  period_from   date NOT NULL,
  period_to     date NOT NULL,
  recipients    text[] NOT NULL,
  subject       text NOT NULL,
  summary       text NOT NULL,
  csv           text NOT NULL,
  sent_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_report_sends_period CHECK (period_to >= period_from),
  CONSTRAINT fk_report_sends_schedule FOREIGN KEY (tenant_id, schedule_id) REFERENCES app.report_schedules (tenant_id, id)
);
CREATE INDEX ix_report_sends_schedule ON app.report_sends (tenant_id, schedule_id, sent_at DESC);
SELECT app.enable_tenant_rls('app.report_sends');

INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('feature.module.analytics', '{"enabled": true}', 'Management dashboard, report library and scheduled reports (Phase 16A)')
ON CONFLICT (key) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON app.report_schedules TO app_user, platform_user;
GRANT SELECT, INSERT ON app.report_sends TO app_user, platform_user;
