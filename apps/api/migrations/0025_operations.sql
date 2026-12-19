-- Phase 16E: operations integrations (docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md §9).

-- ------------------------------------------------------------------------------------------------ accounting (R16-50)
-- The organization's ledger names for each account the export posts to (defaults apply when none is saved).
CREATE TABLE app.accounting_ledgers (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES app.organizations (id),
  key         text NOT NULL CHECK (key ~ '^[a-z][a-z_]{1,40}$'),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid
);
CREATE UNIQUE INDEX ux_accounting_ledgers_key ON app.accounting_ledgers (tenant_id, key);
SELECT app.enable_tenant_rls('app.accounting_ledgers');

-- Insert-only log of exports: the period and format exported, by whom; a period can be exported again (OP-01: the
-- export changes none of the records it exports).
CREATE TABLE app.accounting_exports (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  hospital_id   uuid,
  date_from     date NOT NULL,
  date_to       date NOT NULL,
  format        text NOT NULL CHECK (format IN ('tally', 'csv')),
  vouchers      integer NOT NULL CHECK (vouchers >= 0),
  totals        jsonb NOT NULL,
  exported_at   timestamptz NOT NULL DEFAULT now(),
  exported_by   uuid,
  CONSTRAINT ck_accounting_exports_range CHECK (date_to >= date_from AND date_to - date_from <= 366)
);
CREATE INDEX ix_accounting_exports_at ON app.accounting_exports (tenant_id, exported_at);
SELECT app.enable_tenant_rls('app.accounting_exports');

-- ------------------------------------------------------------------------------------------------ bank files (R16-51)
ALTER TABLE app.vendors ADD COLUMN bank_account_enc text;
ALTER TABLE app.vendors ADD COLUMN bank_account_last4 text CHECK (bank_account_last4 IS NULL OR bank_account_last4 ~ '^[0-9]{4}$');
ALTER TABLE app.vendors ADD COLUMN bank_ifsc text CHECK (bank_ifsc IS NULL OR bank_ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$');
ALTER TABLE app.vendors ADD CONSTRAINT ck_vendors_bank CHECK ((bank_account_enc IS NULL) = (bank_account_last4 IS NULL));

-- Insert-only log of bank payment files made (bank accounts are decrypted only into the file).
CREATE TABLE app.bank_files (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES app.organizations (id),
  kind               text NOT NULL CHECK (kind IN ('payroll', 'vendor')),
  payroll_run_id     uuid,
  goods_receipt_ids  uuid[] NOT NULL DEFAULT '{}',
  rows               integer NOT NULL CHECK (rows >= 0),
  total_minor        bigint NOT NULL CHECK (total_minor >= 0),
  skipped            integer NOT NULL DEFAULT 0 CHECK (skipped >= 0),
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  CONSTRAINT ck_bank_files_subject CHECK ((kind = 'payroll') = (payroll_run_id IS NOT NULL)),
  CONSTRAINT fk_bank_files_run FOREIGN KEY (tenant_id, payroll_run_id) REFERENCES app.payroll_runs (tenant_id, id)
);
CREATE INDEX ix_bank_files_created ON app.bank_files (tenant_id, created_at);
SELECT app.enable_tenant_rls('app.bank_files');

-- ------------------------------------------------------------------------------------------------ biometric devices (R16-52)
-- A device at a branch pushes punches with its own key (shown once, kept as a SHA-256 hash; matched by prefix in the
-- platform schema before any tenant context, like API clients).
CREATE TABLE platform.biometric_devices (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  branch_id     uuid NOT NULL,
  code          text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 100),
  key_prefix    text NOT NULL CHECK (length(key_prefix) = 12),
  key_hash      text NOT NULL,
  is_active     boolean NOT NULL DEFAULT true,
  last_seen_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  version       integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_biometric_devices_prefix ON platform.biometric_devices (key_prefix);
CREATE UNIQUE INDEX ux_biometric_devices_code ON platform.biometric_devices (tenant_id, code);
GRANT SELECT, INSERT, UPDATE ON platform.biometric_devices TO platform_user;

-- Insert-only log of punches; OP-02: a punch of someone not employed that day is refused and logged.
CREATE TABLE app.biometric_punches (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  device_id        uuid NOT NULL,
  employee_number  text NOT NULL CHECK (length(employee_number) BETWEEN 1 AND 40),
  employee_id      uuid,
  punched_at       timestamptz NOT NULL,
  work_date        date,
  outcome          text NOT NULL CHECK (outcome IN ('accepted', 'refused', 'duplicate')),
  reason           text CHECK (reason IS NULL OR length(reason) <= 200),
  received_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_biometric_punches_accepted CHECK ((outcome = 'accepted') = (employee_id IS NOT NULL AND work_date IS NOT NULL))
);
CREATE INDEX ix_biometric_punches_day ON app.biometric_punches (tenant_id, employee_id, work_date) WHERE outcome = 'accepted';
CREATE INDEX ix_biometric_punches_device ON app.biometric_punches (tenant_id, device_id, received_at);
SELECT app.enable_tenant_rls('app.biometric_punches');

ALTER TABLE app.attendance DROP CONSTRAINT attendance_source_check;
ALTER TABLE app.attendance ADD CONSTRAINT attendance_source_check CHECK (source IN ('manual', 'import', 'device'));

-- ------------------------------------------------------------------------------------------------ barcodes (R16-53)
-- A manufacturer's barcode (GTIN/EAN) on a medicine or general item, scanned at counters and stores.
ALTER TABLE app.medicines ADD COLUMN barcode text CHECK (barcode IS NULL OR barcode ~ '^[0-9A-Za-z-]{4,40}$');
CREATE UNIQUE INDEX ux_medicines_barcode ON app.medicines (tenant_id, barcode) WHERE barcode IS NOT NULL;

-- ------------------------------------------------------------------------------------------------ discharge summaries (R16-54)
-- Each sending of a signed discharge summary to the patient (email, WhatsApp), insert-only.
CREATE TABLE app.discharge_summary_shares (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  admission_id  uuid NOT NULL,
  document_id   uuid NOT NULL,
  channel       text NOT NULL CHECK (channel IN ('email', 'whatsapp')),
  recipient     text NOT NULL CHECK (length(recipient) BETWEEN 3 AND 254),
  shared_at     timestamptz NOT NULL DEFAULT now(),
  shared_by     uuid,
  CONSTRAINT fk_discharge_summary_shares_admission FOREIGN KEY (tenant_id, admission_id)
    REFERENCES app.admissions (tenant_id, id)
);
CREATE INDEX ix_discharge_summary_shares_admission ON app.discharge_summary_shares (tenant_id, admission_id);
SELECT app.enable_tenant_rls('app.discharge_summary_shares');

GRANT SELECT, INSERT, UPDATE ON app.accounting_ledgers TO app_user, platform_user;
GRANT SELECT, INSERT ON app.accounting_exports, app.bank_files, app.biometric_punches, app.discharge_summary_shares
  TO app_user, platform_user;
