-- Phase 11: diagnosis and prescription documents, investigation and procedure orders, doctors' personal sets
-- (docs/phases/PHASE_11_DIAGNOSIS_PRESCRIPTION.md). Nothing is deleted: documents follow the Phase 10 versioning,
-- orders are cancelled with a reason.

-- Diagnosis and prescription are clinical documents (R11-1).
ALTER TABLE app.clinical_documents DROP CONSTRAINT clinical_documents_kind_check;
ALTER TABLE app.clinical_documents ADD CONSTRAINT clinical_documents_kind_check
  CHECK (kind IN ('vitals', 'consultation_note', 'template_note', 'diagnosis', 'prescription'));
-- Prescription number: given at the first signature and kept by later versions (R11-4).
ALTER TABLE app.clinical_documents ADD COLUMN document_number text;
ALTER TABLE app.clinical_documents ADD CONSTRAINT ck_clinical_documents_number
  CHECK (document_number IS NULL OR kind = 'prescription');
ALTER TABLE app.clinical_documents ADD CONSTRAINT ck_clinical_documents_prescription_number
  CHECK (kind <> 'prescription' OR status IN ('draft', 'discarded') OR document_number IS NOT NULL);
-- One current consultation note, diagnosis and prescription per visit (CD-04, R11-1).
DROP INDEX app.ux_clinical_documents_consultation;
CREATE UNIQUE INDEX ux_clinical_documents_one_per_visit ON app.clinical_documents (tenant_id, encounter_id, kind)
  WHERE kind IN ('consultation_note', 'diagnosis', 'prescription') AND status IN ('draft', 'final');

-- Charges can come from orders (R11-7).
ALTER TABLE app.charges DROP CONSTRAINT charges_origin_check;
ALTER TABLE app.charges ADD CONSTRAINT charges_origin_check CHECK (origin IN ('consultation', 'manual', 'order'));

-- Investigation and procedure orders (R11-6). Phase 12 adds processing statuses.
CREATE TABLE app.service_orders (
  id                    uuid PRIMARY KEY,
  tenant_id             uuid NOT NULL REFERENCES app.organizations (id),
  number                text NOT NULL,
  hospital_id           uuid NOT NULL,
  branch_id             uuid NOT NULL,
  encounter_id          uuid NOT NULL,
  patient_id            uuid NOT NULL,
  service_id            uuid NOT NULL,
  service_code          text NOT NULL,
  service_name          text NOT NULL,
  service_kind          text NOT NULL CHECK (service_kind IN ('lab', 'radiology', 'procedure')),
  priority              text NOT NULL DEFAULT 'routine' CHECK (priority IN ('routine', 'urgent')),
  clinical_note         text CHECK (clinical_note IS NULL OR length(btrim(clinical_note)) BETWEEN 1 AND 500),
  advised_by            uuid NOT NULL,
  ordered_by            uuid NOT NULL,
  ordered_at            timestamptz NOT NULL DEFAULT now(),
  charge_id             uuid,
  status                text NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered', 'cancelled')),
  cancel_reason         text,
  cancelled_at          timestamptz,
  cancelled_by          uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid,
  version               integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_service_orders_cancel CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL AND cancelled_at IS NOT NULL)),
  CONSTRAINT fk_service_orders_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_service_orders_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_service_orders_encounter FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_service_orders_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_service_orders_service FOREIGN KEY (tenant_id, service_id) REFERENCES app.services (tenant_id, id),
  CONSTRAINT fk_service_orders_charge FOREIGN KEY (tenant_id, charge_id) REFERENCES app.charges (tenant_id, id),
  CONSTRAINT fk_service_orders_advised FOREIGN KEY (tenant_id, advised_by) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_service_orders_ordered FOREIGN KEY (tenant_id, ordered_by) REFERENCES app.memberships (tenant_id, id)
);
CREATE UNIQUE INDEX ux_service_orders_tenant_id_id ON app.service_orders (tenant_id, id);
CREATE UNIQUE INDEX ux_service_orders_number ON app.service_orders (tenant_id, number);
CREATE INDEX ix_service_orders_encounter ON app.service_orders (tenant_id, encounter_id);
CREATE INDEX ix_service_orders_patient ON app.service_orders (tenant_id, patient_id, ordered_at);
SELECT app.enable_tenant_rls('app.service_orders');
CREATE TRIGGER trg_service_orders_final BEFORE UPDATE OR DELETE ON app.service_orders
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('cancelled', 'patient_id');

-- A doctor's personal prescription and order sets (R11-9).
CREATE TABLE app.doctor_sets (
  id                    uuid PRIMARY KEY,
  tenant_id             uuid NOT NULL REFERENCES app.organizations (id),
  owner_membership_id   uuid NOT NULL,
  kind                  text NOT NULL CHECK (kind IN ('prescription', 'orders')),
  name                  text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  items                 jsonb NOT NULL,
  is_active             boolean NOT NULL DEFAULT true,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid,
  version               integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_doctor_sets_owner FOREIGN KEY (tenant_id, owner_membership_id) REFERENCES app.memberships (tenant_id, id)
);
CREATE UNIQUE INDEX ux_doctor_sets_tenant_id_id ON app.doctor_sets (tenant_id, id);
CREATE UNIQUE INDEX ux_doctor_sets_name ON app.doctor_sets (tenant_id, owner_membership_id, kind, lower(name))
  WHERE is_active;
SELECT app.enable_tenant_rls('app.doctor_sets');

GRANT SELECT, INSERT, UPDATE ON app.service_orders, app.doctor_sets TO app_user, platform_user;
