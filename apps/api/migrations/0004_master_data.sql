-- 0004 Master data: platform terminology (versioned code systems), specialties, department master, doctor profiles,
-- working hours, holidays, doctor availability, visit types, tax codes, billing categories, services, investigation
-- details, patient categories, tariffs, medicines, diagnosis terms, clinical templates. See docs/DATABASE_DESIGN.md §6.4.
-- No clinical content is seeded (MD-11).

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

-- ---------------------------------------------------------------------------
-- Platform terminology (global reference data; readable by every tenant)
-- ---------------------------------------------------------------------------
CREATE TABLE platform.code_systems (
  code         text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  name         text NOT NULL,
  description  text,
  licence_note text,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform.code_system_versions (
  id             uuid PRIMARY KEY,
  system_code    text NOT NULL REFERENCES platform.code_systems (code),
  label          text NOT NULL,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'superseded')),
  source_note    text,
  code_count     integer NOT NULL DEFAULT 0,
  published_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  version        integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_code_system_versions_label ON platform.code_system_versions (system_code, lower(label));
CREATE UNIQUE INDEX ux_code_system_versions_one_draft ON platform.code_system_versions (system_code) WHERE status = 'draft';
CREATE UNIQUE INDEX ux_code_system_versions_one_published ON platform.code_system_versions (system_code) WHERE status = 'published';

CREATE TABLE platform.codes (
  version_id   uuid NOT NULL REFERENCES platform.code_system_versions (id) ON DELETE CASCADE,
  code         text NOT NULL,
  display      text NOT NULL,
  parent_code  text,
  attributes   jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (version_id, code)
);
CREATE INDEX ix_codes_display_trgm ON platform.codes USING gin (display gin_trgm_ops);
CREATE INDEX ix_codes_code_prefix ON platform.codes (version_id, lower(code) text_pattern_ops);

-- Codes of published versions cannot change (MD-06).
CREATE FUNCTION platform.protect_published_codes() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  vid uuid := CASE WHEN TG_OP = 'INSERT' THEN NEW.version_id ELSE OLD.version_id END;
BEGIN
  IF (SELECT status FROM platform.code_system_versions WHERE id = vid) <> 'draft' THEN
    RAISE EXCEPTION 'codes of a published version cannot change' USING ERRCODE = 'P0001', HINT = 'immutable_record';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER trg_codes_immutable BEFORE INSERT OR UPDATE OR DELETE ON platform.codes
  FOR EACH ROW EXECUTE FUNCTION platform.protect_published_codes();

INSERT INTO platform.code_systems (code, name, description, licence_note) VALUES
  ('icd10', 'ICD-10', 'International Classification of Diseases, 10th revision (diagnoses).',
   'Import only from a source licensed for this use (WHO ICD-10 or an authorised national edition).'),
  ('drug_reference', 'Drug reference', 'National drug reference used to link the medicine formulary.',
   'Import only from a licensed drug database.');

GRANT SELECT ON platform.code_systems, platform.code_system_versions, platform.codes TO app_user, platform_user;
GRANT INSERT, UPDATE ON platform.code_system_versions TO platform_user;
GRANT INSERT, UPDATE, DELETE ON platform.codes TO platform_user;
GRANT DELETE ON platform.code_system_versions TO platform_user;

-- ---------------------------------------------------------------------------
-- Organization masters
-- ---------------------------------------------------------------------------
CREATE TABLE app.specialties (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES app.organizations (id),
  code        text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name        text NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  version     integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_specialties_tenant_id_id ON app.specialties (tenant_id, id);
CREATE UNIQUE INDEX ux_specialties_code ON app.specialties (tenant_id, lower(code));
SELECT app.enable_tenant_rls('app.specialties');

ALTER TABLE app.departments
  ADD COLUMN kind text NOT NULL DEFAULT 'clinical'
    CHECK (kind IN ('clinical', 'diagnostic', 'nursing', 'support', 'administrative')),
  ADD COLUMN specialty_id uuid,
  ADD COLUMN description text,
  ADD CONSTRAINT fk_departments_specialty FOREIGN KEY (tenant_id, specialty_id) REFERENCES app.specialties (tenant_id, id);

CREATE TABLE app.doctor_profiles (
  id                     uuid PRIMARY KEY,
  tenant_id              uuid NOT NULL,
  membership_id          uuid NOT NULL,
  registration_council   text,
  registration_number    text,
  qualifications         text,
  primary_specialty_id   uuid,
  consultation_minutes   integer NOT NULL DEFAULT 15 CHECK (consultation_minutes BETWEEN 5 AND 240),
  created_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  updated_by             uuid,
  version                integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_doctor_profiles_membership FOREIGN KEY (tenant_id, membership_id) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_doctor_profiles_specialty FOREIGN KEY (tenant_id, primary_specialty_id) REFERENCES app.specialties (tenant_id, id)
);
CREATE UNIQUE INDEX ux_doctor_profiles_membership ON app.doctor_profiles (tenant_id, membership_id);
CREATE UNIQUE INDEX ux_doctor_profiles_registration ON app.doctor_profiles (tenant_id, lower(registration_council), lower(registration_number))
  WHERE registration_number IS NOT NULL;
SELECT app.enable_tenant_rls('app.doctor_profiles');

CREATE TABLE app.doctor_specialties (
  tenant_id      uuid NOT NULL,
  membership_id  uuid NOT NULL,
  specialty_id   uuid NOT NULL,
  PRIMARY KEY (tenant_id, membership_id, specialty_id),
  CONSTRAINT fk_doctor_specialties_membership FOREIGN KEY (tenant_id, membership_id) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_doctor_specialties_specialty FOREIGN KEY (tenant_id, specialty_id) REFERENCES app.specialties (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.doctor_specialties');

CREATE TABLE app.doctor_departments (
  tenant_id      uuid NOT NULL,
  membership_id  uuid NOT NULL,
  department_id  uuid NOT NULL,
  PRIMARY KEY (tenant_id, membership_id, department_id),
  CONSTRAINT fk_doctor_departments_membership FOREIGN KEY (tenant_id, membership_id) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_doctor_departments_department FOREIGN KEY (tenant_id, department_id) REFERENCES app.departments (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.doctor_departments');

-- ---------------------------------------------------------------------------
-- Working hours, holidays, doctor availability
-- ---------------------------------------------------------------------------
CREATE TABLE app.branch_hours (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL,
  branch_id   uuid NOT NULL,
  weekday     smallint NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  opens_at    time NOT NULL,
  closes_at   time NOT NULL CHECK (closes_at > opens_at),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  CONSTRAINT fk_branch_hours_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
CREATE INDEX ix_branch_hours_branch ON app.branch_hours (tenant_id, branch_id, weekday);
SELECT app.enable_tenant_rls('app.branch_hours');

CREATE TABLE app.holidays (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL,
  branch_id   uuid NOT NULL,
  date        date NOT NULL,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  CONSTRAINT fk_holidays_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
CREATE UNIQUE INDEX ux_holidays_branch_date ON app.holidays (tenant_id, branch_id, date);
SELECT app.enable_tenant_rls('app.holidays');

CREATE TABLE app.doctor_availability (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL,
  membership_id  uuid NOT NULL,
  branch_id      uuid NOT NULL,
  weekday        smallint NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  starts_at      time NOT NULL,
  ends_at        time NOT NULL CHECK (ends_at > starts_at),
  slot_minutes   integer NOT NULL CHECK (slot_minutes BETWEEN 5 AND 240),
  valid_from     date NOT NULL,
  valid_to       date CHECK (valid_to IS NULL OR valid_to >= valid_from),
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  CONSTRAINT fk_doctor_availability_membership FOREIGN KEY (tenant_id, membership_id) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_doctor_availability_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
CREATE INDEX ix_doctor_availability_doctor ON app.doctor_availability (tenant_id, membership_id, weekday);
SELECT app.enable_tenant_rls('app.doctor_availability');

-- ---------------------------------------------------------------------------
-- Billing masters and tariffs
-- ---------------------------------------------------------------------------
CREATE TABLE app.tax_codes (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES app.organizations (id),
  code        text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name        text NOT NULL,
  rate_bp     integer NOT NULL CHECK (rate_bp BETWEEN 0 AND 10000),
  sac_hsn     text CHECK (sac_hsn IS NULL OR sac_hsn ~ '^[0-9]{4,8}$'),
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  version     integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_tax_codes_tenant_id_id ON app.tax_codes (tenant_id, id);
CREATE UNIQUE INDEX ux_tax_codes_code ON app.tax_codes (tenant_id, lower(code));
SELECT app.enable_tenant_rls('app.tax_codes');

CREATE TABLE app.service_categories (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES app.organizations (id),
  code        text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name        text NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  version     integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_service_categories_tenant_id_id ON app.service_categories (tenant_id, id);
CREATE UNIQUE INDEX ux_service_categories_code ON app.service_categories (tenant_id, lower(code));
SELECT app.enable_tenant_rls('app.service_categories');

CREATE TABLE app.services (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  code          text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name          text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('consultation', 'procedure', 'lab', 'radiology', 'bed', 'package', 'other')),
  category_id   uuid NOT NULL,
  tax_code_id   uuid,
  unit          text NOT NULL DEFAULT 'each',
  -- Investigation details (lab and radiology services); entered by the organization.
  sample_type       text,
  modality          text,
  result_unit       text,
  reference_range   text,
  turnaround_hours  integer CHECK (turnaround_hours IS NULL OR turnaround_hours BETWEEN 0 AND 2160),
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  version       integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_services_category FOREIGN KEY (tenant_id, category_id) REFERENCES app.service_categories (tenant_id, id),
  CONSTRAINT fk_services_tax FOREIGN KEY (tenant_id, tax_code_id) REFERENCES app.tax_codes (tenant_id, id)
);
CREATE UNIQUE INDEX ux_services_tenant_id_id ON app.services (tenant_id, id);
CREATE UNIQUE INDEX ux_services_code ON app.services (tenant_id, lower(code));
CREATE INDEX ix_services_name_trgm ON app.services USING gin (name gin_trgm_ops);
SELECT app.enable_tenant_rls('app.services');

CREATE TABLE app.patient_categories (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES app.organizations (id),
  code        text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name        text NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  version     integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_patient_categories_tenant_id_id ON app.patient_categories (tenant_id, id);
CREATE UNIQUE INDEX ux_patient_categories_code ON app.patient_categories (tenant_id, lower(code));
SELECT app.enable_tenant_rls('app.patient_categories');

-- Tariffs are append-only in effect: a new row closes the previous one (MD-03).
CREATE TABLE app.tariffs (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL,
  service_id           uuid NOT NULL,
  scope_type           text NOT NULL CHECK (scope_type IN ('organization', 'hospital', 'branch')),
  scope_id             uuid NOT NULL,
  patient_category_id  uuid,
  amount_minor         bigint NOT NULL CHECK (amount_minor >= 0),
  effective_from       timestamptz NOT NULL,
  effective_to         timestamptz CHECK (effective_to IS NULL OR effective_to > effective_from),
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  CONSTRAINT fk_tariffs_service FOREIGN KEY (tenant_id, service_id) REFERENCES app.services (tenant_id, id),
  CONSTRAINT fk_tariffs_category FOREIGN KEY (tenant_id, patient_category_id) REFERENCES app.patient_categories (tenant_id, id)
);
CREATE INDEX ix_tariffs_lookup ON app.tariffs (tenant_id, service_id, scope_type, scope_id, effective_from DESC);
CREATE UNIQUE INDEX ux_tariffs_start ON app.tariffs (tenant_id, service_id, scope_type, scope_id,
  coalesce(patient_category_id, '00000000-0000-0000-0000-000000000000'::uuid), effective_from);
SELECT app.enable_tenant_rls('app.tariffs');

CREATE TABLE app.visit_types (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  code             text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name             text NOT NULL,
  category         text NOT NULL CHECK (category IN ('new', 'follow_up', 'emergency', 'teleconsultation', 'procedure', 'other')),
  default_minutes  integer NOT NULL CHECK (default_minutes BETWEEN 5 AND 480),
  follow_up_days   integer CHECK (follow_up_days IS NULL OR follow_up_days BETWEEN 1 AND 365),
  service_id       uuid,
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  version          integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_visit_types_service FOREIGN KEY (tenant_id, service_id) REFERENCES app.services (tenant_id, id)
);
CREATE UNIQUE INDEX ux_visit_types_code ON app.visit_types (tenant_id, lower(code));
SELECT app.enable_tenant_rls('app.visit_types');

-- ---------------------------------------------------------------------------
-- Medicines, diagnosis terms
-- ---------------------------------------------------------------------------
CREATE TABLE app.medicines (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES app.organizations (id),
  generic_name    text NOT NULL,
  brand_name      text,
  dosage_form     text NOT NULL CHECK (dosage_form IN ('tablet', 'capsule', 'syrup', 'suspension', 'injection', 'infusion',
                    'ointment', 'cream', 'gel', 'drops', 'inhaler', 'spray', 'suppository', 'powder', 'patch', 'other')),
  strength        text,
  route           text CHECK (route IN ('oral', 'iv', 'im', 'sc', 'topical', 'inhalation', 'nasal', 'ophthalmic', 'otic',
                    'rectal', 'vaginal', 'sublingual', 'transdermal', 'other')),
  manufacturer    text,
  schedule        text NOT NULL DEFAULT 'none' CHECK (schedule IN ('none', 'G', 'H', 'H1', 'X', 'narcotic')),
  tax_code_id     uuid,
  ref_version_id  uuid REFERENCES platform.code_system_versions (id),
  ref_code        text,
  ref_display     text,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid,
  version         integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_medicines_tax FOREIGN KEY (tenant_id, tax_code_id) REFERENCES app.tax_codes (tenant_id, id),
  CONSTRAINT ck_medicines_ref CHECK ((ref_code IS NULL) = (ref_version_id IS NULL))
);
CREATE UNIQUE INDEX ux_medicines_identity ON app.medicines (tenant_id, lower(generic_name), lower(coalesce(brand_name, '')),
  lower(coalesce(strength, '')), dosage_form);
CREATE INDEX ix_medicines_generic_trgm ON app.medicines USING gin (generic_name gin_trgm_ops);
CREATE INDEX ix_medicines_brand_trgm ON app.medicines USING gin (brand_name gin_trgm_ops);
SELECT app.enable_tenant_rls('app.medicines');

CREATE TABLE app.diagnosis_terms (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES app.organizations (id),
  display         text NOT NULL,
  code_version_id uuid REFERENCES platform.code_system_versions (id),
  code            text,
  code_display    text,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid,
  version         integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_diagnosis_terms_code CHECK ((code IS NULL) = (code_version_id IS NULL))
);
CREATE UNIQUE INDEX ux_diagnosis_terms_display ON app.diagnosis_terms (tenant_id, lower(display));
CREATE INDEX ix_diagnosis_terms_trgm ON app.diagnosis_terms USING gin (display gin_trgm_ops);
SELECT app.enable_tenant_rls('app.diagnosis_terms');

-- ---------------------------------------------------------------------------
-- Clinical templates (definitions supplied by the organization; none shipped)
-- ---------------------------------------------------------------------------
CREATE TABLE app.clinical_templates (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  code           text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name           text NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('history', 'examination', 'assessment', 'procedure_note', 'nursing', 'other')),
  specialty_id   uuid,
  department_id  uuid,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  version        integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_clinical_templates_specialty FOREIGN KEY (tenant_id, specialty_id) REFERENCES app.specialties (tenant_id, id),
  CONSTRAINT fk_clinical_templates_department FOREIGN KEY (tenant_id, department_id) REFERENCES app.departments (tenant_id, id)
);
CREATE UNIQUE INDEX ux_clinical_templates_tenant_id_id ON app.clinical_templates (tenant_id, id);
CREATE UNIQUE INDEX ux_clinical_templates_code ON app.clinical_templates (tenant_id, lower(code));
SELECT app.enable_tenant_rls('app.clinical_templates');

CREATE TABLE app.clinical_template_versions (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  template_id   uuid NOT NULL,
  number        integer NOT NULL,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
  definition    jsonb NOT NULL,
  published_at  timestamptz,
  published_by  uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  version       integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_clinical_template_versions_template FOREIGN KEY (tenant_id, template_id) REFERENCES app.clinical_templates (tenant_id, id)
);
CREATE UNIQUE INDEX ux_clinical_template_versions_number ON app.clinical_template_versions (tenant_id, template_id, number);
CREATE UNIQUE INDEX ux_clinical_template_versions_one_draft ON app.clinical_template_versions (tenant_id, template_id) WHERE status = 'draft';
CREATE UNIQUE INDEX ux_clinical_template_versions_one_published ON app.clinical_template_versions (tenant_id, template_id) WHERE status = 'published';
SELECT app.enable_tenant_rls('app.clinical_template_versions');
-- Published versions keep their definition forever; only the status may move on to retired (MD-06).
CREATE TRIGGER trg_clinical_template_versions_immutable BEFORE UPDATE OR DELETE ON app.clinical_template_versions
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('published,retired', 'status');

GRANT SELECT, INSERT, UPDATE ON app.specialties, app.doctor_profiles, app.doctor_specialties, app.doctor_departments,
  app.branch_hours, app.holidays, app.doctor_availability, app.tax_codes, app.service_categories, app.services,
  app.patient_categories, app.tariffs, app.visit_types, app.medicines, app.diagnosis_terms, app.clinical_templates,
  app.clinical_template_versions TO app_user, platform_user;
GRANT DELETE ON app.doctor_specialties, app.doctor_departments, app.branch_hours, app.holidays, app.doctor_availability,
  app.clinical_template_versions TO app_user, platform_user;
