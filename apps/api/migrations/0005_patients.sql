-- Phase 07: patient management (docs/phases/PHASE_07_PATIENTS.md).
-- Patients and everything recorded about them are never deleted (PT-02): no DELETE grant on any patient table
-- (contacts, coverages and identifiers are deactivated instead). Only draft privacy notices may be deleted.

CREATE UNIQUE INDEX ux_medicines_tenant_id_id ON app.medicines (tenant_id, id);

CREATE TABLE app.patients (
  id                      uuid PRIMARY KEY,
  tenant_id               uuid NOT NULL REFERENCES app.organizations (id),
  uhid                    text NOT NULL,
  registration_branch_id  uuid NOT NULL,
  status                  text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'merged')),
  merged_into_id          uuid,
  name                    text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  is_unknown              boolean NOT NULL DEFAULT false,
  sex                     text NOT NULL CHECK (sex IN ('male', 'female', 'other', 'unknown')),
  birth_date              date,
  birth_date_estimated    boolean NOT NULL DEFAULT false,
  mobile                  text,
  alternate_mobile        text,
  email                   text,
  address                 jsonb,
  blood_group             text CHECK (blood_group IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-')),
  marital_status          text CHECK (marital_status IN ('single', 'married', 'divorced', 'widowed', 'separated', 'other')),
  occupation              text,
  preferred_language      text,
  category_id             uuid,
  allergy_status          text NOT NULL DEFAULT 'unknown' CHECK (allergy_status IN ('unknown', 'none_known', 'has_allergies')),
  notes                   text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  created_by              uuid,
  updated_at              timestamptz NOT NULL DEFAULT now(),
  updated_by              uuid,
  version                 integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_patients_birth CHECK (is_unknown OR birth_date IS NOT NULL),
  CONSTRAINT ck_patients_merged CHECK ((status = 'merged') = (merged_into_id IS NOT NULL)),
  CONSTRAINT fk_patients_branch FOREIGN KEY (tenant_id, registration_branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_patients_category FOREIGN KEY (tenant_id, category_id) REFERENCES app.patient_categories (tenant_id, id)
);
CREATE UNIQUE INDEX ux_patients_tenant_id_id ON app.patients (tenant_id, id);
CREATE UNIQUE INDEX ux_patients_uhid ON app.patients (tenant_id, uhid);
ALTER TABLE app.patients ADD CONSTRAINT fk_patients_merged_into
  FOREIGN KEY (tenant_id, merged_into_id) REFERENCES app.patients (tenant_id, id);
CREATE INDEX ix_patients_name_trgm ON app.patients USING gin (lower(name) gin_trgm_ops);
CREATE INDEX ix_patients_mobile ON app.patients (tenant_id, mobile);
CREATE INDEX ix_patients_alternate_mobile ON app.patients (tenant_id, alternate_mobile);
SELECT app.enable_tenant_rls('app.patients');
-- UHID never changes (PT-01).
CREATE FUNCTION app.patients_uhid_immutable() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.uhid IS DISTINCT FROM OLD.uhid OR NEW.registration_branch_id IS DISTINCT FROM OLD.registration_branch_id THEN
    RAISE EXCEPTION 'UHID and registration branch cannot change' USING ERRCODE = 'P0001', HINT = 'immutable_record';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_patients_uhid_immutable BEFORE UPDATE ON app.patients
  FOR EACH ROW EXECUTE FUNCTION app.patients_uhid_immutable();

CREATE TABLE app.patient_identifiers (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES app.organizations (id),
  patient_id  uuid NOT NULL,
  type        text NOT NULL CHECK (type IN ('abha_number', 'abha_address', 'passport', 'voter_id', 'driving_licence', 'pan', 'other')),
  value       text NOT NULL CHECK (length(btrim(value)) BETWEEN 1 AND 100),
  label       text,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  version     integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_patient_identifiers_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id)
);
CREATE UNIQUE INDEX ux_patient_identifiers_active ON app.patient_identifiers (tenant_id, type, upper(value)) WHERE is_active;
CREATE INDEX ix_patient_identifiers_patient ON app.patient_identifiers (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.patient_identifiers');

CREATE TABLE app.patient_contacts (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  patient_id    uuid NOT NULL,
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  relationship  text NOT NULL,
  mobile        text,
  email         text,
  address       text,
  is_emergency  boolean NOT NULL DEFAULT false,
  is_guardian   boolean NOT NULL DEFAULT false,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  version       integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_patient_contacts_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id)
);
CREATE INDEX ix_patient_contacts_patient ON app.patient_contacts (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.patient_contacts');

CREATE TABLE app.patient_coverages (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES app.organizations (id),
  patient_id      uuid NOT NULL,
  payer_name      text NOT NULL CHECK (length(btrim(payer_name)) BETWEEN 1 AND 200),
  plan_name       text,
  policy_number   text,
  member_id       text,
  valid_from      date,
  valid_to        date,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid,
  version         integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_patient_coverages_dates CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from),
  CONSTRAINT fk_patient_coverages_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id)
);
CREATE INDEX ix_patient_coverages_patient ON app.patient_coverages (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.patient_coverages');

-- Clinical summary entries (PT-06): corrected by editing or marked entered_in_error, never deleted.
CREATE TABLE app.patient_allergies (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  patient_id    uuid NOT NULL,
  category      text NOT NULL CHECK (category IN ('medication', 'food', 'environment', 'other')),
  substance     text NOT NULL CHECK (length(btrim(substance)) BETWEEN 1 AND 200),
  medicine_id   uuid,
  reaction      text,
  severity      text CHECK (severity IN ('mild', 'moderate', 'severe')),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'entered_in_error')),
  note          text,
  error_reason  text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  version       integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_patient_allergies_error CHECK (status <> 'entered_in_error' OR error_reason IS NOT NULL),
  CONSTRAINT fk_patient_allergies_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_patient_allergies_medicine FOREIGN KEY (tenant_id, medicine_id) REFERENCES app.medicines (tenant_id, id)
);
CREATE INDEX ix_patient_allergies_patient ON app.patient_allergies (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.patient_allergies');
CREATE TRIGGER trg_patient_allergies_final BEFORE UPDATE OR DELETE ON app.patient_allergies
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('entered_in_error', 'patient_id');

CREATE TABLE app.patient_medications (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  patient_id    uuid NOT NULL,
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  medicine_id   uuid,
  dose          text,
  frequency     text,
  route         text,
  started_on    date,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'stopped', 'entered_in_error')),
  note          text,
  error_reason  text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  version       integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_patient_medications_error CHECK (status <> 'entered_in_error' OR error_reason IS NOT NULL),
  CONSTRAINT fk_patient_medications_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_patient_medications_medicine FOREIGN KEY (tenant_id, medicine_id) REFERENCES app.medicines (tenant_id, id)
);
CREATE INDEX ix_patient_medications_patient ON app.patient_medications (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.patient_medications');
CREATE TRIGGER trg_patient_medications_final BEFORE UPDATE OR DELETE ON app.patient_medications
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('entered_in_error', 'patient_id');

CREATE TABLE app.patient_history (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  patient_id    uuid NOT NULL,
  category      text NOT NULL CHECK (category IN ('medical', 'surgical', 'family', 'social', 'other')),
  description   text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 2000),
  code_system   text,
  code          text,
  onset         text,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'resolved', 'entered_in_error')),
  error_reason  text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  version       integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_patient_history_error CHECK (status <> 'entered_in_error' OR error_reason IS NOT NULL),
  CONSTRAINT fk_patient_history_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id)
);
CREATE INDEX ix_patient_history_patient ON app.patient_history (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.patient_history');
CREATE TRIGGER trg_patient_history_final BEFORE UPDATE OR DELETE ON app.patient_history
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('entered_in_error', 'patient_id');

-- Privacy notice (PT-08): versions are immutable once published; one published version at a time.
CREATE TABLE app.privacy_notices (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  number        integer NOT NULL,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
  language      text NOT NULL DEFAULT 'en',
  title         text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  body          text NOT NULL CHECK (length(body) BETWEEN 1 AND 50000),
  published_at  timestamptz,
  published_by  uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  version       integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_privacy_notices_tenant_id_id ON app.privacy_notices (tenant_id, id);
CREATE UNIQUE INDEX ux_privacy_notices_number ON app.privacy_notices (tenant_id, number);
CREATE UNIQUE INDEX ux_privacy_notices_one_draft ON app.privacy_notices (tenant_id) WHERE status = 'draft';
CREATE UNIQUE INDEX ux_privacy_notices_one_published ON app.privacy_notices (tenant_id) WHERE status = 'published';
SELECT app.enable_tenant_rls('app.privacy_notices');
CREATE TRIGGER trg_privacy_notices_final BEFORE UPDATE OR DELETE ON app.privacy_notices
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('published,retired', 'status');

-- Consent records are append-only; only a merge may move them to the survivor.
CREATE TABLE app.patient_consents (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES app.organizations (id),
  patient_id         uuid NOT NULL,
  privacy_notice_id  uuid NOT NULL,
  decision           text NOT NULL CHECK (decision IN ('accepted', 'declined', 'withdrawn')),
  given_by           text NOT NULL CHECK (given_by IN ('patient', 'guardian', 'representative')),
  given_by_name      text,
  method             text NOT NULL CHECK (method IN ('verbal', 'signed_paper', 'electronic')),
  branch_id          uuid NOT NULL,
  note               text,
  status             text NOT NULL DEFAULT 'recorded' CHECK (status = 'recorded'),
  recorded_at        timestamptz NOT NULL DEFAULT now(),
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid,
  version            integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_patient_consents_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_patient_consents_notice FOREIGN KEY (tenant_id, privacy_notice_id) REFERENCES app.privacy_notices (tenant_id, id),
  CONSTRAINT fk_patient_consents_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
CREATE INDEX ix_patient_consents_patient ON app.patient_consents (tenant_id, patient_id, recorded_at);
SELECT app.enable_tenant_rls('app.patient_consents');
CREATE TRIGGER trg_patient_consents_final BEFORE UPDATE OR DELETE ON app.patient_consents
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('recorded', 'patient_id');

-- Documents (PT-07): the file is immutable; entered_in_error hides it from default lists and keeps the file.
CREATE TABLE app.patient_documents (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  patient_id     uuid NOT NULL,
  hospital_id    uuid NOT NULL,
  branch_id      uuid NOT NULL,
  category       text NOT NULL CHECK (category IN ('id_proof', 'referral', 'prior_record', 'lab_report', 'imaging', 'prescription', 'insurance', 'consent_form', 'other')),
  title          text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  document_date  date,
  file_name      text NOT NULL,
  content_type   text NOT NULL CHECK (content_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  size_bytes     bigint NOT NULL CHECK (size_bytes > 0),
  sha256         text NOT NULL,
  storage_key    text NOT NULL,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'entered_in_error')),
  error_reason   text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  version        integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_patient_documents_error CHECK (status <> 'entered_in_error' OR error_reason IS NOT NULL),
  CONSTRAINT fk_patient_documents_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_patient_documents_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_patient_documents_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
CREATE UNIQUE INDEX ux_patient_documents_storage_key ON app.patient_documents (storage_key);
CREATE INDEX ix_patient_documents_patient ON app.patient_documents (tenant_id, patient_id, created_at);
SELECT app.enable_tenant_rls('app.patient_documents');
CREATE TRIGGER trg_patient_documents_final BEFORE UPDATE OR DELETE ON app.patient_documents
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('active,entered_in_error', 'patient_id,status,error_reason');

-- Merges (PT-09): what moved is recorded so that unmerge moves exactly those rows back.
CREATE TABLE app.patient_merges (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  survivor_id      uuid NOT NULL,
  merged_id        uuid NOT NULL,
  reason           text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 1000),
  moved            jsonb NOT NULL DEFAULT '{}'::jsonb,
  status           text NOT NULL DEFAULT 'merged' CHECK (status IN ('merged', 'unmerged')),
  unmerged_at      timestamptz,
  unmerged_by      uuid,
  unmerge_reason   text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  version          integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_patient_merges_distinct CHECK (survivor_id <> merged_id),
  CONSTRAINT fk_patient_merges_survivor FOREIGN KEY (tenant_id, survivor_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_patient_merges_merged FOREIGN KEY (tenant_id, merged_id) REFERENCES app.patients (tenant_id, id)
);
CREATE UNIQUE INDEX ux_patient_merges_active ON app.patient_merges (tenant_id, merged_id) WHERE status = 'merged';
CREATE INDEX ix_patient_merges_survivor ON app.patient_merges (tenant_id, survivor_id);
SELECT app.enable_tenant_rls('app.patient_merges');
CREATE TRIGGER trg_patient_merges_final BEFORE UPDATE OR DELETE ON app.patient_merges
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('unmerged', '');

GRANT SELECT, INSERT, UPDATE ON app.patients, app.patient_identifiers, app.patient_contacts, app.patient_coverages,
  app.patient_allergies, app.patient_medications, app.patient_history, app.privacy_notices, app.patient_consents,
  app.patient_documents, app.patient_merges TO app_user, platform_user;
GRANT DELETE ON app.privacy_notices TO app_user, platform_user;
