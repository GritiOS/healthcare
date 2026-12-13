-- Phase 14A: wards, beds and IPD (docs/phases/PHASE_14_IPD_NURSING.md §4–§7). An admission is an encounter of type
-- 'ipd' plus an admission record. Bed stays, admission events and bed-day charges are never deleted; discharged and
-- cancelled admissions are final (IP-01 to IP-05).

-- ---------------------------------------------------------------------------------------------- encounters (R14-5)
ALTER TABLE app.encounters DROP CONSTRAINT encounters_type_check;
ALTER TABLE app.encounters ADD CONSTRAINT encounters_type_check CHECK (type IN ('opd', 'direct', 'ipd'));
ALTER TABLE app.encounters DROP CONSTRAINT ck_encounters_doctor;
ALTER TABLE app.encounters ADD CONSTRAINT ck_encounters_doctor
  CHECK ((type IN ('opd', 'ipd')) = (doctor_membership_id IS NOT NULL));
ALTER TABLE app.encounters DROP CONSTRAINT encounters_source_check;
ALTER TABLE app.encounters ADD CONSTRAINT encounters_source_check
  CHECK (source IN ('appointment', 'walk_in', 'referral', 'direct', 'admission'));
ALTER TABLE app.encounters ADD CONSTRAINT ck_encounters_admission_source
  CHECK ((type = 'ipd') = (source = 'admission'));
ALTER TABLE app.encounters ADD CONSTRAINT ck_encounters_ipd_department
  CHECK (type <> 'ipd' OR department_id IS NOT NULL);

-- ---------------------------------------------------------------------------------------------- clinical documents (R14-8, R14-10)
ALTER TABLE app.clinical_documents DROP CONSTRAINT clinical_documents_kind_check;
ALTER TABLE app.clinical_documents ADD CONSTRAINT clinical_documents_kind_check
  CHECK (kind IN ('vitals', 'consultation_note', 'template_note', 'diagnosis', 'prescription', 'progress_note',
                  'discharge_summary'));
DROP INDEX app.ux_clinical_documents_one_per_visit;
CREATE UNIQUE INDEX ux_clinical_documents_one_per_visit ON app.clinical_documents (tenant_id, encounter_id, kind)
  WHERE kind IN ('consultation_note', 'diagnosis', 'prescription', 'discharge_summary') AND status IN ('draft', 'final');

-- ---------------------------------------------------------------------------------------------- bed categories (R14-1)
CREATE TABLE app.bed_categories (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES app.organizations (id),
  code        text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  service_id  uuid NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  version     integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_bed_categories_service FOREIGN KEY (tenant_id, service_id) REFERENCES app.services (tenant_id, id)
);
CREATE UNIQUE INDEX ux_bed_categories_tenant_id_id ON app.bed_categories (tenant_id, id);
CREATE UNIQUE INDEX ux_bed_categories_code ON app.bed_categories (tenant_id, lower(code));
SELECT app.enable_tenant_rls('app.bed_categories');

-- ---------------------------------------------------------------------------------------------- wards and beds (R14-2, R14-3)
CREATE TABLE app.wards (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  hospital_id    uuid NOT NULL,
  branch_id      uuid NOT NULL,
  department_id  uuid,
  code           text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  version        integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_wards_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_wards_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_wards_department FOREIGN KEY (tenant_id, department_id) REFERENCES app.departments (tenant_id, id)
);
CREATE UNIQUE INDEX ux_wards_tenant_id_id ON app.wards (tenant_id, id);
CREATE UNIQUE INDEX ux_wards_code ON app.wards (tenant_id, branch_id, lower(code));
SELECT app.enable_tenant_rls('app.wards');

-- A bed holds at most one admission (reserved or occupied); occupied and cleaning come from admissions and discharges.
CREATE TABLE app.beds (
  id                     uuid PRIMARY KEY,
  tenant_id              uuid NOT NULL REFERENCES app.organizations (id),
  hospital_id            uuid NOT NULL,
  branch_id              uuid NOT NULL,
  ward_id                uuid NOT NULL,
  code                   text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
  room                   text CHECK (room IS NULL OR length(btrim(room)) BETWEEN 1 AND 40),
  category_id            uuid NOT NULL,
  status                 text NOT NULL DEFAULT 'available'
                           CHECK (status IN ('available', 'reserved', 'occupied', 'cleaning', 'blocked')),
  current_admission_id   uuid,
  block_reason           text CHECK (block_reason IS NULL OR length(btrim(block_reason)) BETWEEN 3 AND 500),
  is_active              boolean NOT NULL DEFAULT true,
  status_changed_at      timestamptz NOT NULL DEFAULT now(),
  created_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  updated_by             uuid,
  version                integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_beds_admission CHECK ((status IN ('reserved', 'occupied')) = (current_admission_id IS NOT NULL)),
  CONSTRAINT ck_beds_block CHECK ((status = 'blocked') = (block_reason IS NOT NULL)),
  CONSTRAINT ck_beds_inactive CHECK (is_active OR status IN ('available', 'blocked')),
  CONSTRAINT fk_beds_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_beds_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_beds_ward FOREIGN KEY (tenant_id, ward_id) REFERENCES app.wards (tenant_id, id),
  CONSTRAINT fk_beds_category FOREIGN KEY (tenant_id, category_id) REFERENCES app.bed_categories (tenant_id, id)
);
CREATE UNIQUE INDEX ux_beds_tenant_id_id ON app.beds (tenant_id, id);
CREATE UNIQUE INDEX ux_beds_code ON app.beds (tenant_id, ward_id, lower(code));
CREATE UNIQUE INDEX ux_beds_admission ON app.beds (tenant_id, current_admission_id) WHERE current_admission_id IS NOT NULL;
CREATE INDEX ix_beds_branch ON app.beds (tenant_id, branch_id, status);
SELECT app.enable_tenant_rls('app.beds');

-- ---------------------------------------------------------------------------------------------- admission requests (R14-4)
CREATE TABLE app.admission_requests (
  id                    uuid PRIMARY KEY,
  tenant_id             uuid NOT NULL REFERENCES app.organizations (id),
  hospital_id           uuid NOT NULL,
  branch_id             uuid NOT NULL,
  patient_id            uuid NOT NULL,
  encounter_id          uuid NOT NULL,
  requested_by          uuid NOT NULL,
  doctor_membership_id  uuid NOT NULL,
  department_id         uuid NOT NULL,
  bed_category_id       uuid,
  expected_date         date NOT NULL,
  reason                text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 1000),
  estimate_note         text CHECK (estimate_note IS NULL OR length(estimate_note) <= 1000),
  status                text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'admitted', 'cancelled')),
  admission_id          uuid,
  cancel_reason         text CHECK (cancel_reason IS NULL OR length(btrim(cancel_reason)) BETWEEN 3 AND 500),
  cancelled_at          timestamptz,
  cancelled_by          uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid,
  version               integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_admission_requests_admitted CHECK ((status = 'admitted') = (admission_id IS NOT NULL)),
  CONSTRAINT ck_admission_requests_cancel CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL)),
  CONSTRAINT fk_admission_requests_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_admission_requests_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_admission_requests_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_admission_requests_encounter FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_admission_requests_doctor FOREIGN KEY (tenant_id, doctor_membership_id) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_admission_requests_department FOREIGN KEY (tenant_id, department_id) REFERENCES app.departments (tenant_id, id),
  CONSTRAINT fk_admission_requests_category FOREIGN KEY (tenant_id, bed_category_id) REFERENCES app.bed_categories (tenant_id, id)
);
CREATE UNIQUE INDEX ux_admission_requests_tenant_id_id ON app.admission_requests (tenant_id, id);
-- One pending request per visit.
CREATE UNIQUE INDEX ux_admission_requests_open ON app.admission_requests (tenant_id, encounter_id) WHERE status = 'requested';
CREATE INDEX ix_admission_requests_branch ON app.admission_requests (tenant_id, branch_id, status);
CREATE INDEX ix_admission_requests_patient ON app.admission_requests (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.admission_requests');
CREATE TRIGGER trg_admission_requests_final BEFORE UPDATE OR DELETE ON app.admission_requests
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('admitted,cancelled', 'patient_id');

-- ---------------------------------------------------------------------------------------------- admissions (R14-5, R14-10 to R14-12)
CREATE TABLE app.admissions (
  id                       uuid PRIMARY KEY,
  tenant_id                uuid NOT NULL REFERENCES app.organizations (id),
  number                   text NOT NULL,
  hospital_id              uuid NOT NULL,
  branch_id                uuid NOT NULL,
  encounter_id             uuid NOT NULL,
  patient_id               uuid NOT NULL,
  request_id               uuid,
  source                   text NOT NULL CHECK (source IN ('request', 'direct')),
  source_encounter_id      uuid,
  admitting_doctor_id      uuid NOT NULL,
  admitted_at              timestamptz NOT NULL DEFAULT now(),
  expected_discharge_date  date,
  attendant_name           text CHECK (attendant_name IS NULL OR length(btrim(attendant_name)) BETWEEN 1 AND 120),
  attendant_relation       text CHECK (attendant_relation IS NULL OR length(btrim(attendant_relation)) BETWEEN 1 AND 60),
  attendant_phone          text CHECK (attendant_phone IS NULL OR length(attendant_phone) <= 20),
  consent_obtained         boolean NOT NULL,
  status                   text NOT NULL DEFAULT 'admitted'
                             CHECK (status IN ('admitted', 'discharge_initiated', 'discharged', 'cancelled')),
  discharge_type           text CHECK (discharge_type IS NULL OR discharge_type IN
                             ('normal', 'on_request', 'dama', 'referred', 'absconded', 'death')),
  discharge_initiated_at   timestamptz,
  discharge_initiated_by   uuid,
  expected_discharge_at    timestamptz,
  referred_to              text CHECK (referred_to IS NULL OR length(btrim(referred_to)) BETWEEN 1 AND 300),
  dama_acknowledged        boolean,
  death_at                 timestamptz,
  discharge_note           text CHECK (discharge_note IS NULL OR length(discharge_note) <= 1000),
  due_allowed_minor        bigint CHECK (due_allowed_minor IS NULL OR due_allowed_minor > 0),
  due_allowed_reason       text CHECK (due_allowed_reason IS NULL OR length(btrim(due_allowed_reason)) BETWEEN 3 AND 500),
  due_allowed_by           uuid,
  discharged_at            timestamptz,
  discharged_by            uuid,
  cancel_reason            text CHECK (cancel_reason IS NULL OR length(btrim(cancel_reason)) BETWEEN 3 AND 500),
  cancelled_at             timestamptz,
  cancelled_by             uuid,
  created_at               timestamptz NOT NULL DEFAULT now(),
  created_by               uuid,
  updated_at               timestamptz NOT NULL DEFAULT now(),
  updated_by               uuid,
  version                  integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_admissions_request CHECK ((source = 'request') = (request_id IS NOT NULL)),
  CONSTRAINT ck_admissions_discharge CHECK (
    (status IN ('admitted', 'cancelled')) = (discharge_type IS NULL AND discharge_initiated_at IS NULL)),
  CONSTRAINT ck_admissions_discharged CHECK ((status = 'discharged') = (discharged_at IS NOT NULL)),
  CONSTRAINT ck_admissions_referred CHECK ((discharge_type = 'referred') = (referred_to IS NOT NULL)),
  CONSTRAINT ck_admissions_dama CHECK (discharge_type IS DISTINCT FROM 'dama' OR dama_acknowledged IS NOT NULL),
  CONSTRAINT ck_admissions_death CHECK ((discharge_type = 'death') = (death_at IS NOT NULL)),
  CONSTRAINT ck_admissions_due CHECK ((due_allowed_minor IS NULL) = (due_allowed_reason IS NULL)),
  CONSTRAINT ck_admissions_cancel CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL)),
  CONSTRAINT fk_admissions_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_admissions_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_admissions_encounter FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_admissions_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_admissions_request FOREIGN KEY (tenant_id, request_id) REFERENCES app.admission_requests (tenant_id, id),
  CONSTRAINT fk_admissions_source_encounter FOREIGN KEY (tenant_id, source_encounter_id) REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_admissions_doctor FOREIGN KEY (tenant_id, admitting_doctor_id) REFERENCES app.memberships (tenant_id, id)
);
CREATE UNIQUE INDEX ux_admissions_tenant_id_id ON app.admissions (tenant_id, id);
CREATE UNIQUE INDEX ux_admissions_number ON app.admissions (tenant_id, number);
CREATE UNIQUE INDEX ux_admissions_encounter ON app.admissions (tenant_id, encounter_id);
-- IP-01: one open admission per patient per hospital.
CREATE UNIQUE INDEX ux_admissions_open ON app.admissions (tenant_id, hospital_id, patient_id)
  WHERE status IN ('admitted', 'discharge_initiated');
CREATE INDEX ix_admissions_branch ON app.admissions (tenant_id, branch_id, status);
CREATE INDEX ix_admissions_patient ON app.admissions (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.admissions');
CREATE TRIGGER trg_admissions_final BEFORE UPDATE OR DELETE ON app.admissions
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('discharged,cancelled', 'patient_id');

ALTER TABLE app.beds ADD CONSTRAINT fk_beds_admission
  FOREIGN KEY (tenant_id, current_admission_id) REFERENCES app.admissions (tenant_id, id);
ALTER TABLE app.admission_requests ADD CONSTRAINT fk_admission_requests_admission
  FOREIGN KEY (tenant_id, admission_id) REFERENCES app.admissions (tenant_id, id);

-- ---------------------------------------------------------------------------------------------- bed stays (R14-6, IP-02)
-- The bed an admission held from one time to another; the open stay has no end.
CREATE TABLE app.bed_stays (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  admission_id  uuid NOT NULL,
  bed_id        uuid NOT NULL,
  ward_id       uuid NOT NULL,
  category_id   uuid NOT NULL,
  from_at       timestamptz NOT NULL,
  to_at         timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  CONSTRAINT ck_bed_stays_period CHECK (to_at IS NULL OR to_at >= from_at),
  CONSTRAINT fk_bed_stays_admission FOREIGN KEY (tenant_id, admission_id) REFERENCES app.admissions (tenant_id, id),
  CONSTRAINT fk_bed_stays_bed FOREIGN KEY (tenant_id, bed_id) REFERENCES app.beds (tenant_id, id),
  CONSTRAINT fk_bed_stays_ward FOREIGN KEY (tenant_id, ward_id) REFERENCES app.wards (tenant_id, id),
  CONSTRAINT fk_bed_stays_category FOREIGN KEY (tenant_id, category_id) REFERENCES app.bed_categories (tenant_id, id)
);
CREATE UNIQUE INDEX ux_bed_stays_tenant_id_id ON app.bed_stays (tenant_id, id);
CREATE UNIQUE INDEX ux_bed_stays_open_admission ON app.bed_stays (tenant_id, admission_id) WHERE to_at IS NULL;
CREATE UNIQUE INDEX ux_bed_stays_open_bed ON app.bed_stays (tenant_id, bed_id) WHERE to_at IS NULL;
CREATE INDEX ix_bed_stays_admission ON app.bed_stays (tenant_id, admission_id, from_at);
CREATE INDEX ix_bed_stays_period ON app.bed_stays (tenant_id, from_at, to_at);
SELECT app.enable_tenant_rls('app.bed_stays');
-- A stay is only ever closed: its bed, ward, category and start never change.
CREATE OR REPLACE FUNCTION app.bed_stays_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'bed stays are never deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.admission_id, NEW.bed_id, NEW.ward_id, NEW.category_id, NEW.from_at)
     IS DISTINCT FROM (OLD.admission_id, OLD.bed_id, OLD.ward_id, OLD.category_id, OLD.from_at)
     OR OLD.to_at IS NOT NULL THEN
    RAISE EXCEPTION 'a bed stay can only be closed once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_bed_stays_guard BEFORE UPDATE OR DELETE ON app.bed_stays
  FOR EACH ROW EXECUTE FUNCTION app.bed_stays_guard();

-- ---------------------------------------------------------------------------------------------- admission events (R14-6, IP-04)
CREATE TABLE app.admission_events (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  admission_id  uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('admitted', 'bed_assigned', 'bed_transfer', 'doctor_transfer',
                  'department_transfer', 'discharge_initiated', 'discharge_revoked', 'due_allowed', 'discharged',
                  'cancelled')),
  at            timestamptz NOT NULL DEFAULT now(),
  details       jsonb NOT NULL DEFAULT '{}'::jsonb,
  reason        text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 3 AND 500),
  created_by    uuid,
  CONSTRAINT fk_admission_events_admission FOREIGN KEY (tenant_id, admission_id) REFERENCES app.admissions (tenant_id, id)
);
CREATE INDEX ix_admission_events_admission ON app.admission_events (tenant_id, admission_id, at);
SELECT app.enable_tenant_rls('app.admission_events');

-- ---------------------------------------------------------------------------------------------- bed-day charges (R14-7, IP-03)
CREATE TABLE app.bed_day_charges (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  admission_id  uuid NOT NULL,
  day           date NOT NULL,
  bed_stay_id   uuid NOT NULL,
  category_id   uuid NOT NULL,
  charge_id     uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  CONSTRAINT fk_bed_day_charges_admission FOREIGN KEY (tenant_id, admission_id) REFERENCES app.admissions (tenant_id, id),
  CONSTRAINT fk_bed_day_charges_stay FOREIGN KEY (tenant_id, bed_stay_id) REFERENCES app.bed_stays (tenant_id, id),
  CONSTRAINT fk_bed_day_charges_category FOREIGN KEY (tenant_id, category_id) REFERENCES app.bed_categories (tenant_id, id),
  CONSTRAINT fk_bed_day_charges_charge FOREIGN KEY (tenant_id, charge_id) REFERENCES app.charges (tenant_id, id)
);
CREATE UNIQUE INDEX ux_bed_day_charges_day ON app.bed_day_charges (tenant_id, admission_id, day);
CREATE UNIQUE INDEX ux_bed_day_charges_charge ON app.bed_day_charges (tenant_id, charge_id);
SELECT app.enable_tenant_rls('app.bed_day_charges');

ALTER TABLE app.charges DROP CONSTRAINT charges_origin_check;
ALTER TABLE app.charges ADD CONSTRAINT charges_origin_check CHECK (origin IN ('consultation', 'manual', 'order', 'bed'));

-- ---------------------------------------------------------------------------------------------- entitlement (R14-15, P14-4)
INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('feature.module.ipd', '{"enabled": true}', 'IPD, wards and beds (Phase 14)')
ON CONFLICT (key) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON app.bed_categories, app.wards, app.beds, app.admission_requests, app.admissions,
  app.bed_stays TO app_user, platform_user;
GRANT SELECT, INSERT ON app.admission_events, app.bed_day_charges TO app_user, platform_user;
