-- Phase 16D: interoperability (docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md §8). The FHIR R4 API maps the
-- existing records and stores nothing of its own.

-- ------------------------------------------------------------------------------------------------ laboratory machines
-- R16-42: an analyzer at a branch, with the map from its test codes to the organization's parameter codes.
CREATE TABLE app.lab_analyzers (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES app.organizations (id),
  branch_id   uuid NOT NULL,
  code        text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 100),
  code_map    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(code_map) = 'object'),
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  version     integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_lab_analyzers_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
CREATE UNIQUE INDEX ux_lab_analyzers_tenant_id_id ON app.lab_analyzers (tenant_id, id);
CREATE UNIQUE INDEX ux_lab_analyzers_code ON app.lab_analyzers (tenant_id, code);
SELECT app.enable_tenant_rls('app.lab_analyzers');

-- Insert-only log of the HL7 result messages received; a message is taken once per analyzer (by its control id).
-- IO-02: results are entered for verification, never verified here.
CREATE TABLE app.lab_analyzer_messages (
  id                  uuid PRIMARY KEY,
  tenant_id           uuid NOT NULL REFERENCES app.organizations (id),
  analyzer_id         uuid NOT NULL,
  message_control_id  text NOT NULL CHECK (length(message_control_id) BETWEEN 1 AND 50),
  specimen_number     text,
  outcome             text NOT NULL CHECK (outcome IN ('entered', 'partial', 'unmatched', 'duplicate')),
  summary             jsonb NOT NULL,
  received_at         timestamptz NOT NULL DEFAULT now(),
  received_by         uuid,
  CONSTRAINT fk_lab_analyzer_messages_analyzer FOREIGN KEY (tenant_id, analyzer_id)
    REFERENCES app.lab_analyzers (tenant_id, id)
);
CREATE UNIQUE INDEX ux_lab_analyzer_messages_control ON app.lab_analyzer_messages (tenant_id, analyzer_id, message_control_id)
  WHERE outcome <> 'duplicate';
CREATE INDEX ix_lab_analyzer_messages_received ON app.lab_analyzer_messages (tenant_id, analyzer_id, received_at);
SELECT app.enable_tenant_rls('app.lab_analyzer_messages');

-- Analyzer middleware may post results with an API key of its own.
ALTER TABLE platform.api_clients DROP CONSTRAINT api_clients_scopes_check;
ALTER TABLE platform.api_clients ADD CONSTRAINT api_clients_scopes_check
  CHECK (cardinality(scopes) >= 1 AND scopes <@ ARRAY['patients:read', 'appointments:read', 'visits:read', 'bills:read',
    'appointments:write', 'lab_results:write']);

-- ------------------------------------------------------------------------------------------------ connections
-- R16-41, R16-43, R16-44: ABDM, the image archive and NHCX connections live in the credentials vault.
ALTER TABLE app.integration_credentials DROP CONSTRAINT integration_credentials_provider_check;
ALTER TABLE app.integration_credentials ADD CONSTRAINT integration_credentials_provider_check
  CHECK (provider IN ('razorpay', 'msg91', 'whatsapp_cloud', 'dicomweb', 'abdm', 'nhcx'));

-- ------------------------------------------------------------------------------------------------ image archives
-- R16-43: a radiology order's study in the archive, found by accession number (the order number).
ALTER TABLE app.service_orders ADD COLUMN study_instance_uid text
  CHECK (study_instance_uid IS NULL OR study_instance_uid ~ '^[0-9]+(\.[0-9]+)*$');
ALTER TABLE app.service_orders ADD COLUMN study_linked_at timestamptz;
ALTER TABLE app.service_orders ADD CONSTRAINT ck_service_orders_study
  CHECK (study_instance_uid IS NULL OR service_kind = 'radiology');

-- ------------------------------------------------------------------------------------------------ ABDM
-- R16-41: how an ABHA number or address (patient identifiers since Phase 05) was confirmed.
ALTER TABLE app.patient_identifiers ADD COLUMN verification text
  CHECK (verification IS NULL OR (type IN ('abha_number', 'abha_address') AND verification IN ('document', 'abdm')));
ALTER TABLE app.patient_identifiers ADD COLUMN verified_at timestamptz;
ALTER TABLE app.patient_identifiers ADD COLUMN verified_by uuid;
ALTER TABLE app.patient_identifiers ADD CONSTRAINT ck_patient_identifiers_verified
  CHECK ((verification IS NULL) = (verified_at IS NULL));

-- HIP care contexts: one per visit (OPD, direct, inpatient, emergency) of a patient with an ABHA address.
CREATE TABLE app.abdm_care_contexts (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  patient_id       uuid NOT NULL,
  encounter_id     uuid NOT NULL,
  reference        text NOT NULL,
  display          text NOT NULL,
  hi_types         text[] NOT NULL,
  link_status      text NOT NULL DEFAULT 'pending' CHECK (link_status IN ('pending', 'requested', 'linked', 'failed')),
  link_request_id  uuid,
  link_error       text CHECK (link_error IS NULL OR length(link_error) <= 300),
  linked_at        timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_abdm_care_contexts_linked CHECK ((link_status = 'linked') = (linked_at IS NOT NULL)),
  CONSTRAINT fk_abdm_care_contexts_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_abdm_care_contexts_encounter FOREIGN KEY (tenant_id, encounter_id)
    REFERENCES app.encounters (tenant_id, id)
);
CREATE UNIQUE INDEX ux_abdm_care_contexts_encounter ON app.abdm_care_contexts (tenant_id, encounter_id);
CREATE UNIQUE INDEX ux_abdm_care_contexts_reference ON app.abdm_care_contexts (tenant_id, reference);
CREATE INDEX ix_abdm_care_contexts_patient ON app.abdm_care_contexts (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.abdm_care_contexts');

-- HIU: consent requests made by staff for a patient's records held by other providers.
CREATE TABLE app.abdm_consent_requests (
  id                  uuid PRIMARY KEY,
  tenant_id           uuid NOT NULL REFERENCES app.organizations (id),
  patient_id          uuid NOT NULL,
  abha_address        text NOT NULL,
  purpose             text NOT NULL CHECK (purpose IN ('CAREMGT', 'BTG', 'PUBHLTH', 'HPAYMT', 'DSRCH', 'PATRQT')),
  hi_types            text[] NOT NULL CHECK (cardinality(hi_types) >= 1),
  date_from           timestamptz NOT NULL,
  date_to             timestamptz NOT NULL,
  expires_at          timestamptz NOT NULL,
  request_id          uuid NOT NULL,
  consent_request_id  text,
  status              text NOT NULL DEFAULT 'requested'
                        CHECK (status IN ('requested', 'granted', 'denied', 'expired', 'revoked', 'failed')),
  error               text CHECK (error IS NULL OR length(error) <= 300),
  requested_by        uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_abdm_consent_requests_range CHECK (date_to >= date_from),
  CONSTRAINT fk_abdm_consent_requests_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id)
);
CREATE UNIQUE INDEX ux_abdm_consent_requests_tenant_id_id ON app.abdm_consent_requests (tenant_id, id);
CREATE UNIQUE INDEX ux_abdm_consent_requests_request ON app.abdm_consent_requests (tenant_id, request_id);
CREATE INDEX ix_abdm_consent_requests_patient ON app.abdm_consent_requests (tenant_id, patient_id, created_at);
SELECT app.enable_tenant_rls('app.abdm_consent_requests');

-- Consent artefacts: notified to us as HIP, or granted to our requests as HIU.
CREATE TABLE app.abdm_consents (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES app.organizations (id),
  role               text NOT NULL CHECK (role IN ('hip', 'hiu')),
  consent_id         text NOT NULL CHECK (length(consent_id) BETWEEN 1 AND 100),
  request_ref        uuid,
  patient_id         uuid,
  abha_address       text NOT NULL,
  hip_id             text,
  status             text NOT NULL CHECK (status IN ('granted', 'denied', 'revoked', 'expired')),
  purpose            text NOT NULL,
  hi_types           text[] NOT NULL,
  date_from          timestamptz NOT NULL,
  date_to            timestamptz NOT NULL,
  data_erase_at      timestamptz,
  care_contexts      jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(care_contexts) = 'array'),
  -- HIU: the open request for the data (the private key of its key pair is encrypted with the data key).
  hi_request_id      uuid,
  transaction_id     text,
  key_private_enc    text,
  key_nonce          text,
  fetched_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_abdm_consents_range CHECK (date_to >= date_from),
  CONSTRAINT ck_abdm_consents_request CHECK ((role = 'hiu') = (request_ref IS NOT NULL)),
  CONSTRAINT fk_abdm_consents_request FOREIGN KEY (tenant_id, request_ref)
    REFERENCES app.abdm_consent_requests (tenant_id, id),
  CONSTRAINT fk_abdm_consents_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id)
);
CREATE UNIQUE INDEX ux_abdm_consents_tenant_id_id ON app.abdm_consents (tenant_id, id);
CREATE UNIQUE INDEX ux_abdm_consents_consent ON app.abdm_consents (tenant_id, role, consent_id);
CREATE INDEX ix_abdm_consents_transaction ON app.abdm_consents (tenant_id, transaction_id) WHERE transaction_id IS NOT NULL;
SELECT app.enable_tenant_rls('app.abdm_consents');

-- IO-01: every share (sent as HIP, received as HIU) and every refusal is logged; insert-only.
CREATE TABLE app.abdm_transfers (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  consent_ref      uuid,
  consent_id       text NOT NULL,
  direction        text NOT NULL CHECK (direction IN ('sent', 'received')),
  transaction_id   text NOT NULL,
  care_contexts    text[] NOT NULL DEFAULT '{}',
  entry_count      integer NOT NULL DEFAULT 0 CHECK (entry_count >= 0),
  outcome          text NOT NULL CHECK (outcome IN ('delivered', 'failed', 'refused', 'stored')),
  error            text CHECK (error IS NULL OR length(error) <= 300),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_abdm_transfers_consent FOREIGN KEY (tenant_id, consent_ref) REFERENCES app.abdm_consents (tenant_id, id)
);
CREATE INDEX ix_abdm_transfers_created ON app.abdm_transfers (tenant_id, created_at);
SELECT app.enable_tenant_rls('app.abdm_transfers');

-- HIU: records received from other providers, decrypted and kept read-only until the consent's erase time (then,
-- or when the consent is revoked or expires, they are deleted as ABDM requires).
CREATE TABLE app.abdm_received_records (
  id                      uuid PRIMARY KEY,
  tenant_id               uuid NOT NULL REFERENCES app.organizations (id),
  consent_ref             uuid NOT NULL,
  transaction_id          text NOT NULL,
  care_context_reference  text NOT NULL,
  bundle                  jsonb NOT NULL,
  received_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_abdm_received_consent FOREIGN KEY (tenant_id, consent_ref) REFERENCES app.abdm_consents (tenant_id, id)
);
CREATE INDEX ix_abdm_received_records_consent ON app.abdm_received_records (tenant_id, consent_ref);
SELECT app.enable_tenant_rls('app.abdm_received_records');

-- ------------------------------------------------------------------------------------------------ NHCX
-- R16-44: the payer's participant code on the exchange, and each submission with its response.
ALTER TABLE app.payers ADD COLUMN nhcx_code text
  CHECK (nhcx_code IS NULL OR nhcx_code ~ '^[A-Za-z0-9][A-Za-z0-9@._-]{2,99}$');

CREATE TABLE app.nhcx_submissions (
  id                  uuid PRIMARY KEY,
  tenant_id           uuid NOT NULL REFERENCES app.organizations (id),
  use                 text NOT NULL CHECK (use IN ('claim', 'preauthorization')),
  claim_id            uuid,
  preauthorization_id uuid,
  recipient_code      text NOT NULL,
  correlation_id      uuid NOT NULL,
  api_call_id         uuid NOT NULL,
  status              text NOT NULL CHECK (status IN ('submitted', 'failed', 'responded')),
  error               text CHECK (error IS NULL OR length(error) <= 300),
  response            jsonb,
  submitted_at        timestamptz NOT NULL DEFAULT now(),
  submitted_by        uuid,
  responded_at        timestamptz,
  version             integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_nhcx_submissions_subject CHECK ((use = 'claim') = (claim_id IS NOT NULL)
    AND (use = 'preauthorization') = (preauthorization_id IS NOT NULL)),
  CONSTRAINT ck_nhcx_submissions_responded CHECK ((status = 'responded') = (responded_at IS NOT NULL)),
  CONSTRAINT fk_nhcx_submissions_claim FOREIGN KEY (tenant_id, claim_id) REFERENCES app.claims (tenant_id, id),
  CONSTRAINT fk_nhcx_submissions_preauth FOREIGN KEY (tenant_id, preauthorization_id)
    REFERENCES app.preauthorizations (tenant_id, id)
);
CREATE UNIQUE INDEX ux_nhcx_submissions_correlation ON app.nhcx_submissions (tenant_id, correlation_id);
CREATE INDEX ix_nhcx_submissions_claim ON app.nhcx_submissions (tenant_id, claim_id);
CREATE INDEX ix_nhcx_submissions_preauth ON app.nhcx_submissions (tenant_id, preauthorization_id);
SELECT app.enable_tenant_rls('app.nhcx_submissions');

-- ------------------------------------------------------------------------------------------------ entitlements
-- The catalog's `feature.module.abdm`; ABDM stays switched off until the organization saves its credentials.
INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('feature.module.abdm', '{"enabled": true}', 'ABDM: ABHA verification, care contexts, consented sharing and requests (Phase 16D)')
ON CONFLICT (key) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON app.lab_analyzers, app.abdm_care_contexts, app.abdm_consent_requests,
  app.abdm_consents, app.nhcx_submissions TO app_user, platform_user;
GRANT SELECT, INSERT ON app.lab_analyzer_messages, app.abdm_transfers TO app_user, platform_user;
GRANT SELECT, INSERT, DELETE ON app.abdm_received_records TO app_user, platform_user;
