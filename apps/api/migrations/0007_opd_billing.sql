-- Phase 09: OPD visits (Encounter core), charge service and basic OPD bills, payments and receipts
-- (docs/phases/PHASE_09_OPD.md). Nothing here is deleted: visits end finished, cancelled or entered in error;
-- charges are billed or cancelled; bills are cancelled; payments are voided.

CREATE UNIQUE INDEX ux_queue_entries_tenant_id_id ON app.queue_entries (tenant_id, id);

CREATE TABLE app.encounters (
  id                      uuid PRIMARY KEY,
  tenant_id               uuid NOT NULL REFERENCES app.organizations (id),
  number                  text NOT NULL,
  type                    text NOT NULL DEFAULT 'opd' CHECK (type IN ('opd')),
  hospital_id             uuid NOT NULL,
  branch_id               uuid NOT NULL,
  branch_type             text NOT NULL,
  department_id           uuid,
  doctor_membership_id    uuid NOT NULL,
  patient_id              uuid NOT NULL,
  appointment_id          uuid,
  queue_entry_id          uuid,
  visit_type_id           uuid,
  service_date            date NOT NULL,
  source                  text NOT NULL CHECK (source IN ('appointment', 'walk_in', 'referral')),
  category                text NOT NULL CHECK (category IN ('new', 'follow_up')),
  -- R9-4: the finished visit this one is a free follow-up of.
  free_follow_up_of_id    uuid,
  -- D-07: the visit this one was referred from.
  referred_from_id        uuid,
  referral_note           text CHECK (referral_note IS NULL OR length(referral_note) <= 1000),
  reason                  text CHECK (reason IS NULL OR length(reason) <= 500),
  status                  text NOT NULL DEFAULT 'arrived'
                            CHECK (status IN ('arrived', 'in_progress', 'on_hold', 'finished', 'cancelled', 'entered_in_error')),
  arrived_at              timestamptz NOT NULL DEFAULT now(),
  started_at              timestamptz,
  finished_at             timestamptz,
  finished_by             uuid,
  hold_reason             text,
  follow_up               text CHECK (follow_up IS NULL OR follow_up IN ('none', 'date')),
  follow_up_date          date,
  follow_up_advice        text CHECK (follow_up_advice IS NULL OR length(follow_up_advice) <= 1000),
  end_reason              text,
  ended_at                timestamptz,
  ended_by                uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  created_by              uuid,
  updated_at              timestamptz NOT NULL DEFAULT now(),
  updated_by              uuid,
  version                 integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_encounters_finished CHECK (status <> 'finished' OR (follow_up IS NOT NULL AND finished_at IS NOT NULL)),
  CONSTRAINT ck_encounters_follow_up CHECK ((follow_up = 'date') = (follow_up_date IS NOT NULL)),
  CONSTRAINT ck_encounters_ended CHECK (status NOT IN ('cancelled', 'entered_in_error') OR end_reason IS NOT NULL),
  CONSTRAINT ck_encounters_referral CHECK ((source = 'referral') = (referred_from_id IS NOT NULL)),
  CONSTRAINT ck_encounters_hold CHECK (status <> 'on_hold' OR hold_reason IS NOT NULL),
  CONSTRAINT fk_encounters_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_encounters_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_encounters_department FOREIGN KEY (tenant_id, department_id) REFERENCES app.departments (tenant_id, id),
  CONSTRAINT fk_encounters_doctor FOREIGN KEY (tenant_id, doctor_membership_id) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_encounters_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_encounters_appointment FOREIGN KEY (tenant_id, appointment_id) REFERENCES app.appointments (tenant_id, id),
  CONSTRAINT fk_encounters_queue_entry FOREIGN KEY (tenant_id, queue_entry_id) REFERENCES app.queue_entries (tenant_id, id),
  CONSTRAINT fk_encounters_visit_type FOREIGN KEY (tenant_id, visit_type_id) REFERENCES app.visit_types (tenant_id, id)
);
CREATE UNIQUE INDEX ux_encounters_tenant_id_id ON app.encounters (tenant_id, id);
CREATE UNIQUE INDEX ux_encounters_number ON app.encounters (tenant_id, number);
CREATE UNIQUE INDEX ux_encounters_appointment ON app.encounters (tenant_id, appointment_id) WHERE appointment_id IS NOT NULL;
ALTER TABLE app.encounters
  ADD CONSTRAINT fk_encounters_follow_up_of FOREIGN KEY (tenant_id, free_follow_up_of_id) REFERENCES app.encounters (tenant_id, id),
  ADD CONSTRAINT fk_encounters_referred_from FOREIGN KEY (tenant_id, referred_from_id) REFERENCES app.encounters (tenant_id, id);
CREATE INDEX ix_encounters_branch_day ON app.encounters (tenant_id, branch_id, service_date);
CREATE INDEX ix_encounters_doctor_day ON app.encounters (tenant_id, doctor_membership_id, service_date);
CREATE INDEX ix_encounters_patient ON app.encounters (tenant_id, patient_id, arrived_at DESC);
CREATE INDEX ix_encounters_open ON app.encounters (tenant_id, service_date) WHERE status IN ('arrived', 'in_progress', 'on_hold');
SELECT app.enable_tenant_rls('app.encounters');
-- OP-04: final statuses. The patient may still move on merge.
CREATE TRIGGER trg_encounters_final BEFORE UPDATE OR DELETE ON app.encounters
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('finished,cancelled,entered_in_error', 'patient_id');

-- The queue entry knows its visit; reassignment marks the old entry transferred (OP-05).
ALTER TABLE app.queue_entries ADD COLUMN encounter_id uuid;
ALTER TABLE app.queue_entries ADD CONSTRAINT fk_queue_entries_encounter
  FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id);
ALTER TABLE app.queue_entries DROP CONSTRAINT queue_entries_status_check;
ALTER TABLE app.queue_entries ADD CONSTRAINT queue_entries_status_check
  CHECK (status IN ('waiting', 'called', 'completed', 'left', 'transferred'));
ALTER TABLE app.queue_entries DROP CONSTRAINT ck_queue_entries_source;
ALTER TABLE app.queue_entries DROP CONSTRAINT queue_entries_source_check;
ALTER TABLE app.queue_entries ADD CONSTRAINT queue_entries_source_check
  CHECK (source IN ('appointment', 'walk_in', 'referral', 'transfer'));
ALTER TABLE app.queue_entries ADD CONSTRAINT ck_queue_entries_source
  CHECK ((source = 'appointment') = (appointment_id IS NOT NULL) OR source = 'transfer');
CREATE INDEX ix_queue_entries_encounter ON app.queue_entries (tenant_id, encounter_id);

-- Charge service (ADJ-05). Prices are stored on the charge (OP-07).
CREATE TABLE app.charges (
  id                    uuid PRIMARY KEY,
  tenant_id             uuid NOT NULL REFERENCES app.organizations (id),
  hospital_id           uuid NOT NULL,
  branch_id             uuid NOT NULL,
  patient_id            uuid NOT NULL,
  encounter_id          uuid NOT NULL,
  service_id            uuid NOT NULL,
  description           text NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
  quantity              integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
  unit_price_minor      bigint NOT NULL CHECK (unit_price_minor >= 0),
  tax_rate_bp           integer NOT NULL DEFAULT 0 CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  tax_code              text,
  sac_hsn               text,
  amount_minor          bigint NOT NULL CHECK (amount_minor >= 0),
  tax_minor             bigint NOT NULL CHECK (tax_minor >= 0),
  tariff_id             uuid,
  origin                text NOT NULL CHECK (origin IN ('consultation', 'manual')),
  status                text NOT NULL DEFAULT 'unbilled' CHECK (status IN ('unbilled', 'billed', 'cancelled')),
  bill_id               uuid,
  cancel_reason         text,
  cancelled_at          timestamptz,
  cancelled_by          uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid,
  version               integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_charges_amount CHECK (amount_minor = unit_price_minor * quantity),
  CONSTRAINT ck_charges_billed CHECK ((status = 'billed') = (bill_id IS NOT NULL)),
  CONSTRAINT ck_charges_cancel CHECK (status <> 'cancelled' OR cancel_reason IS NOT NULL),
  CONSTRAINT fk_charges_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_charges_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_charges_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_charges_encounter FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_charges_service FOREIGN KEY (tenant_id, service_id) REFERENCES app.services (tenant_id, id)
);
CREATE UNIQUE INDEX ux_charges_tenant_id_id ON app.charges (tenant_id, id);
CREATE INDEX ix_charges_encounter ON app.charges (tenant_id, encounter_id);
CREATE INDEX ix_charges_patient ON app.charges (tenant_id, patient_id);
-- One consultation charge per visit while it is not cancelled (R9-3).
CREATE UNIQUE INDEX ux_charges_consultation ON app.charges (tenant_id, encounter_id)
  WHERE origin = 'consultation' AND status <> 'cancelled';
SELECT app.enable_tenant_rls('app.charges');
CREATE TRIGGER trg_charges_final BEFORE UPDATE OR DELETE ON app.charges
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('cancelled', 'patient_id');
-- Billed charges change only their status and bill (when the bill is cancelled, OP-08).
CREATE TRIGGER trg_charges_billed BEFORE UPDATE OR DELETE ON app.charges
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('billed', 'status,bill_id,patient_id');

-- Bills (OPD, R9-6): issued with a number at once; never edited (OP-08).
CREATE TABLE app.bills (
  id                    uuid PRIMARY KEY,
  tenant_id             uuid NOT NULL REFERENCES app.organizations (id),
  number                text NOT NULL,
  hospital_id           uuid NOT NULL,
  branch_id             uuid NOT NULL,
  patient_id            uuid NOT NULL,
  encounter_id          uuid NOT NULL,
  -- Snapshots for the printed bill.
  patient_name          text NOT NULL,
  patient_uhid          text NOT NULL,
  issuer                jsonb NOT NULL,
  subtotal_minor        bigint NOT NULL CHECK (subtotal_minor >= 0),
  tax_minor             bigint NOT NULL CHECK (tax_minor >= 0),
  total_minor           bigint NOT NULL CHECK (total_minor >= 0),
  paid_minor            bigint NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
  status                text NOT NULL CHECK (status IN ('issued', 'partially_paid', 'paid', 'cancelled')),
  issued_at             timestamptz NOT NULL DEFAULT now(),
  issued_by             uuid,
  cancel_reason         text,
  cancelled_at          timestamptz,
  cancelled_by          uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid,
  version               integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_bills_total CHECK (total_minor = subtotal_minor + tax_minor),
  CONSTRAINT ck_bills_paid CHECK (paid_minor <= total_minor),
  CONSTRAINT ck_bills_cancel CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL)),
  CONSTRAINT ck_bills_cancel_unpaid CHECK (status <> 'cancelled' OR paid_minor = 0),
  CONSTRAINT fk_bills_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_bills_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_bills_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_bills_encounter FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id)
);
CREATE UNIQUE INDEX ux_bills_tenant_id_id ON app.bills (tenant_id, id);
CREATE UNIQUE INDEX ux_bills_number ON app.bills (tenant_id, number);
CREATE INDEX ix_bills_encounter ON app.bills (tenant_id, encounter_id);
CREATE INDEX ix_bills_patient ON app.bills (tenant_id, patient_id);
CREATE INDEX ix_bills_branch_day ON app.bills (tenant_id, branch_id, issued_at);
SELECT app.enable_tenant_rls('app.bills');
CREATE TRIGGER trg_bills_cancelled BEFORE UPDATE OR DELETE ON app.bills
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('cancelled', 'patient_id');
CREATE TRIGGER trg_bills_issued BEFORE UPDATE OR DELETE ON app.bills
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('issued,partially_paid,paid',
    'status,paid_minor,cancel_reason,cancelled_at,cancelled_by,patient_id');
ALTER TABLE app.charges ADD CONSTRAINT fk_charges_bill FOREIGN KEY (tenant_id, bill_id) REFERENCES app.bills (tenant_id, id);

CREATE TABLE app.bill_lines (
  id                    uuid PRIMARY KEY,
  tenant_id             uuid NOT NULL REFERENCES app.organizations (id),
  bill_id               uuid NOT NULL,
  charge_id             uuid NOT NULL,
  line_no               integer NOT NULL CHECK (line_no > 0),
  description           text NOT NULL,
  sac_hsn               text,
  quantity              integer NOT NULL,
  unit_price_minor      bigint NOT NULL,
  amount_minor          bigint NOT NULL,
  tax_rate_bp           integer NOT NULL,
  tax_minor             bigint NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_bill_lines_bill FOREIGN KEY (tenant_id, bill_id) REFERENCES app.bills (tenant_id, id),
  CONSTRAINT fk_bill_lines_charge FOREIGN KEY (tenant_id, charge_id) REFERENCES app.charges (tenant_id, id)
);
CREATE UNIQUE INDEX ux_bill_lines_line ON app.bill_lines (tenant_id, bill_id, line_no);
SELECT app.enable_tenant_rls('app.bill_lines');

-- Payments and receipts (R9-7): never edited; voided the same day with a reason.
CREATE TABLE app.payments (
  id                    uuid PRIMARY KEY,
  tenant_id             uuid NOT NULL REFERENCES app.organizations (id),
  receipt_number        text NOT NULL,
  hospital_id           uuid NOT NULL,
  branch_id             uuid NOT NULL,
  patient_id            uuid NOT NULL,
  bill_id               uuid NOT NULL,
  amount_minor          bigint NOT NULL CHECK (amount_minor > 0),
  mode                  text NOT NULL CHECK (mode IN ('cash', 'card', 'upi', 'bank_transfer', 'other')),
  reference             text CHECK (reference IS NULL OR length(reference) <= 100),
  received_at           timestamptz NOT NULL DEFAULT now(),
  received_by           uuid,
  status                text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'voided')),
  void_reason           text,
  voided_at             timestamptz,
  voided_by             uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid,
  version               integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_payments_reference CHECK (mode = 'cash' OR reference IS NOT NULL),
  CONSTRAINT ck_payments_void CHECK ((status = 'voided') = (void_reason IS NOT NULL)),
  CONSTRAINT fk_payments_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_payments_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_payments_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_payments_bill FOREIGN KEY (tenant_id, bill_id) REFERENCES app.bills (tenant_id, id)
);
CREATE UNIQUE INDEX ux_payments_receipt ON app.payments (tenant_id, receipt_number);
CREATE INDEX ix_payments_bill ON app.payments (tenant_id, bill_id);
CREATE INDEX ix_payments_patient ON app.payments (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.payments');
CREATE TRIGGER trg_payments_voided BEFORE UPDATE OR DELETE ON app.payments
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('voided', 'patient_id');
CREATE TRIGGER trg_payments_received BEFORE UPDATE OR DELETE ON app.payments
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('received',
    'status,void_reason,voided_at,voided_by,patient_id');

-- Queue display board is a subscription feature, enabled unless a plan or override turns it off (R9-10).
INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('feature.queue_display', '{"enabled": true}', 'Waiting-room queue display board (Phase 09)')
ON CONFLICT (key) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON app.encounters, app.charges, app.bills, app.payments TO app_user, platform_user;
GRANT SELECT, INSERT ON app.bill_lines TO app_user, platform_user;
