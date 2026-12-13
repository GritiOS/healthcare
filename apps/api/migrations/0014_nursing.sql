-- Phase 14B: nursing and inpatient medication (docs/phases/PHASE_14_IPD_NURSING.md §8–§10). Medication orders are
-- stopped, never edited; administrations, intake and output and nursing notes are never edited or deleted, only
-- marked entered in error once (NU-01 to NU-03). Ward supplies and returns are insert-only documents.

-- Allows an UPDATE only when every column outside TG_ARGV is unchanged and the first column in TG_ARGV goes from
-- NULL to a value (a one-time change such as stopping an order or marking an entry in error). Never DELETE.
CREATE OR REPLACE FUNCTION app.allow_once() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  allowed text[] := TG_ARGV;
  rest_old jsonb;
  rest_new jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  rest_old := to_jsonb(OLD) - allowed;
  rest_new := to_jsonb(NEW) - allowed;
  -- A patient merge moves rows to the surviving patient.
  IF to_jsonb(NEW) - 'patient_id' = to_jsonb(OLD) - 'patient_id' THEN
    RETURN NEW;
  END IF;
  IF rest_new IS DISTINCT FROM rest_old
     OR to_jsonb(OLD) -> allowed[1] <> 'null'::jsonb
     OR to_jsonb(NEW) -> allowed[1] = 'null'::jsonb THEN
    RAISE EXCEPTION '% rows can only change once (%)', TG_TABLE_NAME, allowed[1] USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------------------------- frequencies (R14-20)
-- Organization master: a frequency and the local administration times it maps to.
CREATE TABLE app.medication_frequencies (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES app.organizations (id),
  code        text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,19}$'),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  times       text[] NOT NULL CHECK (cardinality(times) BETWEEN 1 AND 24),
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  version     integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_medication_frequencies_tenant_id_id ON app.medication_frequencies (tenant_id, id);
CREATE UNIQUE INDEX ux_medication_frequencies_code ON app.medication_frequencies (tenant_id, lower(code));
SELECT app.enable_tenant_rls('app.medication_frequencies');

-- ---------------------------------------------------------------------------------------------- medication orders (R14-20)
CREATE TABLE app.medication_orders (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES app.organizations (id),
  hospital_id        uuid NOT NULL,
  branch_id          uuid NOT NULL,
  admission_id       uuid NOT NULL,
  encounter_id       uuid NOT NULL,
  patient_id         uuid NOT NULL,
  medicine_id        uuid,
  medicine_name      text NOT NULL CHECK (length(btrim(medicine_name)) BETWEEN 1 AND 200),
  dose               text NOT NULL CHECK (length(btrim(dose)) BETWEEN 1 AND 60),
  route              text NOT NULL CHECK (length(btrim(route)) BETWEEN 1 AND 40),
  frequency_id       uuid,
  prn                boolean NOT NULL DEFAULT false,
  prn_indication     text CHECK (prn_indication IS NULL OR length(btrim(prn_indication)) BETWEEN 1 AND 200),
  start_at           timestamptz NOT NULL,
  end_at             timestamptz,
  instructions       text CHECK (instructions IS NULL OR length(instructions) <= 500),
  replaces_order_id  uuid,
  ordered_by         uuid NOT NULL,
  stopped_at         timestamptz,
  stopped_by         uuid,
  stop_reason        text CHECK (stop_reason IS NULL OR length(btrim(stop_reason)) BETWEEN 3 AND 500),
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_medication_orders_schedule CHECK (prn OR frequency_id IS NOT NULL),
  CONSTRAINT ck_medication_orders_prn CHECK (prn = (prn_indication IS NOT NULL)),
  CONSTRAINT ck_medication_orders_period CHECK (end_at IS NULL OR end_at > start_at),
  CONSTRAINT ck_medication_orders_stop CHECK ((stopped_at IS NULL) = (stop_reason IS NULL)),
  CONSTRAINT fk_medication_orders_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_medication_orders_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_medication_orders_admission FOREIGN KEY (tenant_id, admission_id) REFERENCES app.admissions (tenant_id, id),
  CONSTRAINT fk_medication_orders_encounter FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_medication_orders_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_medication_orders_medicine FOREIGN KEY (tenant_id, medicine_id) REFERENCES app.medicines (tenant_id, id),
  CONSTRAINT fk_medication_orders_frequency FOREIGN KEY (tenant_id, frequency_id) REFERENCES app.medication_frequencies (tenant_id, id),
  CONSTRAINT fk_medication_orders_doctor FOREIGN KEY (tenant_id, ordered_by) REFERENCES app.memberships (tenant_id, id)
);
CREATE UNIQUE INDEX ux_medication_orders_tenant_id_id ON app.medication_orders (tenant_id, id);
ALTER TABLE app.medication_orders ADD CONSTRAINT fk_medication_orders_replaces
  FOREIGN KEY (tenant_id, replaces_order_id) REFERENCES app.medication_orders (tenant_id, id);
CREATE INDEX ix_medication_orders_admission ON app.medication_orders (tenant_id, admission_id, start_at);
CREATE INDEX ix_medication_orders_patient ON app.medication_orders (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.medication_orders');
CREATE TRIGGER trg_medication_orders_once BEFORE UPDATE OR DELETE ON app.medication_orders
  FOR EACH ROW EXECUTE FUNCTION app.allow_once('stopped_at', 'stopped_by', 'stop_reason');

-- ---------------------------------------------------------------------------------------------- administrations (R14-21, NU-01)
CREATE TABLE app.medication_administrations (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  admission_id   uuid NOT NULL,
  order_id       uuid NOT NULL,
  -- The scheduled dose this records; null for an as-needed (PRN) dose.
  scheduled_at   timestamptz,
  outcome        text NOT NULL CHECK (outcome IN ('given', 'held', 'refused', 'omitted')),
  actual_at      timestamptz NOT NULL,
  recorded_at    timestamptz NOT NULL DEFAULT now(),
  dose           text CHECK (dose IS NULL OR length(btrim(dose)) BETWEEN 1 AND 60),
  batch_id       uuid,
  reason         text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 3 AND 500),
  late_minutes   integer CHECK (late_minutes IS NULL OR late_minutes > 0),
  recorded_by    uuid NOT NULL,
  error_at       timestamptz,
  error_by       uuid,
  error_reason   text CHECK (error_reason IS NULL OR length(btrim(error_reason)) BETWEEN 3 AND 500),
  CONSTRAINT ck_medication_administrations_given CHECK ((outcome = 'given') = (dose IS NOT NULL)),
  CONSTRAINT ck_medication_administrations_reason CHECK (outcome = 'given' OR reason IS NOT NULL),
  CONSTRAINT ck_medication_administrations_prn CHECK (scheduled_at IS NOT NULL OR outcome = 'given'),
  CONSTRAINT ck_medication_administrations_error CHECK ((error_at IS NULL) = (error_reason IS NULL)),
  CONSTRAINT fk_medication_administrations_admission FOREIGN KEY (tenant_id, admission_id) REFERENCES app.admissions (tenant_id, id),
  CONSTRAINT fk_medication_administrations_order FOREIGN KEY (tenant_id, order_id) REFERENCES app.medication_orders (tenant_id, id),
  CONSTRAINT fk_medication_administrations_batch FOREIGN KEY (tenant_id, batch_id) REFERENCES app.stock_batches (tenant_id, id)
);
-- One current record per scheduled dose.
CREATE UNIQUE INDEX ux_medication_administrations_dose ON app.medication_administrations (tenant_id, order_id, scheduled_at)
  WHERE scheduled_at IS NOT NULL AND error_at IS NULL;
CREATE INDEX ix_medication_administrations_admission ON app.medication_administrations (tenant_id, admission_id, actual_at);
SELECT app.enable_tenant_rls('app.medication_administrations');
CREATE TRIGGER trg_medication_administrations_once BEFORE UPDATE OR DELETE ON app.medication_administrations
  FOR EACH ROW EXECUTE FUNCTION app.allow_once('error_at', 'error_by', 'error_reason');

-- ---------------------------------------------------------------------------------------------- ward supply (R14-22)
CREATE TABLE app.ward_supplies (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  number        text NOT NULL,
  hospital_id   uuid NOT NULL,
  branch_id     uuid NOT NULL,
  store_id      uuid NOT NULL,
  admission_id  uuid NOT NULL,
  encounter_id  uuid NOT NULL,
  patient_id    uuid NOT NULL,
  issued_at     timestamptz NOT NULL DEFAULT now(),
  issued_by     uuid NOT NULL,
  CONSTRAINT fk_ward_supplies_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_ward_supplies_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_ward_supplies_store FOREIGN KEY (tenant_id, store_id) REFERENCES app.stores (tenant_id, id),
  CONSTRAINT fk_ward_supplies_admission FOREIGN KEY (tenant_id, admission_id) REFERENCES app.admissions (tenant_id, id),
  CONSTRAINT fk_ward_supplies_encounter FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_ward_supplies_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id)
);
CREATE UNIQUE INDEX ux_ward_supplies_tenant_id_id ON app.ward_supplies (tenant_id, id);
CREATE UNIQUE INDEX ux_ward_supplies_number ON app.ward_supplies (tenant_id, number);
CREATE INDEX ix_ward_supplies_admission ON app.ward_supplies (tenant_id, admission_id);
CREATE INDEX ix_ward_supplies_patient ON app.ward_supplies (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.ward_supplies');
-- Insert-only; a patient merge still moves the patient.
CREATE TRIGGER trg_ward_supplies_once BEFORE UPDATE OR DELETE ON app.ward_supplies
  FOR EACH ROW EXECUTE FUNCTION app.allow_once('patient_id');

CREATE TABLE app.ward_supply_lines (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  supply_id     uuid NOT NULL,
  line_no       integer NOT NULL CHECK (line_no > 0),
  order_id      uuid NOT NULL,
  medicine_id   uuid NOT NULL,
  batch_id      uuid NOT NULL,
  quantity      integer NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  mrp_minor     bigint NOT NULL CHECK (mrp_minor >= 0),
  tax_rate_bp   integer NOT NULL CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  charge_id     uuid NOT NULL,
  CONSTRAINT fk_ward_supply_lines_supply FOREIGN KEY (tenant_id, supply_id) REFERENCES app.ward_supplies (tenant_id, id),
  CONSTRAINT fk_ward_supply_lines_order FOREIGN KEY (tenant_id, order_id) REFERENCES app.medication_orders (tenant_id, id),
  CONSTRAINT fk_ward_supply_lines_medicine FOREIGN KEY (tenant_id, medicine_id) REFERENCES app.medicines (tenant_id, id),
  CONSTRAINT fk_ward_supply_lines_batch FOREIGN KEY (tenant_id, batch_id) REFERENCES app.stock_batches (tenant_id, id),
  CONSTRAINT fk_ward_supply_lines_charge FOREIGN KEY (tenant_id, charge_id) REFERENCES app.charges (tenant_id, id)
);
CREATE UNIQUE INDEX ux_ward_supply_lines_tenant_id_id ON app.ward_supply_lines (tenant_id, id);
CREATE UNIQUE INDEX ux_ward_supply_lines_line ON app.ward_supply_lines (tenant_id, supply_id, line_no);
CREATE INDEX ix_ward_supply_lines_order ON app.ward_supply_lines (tenant_id, order_id);
SELECT app.enable_tenant_rls('app.ward_supply_lines');

-- A return of unused units to the store: the line's current charge is cancelled and one for the units kept posted.
CREATE TABLE app.ward_supply_returns (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES app.organizations (id),
  admission_id       uuid NOT NULL,
  supply_line_id     uuid NOT NULL,
  quantity           integer NOT NULL CHECK (quantity > 0),
  reason             text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  charge_id          uuid,
  returned_at        timestamptz NOT NULL DEFAULT now(),
  returned_by        uuid NOT NULL,
  CONSTRAINT fk_ward_supply_returns_admission FOREIGN KEY (tenant_id, admission_id) REFERENCES app.admissions (tenant_id, id),
  CONSTRAINT fk_ward_supply_returns_line FOREIGN KEY (tenant_id, supply_line_id) REFERENCES app.ward_supply_lines (tenant_id, id),
  CONSTRAINT fk_ward_supply_returns_charge FOREIGN KEY (tenant_id, charge_id) REFERENCES app.charges (tenant_id, id)
);
CREATE INDEX ix_ward_supply_returns_line ON app.ward_supply_returns (tenant_id, supply_line_id, returned_at);
SELECT app.enable_tenant_rls('app.ward_supply_returns');

ALTER TABLE app.stock_movements DROP CONSTRAINT stock_movements_kind_check;
ALTER TABLE app.stock_movements ADD CONSTRAINT stock_movements_kind_check CHECK (kind IN ('receipt', 'sale',
  'sale_return', 'purchase_return', 'adjustment', 'write_off', 'ward_issue', 'ward_return'));
ALTER TABLE app.stock_movements DROP CONSTRAINT ck_stock_movements_sign;
ALTER TABLE app.stock_movements ADD CONSTRAINT ck_stock_movements_sign CHECK (
  (kind IN ('receipt', 'sale_return', 'ward_return') AND quantity > 0)
  OR (kind IN ('sale', 'purchase_return', 'write_off', 'ward_issue') AND quantity < 0)
  OR kind = 'adjustment');
ALTER TABLE app.stock_movements DROP CONSTRAINT stock_movements_ref_type_check;
ALTER TABLE app.stock_movements ADD CONSTRAINT stock_movements_ref_type_check CHECK (ref_type IN ('goods_receipt',
  'bill', 'credit_note', 'purchase_return', 'stock_adjustment', 'ward_supply', 'ward_return'));

-- Medicine charges (R14-22): at MRP with the tax included, so the amount is the taxable value worked back.
ALTER TABLE app.charges DROP CONSTRAINT charges_origin_check;
ALTER TABLE app.charges ADD CONSTRAINT charges_origin_check
  CHECK (origin IN ('consultation', 'manual', 'order', 'bed', 'medicine'));
ALTER TABLE app.charges ALTER COLUMN service_id DROP NOT NULL;
ALTER TABLE app.charges ADD COLUMN medicine_id uuid;
ALTER TABLE app.charges ADD CONSTRAINT fk_charges_medicine
  FOREIGN KEY (tenant_id, medicine_id) REFERENCES app.medicines (tenant_id, id);
ALTER TABLE app.charges ADD CONSTRAINT ck_charges_item CHECK (
  (origin = 'medicine') = (medicine_id IS NOT NULL) AND (origin = 'medicine') = (service_id IS NULL));
ALTER TABLE app.charges DROP CONSTRAINT ck_charges_amount;
ALTER TABLE app.charges ADD CONSTRAINT ck_charges_amount CHECK (
  CASE WHEN origin = 'medicine' THEN amount_minor + tax_minor = unit_price_minor * quantity
       ELSE amount_minor = unit_price_minor * quantity END);

-- ---------------------------------------------------------------------------------------------- nursing charting (R14-23)
CREATE TABLE app.intake_output_entries (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  admission_id  uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('intake', 'output')),
  route         text NOT NULL CHECK (route IN ('oral', 'iv', 'tube', 'blood', 'urine', 'drain', 'vomit', 'stool',
                  'other')),
  volume_ml     integer NOT NULL CHECK (volume_ml BETWEEN 0 AND 10000),
  note          text CHECK (note IS NULL OR length(note) <= 300),
  actual_at     timestamptz NOT NULL,
  recorded_at   timestamptz NOT NULL DEFAULT now(),
  late_minutes  integer CHECK (late_minutes IS NULL OR late_minutes > 0),
  recorded_by   uuid NOT NULL,
  error_at      timestamptz,
  error_by      uuid,
  error_reason  text CHECK (error_reason IS NULL OR length(btrim(error_reason)) BETWEEN 3 AND 500),
  CONSTRAINT ck_intake_output_route CHECK (
    (kind = 'intake' AND route IN ('oral', 'iv', 'tube', 'blood', 'other'))
    OR (kind = 'output' AND route IN ('urine', 'drain', 'vomit', 'stool', 'tube', 'other'))),
  CONSTRAINT ck_intake_output_error CHECK ((error_at IS NULL) = (error_reason IS NULL)),
  CONSTRAINT fk_intake_output_admission FOREIGN KEY (tenant_id, admission_id) REFERENCES app.admissions (tenant_id, id)
);
CREATE INDEX ix_intake_output_admission ON app.intake_output_entries (tenant_id, admission_id, actual_at);
SELECT app.enable_tenant_rls('app.intake_output_entries');
CREATE TRIGGER trg_intake_output_once BEFORE UPDATE OR DELETE ON app.intake_output_entries
  FOR EACH ROW EXECUTE FUNCTION app.allow_once('error_at', 'error_by', 'error_reason');

CREATE TABLE app.nursing_notes (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  admission_id  uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('assessment', 'care_plan', 'note')),
  text          text NOT NULL CHECK (length(btrim(text)) BETWEEN 1 AND 10000),
  actual_at     timestamptz NOT NULL,
  recorded_at   timestamptz NOT NULL DEFAULT now(),
  late_minutes  integer CHECK (late_minutes IS NULL OR late_minutes > 0),
  recorded_by   uuid NOT NULL,
  error_at      timestamptz,
  error_by      uuid,
  error_reason  text CHECK (error_reason IS NULL OR length(btrim(error_reason)) BETWEEN 3 AND 500),
  CONSTRAINT ck_nursing_notes_error CHECK ((error_at IS NULL) = (error_reason IS NULL)),
  CONSTRAINT fk_nursing_notes_admission FOREIGN KEY (tenant_id, admission_id) REFERENCES app.admissions (tenant_id, id)
);
CREATE INDEX ix_nursing_notes_admission ON app.nursing_notes (tenant_id, admission_id, actual_at);
SELECT app.enable_tenant_rls('app.nursing_notes');
CREATE TRIGGER trg_nursing_notes_once BEFORE UPDATE OR DELETE ON app.nursing_notes
  FOR EACH ROW EXECUTE FUNCTION app.allow_once('error_at', 'error_by', 'error_reason');

-- Shift handover per ward (R14-23); several may be written for one shift.
CREATE TABLE app.ward_handovers (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES app.organizations (id),
  branch_id    uuid NOT NULL,
  ward_id      uuid NOT NULL,
  shift_date   date NOT NULL,
  shift        text NOT NULL CHECK (shift IN ('morning', 'evening', 'night')),
  note         text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 10000),
  written_at   timestamptz NOT NULL DEFAULT now(),
  written_by   uuid NOT NULL,
  CONSTRAINT fk_ward_handovers_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_ward_handovers_ward FOREIGN KEY (tenant_id, ward_id) REFERENCES app.wards (tenant_id, id)
);
CREATE INDEX ix_ward_handovers_ward ON app.ward_handovers (tenant_id, ward_id, written_at);
SELECT app.enable_tenant_rls('app.ward_handovers');

-- ---------------------------------------------------------------------------------------------- clearances (R14-25)
ALTER TABLE app.admissions ADD COLUMN pharmacy_cleared_at timestamptz;
ALTER TABLE app.admissions ADD COLUMN pharmacy_cleared_by uuid;
ALTER TABLE app.admission_events DROP CONSTRAINT admission_events_kind_check;
ALTER TABLE app.admission_events ADD CONSTRAINT admission_events_kind_check CHECK (kind IN ('admitted',
  'bed_assigned', 'bed_transfer', 'doctor_transfer', 'department_transfer', 'discharge_initiated',
  'discharge_revoked', 'due_allowed', 'discharged', 'cancelled', 'pharmacy_cleared'));

GRANT SELECT, INSERT, UPDATE ON app.medication_frequencies, app.medication_orders, app.medication_administrations,
  app.ward_supplies, app.intake_output_entries, app.nursing_notes TO app_user, platform_user;
GRANT SELECT, INSERT ON app.ward_supply_lines, app.ward_supply_returns, app.ward_handovers TO app_user, platform_user;
