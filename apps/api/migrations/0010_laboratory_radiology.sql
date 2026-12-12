-- Phase 12: laboratory and radiology processing (docs/phases/PHASE_12_LABORATORY_RADIOLOGY.md).
-- Investigation definitions, modalities, specimens, versioned results, acknowledgements of critical results and
-- order attachments. Nothing is deleted: published definitions and released results never change.

-- ---------------------------------------------------------------------------
-- Investigation definitions (R12-2): versioned per lab or radiology service, entered by the organization
-- ---------------------------------------------------------------------------
CREATE TABLE app.investigation_definitions (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  service_id    uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('lab', 'radiology')),
  number        integer NOT NULL CHECK (number >= 1),
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
  definition    jsonb NOT NULL,
  published_at  timestamptz,
  published_by  uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  version       integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_investigation_definitions_published CHECK (status = 'draft' OR published_at IS NOT NULL),
  CONSTRAINT fk_investigation_definitions_service FOREIGN KEY (tenant_id, service_id) REFERENCES app.services (tenant_id, id)
);
CREATE UNIQUE INDEX ux_investigation_definitions_tenant_id_id ON app.investigation_definitions (tenant_id, id);
CREATE UNIQUE INDEX ux_investigation_definitions_number ON app.investigation_definitions (tenant_id, service_id, number);
CREATE UNIQUE INDEX ux_investigation_definitions_one_draft ON app.investigation_definitions (tenant_id, service_id)
  WHERE status = 'draft';
CREATE UNIQUE INDEX ux_investigation_definitions_one_published ON app.investigation_definitions (tenant_id, service_id)
  WHERE status = 'published';
SELECT app.enable_tenant_rls('app.investigation_definitions');
-- Published versions keep their definition forever; only the status may move on to retired (DF-01).
CREATE TRIGGER trg_investigation_definitions_immutable BEFORE UPDATE OR DELETE ON app.investigation_definitions
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('published,retired', 'status');

-- ---------------------------------------------------------------------------
-- Modalities (R12-11): rooms or machines of a branch
-- ---------------------------------------------------------------------------
CREATE TABLE app.modalities (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  branch_id      uuid NOT NULL,
  code           text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  modality_type  text NOT NULL CHECK (length(btrim(modality_type)) BETWEEN 1 AND 100),
  slot_minutes   integer NOT NULL DEFAULT 15 CHECK (slot_minutes BETWEEN 5 AND 480),
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  version        integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_modalities_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
CREATE UNIQUE INDEX ux_modalities_tenant_id_id ON app.modalities (tenant_id, id);
CREATE UNIQUE INDEX ux_modalities_code ON app.modalities (tenant_id, branch_id, lower(code));
SELECT app.enable_tenant_rls('app.modalities');

-- ---------------------------------------------------------------------------
-- Specimens (R12-4): one per sample type at collection; received or rejected as a whole
-- ---------------------------------------------------------------------------
CREATE TABLE app.lab_specimens (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  number         text NOT NULL,
  hospital_id    uuid NOT NULL,
  branch_id      uuid NOT NULL,
  encounter_id   uuid NOT NULL,
  patient_id     uuid NOT NULL,
  sample_type    text NOT NULL CHECK (length(btrim(sample_type)) BETWEEN 1 AND 100),
  status         text NOT NULL DEFAULT 'collected' CHECK (status IN ('collected', 'received', 'rejected')),
  collected_at   timestamptz NOT NULL,
  collected_by   uuid NOT NULL,
  received_at    timestamptz,
  received_by    uuid,
  rejected_at    timestamptz,
  rejected_by    uuid,
  reject_reason  text CHECK (reject_reason IS NULL OR length(btrim(reject_reason)) BETWEEN 1 AND 500),
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  version        integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_lab_specimens_received CHECK (status <> 'received' OR (received_at IS NOT NULL AND received_by IS NOT NULL)),
  CONSTRAINT ck_lab_specimens_rejected CHECK ((status = 'rejected') = (reject_reason IS NOT NULL AND rejected_at IS NOT NULL)),
  CONSTRAINT fk_lab_specimens_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_lab_specimens_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_lab_specimens_encounter FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_lab_specimens_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_lab_specimens_collected FOREIGN KEY (tenant_id, collected_by) REFERENCES app.memberships (tenant_id, id)
);
CREATE UNIQUE INDEX ux_lab_specimens_tenant_id_id ON app.lab_specimens (tenant_id, id);
CREATE UNIQUE INDEX ux_lab_specimens_number ON app.lab_specimens (tenant_id, number);
CREATE INDEX ix_lab_specimens_branch ON app.lab_specimens (tenant_id, branch_id, collected_at);
CREATE INDEX ix_lab_specimens_patient ON app.lab_specimens (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.lab_specimens');
CREATE TRIGGER trg_lab_specimens_final BEFORE UPDATE OR DELETE ON app.lab_specimens
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('rejected', 'patient_id');

-- Orders carried by a specimen (kept after rejection, so the history shows every sample of an order).
CREATE TABLE app.lab_specimen_orders (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES app.organizations (id),
  specimen_id  uuid NOT NULL,
  order_id     uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_lab_specimen_orders_specimen FOREIGN KEY (tenant_id, specimen_id) REFERENCES app.lab_specimens (tenant_id, id),
  CONSTRAINT fk_lab_specimen_orders_order FOREIGN KEY (tenant_id, order_id) REFERENCES app.service_orders (tenant_id, id)
);
CREATE UNIQUE INDEX ux_lab_specimen_orders_tenant_id_id ON app.lab_specimen_orders (tenant_id, id);
CREATE UNIQUE INDEX ux_lab_specimen_orders_pair ON app.lab_specimen_orders (tenant_id, specimen_id, order_id);
CREATE INDEX ix_lab_specimen_orders_order ON app.lab_specimen_orders (tenant_id, order_id);
SELECT app.enable_tenant_rls('app.lab_specimen_orders');

-- ---------------------------------------------------------------------------
-- Order processing statuses (R12-3, PATIENT_WORKFLOW §2.4)
-- ---------------------------------------------------------------------------
ALTER TABLE app.service_orders DROP CONSTRAINT service_orders_status_check;
ALTER TABLE app.service_orders ADD CONSTRAINT service_orders_status_check CHECK (status IN (
  'ordered', 'scheduled', 'collected', 'received', 'rejected', 'in_progress', 'resulted', 'reported', 'cancelled'));
ALTER TABLE app.service_orders
  ADD COLUMN due_at           timestamptz,
  ADD COLUMN specimen_id      uuid,
  ADD COLUMN external_lab     text CHECK (external_lab IS NULL OR length(btrim(external_lab)) BETWEEN 1 AND 200),
  ADD COLUMN sent_out_at      timestamptz,
  ADD COLUMN modality_id      uuid,
  ADD COLUMN scheduled_start  timestamptz,
  ADD COLUMN scheduled_end    timestamptz,
  ADD COLUMN started_at       timestamptz,
  ADD COLUMN reported_at      timestamptz,
  ADD CONSTRAINT fk_service_orders_specimen FOREIGN KEY (tenant_id, specimen_id) REFERENCES app.lab_specimens (tenant_id, id),
  ADD CONSTRAINT fk_service_orders_modality FOREIGN KEY (tenant_id, modality_id) REFERENCES app.modalities (tenant_id, id),
  ADD CONSTRAINT ck_service_orders_schedule CHECK ((scheduled_start IS NULL) = (scheduled_end IS NULL)
    AND (scheduled_start IS NULL OR (modality_id IS NOT NULL AND scheduled_end > scheduled_start))),
  ADD CONSTRAINT ck_service_orders_lab_steps CHECK (service_kind = 'lab' OR (specimen_id IS NULL AND external_lab IS NULL)),
  ADD CONSTRAINT ck_service_orders_radiology_steps CHECK (service_kind = 'radiology' OR modality_id IS NULL);
UPDATE app.service_orders o SET due_at = o.ordered_at + make_interval(hours => s.turnaround_hours)
  FROM app.services s WHERE s.tenant_id = o.tenant_id AND s.id = o.service_id AND s.turnaround_hours IS NOT NULL;
CREATE INDEX ix_service_orders_worklist ON app.service_orders (tenant_id, branch_id, service_kind, status, ordered_at);
CREATE INDEX ix_service_orders_modality ON app.service_orders (tenant_id, modality_id, scheduled_start)
  WHERE modality_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Results (R12-5, R12-8): versioned per order; final versions never change
-- ---------------------------------------------------------------------------
CREATE TABLE app.investigation_results (
  id                     uuid PRIMARY KEY,
  tenant_id              uuid NOT NULL REFERENCES app.organizations (id),
  order_id               uuid NOT NULL,
  hospital_id            uuid NOT NULL,
  branch_id              uuid NOT NULL,
  encounter_id           uuid NOT NULL,
  patient_id             uuid NOT NULL,
  kind                   text NOT NULL CHECK (kind IN ('lab', 'radiology')),
  version_number         integer NOT NULL CHECK (version_number >= 1),
  status                 text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'entered', 'final', 'superseded')),
  definition_version_id  uuid,
  content                jsonb NOT NULL,
  has_abnormal           boolean NOT NULL DEFAULT false,
  has_critical           boolean NOT NULL DEFAULT false,
  previous_id            uuid,
  correction_reason      text CHECK (correction_reason IS NULL OR length(btrim(correction_reason)) BETWEEN 1 AND 500),
  entered_by             uuid,
  entered_at             timestamptz,
  verified_by            uuid,
  verified_at            timestamptz,
  superseded_at          timestamptz,
  content_hash           text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  updated_by             uuid,
  version                integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_investigation_results_entered CHECK (status = 'draft' OR (entered_by IS NOT NULL AND entered_at IS NOT NULL)),
  CONSTRAINT ck_investigation_results_final CHECK (status NOT IN ('final', 'superseded')
    OR (verified_by IS NOT NULL AND verified_at IS NOT NULL AND content_hash IS NOT NULL)),
  CONSTRAINT ck_investigation_results_correction CHECK ((version_number = 1) = (previous_id IS NULL)
    AND (previous_id IS NULL) = (correction_reason IS NULL)),
  CONSTRAINT fk_investigation_results_order FOREIGN KEY (tenant_id, order_id) REFERENCES app.service_orders (tenant_id, id),
  CONSTRAINT fk_investigation_results_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_investigation_results_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_investigation_results_encounter FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_investigation_results_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_investigation_results_definition FOREIGN KEY (tenant_id, definition_version_id)
    REFERENCES app.investigation_definitions (tenant_id, id),
  CONSTRAINT fk_investigation_results_entered FOREIGN KEY (tenant_id, entered_by) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_investigation_results_verified FOREIGN KEY (tenant_id, verified_by) REFERENCES app.memberships (tenant_id, id)
);
CREATE UNIQUE INDEX ux_investigation_results_tenant_id_id ON app.investigation_results (tenant_id, id);
CREATE UNIQUE INDEX ux_investigation_results_number ON app.investigation_results (tenant_id, order_id, version_number);
-- One version in work and one released version per order.
CREATE UNIQUE INDEX ux_investigation_results_working ON app.investigation_results (tenant_id, order_id)
  WHERE status IN ('draft', 'entered');
CREATE UNIQUE INDEX ux_investigation_results_final ON app.investigation_results (tenant_id, order_id)
  WHERE status = 'final';
CREATE INDEX ix_investigation_results_patient ON app.investigation_results (tenant_id, patient_id, verified_at);
CREATE INDEX ix_investigation_results_encounter ON app.investigation_results (tenant_id, encounter_id);
ALTER TABLE app.investigation_results ADD CONSTRAINT fk_investigation_results_previous
  FOREIGN KEY (tenant_id, previous_id) REFERENCES app.investigation_results (tenant_id, id);
SELECT app.enable_tenant_rls('app.investigation_results');
CREATE TRIGGER trg_investigation_results_closed BEFORE UPDATE OR DELETE ON app.investigation_results
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('superseded', 'patient_id');
-- A released version may only be superseded by a verified correction (LB-04).
CREATE TRIGGER trg_investigation_results_final BEFORE UPDATE OR DELETE ON app.investigation_results
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('final', 'status,superseded_at,patient_id');

-- Acknowledgement of a critical result by a clinician (R12-7); insert-only.
CREATE TABLE app.result_acknowledgements (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  result_id        uuid NOT NULL,
  patient_id       uuid NOT NULL,
  acknowledged_by  uuid NOT NULL,
  acknowledged_at  timestamptz NOT NULL DEFAULT now(),
  note             text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500),
  CONSTRAINT fk_result_acknowledgements_result FOREIGN KEY (tenant_id, result_id) REFERENCES app.investigation_results (tenant_id, id),
  CONSTRAINT fk_result_acknowledgements_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_result_acknowledgements_by FOREIGN KEY (tenant_id, acknowledged_by) REFERENCES app.memberships (tenant_id, id)
);
CREATE UNIQUE INDEX ux_result_acknowledgements_tenant_id_id ON app.result_acknowledgements (tenant_id, id);
CREATE UNIQUE INDEX ux_result_acknowledgements_result ON app.result_acknowledgements (tenant_id, result_id);
SELECT app.enable_tenant_rls('app.result_acknowledgements');

-- Files attached to an order (R12-10): patient documents linked to the order.
CREATE UNIQUE INDEX ux_patient_documents_tenant_id_id ON app.patient_documents (tenant_id, id);
CREATE TABLE app.order_attachments (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES app.organizations (id),
  order_id     uuid NOT NULL,
  patient_id   uuid NOT NULL,
  document_id  uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  CONSTRAINT fk_order_attachments_order FOREIGN KEY (tenant_id, order_id) REFERENCES app.service_orders (tenant_id, id),
  CONSTRAINT fk_order_attachments_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_order_attachments_document FOREIGN KEY (tenant_id, document_id) REFERENCES app.patient_documents (tenant_id, id)
);
CREATE UNIQUE INDEX ux_order_attachments_tenant_id_id ON app.order_attachments (tenant_id, id);
CREATE UNIQUE INDEX ux_order_attachments_document ON app.order_attachments (tenant_id, document_id);
CREATE INDEX ix_order_attachments_order ON app.order_attachments (tenant_id, order_id);
SELECT app.enable_tenant_rls('app.order_attachments');

-- Laboratory and radiology processing are subscription features (R12-9). The platform default is on; plans (D-11)
-- and overrides turn them off, for example for the Starter plan's basic laboratory add-on.
INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('feature.module.laboratory', '{"enabled": true}', 'Laboratory processing: collection, results, verification (Phase 12)'),
  ('feature.module.radiology', '{"enabled": true}', 'Radiology processing: scheduling, exams, reports (Phase 12)')
ON CONFLICT (key) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON app.investigation_definitions, app.modalities, app.lab_specimens,
  app.lab_specimen_orders, app.investigation_results, app.result_acknowledgements, app.order_attachments
  TO app_user, platform_user;
