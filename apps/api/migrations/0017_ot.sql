-- Phase 15B: operation theatre (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md §7–§9). Theatres, anaesthesia types and the
-- pre-operative checklist (hospital-defined), surgery requests and bookings without overlaps (OT-02), the checklist
-- and consent gate (OT-01), operation notes and anaesthesia records as clinical documents (OT-03), consumables and
-- implants from an OT store, OT and package charges.

-- ---------------------------------------------------------------------------------------------- set-up (R15-20)
CREATE TABLE app.theatres (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES app.organizations (id),
  branch_id    uuid NOT NULL,
  code         text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,19}$'),
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  -- Theatre charge posted when a surgery in this theatre is completed (R15-26).
  service_id   uuid,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  version      integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_theatres_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_theatres_service FOREIGN KEY (tenant_id, service_id) REFERENCES app.services (tenant_id, id)
);
CREATE UNIQUE INDEX ux_theatres_tenant_id_id ON app.theatres (tenant_id, id);
CREATE UNIQUE INDEX ux_theatres_code ON app.theatres (tenant_id, branch_id, lower(code));
SELECT app.enable_tenant_rls('app.theatres');

-- The hospital's own list (none shipped). An anaesthesia type may name the anaesthesia service charged with it.
CREATE TABLE app.anaesthesia_types (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES app.organizations (id),
  code         text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,19}$'),
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  service_id   uuid,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  version      integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_anaesthesia_types_service FOREIGN KEY (tenant_id, service_id) REFERENCES app.services (tenant_id, id)
);
CREATE UNIQUE INDEX ux_anaesthesia_types_tenant_id_id ON app.anaesthesia_types (tenant_id, id);
CREATE UNIQUE INDEX ux_anaesthesia_types_code ON app.anaesthesia_types (tenant_id, lower(code));
SELECT app.enable_tenant_rls('app.anaesthesia_types');

-- Pre-operative checklist (R15-23): the hospital's own items, each mandatory or optional (none shipped).
CREATE TABLE app.ot_checklist_items (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  label         text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 200),
  sort_order    integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 999),
  is_mandatory  boolean NOT NULL DEFAULT true,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  version       integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_ot_checklist_items_tenant_id_id ON app.ot_checklist_items (tenant_id, id);
SELECT app.enable_tenant_rls('app.ot_checklist_items');

-- Packages (R15-26): a service of kind `package` and the services it includes, with the quantity included (null =
-- any quantity). Rules are entered by the hospital; items are deactivated, never deleted.
CREATE TABLE app.package_items (
  id                  uuid PRIMARY KEY,
  tenant_id           uuid NOT NULL REFERENCES app.organizations (id),
  package_service_id  uuid NOT NULL,
  service_id          uuid NOT NULL,
  quantity            integer CHECK (quantity IS NULL OR quantity BETWEEN 1 AND 1000),
  is_active           boolean NOT NULL DEFAULT true,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid,
  CONSTRAINT ck_package_items_self CHECK (package_service_id <> service_id),
  CONSTRAINT fk_package_items_package FOREIGN KEY (tenant_id, package_service_id)
    REFERENCES app.services (tenant_id, id),
  CONSTRAINT fk_package_items_service FOREIGN KEY (tenant_id, service_id) REFERENCES app.services (tenant_id, id)
);
CREATE UNIQUE INDEX ux_package_items ON app.package_items (tenant_id, package_service_id, service_id);
SELECT app.enable_tenant_rls('app.package_items');

-- ---------------------------------------------------------------------------------------------- surgeries (R15-21 … R15-24)
CREATE TABLE app.surgeries (
  id                    uuid PRIMARY KEY,
  tenant_id             uuid NOT NULL REFERENCES app.organizations (id),
  number                text NOT NULL,
  hospital_id           uuid NOT NULL,
  branch_id             uuid NOT NULL,
  encounter_id          uuid NOT NULL,
  patient_id            uuid NOT NULL,
  -- The procedure: a service of kind `procedure`, or free text.
  procedure_service_id  uuid,
  procedure_name        text NOT NULL CHECK (length(btrim(procedure_name)) BETWEEN 1 AND 200),
  side                  text NOT NULL CHECK (side IN ('left', 'right', 'bilateral', 'not_applicable')),
  urgency               text NOT NULL CHECK (urgency IN ('elective', 'urgent', 'emergency')),
  planned_minutes       integer NOT NULL CHECK (planned_minutes BETWEEN 5 AND 1440),
  surgeon_id            uuid NOT NULL,
  assistant_id          uuid,
  anaesthetist_id       uuid,
  anaesthesia_type_id   uuid,
  package_service_id    uuid,
  notes                 text CHECK (notes IS NULL OR length(notes) <= 2000),
  status                text NOT NULL DEFAULT 'requested'
                          CHECK (status IN ('requested', 'scheduled', 'in_progress', 'completed', 'cancelled')),
  theatre_id            uuid,
  scheduled_start       timestamptz,
  scheduled_end         timestamptz,
  -- Consent (P15-4): the hospital's own signed form was obtained; an optional scanned copy.
  consent_at            timestamptz,
  consent_by            uuid,
  consent_document_id   uuid,
  -- Intra-operative times (R15-24).
  in_theatre_at         timestamptz,
  anaesthesia_start_at  timestamptz,
  incision_at           timestamptz,
  closure_at            timestamptz,
  out_of_theatre_at     timestamptz,
  started_at            timestamptz,
  started_by            uuid,
  completed_at          timestamptz,
  completed_by          uuid,
  cancel_reason         text CHECK (cancel_reason IS NULL OR length(btrim(cancel_reason)) BETWEEN 3 AND 500),
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid,
  version               integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_surgeries_booking CHECK (
    (theatre_id IS NULL) = (scheduled_start IS NULL) AND (scheduled_start IS NULL) = (scheduled_end IS NULL)
    AND (scheduled_end IS NULL OR scheduled_end > scheduled_start)),
  CONSTRAINT ck_surgeries_booked CHECK (status NOT IN ('scheduled', 'in_progress', 'completed') OR theatre_id IS NOT NULL),
  CONSTRAINT ck_surgeries_started CHECK ((status IN ('in_progress', 'completed')) = (started_at IS NOT NULL)),
  CONSTRAINT ck_surgeries_started_consent CHECK (started_at IS NULL OR consent_at IS NOT NULL),
  CONSTRAINT ck_surgeries_completed CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
  CONSTRAINT ck_surgeries_cancelled CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL)),
  CONSTRAINT ck_surgeries_team CHECK (assistant_id IS NULL OR assistant_id <> surgeon_id),
  CONSTRAINT fk_surgeries_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_surgeries_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_surgeries_encounter FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_surgeries_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_surgeries_procedure FOREIGN KEY (tenant_id, procedure_service_id)
    REFERENCES app.services (tenant_id, id),
  CONSTRAINT fk_surgeries_package FOREIGN KEY (tenant_id, package_service_id) REFERENCES app.services (tenant_id, id),
  CONSTRAINT fk_surgeries_anaesthesia FOREIGN KEY (tenant_id, anaesthesia_type_id)
    REFERENCES app.anaesthesia_types (tenant_id, id),
  CONSTRAINT fk_surgeries_theatre FOREIGN KEY (tenant_id, theatre_id) REFERENCES app.theatres (tenant_id, id),
  CONSTRAINT fk_surgeries_consent_document FOREIGN KEY (tenant_id, consent_document_id)
    REFERENCES app.patient_documents (tenant_id, id)
);
CREATE UNIQUE INDEX ux_surgeries_tenant_id_id ON app.surgeries (tenant_id, id);
CREATE UNIQUE INDEX ux_surgeries_number ON app.surgeries (tenant_id, number);
CREATE INDEX ix_surgeries_encounter ON app.surgeries (tenant_id, encounter_id);
CREATE INDEX ix_surgeries_patient ON app.surgeries (tenant_id, patient_id);
CREATE INDEX ix_surgeries_theatre ON app.surgeries (tenant_id, theatre_id, scheduled_start)
  WHERE status IN ('scheduled', 'in_progress');
CREATE INDEX ix_surgeries_branch ON app.surgeries (tenant_id, branch_id, status);
SELECT app.enable_tenant_rls('app.surgeries');
-- A completed or cancelled surgery is final; a patient merge still moves it.
CREATE TRIGGER trg_surgeries_final BEFORE UPDATE OR DELETE ON app.surgeries
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('completed,cancelled', 'patient_id');

CREATE TABLE app.surgery_events (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES app.organizations (id),
  surgery_id   uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('requested', 'updated', 'scheduled', 'rescheduled', 'checklist',
                 'consent', 'started', 'times', 'completed', 'cancelled')),
  details      jsonb NOT NULL DEFAULT '{}',
  reason       text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 3 AND 500),
  recorded_at  timestamptz NOT NULL DEFAULT now(),
  recorded_by  uuid,
  CONSTRAINT fk_surgery_events_surgery FOREIGN KEY (tenant_id, surgery_id) REFERENCES app.surgeries (tenant_id, id)
);
CREATE INDEX ix_surgery_events_surgery ON app.surgery_events (tenant_id, surgery_id, recorded_at);
SELECT app.enable_tenant_rls('app.surgery_events');

-- Checklist items done for a surgery (label and mandatory flag as they were); once each.
CREATE TABLE app.surgery_checklist (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  surgery_id    uuid NOT NULL,
  item_id       uuid NOT NULL,
  label         text NOT NULL,
  is_mandatory  boolean NOT NULL,
  note          text CHECK (note IS NULL OR length(note) <= 500),
  done_at       timestamptz NOT NULL DEFAULT now(),
  done_by       uuid NOT NULL,
  CONSTRAINT fk_surgery_checklist_surgery FOREIGN KEY (tenant_id, surgery_id) REFERENCES app.surgeries (tenant_id, id),
  CONSTRAINT fk_surgery_checklist_item FOREIGN KEY (tenant_id, item_id) REFERENCES app.ot_checklist_items (tenant_id, id)
);
CREATE UNIQUE INDEX ux_surgery_checklist ON app.surgery_checklist (tenant_id, surgery_id, item_id);
SELECT app.enable_tenant_rls('app.surgery_checklist');

-- Charges posted for a surgery at completion (R15-26), with whether the package covered them.
CREATE TABLE app.surgery_charges (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  surgery_id     uuid NOT NULL,
  charge_id      uuid NOT NULL,
  role           text NOT NULL CHECK (role IN ('package', 'theatre', 'procedure', 'anaesthesia', 'other')),
  in_package     boolean NOT NULL DEFAULT false,
  CONSTRAINT fk_surgery_charges_surgery FOREIGN KEY (tenant_id, surgery_id) REFERENCES app.surgeries (tenant_id, id),
  CONSTRAINT fk_surgery_charges_charge FOREIGN KEY (tenant_id, charge_id) REFERENCES app.charges (tenant_id, id)
);
CREATE UNIQUE INDEX ux_surgery_charges ON app.surgery_charges (tenant_id, charge_id);
CREATE INDEX ix_surgery_charges_surgery ON app.surgery_charges (tenant_id, surgery_id);
SELECT app.enable_tenant_rls('app.surgery_charges');

-- ---------------------------------------------------------------------------------------------- consumables (R15-25)
CREATE TABLE app.ot_supplies (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  number        text NOT NULL,
  hospital_id   uuid NOT NULL,
  branch_id     uuid NOT NULL,
  store_id      uuid NOT NULL,
  surgery_id    uuid NOT NULL,
  encounter_id  uuid NOT NULL,
  patient_id    uuid NOT NULL,
  issued_at     timestamptz NOT NULL DEFAULT now(),
  issued_by     uuid NOT NULL,
  CONSTRAINT fk_ot_supplies_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_ot_supplies_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_ot_supplies_store FOREIGN KEY (tenant_id, store_id) REFERENCES app.stores (tenant_id, id),
  CONSTRAINT fk_ot_supplies_surgery FOREIGN KEY (tenant_id, surgery_id) REFERENCES app.surgeries (tenant_id, id),
  CONSTRAINT fk_ot_supplies_encounter FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_ot_supplies_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id)
);
CREATE UNIQUE INDEX ux_ot_supplies_tenant_id_id ON app.ot_supplies (tenant_id, id);
CREATE UNIQUE INDEX ux_ot_supplies_number ON app.ot_supplies (tenant_id, number);
CREATE INDEX ix_ot_supplies_surgery ON app.ot_supplies (tenant_id, surgery_id);
CREATE INDEX ix_ot_supplies_patient ON app.ot_supplies (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.ot_supplies');
CREATE TRIGGER trg_ot_supplies_once BEFORE UPDATE OR DELETE ON app.ot_supplies
  FOR EACH ROW EXECUTE FUNCTION app.allow_once('patient_id');

-- One line per batch issued; implants carry their serial number (and the batch).
CREATE TABLE app.ot_supply_lines (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  supply_id      uuid NOT NULL,
  line_no        integer NOT NULL CHECK (line_no > 0),
  medicine_id    uuid NOT NULL,
  batch_id       uuid NOT NULL,
  quantity       integer NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  mrp_minor      bigint NOT NULL CHECK (mrp_minor >= 0),
  tax_rate_bp    integer NOT NULL CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  is_implant     boolean NOT NULL DEFAULT false,
  serial_number  text CHECK (serial_number IS NULL OR length(btrim(serial_number)) BETWEEN 1 AND 100),
  charge_id      uuid NOT NULL,
  CONSTRAINT ck_ot_supply_lines_implant CHECK (NOT is_implant OR (serial_number IS NOT NULL AND quantity = 1)),
  CONSTRAINT fk_ot_supply_lines_supply FOREIGN KEY (tenant_id, supply_id) REFERENCES app.ot_supplies (tenant_id, id),
  CONSTRAINT fk_ot_supply_lines_medicine FOREIGN KEY (tenant_id, medicine_id) REFERENCES app.medicines (tenant_id, id),
  CONSTRAINT fk_ot_supply_lines_batch FOREIGN KEY (tenant_id, batch_id) REFERENCES app.stock_batches (tenant_id, id),
  CONSTRAINT fk_ot_supply_lines_charge FOREIGN KEY (tenant_id, charge_id) REFERENCES app.charges (tenant_id, id)
);
CREATE UNIQUE INDEX ux_ot_supply_lines_tenant_id_id ON app.ot_supply_lines (tenant_id, id);
CREATE UNIQUE INDEX ux_ot_supply_lines_line ON app.ot_supply_lines (tenant_id, supply_id, line_no);
SELECT app.enable_tenant_rls('app.ot_supply_lines');

CREATE TABLE app.ot_supply_returns (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES app.organizations (id),
  surgery_id      uuid NOT NULL,
  supply_line_id  uuid NOT NULL,
  quantity        integer NOT NULL CHECK (quantity > 0),
  reason          text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  charge_id       uuid,
  returned_at     timestamptz NOT NULL DEFAULT now(),
  returned_by     uuid NOT NULL,
  CONSTRAINT fk_ot_supply_returns_surgery FOREIGN KEY (tenant_id, surgery_id) REFERENCES app.surgeries (tenant_id, id),
  CONSTRAINT fk_ot_supply_returns_line FOREIGN KEY (tenant_id, supply_line_id)
    REFERENCES app.ot_supply_lines (tenant_id, id),
  CONSTRAINT fk_ot_supply_returns_charge FOREIGN KEY (tenant_id, charge_id) REFERENCES app.charges (tenant_id, id)
);
CREATE INDEX ix_ot_supply_returns_line ON app.ot_supply_returns (tenant_id, supply_line_id, returned_at);
SELECT app.enable_tenant_rls('app.ot_supply_returns');

ALTER TABLE app.stock_movements DROP CONSTRAINT stock_movements_kind_check;
ALTER TABLE app.stock_movements ADD CONSTRAINT stock_movements_kind_check CHECK (kind IN ('receipt', 'sale',
  'sale_return', 'purchase_return', 'adjustment', 'write_off', 'ward_issue', 'ward_return', 'ot_issue', 'ot_return'));
ALTER TABLE app.stock_movements DROP CONSTRAINT ck_stock_movements_sign;
ALTER TABLE app.stock_movements ADD CONSTRAINT ck_stock_movements_sign CHECK (
  (kind IN ('receipt', 'sale_return', 'ward_return', 'ot_return') AND quantity > 0)
  OR (kind IN ('sale', 'purchase_return', 'write_off', 'ward_issue', 'ot_issue') AND quantity < 0)
  OR kind = 'adjustment');
ALTER TABLE app.stock_movements DROP CONSTRAINT stock_movements_ref_type_check;
ALTER TABLE app.stock_movements ADD CONSTRAINT stock_movements_ref_type_check CHECK (ref_type IN ('goods_receipt',
  'bill', 'credit_note', 'purchase_return', 'stock_adjustment', 'ward_supply', 'ward_return', 'ot_supply', 'ot_return'));

-- ---------------------------------------------------------------------------------------------- charges (R15-26)
-- Origin `ot`: theatre, procedure, anaesthesia and package charges posted when a surgery is completed. A service
-- included in the surgery's package is posted at zero.
ALTER TABLE app.charges DROP CONSTRAINT charges_origin_check;
ALTER TABLE app.charges ADD CONSTRAINT charges_origin_check
  CHECK (origin IN ('consultation', 'manual', 'order', 'bed', 'medicine', 'ot'));

-- ---------------------------------------------------------------------------------------------- clinical documents (R15-24, OT-03)
ALTER TABLE app.clinical_documents DROP CONSTRAINT clinical_documents_kind_check;
ALTER TABLE app.clinical_documents ADD CONSTRAINT clinical_documents_kind_check
  CHECK (kind IN ('vitals', 'consultation_note', 'template_note', 'diagnosis', 'prescription', 'progress_note',
    'discharge_summary', 'operation_note', 'anaesthesia_record'));
-- One current operation note and anaesthesia record per surgery (the surgery is named in the content).
CREATE UNIQUE INDEX ux_clinical_documents_surgery ON app.clinical_documents (tenant_id, kind, (content ->> 'surgeryId'))
  WHERE kind IN ('operation_note', 'anaesthesia_record') AND status IN ('draft', 'final');

-- ---------------------------------------------------------------------------------------------- entitlement (R15-27)
INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('feature.module.ot', '{"enabled": true}', 'Operation theatre (Phase 15B)')
ON CONFLICT (key) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON app.theatres, app.anaesthesia_types, app.ot_checklist_items, app.package_items,
  app.surgeries, app.ot_supplies TO app_user, platform_user;
GRANT SELECT, INSERT ON app.surgery_events, app.surgery_checklist, app.surgery_charges, app.ot_supply_lines,
  app.ot_supply_returns TO app_user, platform_user;
