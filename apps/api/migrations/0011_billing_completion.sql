-- Phase 13A: billing completion (docs/phases/PHASE_13_BILLING_PHARMACY.md §4–§7): direct visits, discounts with
-- approval, credit notes, refunds, deposits, payer share, cashier day-end closing and doctor revenue share. Issued
-- documents are never edited or deleted: corrections are credit notes, refunds and cancellations with a reason.

-- ---------------------------------------------------------------------------------------------- direct visits (R13-8)
ALTER TABLE app.encounters DROP CONSTRAINT encounters_type_check;
ALTER TABLE app.encounters ADD CONSTRAINT encounters_type_check CHECK (type IN ('opd', 'direct'));
ALTER TABLE app.encounters ALTER COLUMN doctor_membership_id DROP NOT NULL;
ALTER TABLE app.encounters ADD COLUMN referring_doctor text
  CHECK (referring_doctor IS NULL OR length(btrim(referring_doctor)) BETWEEN 1 AND 200);
ALTER TABLE app.encounters ADD CONSTRAINT ck_encounters_doctor
  CHECK ((type = 'opd') = (doctor_membership_id IS NOT NULL));
ALTER TABLE app.encounters ADD CONSTRAINT ck_encounters_referring CHECK (type = 'direct' OR referring_doctor IS NULL);
ALTER TABLE app.encounters DROP CONSTRAINT encounters_source_check;
ALTER TABLE app.encounters ADD CONSTRAINT encounters_source_check
  CHECK (source IN ('appointment', 'walk_in', 'referral', 'direct'));
ALTER TABLE app.encounters ADD CONSTRAINT ck_encounters_direct_source CHECK ((type = 'direct') = (source = 'direct'));

-- ---------------------------------------------------------------------------------------------- charges (R13-11)
-- The doctor a charge is attributed to, for revenue share: consultation = visit doctor, order = advising doctor.
ALTER TABLE app.charges ADD COLUMN doctor_membership_id uuid;
ALTER TABLE app.charges ADD CONSTRAINT fk_charges_doctor
  FOREIGN KEY (tenant_id, doctor_membership_id) REFERENCES app.memberships (tenant_id, id);
-- Billed and cancelled charges are final; the attribution is filled once here, before the triggers see a change.
ALTER TABLE app.charges DISABLE TRIGGER trg_charges_final;
ALTER TABLE app.charges DISABLE TRIGGER trg_charges_billed;
UPDATE app.charges c SET doctor_membership_id = e.doctor_membership_id
  FROM app.encounters e WHERE e.id = c.encounter_id AND c.origin = 'consultation';
UPDATE app.charges c SET doctor_membership_id = o.advised_by
  FROM app.service_orders o WHERE o.charge_id = c.id AND c.origin = 'order';
ALTER TABLE app.charges ENABLE TRIGGER trg_charges_final;
ALTER TABLE app.charges ENABLE TRIGGER trg_charges_billed;
CREATE INDEX ix_charges_doctor ON app.charges (tenant_id, doctor_membership_id) WHERE doctor_membership_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------- discount approvals (R13-1)
CREATE TABLE app.discount_approvals (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL REFERENCES app.organizations (id),
  hospital_id       uuid NOT NULL,
  branch_id         uuid NOT NULL,
  patient_id        uuid NOT NULL,
  encounter_id      uuid,
  max_amount_minor  bigint NOT NULL CHECK (max_amount_minor > 0),
  reason            text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'used')),
  requested_at      timestamptz NOT NULL DEFAULT now(),
  requested_by      uuid NOT NULL,
  valid_until       timestamptz NOT NULL,
  decided_at        timestamptz,
  decided_by        uuid,
  decision_note     text CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  used_bill_id      uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid,
  version           integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_discount_approvals_decided CHECK (status = 'pending' OR (decided_at IS NOT NULL AND decided_by IS NOT NULL)),
  CONSTRAINT ck_discount_approvals_used CHECK ((status = 'used') = (used_bill_id IS NOT NULL)),
  CONSTRAINT fk_discount_approvals_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_discount_approvals_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_discount_approvals_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_discount_approvals_encounter FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_discount_approvals_bill FOREIGN KEY (tenant_id, used_bill_id) REFERENCES app.bills (tenant_id, id)
);
CREATE UNIQUE INDEX ux_discount_approvals_tenant_id_id ON app.discount_approvals (tenant_id, id);
CREATE INDEX ix_discount_approvals_branch ON app.discount_approvals (tenant_id, branch_id, status, requested_at DESC);
SELECT app.enable_tenant_rls('app.discount_approvals');
CREATE TRIGGER trg_discount_approvals_final BEFORE UPDATE OR DELETE ON app.discount_approvals
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('rejected,used', 'patient_id');
CREATE TRIGGER trg_discount_approvals_approved BEFORE UPDATE OR DELETE ON app.discount_approvals
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('approved', 'status,used_bill_id,patient_id');

-- ---------------------------------------------------------------------------------------------- bills (R13-1, R13-3, R13-7)
CREATE UNIQUE INDEX ux_patient_coverages_tenant_id_id ON app.patient_coverages (tenant_id, id);
ALTER TABLE app.bills
  ADD COLUMN discount_minor        bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  ADD COLUMN discount_reason       text CHECK (discount_reason IS NULL OR length(btrim(discount_reason)) BETWEEN 3 AND 500),
  ADD COLUMN discount_approval_id  uuid,
  ADD COLUMN payer_coverage_id     uuid,
  ADD COLUMN payer_name            text,
  ADD COLUMN payer_minor           bigint NOT NULL DEFAULT 0 CHECK (payer_minor >= 0),
  ADD COLUMN payer_paid_minor      bigint NOT NULL DEFAULT 0 CHECK (payer_paid_minor >= 0),
  ADD COLUMN credited_minor        bigint NOT NULL DEFAULT 0 CHECK (credited_minor >= 0),
  ADD COLUMN credited_payer_minor  bigint NOT NULL DEFAULT 0 CHECK (credited_payer_minor >= 0),
  ADD COLUMN refunded_minor        bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
  ADD CONSTRAINT ck_bills_discount CHECK ((discount_minor > 0) = (discount_reason IS NOT NULL)),
  ADD CONSTRAINT ck_bills_payer CHECK ((payer_minor > 0) = (payer_coverage_id IS NOT NULL) AND payer_minor <= total_minor
    AND (payer_coverage_id IS NULL) = (payer_name IS NULL)),
  ADD CONSTRAINT ck_bills_credited CHECK (credited_minor <= total_minor AND credited_payer_minor <= credited_minor
    AND credited_payer_minor <= payer_minor),
  -- The payer may have paid more than its share after a credit note; that difference is a refund due.
  ADD CONSTRAINT ck_bills_payer_paid CHECK (payer_paid_minor <= paid_minor AND payer_paid_minor <= payer_minor),
  ADD CONSTRAINT ck_bills_refunded CHECK (refunded_minor <= paid_minor),
  ADD CONSTRAINT fk_bills_discount_approval FOREIGN KEY (tenant_id, discount_approval_id)
    REFERENCES app.discount_approvals (tenant_id, id),
  ADD CONSTRAINT fk_bills_coverage FOREIGN KEY (tenant_id, payer_coverage_id) REFERENCES app.patient_coverages (tenant_id, id);
ALTER TABLE app.bills DROP CONSTRAINT bills_status_check;
ALTER TABLE app.bills ADD CONSTRAINT bills_status_check
  CHECK (status IN ('issued', 'partially_paid', 'paid', 'credited', 'cancelled'));
DROP TRIGGER trg_bills_issued ON app.bills;
CREATE TRIGGER trg_bills_issued BEFORE UPDATE OR DELETE ON app.bills
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('issued,partially_paid,paid,credited',
    'status,paid_minor,payer_paid_minor,credited_minor,credited_payer_minor,refunded_minor,cancel_reason,cancelled_at,cancelled_by,patient_id');
CREATE INDEX ix_bills_open ON app.bills (tenant_id, branch_id, issued_at) WHERE status IN ('issued', 'partially_paid', 'credited');

-- Line discount (spread over lines, before tax); amount_minor stays the taxable value after discount.
ALTER TABLE app.bill_lines ADD COLUMN discount_minor bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0);
CREATE UNIQUE INDEX ux_bill_lines_tenant_id_id ON app.bill_lines (tenant_id, id);

-- ---------------------------------------------------------------------------------------------- credit notes (R13-2)
CREATE TABLE app.credit_notes (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  number           text NOT NULL,
  hospital_id      uuid NOT NULL,
  branch_id        uuid NOT NULL,
  patient_id       uuid NOT NULL,
  bill_id          uuid NOT NULL,
  reason           text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  subtotal_minor   bigint NOT NULL CHECK (subtotal_minor >= 0),
  tax_minor        bigint NOT NULL CHECK (tax_minor >= 0),
  total_minor      bigint NOT NULL CHECK (total_minor > 0),
  payer_minor      bigint NOT NULL DEFAULT 0 CHECK (payer_minor >= 0 AND payer_minor <= total_minor),
  status           text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'cancelled')),
  issued_at        timestamptz NOT NULL DEFAULT now(),
  issued_by        uuid,
  cancel_reason    text,
  cancelled_at     timestamptz,
  cancelled_by     uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  version          integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_credit_notes_total CHECK (total_minor = subtotal_minor + tax_minor),
  CONSTRAINT ck_credit_notes_cancel CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL)),
  CONSTRAINT fk_credit_notes_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_credit_notes_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_credit_notes_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_credit_notes_bill FOREIGN KEY (tenant_id, bill_id) REFERENCES app.bills (tenant_id, id)
);
CREATE UNIQUE INDEX ux_credit_notes_tenant_id_id ON app.credit_notes (tenant_id, id);
CREATE UNIQUE INDEX ux_credit_notes_number ON app.credit_notes (tenant_id, number);
CREATE INDEX ix_credit_notes_bill ON app.credit_notes (tenant_id, bill_id);
CREATE INDEX ix_credit_notes_branch_day ON app.credit_notes (tenant_id, branch_id, issued_at);
SELECT app.enable_tenant_rls('app.credit_notes');
CREATE TRIGGER trg_credit_notes_cancelled BEFORE UPDATE OR DELETE ON app.credit_notes
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('cancelled', 'patient_id');
CREATE TRIGGER trg_credit_notes_issued BEFORE UPDATE OR DELETE ON app.credit_notes
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('issued',
    'status,cancel_reason,cancelled_at,cancelled_by,patient_id');

CREATE TABLE app.credit_note_lines (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  credit_note_id   uuid NOT NULL,
  bill_line_id     uuid NOT NULL,
  quantity         integer CHECK (quantity IS NULL OR quantity > 0),
  amount_minor     bigint NOT NULL CHECK (amount_minor >= 0),
  tax_minor        bigint NOT NULL CHECK (tax_minor >= 0),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_credit_note_lines_value CHECK (amount_minor + tax_minor > 0),
  CONSTRAINT fk_credit_note_lines_note FOREIGN KEY (tenant_id, credit_note_id) REFERENCES app.credit_notes (tenant_id, id),
  CONSTRAINT fk_credit_note_lines_line FOREIGN KEY (tenant_id, bill_line_id) REFERENCES app.bill_lines (tenant_id, id)
);
CREATE INDEX ix_credit_note_lines_line ON app.credit_note_lines (tenant_id, bill_line_id);
CREATE INDEX ix_credit_note_lines_note ON app.credit_note_lines (tenant_id, credit_note_id);
SELECT app.enable_tenant_rls('app.credit_note_lines');

-- ---------------------------------------------------------------------------------------------- deposits (R13-6)
CREATE TABLE app.deposits (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  receipt_number   text NOT NULL,
  hospital_id      uuid NOT NULL,
  branch_id        uuid NOT NULL,
  patient_id       uuid NOT NULL,
  amount_minor     bigint NOT NULL CHECK (amount_minor > 0),
  mode             text NOT NULL CHECK (mode IN ('cash', 'card', 'upi', 'bank_transfer', 'other')),
  reference        text CHECK (reference IS NULL OR length(reference) <= 100),
  note             text CHECK (note IS NULL OR length(note) <= 500),
  applied_minor    bigint NOT NULL DEFAULT 0 CHECK (applied_minor >= 0),
  refunded_minor   bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
  received_at      timestamptz NOT NULL DEFAULT now(),
  received_by      uuid,
  status           text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'voided')),
  void_reason      text,
  voided_at        timestamptz,
  voided_by        uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  version          integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_deposits_reference CHECK (mode = 'cash' OR reference IS NOT NULL),
  CONSTRAINT ck_deposits_balance CHECK (applied_minor + refunded_minor <= amount_minor),
  CONSTRAINT ck_deposits_void CHECK ((status = 'voided') = (void_reason IS NOT NULL)),
  CONSTRAINT ck_deposits_void_unused CHECK (status <> 'voided' OR (applied_minor = 0 AND refunded_minor = 0)),
  CONSTRAINT fk_deposits_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_deposits_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_deposits_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id)
);
CREATE UNIQUE INDEX ux_deposits_tenant_id_id ON app.deposits (tenant_id, id);
CREATE UNIQUE INDEX ux_deposits_receipt ON app.deposits (tenant_id, receipt_number);
CREATE INDEX ix_deposits_patient ON app.deposits (tenant_id, patient_id);
CREATE INDEX ix_deposits_branch_day ON app.deposits (tenant_id, branch_id, received_at);
SELECT app.enable_tenant_rls('app.deposits');
CREATE TRIGGER trg_deposits_voided BEFORE UPDATE OR DELETE ON app.deposits
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('voided', 'patient_id');
CREATE TRIGGER trg_deposits_received BEFORE UPDATE OR DELETE ON app.deposits
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('received',
    'applied_minor,refunded_minor,status,void_reason,voided_at,voided_by,patient_id');

-- ---------------------------------------------------------------------------------------------- payments (R13-6, R13-7)
ALTER TABLE app.payments ADD COLUMN deposit_id uuid;
ALTER TABLE app.payments ADD COLUMN payer boolean NOT NULL DEFAULT false;
ALTER TABLE app.payments ADD CONSTRAINT fk_payments_deposit
  FOREIGN KEY (tenant_id, deposit_id) REFERENCES app.deposits (tenant_id, id);
ALTER TABLE app.payments DROP CONSTRAINT payments_mode_check;
ALTER TABLE app.payments ADD CONSTRAINT payments_mode_check
  CHECK (mode IN ('cash', 'card', 'upi', 'bank_transfer', 'other', 'deposit'));
ALTER TABLE app.payments DROP CONSTRAINT ck_payments_reference;
ALTER TABLE app.payments ADD CONSTRAINT ck_payments_reference CHECK (mode IN ('cash', 'deposit') OR reference IS NOT NULL);
ALTER TABLE app.payments ADD CONSTRAINT ck_payments_deposit CHECK ((mode = 'deposit') = (deposit_id IS NOT NULL));
ALTER TABLE app.payments ADD CONSTRAINT ck_payments_payer_deposit CHECK (NOT (payer AND mode = 'deposit'));
CREATE INDEX ix_payments_branch_day ON app.payments (tenant_id, branch_id, received_at);
CREATE INDEX ix_payments_deposit ON app.payments (tenant_id, deposit_id) WHERE deposit_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------- refunds (R13-4)
CREATE TABLE app.refunds (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  number           text NOT NULL,
  hospital_id      uuid NOT NULL,
  branch_id        uuid NOT NULL,
  patient_id       uuid NOT NULL,
  bill_id          uuid,
  deposit_id       uuid,
  amount_minor     bigint NOT NULL CHECK (amount_minor > 0),
  mode             text NOT NULL CHECK (mode IN ('cash', 'card', 'upi', 'bank_transfer', 'other')),
  reference        text CHECK (reference IS NULL OR length(reference) <= 100),
  reason           text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  paid_at          timestamptz NOT NULL DEFAULT now(),
  paid_by          uuid,
  status           text NOT NULL DEFAULT 'paid' CHECK (status IN ('paid', 'voided')),
  void_reason      text,
  voided_at        timestamptz,
  voided_by        uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  version          integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_refunds_source CHECK ((bill_id IS NULL) <> (deposit_id IS NULL)),
  CONSTRAINT ck_refunds_reference CHECK (mode = 'cash' OR reference IS NOT NULL),
  CONSTRAINT ck_refunds_void CHECK ((status = 'voided') = (void_reason IS NOT NULL)),
  CONSTRAINT fk_refunds_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_refunds_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_refunds_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_refunds_bill FOREIGN KEY (tenant_id, bill_id) REFERENCES app.bills (tenant_id, id),
  CONSTRAINT fk_refunds_deposit FOREIGN KEY (tenant_id, deposit_id) REFERENCES app.deposits (tenant_id, id)
);
CREATE UNIQUE INDEX ux_refunds_tenant_id_id ON app.refunds (tenant_id, id);
CREATE UNIQUE INDEX ux_refunds_number ON app.refunds (tenant_id, number);
CREATE INDEX ix_refunds_bill ON app.refunds (tenant_id, bill_id) WHERE bill_id IS NOT NULL;
CREATE INDEX ix_refunds_deposit ON app.refunds (tenant_id, deposit_id) WHERE deposit_id IS NOT NULL;
CREATE INDEX ix_refunds_branch_day ON app.refunds (tenant_id, branch_id, paid_at);
SELECT app.enable_tenant_rls('app.refunds');
CREATE TRIGGER trg_refunds_voided BEFORE UPDATE OR DELETE ON app.refunds
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('voided', 'patient_id');
CREATE TRIGGER trg_refunds_paid BEFORE UPDATE OR DELETE ON app.refunds
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('paid',
    'status,void_reason,voided_at,voided_by,patient_id');

-- ---------------------------------------------------------------------------------------------- day-end closing (R13-9)
CREATE TABLE app.cash_closings (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES app.organizations (id),
  hospital_id          uuid NOT NULL,
  branch_id            uuid NOT NULL,
  cashier_id           uuid NOT NULL,
  business_date        date NOT NULL,
  -- Totals per mode at closing: {"cash": {"in": n, "out": n}, ...}; computed, never typed (BL-06).
  totals               jsonb NOT NULL,
  expected_cash_minor  bigint NOT NULL,
  counted_cash_minor   bigint NOT NULL CHECK (counted_cash_minor >= 0),
  difference_minor     bigint NOT NULL,
  note                 text CHECK (note IS NULL OR length(note) <= 500),
  closed_at            timestamptz NOT NULL DEFAULT now(),
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  CONSTRAINT ck_cash_closings_difference CHECK (difference_minor = counted_cash_minor - expected_cash_minor),
  CONSTRAINT fk_cash_closings_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_cash_closings_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_cash_closings_cashier FOREIGN KEY (tenant_id, cashier_id) REFERENCES app.memberships (tenant_id, id)
);
CREATE UNIQUE INDEX ux_cash_closings_day ON app.cash_closings (tenant_id, branch_id, cashier_id, business_date);
SELECT app.enable_tenant_rls('app.cash_closings');

-- ---------------------------------------------------------------------------------------------- revenue share (R13-11)
CREATE TABLE app.revenue_share_rules (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  doctor_id        uuid NOT NULL,
  service_id       uuid,
  category_id      uuid,
  basis            text NOT NULL CHECK (basis IN ('percent', 'fixed')),
  percent_bp       integer CHECK (percent_bp IS NULL OR percent_bp BETWEEN 1 AND 10000),
  amount_minor     bigint CHECK (amount_minor IS NULL OR amount_minor > 0),
  effective_from   date NOT NULL,
  effective_to     date,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  version          integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_revenue_share_rules_value CHECK ((basis = 'percent') = (percent_bp IS NOT NULL)
    AND (basis = 'fixed') = (amount_minor IS NOT NULL)),
  CONSTRAINT ck_revenue_share_rules_target CHECK (service_id IS NULL OR category_id IS NULL),
  CONSTRAINT ck_revenue_share_rules_dates CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CONSTRAINT fk_revenue_share_rules_doctor FOREIGN KEY (tenant_id, doctor_id) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_revenue_share_rules_service FOREIGN KEY (tenant_id, service_id) REFERENCES app.services (tenant_id, id),
  CONSTRAINT fk_revenue_share_rules_category FOREIGN KEY (tenant_id, category_id) REFERENCES app.service_categories (tenant_id, id)
);
CREATE UNIQUE INDEX ux_revenue_share_rules_tenant_id_id ON app.revenue_share_rules (tenant_id, id);
CREATE INDEX ix_revenue_share_rules_doctor ON app.revenue_share_rules (tenant_id, doctor_id, effective_from);
SELECT app.enable_tenant_rls('app.revenue_share_rules');

-- Accruals are stored when a bill is issued and reversed by negative rows (BL-07); never updated.
CREATE TABLE app.revenue_share_accruals (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  doctor_id        uuid NOT NULL,
  hospital_id      uuid NOT NULL,
  branch_id        uuid NOT NULL,
  bill_id          uuid NOT NULL,
  bill_line_id     uuid NOT NULL,
  credit_note_id   uuid,
  rule_id          uuid NOT NULL,
  base_minor       bigint NOT NULL,
  amount_minor     bigint NOT NULL,
  accrued_at       timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  CONSTRAINT fk_revenue_share_accruals_doctor FOREIGN KEY (tenant_id, doctor_id) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_revenue_share_accruals_bill FOREIGN KEY (tenant_id, bill_id) REFERENCES app.bills (tenant_id, id),
  CONSTRAINT fk_revenue_share_accruals_line FOREIGN KEY (tenant_id, bill_line_id) REFERENCES app.bill_lines (tenant_id, id),
  CONSTRAINT fk_revenue_share_accruals_note FOREIGN KEY (tenant_id, credit_note_id) REFERENCES app.credit_notes (tenant_id, id),
  CONSTRAINT fk_revenue_share_accruals_rule FOREIGN KEY (tenant_id, rule_id) REFERENCES app.revenue_share_rules (tenant_id, id)
);
CREATE INDEX ix_revenue_share_accruals_doctor ON app.revenue_share_accruals (tenant_id, doctor_id, accrued_at);
CREATE INDEX ix_revenue_share_accruals_bill ON app.revenue_share_accruals (tenant_id, bill_id);
SELECT app.enable_tenant_rls('app.revenue_share_accruals');

CREATE TABLE app.revenue_share_payouts (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  doctor_id        uuid NOT NULL,
  hospital_id      uuid NOT NULL,
  period_from      date NOT NULL,
  period_to        date NOT NULL,
  amount_minor     bigint NOT NULL CHECK (amount_minor > 0),
  mode             text NOT NULL CHECK (mode IN ('cash', 'card', 'upi', 'bank_transfer', 'cheque', 'other')),
  reference        text CHECK (reference IS NULL OR length(reference) <= 100),
  note             text CHECK (note IS NULL OR length(note) <= 500),
  paid_at          timestamptz NOT NULL DEFAULT now(),
  paid_by          uuid,
  status           text NOT NULL DEFAULT 'paid' CHECK (status IN ('paid', 'voided')),
  void_reason      text,
  voided_at        timestamptz,
  voided_by        uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  version          integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_revenue_share_payouts_period CHECK (period_to >= period_from),
  CONSTRAINT ck_revenue_share_payouts_void CHECK ((status = 'voided') = (void_reason IS NOT NULL)),
  CONSTRAINT fk_revenue_share_payouts_doctor FOREIGN KEY (tenant_id, doctor_id) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_revenue_share_payouts_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id)
);
CREATE INDEX ix_revenue_share_payouts_doctor ON app.revenue_share_payouts (tenant_id, doctor_id, period_from);
SELECT app.enable_tenant_rls('app.revenue_share_payouts');
CREATE TRIGGER trg_revenue_share_payouts_voided BEFORE UPDATE OR DELETE ON app.revenue_share_payouts
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('voided', '');
CREATE TRIGGER trg_revenue_share_payouts_paid BEFORE UPDATE OR DELETE ON app.revenue_share_payouts
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('paid', 'status,void_reason,voided_at,voided_by');

-- ---------------------------------------------------------------------------------------------- entitlements (R13-12)
INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('feature.billing.advanced', '{"enabled": true}', 'Deposits, payer share and direct visits (Phase 13)'),
  ('feature.revenue_share', '{"enabled": true}', 'Doctor revenue share and payouts (Phase 13)')
ON CONFLICT (key) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON app.discount_approvals, app.credit_notes, app.deposits, app.refunds,
  app.revenue_share_rules, app.revenue_share_payouts TO app_user, platform_user;
GRANT SELECT, INSERT ON app.credit_note_lines, app.cash_closings, app.revenue_share_accruals TO app_user, platform_user;
