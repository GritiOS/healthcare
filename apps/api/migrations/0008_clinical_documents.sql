-- Phase 10: clinical documents (vitals, consultation notes, template notes) with draft / final / amend versioning,
-- addenda, and visit attachments (docs/phases/PHASE_10_EMR.md). Nothing is deleted: drafts are discarded, signed
-- versions are superseded by amendments or marked entered in error.

CREATE UNIQUE INDEX ux_clinical_template_versions_tenant_id_id ON app.clinical_template_versions (tenant_id, id);

CREATE TABLE app.clinical_documents (
  id                    uuid PRIMARY KEY,
  tenant_id             uuid NOT NULL REFERENCES app.organizations (id),
  -- Logical document: the id of its first version. Every version of one document shares it.
  document_id           uuid NOT NULL,
  version_no            integer NOT NULL DEFAULT 1 CHECK (version_no >= 1),
  previous_id           uuid,
  kind                  text NOT NULL CHECK (kind IN ('vitals', 'consultation_note', 'template_note')),
  hospital_id           uuid NOT NULL,
  branch_id             uuid NOT NULL,
  encounter_id          uuid NOT NULL,
  patient_id            uuid NOT NULL,
  template_version_id   uuid,
  title                 text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  content               jsonb NOT NULL,
  recorded_at           timestamptz NOT NULL DEFAULT now(),
  author_membership_id  uuid NOT NULL,
  status                text NOT NULL DEFAULT 'draft'
                          CHECK (status IN ('draft', 'final', 'superseded', 'discarded', 'entered_in_error')),
  amend_reason          text,
  signed_at             timestamptz,
  signed_by             uuid,
  content_sha256        text,
  superseded_at         timestamptz,
  discard_reason        text,
  error_reason          text,
  error_at              timestamptz,
  error_by              uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid,
  version               integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_clinical_documents_template CHECK ((kind = 'template_note') = (template_version_id IS NOT NULL)),
  CONSTRAINT ck_clinical_documents_signed CHECK (
    status IN ('draft', 'discarded') OR (signed_at IS NOT NULL AND signed_by IS NOT NULL AND content_sha256 IS NOT NULL)),
  CONSTRAINT ck_clinical_documents_amend CHECK ((version_no = 1) = (previous_id IS NULL)
    AND (version_no = 1 OR amend_reason IS NOT NULL)),
  CONSTRAINT ck_clinical_documents_discard CHECK (status <> 'discarded' OR discard_reason IS NOT NULL),
  CONSTRAINT ck_clinical_documents_error CHECK (status <> 'entered_in_error' OR error_reason IS NOT NULL),
  CONSTRAINT ck_clinical_documents_superseded CHECK ((status = 'superseded') = (superseded_at IS NOT NULL)),
  CONSTRAINT fk_clinical_documents_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_clinical_documents_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_clinical_documents_encounter FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_clinical_documents_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_clinical_documents_template FOREIGN KEY (tenant_id, template_version_id)
    REFERENCES app.clinical_template_versions (tenant_id, id)
);
CREATE UNIQUE INDEX ux_clinical_documents_tenant_id_id ON app.clinical_documents (tenant_id, id);
CREATE UNIQUE INDEX ux_clinical_documents_version ON app.clinical_documents (tenant_id, document_id, version_no);
-- One current version (draft or signed) per logical document (CD-03).
CREATE UNIQUE INDEX ux_clinical_documents_current ON app.clinical_documents (tenant_id, document_id)
  WHERE status IN ('draft', 'final');
-- One current consultation note per visit (CD-04).
CREATE UNIQUE INDEX ux_clinical_documents_consultation ON app.clinical_documents (tenant_id, encounter_id)
  WHERE kind = 'consultation_note' AND status IN ('draft', 'final');
CREATE INDEX ix_clinical_documents_encounter ON app.clinical_documents (tenant_id, encounter_id);
CREATE INDEX ix_clinical_documents_patient ON app.clinical_documents (tenant_id, patient_id, recorded_at);
ALTER TABLE app.clinical_documents ADD CONSTRAINT fk_clinical_documents_previous
  FOREIGN KEY (tenant_id, previous_id) REFERENCES app.clinical_documents (tenant_id, id);
SELECT app.enable_tenant_rls('app.clinical_documents');
-- Superseded, discarded and entered-in-error rows never change except for patient merges.
CREATE TRIGGER trg_clinical_documents_closed BEFORE UPDATE OR DELETE ON app.clinical_documents
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('superseded,discarded,entered_in_error', 'patient_id');
-- A signed version may only be superseded or marked entered in error (CD-02).
CREATE TRIGGER trg_clinical_documents_final BEFORE UPDATE OR DELETE ON app.clinical_documents
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('final',
    'status,superseded_at,error_reason,error_at,error_by,patient_id');

-- Additional information attached to a signed version without changing it; insert-only.
CREATE TABLE app.clinical_addenda (
  id                    uuid PRIMARY KEY,
  tenant_id             uuid NOT NULL REFERENCES app.organizations (id),
  clinical_document_id  uuid NOT NULL,
  text                  text NOT NULL CHECK (length(btrim(text)) BETWEEN 1 AND 5000),
  author_membership_id  uuid NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  CONSTRAINT fk_clinical_addenda_document FOREIGN KEY (tenant_id, clinical_document_id)
    REFERENCES app.clinical_documents (tenant_id, id)
);
CREATE INDEX ix_clinical_addenda_document ON app.clinical_addenda (tenant_id, clinical_document_id);
SELECT app.enable_tenant_rls('app.clinical_addenda');

-- Attachments can belong to a visit (R10-12).
ALTER TABLE app.patient_documents ADD COLUMN encounter_id uuid;
ALTER TABLE app.patient_documents ADD CONSTRAINT fk_patient_documents_encounter
  FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id);
CREATE INDEX ix_patient_documents_encounter ON app.patient_documents (tenant_id, encounter_id)
  WHERE encounter_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON app.clinical_documents TO app_user, platform_user;
GRANT SELECT, INSERT ON app.clinical_addenda TO app_user, platform_user;
