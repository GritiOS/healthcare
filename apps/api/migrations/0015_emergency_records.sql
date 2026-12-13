-- Phase 14C: emergency and medical records (docs/phases/PHASE_14_IPD_NURSING.md §11–§13). An emergency visit is an
-- encounter of type 'emergency' plus an emergency case; nothing refuses it for billing, limits or subscription state
-- (ER-01). Emergency and medical-record events, deficiencies and release decisions are never deleted (MR-01).

-- ---------------------------------------------------------------------------------------------- encounters (R14-40)
ALTER TABLE app.encounters DROP CONSTRAINT encounters_type_check;
ALTER TABLE app.encounters ADD CONSTRAINT encounters_type_check CHECK (type IN ('opd', 'direct', 'ipd', 'emergency'));
-- OPD and IPD visits always have a doctor, direct visits never; an emergency visit gets one when a doctor takes it.
ALTER TABLE app.encounters DROP CONSTRAINT ck_encounters_doctor;
ALTER TABLE app.encounters ADD CONSTRAINT ck_encounters_doctor CHECK (
  CASE type
    WHEN 'direct' THEN doctor_membership_id IS NULL
    WHEN 'emergency' THEN true
    ELSE doctor_membership_id IS NOT NULL
  END);
ALTER TABLE app.encounters DROP CONSTRAINT encounters_source_check;
ALTER TABLE app.encounters ADD CONSTRAINT encounters_source_check
  CHECK (source IN ('appointment', 'walk_in', 'referral', 'direct', 'admission', 'emergency'));
ALTER TABLE app.encounters ADD CONSTRAINT ck_encounters_emergency_source
  CHECK ((type = 'emergency') = (source = 'emergency'));

-- ---------------------------------------------------------------------------------------------- wards and bays (R14-42)
-- Bays of the emergency department are beds of an emergency ward; they hold emergency cases, never admissions.
ALTER TABLE app.wards ADD COLUMN kind text NOT NULL DEFAULT 'inpatient' CHECK (kind IN ('inpatient', 'emergency'));

-- ---------------------------------------------------------------------------------------------- triage categories (R14-41)
-- Organization master: the hospital's own triage scale (no scale is shipped, CLN-10).
CREATE TABLE app.triage_categories (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES app.organizations (id),
  code            text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,19}$'),
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  colour          text NOT NULL CHECK (colour ~ '^#[0-9a-fA-F]{6}$'),
  sort_order      integer NOT NULL CHECK (sort_order BETWEEN 0 AND 99),
  target_minutes  integer NOT NULL CHECK (target_minutes BETWEEN 0 AND 1440),
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid,
  version         integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_triage_categories_tenant_id_id ON app.triage_categories (tenant_id, id);
CREATE UNIQUE INDEX ux_triage_categories_code ON app.triage_categories (tenant_id, lower(code));
SELECT app.enable_tenant_rls('app.triage_categories');

-- ---------------------------------------------------------------------------------------------- emergency cases (R14-40 to R14-44)
CREATE TABLE app.emergency_cases (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES app.organizations (id),
  hospital_id          uuid NOT NULL,
  branch_id            uuid NOT NULL,
  encounter_id         uuid NOT NULL,
  patient_id           uuid NOT NULL,
  arrival_mode         text NOT NULL CHECK (arrival_mode IN ('walk_in', 'ambulance', 'police', 'referred', 'other')),
  brought_by           text CHECK (brought_by IS NULL OR length(btrim(brought_by)) BETWEEN 1 AND 200),
  complaint            text NOT NULL CHECK (length(btrim(complaint)) BETWEEN 1 AND 500),
  arrived_at           timestamptz NOT NULL,
  status               text NOT NULL DEFAULT 'waiting'
                         CHECK (status IN ('waiting', 'triaged', 'under_treatment', 'awaiting_disposition', 'disposed',
                                           'cancelled')),
  triage_category_id   uuid,
  triaged_at           timestamptz,
  bay_id               uuid,
  -- MLC (R14-44, P14-2): what the hospital recorded; no statutory form is produced.
  is_mlc               boolean NOT NULL DEFAULT false,
  mlc_number           text CHECK (mlc_number IS NULL OR length(btrim(mlc_number)) BETWEEN 1 AND 40),
  police_station       text CHECK (police_station IS NULL OR length(btrim(police_station)) BETWEEN 1 AND 200),
  police_intimated_at  timestamptz,
  police_officer       text CHECK (police_officer IS NULL OR length(btrim(police_officer)) BETWEEN 1 AND 200),
  mlc_note             text CHECK (mlc_note IS NULL OR length(mlc_note) <= 2000),
  mlc_marked_at        timestamptz,
  mlc_marked_by        uuid,
  -- Disposition (R14-43): final.
  disposition          text CHECK (disposition IN ('admitted', 'referred', 'discharged', 'death', 'lama')),
  disposed_at          timestamptz,
  disposed_by          uuid,
  disposition_note     text CHECK (disposition_note IS NULL OR length(disposition_note) <= 2000),
  referred_to          text CHECK (referred_to IS NULL OR length(btrim(referred_to)) BETWEEN 1 AND 200),
  death_at             timestamptz,
  lama_acknowledged    boolean,
  admission_id         uuid,
  cancel_reason        text CHECK (cancel_reason IS NULL OR length(btrim(cancel_reason)) BETWEEN 3 AND 500),
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  updated_by           uuid,
  version              integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_emergency_cases_triage CHECK ((triage_category_id IS NULL) = (triaged_at IS NULL)),
  CONSTRAINT ck_emergency_cases_mlc CHECK (is_mlc = (mlc_marked_at IS NOT NULL)),
  CONSTRAINT ck_emergency_cases_disposed CHECK ((status = 'disposed') = (disposition IS NOT NULL)),
  CONSTRAINT ck_emergency_cases_disposed_at CHECK ((disposition IS NULL) = (disposed_at IS NULL)),
  CONSTRAINT ck_emergency_cases_referred CHECK ((disposition = 'referred') = (referred_to IS NOT NULL)),
  CONSTRAINT ck_emergency_cases_death CHECK ((disposition = 'death') = (death_at IS NOT NULL)),
  CONSTRAINT ck_emergency_cases_lama CHECK ((disposition = 'lama') = (lama_acknowledged IS NOT NULL)),
  CONSTRAINT ck_emergency_cases_admitted CHECK ((disposition = 'admitted') = (admission_id IS NOT NULL)),
  CONSTRAINT ck_emergency_cases_cancelled CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL)),
  CONSTRAINT ck_emergency_cases_bay CHECK (bay_id IS NULL OR status NOT IN ('disposed', 'cancelled')),
  CONSTRAINT fk_emergency_cases_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_emergency_cases_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_emergency_cases_encounter FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_emergency_cases_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_emergency_cases_triage FOREIGN KEY (tenant_id, triage_category_id)
    REFERENCES app.triage_categories (tenant_id, id),
  CONSTRAINT fk_emergency_cases_bay FOREIGN KEY (tenant_id, bay_id) REFERENCES app.beds (tenant_id, id),
  CONSTRAINT fk_emergency_cases_admission FOREIGN KEY (tenant_id, admission_id) REFERENCES app.admissions (tenant_id, id)
);
CREATE UNIQUE INDEX ux_emergency_cases_tenant_id_id ON app.emergency_cases (tenant_id, id);
CREATE UNIQUE INDEX ux_emergency_cases_encounter ON app.emergency_cases (tenant_id, encounter_id);
CREATE UNIQUE INDEX ux_emergency_cases_bay ON app.emergency_cases (tenant_id, bay_id) WHERE bay_id IS NOT NULL;
CREATE INDEX ix_emergency_cases_board ON app.emergency_cases (tenant_id, branch_id, status, arrived_at);
CREATE INDEX ix_emergency_cases_patient ON app.emergency_cases (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.emergency_cases');

-- Insert-only history: registration, triage and re-triage, bay and doctor, status, MLC marking and amendments,
-- disposition, cancellation. MLC details live only in MLC events, shown to holders of `mlc:view`.
CREATE TABLE app.emergency_events (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES app.organizations (id),
  case_id     uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('registered', 'triaged', 'bay', 'doctor', 'status', 'mlc_marked',
                                            'mlc_amended', 'disposed', 'cancelled')),
  details     jsonb NOT NULL DEFAULT '{}',
  reason      text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 3 AND 500),
  recorded_at  timestamptz NOT NULL DEFAULT now(),
  recorded_by  uuid,
  CONSTRAINT fk_emergency_events_case FOREIGN KEY (tenant_id, case_id) REFERENCES app.emergency_cases (tenant_id, id)
);
CREATE INDEX ix_emergency_events_case ON app.emergency_events (tenant_id, case_id, recorded_at);
SELECT app.enable_tenant_rls('app.emergency_events');

-- A bay holds at most one case (occupied); like any bed it goes to cleaning when the case leaves.
ALTER TABLE app.beds ADD COLUMN current_case_id uuid;
ALTER TABLE app.beds ADD CONSTRAINT fk_beds_case FOREIGN KEY (tenant_id, current_case_id)
  REFERENCES app.emergency_cases (tenant_id, id);
ALTER TABLE app.beds DROP CONSTRAINT ck_beds_admission;
ALTER TABLE app.beds ADD CONSTRAINT ck_beds_admission CHECK (
  (status IN ('reserved', 'occupied')) = (current_admission_id IS NOT NULL OR current_case_id IS NOT NULL)
  AND (current_admission_id IS NULL OR current_case_id IS NULL));
CREATE UNIQUE INDEX ux_beds_case ON app.beds (tenant_id, current_case_id) WHERE current_case_id IS NOT NULL;

-- Admission from the emergency department (R14-43): the emergency visit is the source.
ALTER TABLE app.admissions DROP CONSTRAINT admissions_source_check;
ALTER TABLE app.admissions ADD CONSTRAINT admissions_source_check CHECK (source IN ('request', 'direct', 'emergency'));
ALTER TABLE app.admissions ADD CONSTRAINT ck_admissions_emergency
  CHECK (source <> 'emergency' OR source_encounter_id IS NOT NULL);

-- ---------------------------------------------------------------------------------------------- medical records (R14-45)
-- Per-branch checklist of a complete discharged file, configured by the hospital.
CREATE TABLE app.record_checklist_items (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES app.organizations (id),
  branch_id   uuid NOT NULL,
  label       text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 200),
  sort_order  integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 999),
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  version     integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_record_checklist_items_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
CREATE UNIQUE INDEX ux_record_checklist_items_tenant_id_id ON app.record_checklist_items (tenant_id, id);
SELECT app.enable_tenant_rls('app.record_checklist_items');

-- The medical-records review of a discharged admission: one per admission, made on first review.
CREATE TABLE app.record_files (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  branch_id      uuid NOT NULL,
  admission_id   uuid NOT NULL,
  patient_id     uuid NOT NULL,
  status         text NOT NULL DEFAULT 'incomplete' CHECK (status IN ('incomplete', 'complete')),
  -- Items checked: {itemId: {at, by}}; a file is complete when every active item is checked and no deficiency is open.
  checked        jsonb NOT NULL DEFAULT '{}',
  completed_at   timestamptz,
  completed_by   uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  version        integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_record_files_complete CHECK ((status = 'complete') = (completed_at IS NOT NULL)),
  CONSTRAINT fk_record_files_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_record_files_admission FOREIGN KEY (tenant_id, admission_id) REFERENCES app.admissions (tenant_id, id),
  CONSTRAINT fk_record_files_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id)
);
CREATE UNIQUE INDEX ux_record_files_tenant_id_id ON app.record_files (tenant_id, id);
CREATE UNIQUE INDEX ux_record_files_admission ON app.record_files (tenant_id, admission_id);
SELECT app.enable_tenant_rls('app.record_files');

-- A deficiency raised against the doctor responsible; resolved once, never deleted.
CREATE TABLE app.record_deficiencies (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  file_id          uuid NOT NULL,
  admission_id     uuid NOT NULL,
  patient_id       uuid NOT NULL,
  doctor_id        uuid NOT NULL,
  description      text NOT NULL CHECK (length(btrim(description)) BETWEEN 3 AND 500),
  raised_at        timestamptz NOT NULL DEFAULT now(),
  raised_by        uuid NOT NULL,
  resolved_at      timestamptz,
  resolved_by      uuid,
  resolution_note  text CHECK (resolution_note IS NULL OR length(btrim(resolution_note)) BETWEEN 3 AND 500),
  CONSTRAINT ck_record_deficiencies_resolved CHECK ((resolved_at IS NULL) = (resolution_note IS NULL)),
  CONSTRAINT fk_record_deficiencies_file FOREIGN KEY (tenant_id, file_id) REFERENCES app.record_files (tenant_id, id),
  CONSTRAINT fk_record_deficiencies_admission FOREIGN KEY (tenant_id, admission_id)
    REFERENCES app.admissions (tenant_id, id),
  CONSTRAINT fk_record_deficiencies_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_record_deficiencies_doctor FOREIGN KEY (tenant_id, doctor_id) REFERENCES app.memberships (tenant_id, id)
);
CREATE INDEX ix_record_deficiencies_file ON app.record_deficiencies (tenant_id, file_id);
CREATE INDEX ix_record_deficiencies_doctor ON app.record_deficiencies (tenant_id, doctor_id) WHERE resolved_at IS NULL;
SELECT app.enable_tenant_rls('app.record_deficiencies');
CREATE TRIGGER trg_record_deficiencies_once BEFORE UPDATE OR DELETE ON app.record_deficiencies
  FOR EACH ROW EXECUTE FUNCTION app.allow_once('resolved_at', 'resolved_by', 'resolution_note');

-- Record requests and the release-of-information log (MR-01): decided once, released or refused, never deleted.
CREATE TABLE app.record_requests (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  branch_id        uuid NOT NULL,
  patient_id       uuid NOT NULL,
  requester_name   text NOT NULL CHECK (length(btrim(requester_name)) BETWEEN 1 AND 200),
  requester_kind   text NOT NULL CHECK (requester_kind IN ('patient', 'relative', 'insurer', 'court', 'police',
                                                           'hospital', 'other')),
  purpose          text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 3 AND 500),
  items_requested  text NOT NULL CHECK (length(btrim(items_requested)) BETWEEN 1 AND 1000),
  requested_at     timestamptz NOT NULL DEFAULT now(),
  requested_by     uuid NOT NULL,
  decided_at       timestamptz,
  decided_by       uuid,
  decision         text CHECK (decision IN ('released', 'refused')),
  items_released   text CHECK (items_released IS NULL OR length(btrim(items_released)) BETWEEN 1 AND 1000),
  decision_note    text CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  CONSTRAINT ck_record_requests_decided CHECK ((decided_at IS NULL) = (decision IS NULL)),
  CONSTRAINT ck_record_requests_released CHECK ((decision = 'released') = (items_released IS NOT NULL)),
  CONSTRAINT ck_record_requests_refused CHECK (decision IS DISTINCT FROM 'refused' OR decision_note IS NOT NULL),
  CONSTRAINT fk_record_requests_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_record_requests_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id)
);
CREATE INDEX ix_record_requests_patient ON app.record_requests (tenant_id, patient_id, requested_at);
CREATE INDEX ix_record_requests_branch ON app.record_requests (tenant_id, branch_id, requested_at);
SELECT app.enable_tenant_rls('app.record_requests');
CREATE TRIGGER trg_record_requests_once BEFORE UPDATE OR DELETE ON app.record_requests
  FOR EACH ROW EXECUTE FUNCTION app.allow_once('decided_at', 'decided_by', 'decision', 'items_released',
                                               'decision_note');

-- Legal hold on a patient (R14-45): the records may not be merged away while it stands.
ALTER TABLE app.patients ADD COLUMN legal_hold_reason text
  CHECK (legal_hold_reason IS NULL OR length(btrim(legal_hold_reason)) BETWEEN 3 AND 500);
ALTER TABLE app.patients ADD COLUMN legal_hold_at timestamptz;
ALTER TABLE app.patients ADD COLUMN legal_hold_by uuid;
ALTER TABLE app.patients ADD CONSTRAINT ck_patients_legal_hold
  CHECK ((legal_hold_reason IS NULL) = (legal_hold_at IS NULL));

-- ---------------------------------------------------------------------------------------------- entitlement (R14-40)
INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('feature.module.emergency', '{"enabled": true}', 'Emergency department (Phase 14C)')
ON CONFLICT (key) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON app.triage_categories, app.emergency_cases, app.record_checklist_items,
  app.record_files, app.record_deficiencies, app.record_requests TO app_user, platform_user;
GRANT SELECT, INSERT ON app.emergency_events TO app_user, platform_user;
