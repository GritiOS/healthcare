-- Phase 15A: insurance and TPA (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md §4–§6). Payers, payer on the visit,
-- pre-authorizations, claims and settlements. Events and settlement entries are insert-only (IN-01, IN-03); the patient
-- and payer shares of a bill stay separate (IN-02).

-- ---------------------------------------------------------------------------------------------- payers (R15-1, R15-2)
-- Organization master. Never deleted; deactivated instead.
CREATE TABLE app.payers (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES app.organizations (id),
  code               text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,19}$'),
  name               text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  kind               text NOT NULL CHECK (kind IN ('insurer', 'tpa', 'corporate', 'government_scheme')),
  -- The TPA that administers an insurer's or scheme's claims.
  tpa_id             uuid,
  contact_person     text CHECK (contact_person IS NULL OR length(btrim(contact_person)) BETWEEN 1 AND 200),
  email              text CHECK (email IS NULL OR length(email) BETWEEN 3 AND 254),
  phone              text CHECK (phone IS NULL OR length(btrim(phone)) BETWEEN 3 AND 30),
  address            text CHECK (address IS NULL OR length(btrim(address)) BETWEEN 1 AND 500),
  claim_note         text CHECK (claim_note IS NULL OR length(claim_note) <= 1000),
  credit_days        integer NOT NULL DEFAULT 30 CHECK (credit_days BETWEEN 0 AND 365),
  -- Price list (R15-2): tariffs of this patient category price the visits billed to the payer.
  price_category_id  uuid,
  is_active          boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid,
  version            integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_payers_tpa CHECK (tpa_id IS NULL OR (kind IN ('insurer', 'government_scheme') AND tpa_id <> id)),
  CONSTRAINT fk_payers_category FOREIGN KEY (tenant_id, price_category_id)
    REFERENCES app.patient_categories (tenant_id, id)
);
CREATE UNIQUE INDEX ux_payers_tenant_id_id ON app.payers (tenant_id, id);
CREATE UNIQUE INDEX ux_payers_code ON app.payers (tenant_id, lower(code));
ALTER TABLE app.payers ADD CONSTRAINT fk_payers_tpa FOREIGN KEY (tenant_id, tpa_id) REFERENCES app.payers (tenant_id, id);
SELECT app.enable_tenant_rls('app.payers');

-- ---------------------------------------------------------------------------------------------- coverage (R15-3)
ALTER TABLE app.patient_coverages ADD COLUMN payer_id uuid;
ALTER TABLE app.patient_coverages ADD CONSTRAINT fk_patient_coverages_payer FOREIGN KEY (tenant_id, payer_id)
  REFERENCES app.payers (tenant_id, id);

-- ---------------------------------------------------------------------------------------------- payer on the visit (R15-4)
-- Changeable while the visit is open; a closed visit is frozen by trg_encounters_final.
ALTER TABLE app.encounters ADD COLUMN payer_coverage_id uuid;
ALTER TABLE app.encounters ADD CONSTRAINT fk_encounters_payer_coverage FOREIGN KEY (tenant_id, payer_coverage_id)
  REFERENCES app.patient_coverages (tenant_id, id);

-- ---------------------------------------------------------------------------------------------- bills (R15-8)
-- Settlement of the payer share: TDS deducted by the payer (counts as settled), a disallowed amount moved to the
-- patient share, or written off (no longer owed by anyone).
ALTER TABLE app.bills
  ADD COLUMN payer_tds_minor          bigint NOT NULL DEFAULT 0 CHECK (payer_tds_minor >= 0),
  ADD COLUMN payer_moved_minor        bigint NOT NULL DEFAULT 0 CHECK (payer_moved_minor >= 0),
  ADD COLUMN payer_written_off_minor  bigint NOT NULL DEFAULT 0 CHECK (payer_written_off_minor >= 0),
  ADD CONSTRAINT ck_bills_payer_settled CHECK (
    credited_payer_minor + payer_tds_minor + payer_moved_minor + payer_written_off_minor <= payer_minor);
DROP TRIGGER trg_bills_issued ON app.bills;
CREATE TRIGGER trg_bills_issued BEFORE UPDATE OR DELETE ON app.bills
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('issued,partially_paid,paid,credited',
    'status,paid_minor,payer_paid_minor,credited_minor,credited_payer_minor,refunded_minor,payer_tds_minor,payer_moved_minor,payer_written_off_minor,cancel_reason,cancelled_at,cancelled_by,patient_id');

-- ---------------------------------------------------------------------------------------------- pre-authorizations (R15-5)
CREATE TABLE app.preauthorizations (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL REFERENCES app.organizations (id),
  number            text NOT NULL,
  hospital_id       uuid NOT NULL,
  branch_id         uuid NOT NULL,
  encounter_id      uuid NOT NULL,
  patient_id        uuid NOT NULL,
  coverage_id       uuid NOT NULL,
  payer_id          uuid NOT NULL,
  status            text NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft', 'submitted', 'query', 'approved', 'partially_approved', 'rejected',
                                        'cancelled')),
  -- Requested and approved totals, enhancements included.
  requested_minor   bigint NOT NULL CHECK (requested_minor > 0),
  approved_minor    bigint NOT NULL DEFAULT 0 CHECK (approved_minor >= 0),
  enhancements      integer NOT NULL DEFAULT 0 CHECK (enhancements >= 0),
  diagnosis         text NOT NULL CHECK (length(btrim(diagnosis)) BETWEEN 1 AND 2000),
  treatment         text NOT NULL CHECK (length(btrim(treatment)) BETWEEN 1 AND 2000),
  expected_days     integer CHECK (expected_days IS NULL OR expected_days BETWEEN 1 AND 365),
  payer_reference   text CHECK (payer_reference IS NULL OR length(btrim(payer_reference)) BETWEEN 1 AND 100),
  submitted_at      timestamptz,
  decided_at        timestamptz,
  cancel_reason     text CHECK (cancel_reason IS NULL OR length(btrim(cancel_reason)) BETWEEN 3 AND 500),
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid,
  version           integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_preauthorizations_cancel CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL)),
  CONSTRAINT fk_preauthorizations_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_preauthorizations_encounter FOREIGN KEY (tenant_id, encounter_id)
    REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_preauthorizations_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_preauthorizations_coverage FOREIGN KEY (tenant_id, coverage_id)
    REFERENCES app.patient_coverages (tenant_id, id),
  CONSTRAINT fk_preauthorizations_payer FOREIGN KEY (tenant_id, payer_id) REFERENCES app.payers (tenant_id, id)
);
CREATE UNIQUE INDEX ux_preauthorizations_tenant_id_id ON app.preauthorizations (tenant_id, id);
CREATE UNIQUE INDEX ux_preauthorizations_number ON app.preauthorizations (tenant_id, number);
CREATE INDEX ix_preauthorizations_encounter ON app.preauthorizations (tenant_id, encounter_id);
CREATE INDEX ix_preauthorizations_branch ON app.preauthorizations (tenant_id, branch_id, status, created_at);
SELECT app.enable_tenant_rls('app.preauthorizations');
-- Rejected and cancelled pre-authorizations are final (IN-01); a merge may still move them.
CREATE TRIGGER trg_preauthorizations_final BEFORE UPDATE OR DELETE ON app.preauthorizations
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('rejected,cancelled', 'patient_id');

CREATE TABLE app.preauth_events (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  preauth_id       uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('created', 'updated', 'submitted', 'query', 'query_answered',
                                                 'decided', 'enhancement', 'cancelled')),
  amount_minor     bigint CHECK (amount_minor IS NULL OR amount_minor >= 0),
  status           text NOT NULL,
  payer_reference  text,
  note             text CHECK (note IS NULL OR length(note) <= 2000),
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  recorded_by      uuid,
  CONSTRAINT fk_preauth_events_preauth FOREIGN KEY (tenant_id, preauth_id)
    REFERENCES app.preauthorizations (tenant_id, id)
);
CREATE INDEX ix_preauth_events_preauth ON app.preauth_events (tenant_id, preauth_id, recorded_at);
SELECT app.enable_tenant_rls('app.preauth_events');

-- ---------------------------------------------------------------------------------------------- claims (R15-7, R15-8)
CREATE TABLE app.claims (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL REFERENCES app.organizations (id),
  number            text NOT NULL,
  hospital_id       uuid NOT NULL,
  branch_id         uuid NOT NULL,
  encounter_id      uuid NOT NULL,
  patient_id        uuid NOT NULL,
  coverage_id       uuid NOT NULL,
  payer_id          uuid NOT NULL,
  status            text NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft', 'submitted', 'query', 'partially_settled', 'settled', 'rejected',
                                        'cancelled')),
  claimed_minor     bigint NOT NULL CHECK (claimed_minor > 0),
  received_minor    bigint NOT NULL DEFAULT 0 CHECK (received_minor >= 0),
  tds_minor         bigint NOT NULL DEFAULT 0 CHECK (tds_minor >= 0),
  disallowed_minor  bigint NOT NULL DEFAULT 0 CHECK (disallowed_minor >= 0),
  payer_reference   text CHECK (payer_reference IS NULL OR length(btrim(payer_reference)) BETWEEN 1 AND 100),
  submitted_at      timestamptz,
  settled_at        timestamptz,
  cancel_reason     text CHECK (cancel_reason IS NULL OR length(btrim(cancel_reason)) BETWEEN 3 AND 500),
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid,
  version           integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_claims_accounted CHECK (received_minor + tds_minor + disallowed_minor <= claimed_minor),
  CONSTRAINT ck_claims_cancel CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL)),
  CONSTRAINT fk_claims_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_claims_encounter FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_claims_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_claims_coverage FOREIGN KEY (tenant_id, coverage_id) REFERENCES app.patient_coverages (tenant_id, id),
  CONSTRAINT fk_claims_payer FOREIGN KEY (tenant_id, payer_id) REFERENCES app.payers (tenant_id, id)
);
CREATE UNIQUE INDEX ux_claims_tenant_id_id ON app.claims (tenant_id, id);
CREATE UNIQUE INDEX ux_claims_number ON app.claims (tenant_id, number);
-- One claim per visit and coverage (R15-7).
CREATE UNIQUE INDEX ux_claims_visit ON app.claims (tenant_id, encounter_id, coverage_id) WHERE status <> 'cancelled';
CREATE INDEX ix_claims_branch ON app.claims (tenant_id, branch_id, status, created_at);
SELECT app.enable_tenant_rls('app.claims');
CREATE TRIGGER trg_claims_final BEFORE UPDATE OR DELETE ON app.claims
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('settled,rejected,cancelled', 'patient_id');

-- The bills a claim is made from, with their open payer share when added.
CREATE TABLE app.claim_bills (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  claim_id      uuid NOT NULL,
  bill_id       uuid NOT NULL,
  amount_minor  bigint NOT NULL CHECK (amount_minor > 0),
  added_at      timestamptz NOT NULL DEFAULT now(),
  added_by      uuid,
  CONSTRAINT fk_claim_bills_claim FOREIGN KEY (tenant_id, claim_id) REFERENCES app.claims (tenant_id, id),
  CONSTRAINT fk_claim_bills_bill FOREIGN KEY (tenant_id, bill_id) REFERENCES app.bills (tenant_id, id)
);
CREATE UNIQUE INDEX ux_claim_bills ON app.claim_bills (tenant_id, claim_id, bill_id);
CREATE INDEX ix_claim_bills_bill ON app.claim_bills (tenant_id, bill_id);
SELECT app.enable_tenant_rls('app.claim_bills');

CREATE TABLE app.claim_events (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  claim_id         uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('created', 'refreshed', 'submitted', 'query', 'query_answered',
                                                 'settlement', 'cancelled')),
  amount_minor     bigint CHECK (amount_minor IS NULL OR amount_minor >= 0),
  status           text NOT NULL,
  payer_reference  text,
  note             text CHECK (note IS NULL OR length(note) <= 2000),
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  recorded_by      uuid,
  CONSTRAINT fk_claim_events_claim FOREIGN KEY (tenant_id, claim_id) REFERENCES app.claims (tenant_id, id)
);
CREATE INDEX ix_claim_events_claim ON app.claim_events (tenant_id, claim_id, recorded_at);
SELECT app.enable_tenant_rls('app.claim_events');

-- Settlement entries (R15-8, IN-03): insert-only.
CREATE TABLE app.claim_settlements (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES app.organizations (id),
  claim_id           uuid NOT NULL,
  received_minor     bigint NOT NULL CHECK (received_minor >= 0),
  tds_minor          bigint NOT NULL CHECK (tds_minor >= 0),
  disallowed_minor   bigint NOT NULL CHECK (disallowed_minor >= 0),
  disallowed_action  text CHECK (disallowed_action IN ('moved_to_patient', 'written_off')),
  reason             text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 3 AND 500),
  payer_reference    text CHECK (payer_reference IS NULL OR length(btrim(payer_reference)) BETWEEN 1 AND 100),
  settled_on         date NOT NULL,
  recorded_at        timestamptz NOT NULL DEFAULT now(),
  recorded_by        uuid,
  CONSTRAINT ck_claim_settlements_some CHECK (received_minor + tds_minor + disallowed_minor > 0),
  CONSTRAINT ck_claim_settlements_disallowed CHECK (
    (disallowed_minor > 0) = (disallowed_action IS NOT NULL) AND (disallowed_minor > 0) = (reason IS NOT NULL)),
  CONSTRAINT ck_claim_settlements_reference CHECK (received_minor = 0 OR payer_reference IS NOT NULL),
  CONSTRAINT fk_claim_settlements_claim FOREIGN KEY (tenant_id, claim_id) REFERENCES app.claims (tenant_id, id)
);
CREATE INDEX ix_claim_settlements_claim ON app.claim_settlements (tenant_id, claim_id, recorded_at);
SELECT app.enable_tenant_rls('app.claim_settlements');

-- Documents (IN-04): patient documents linked to a pre-authorization or a claim.
CREATE TABLE app.insurance_documents (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES app.organizations (id),
  patient_id   uuid NOT NULL,
  preauth_id   uuid,
  claim_id     uuid,
  document_id  uuid NOT NULL,
  added_at     timestamptz NOT NULL DEFAULT now(),
  added_by     uuid,
  CONSTRAINT ck_insurance_documents_one CHECK ((preauth_id IS NULL) <> (claim_id IS NULL)),
  CONSTRAINT fk_insurance_documents_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_insurance_documents_preauth FOREIGN KEY (tenant_id, preauth_id)
    REFERENCES app.preauthorizations (tenant_id, id),
  CONSTRAINT fk_insurance_documents_claim FOREIGN KEY (tenant_id, claim_id) REFERENCES app.claims (tenant_id, id),
  CONSTRAINT fk_insurance_documents_document FOREIGN KEY (tenant_id, document_id)
    REFERENCES app.patient_documents (tenant_id, id)
);
CREATE UNIQUE INDEX ux_insurance_documents ON app.insurance_documents
  (tenant_id, coalesce(preauth_id, claim_id), document_id);
SELECT app.enable_tenant_rls('app.insurance_documents');

-- ---------------------------------------------------------------------------------------------- entitlement (R15-11)
INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('feature.module.insurance', '{"enabled": true}', 'Insurance and TPA (Phase 15A)')
ON CONFLICT (key) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON app.payers, app.preauthorizations, app.claims, app.insurance_documents
  TO app_user, platform_user;
GRANT SELECT, INSERT ON app.preauth_events, app.claim_events, app.claim_bills, app.claim_settlements
  TO app_user, platform_user;
