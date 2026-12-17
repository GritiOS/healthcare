-- Phase 15D: HR (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md §13–§15). Employees on the one person record (HR-01:
-- a staff member with a login is linked through the membership and never copied; staff without a login hold their
-- own name), credentials with expiry, shifts and rosters, attendance, leave and payroll from the hospital's own pay
-- components (P15-1: no statutory rule is shipped). An approved payroll run is final (HR-02); bank details are stored
-- encrypted and shown masked (HR-03).

-- ---------------------------------------------------------------------------------------------- employees (R15-60)
CREATE TABLE app.employees (
  id                       uuid PRIMARY KEY,
  tenant_id                uuid NOT NULL REFERENCES app.organizations (id),
  number                   text NOT NULL,
  -- Staff with a login: the membership (name, email and phone come from the user). Staff without a login: their own.
  membership_id            uuid,
  full_name                text CHECK (full_name IS NULL OR length(btrim(full_name)) BETWEEN 2 AND 120),
  phone                    text CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{7,14}$'),
  email                    text CHECK (email IS NULL OR length(email) <= 254),
  hospital_id              uuid NOT NULL,
  branch_id                uuid NOT NULL,
  department_id            uuid,
  designation              text NOT NULL CHECK (length(btrim(designation)) BETWEEN 2 AND 80),
  employment_type          text NOT NULL
                             CHECK (employment_type IN ('permanent', 'contract', 'probation', 'trainee', 'consultant', 'part_time')),
  joined_on                date NOT NULL,
  left_on                  date,
  leaving_reason           text CHECK (leaving_reason IS NULL OR length(btrim(leaving_reason)) BETWEEN 3 AND 500),
  reports_to               uuid,
  -- AES-256-GCM ciphertext of the account number; only the last four digits are ever shown (HR-03).
  bank_account_enc         text,
  bank_account_last4       text CHECK (bank_account_last4 IS NULL OR bank_account_last4 ~ '^[0-9]{4}$'),
  bank_ifsc                text CHECK (bank_ifsc IS NULL OR bank_ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  bank_name                text CHECK (bank_name IS NULL OR length(btrim(bank_name)) BETWEEN 2 AND 100),
  emergency_contact_name   text CHECK (emergency_contact_name IS NULL OR length(btrim(emergency_contact_name)) BETWEEN 2 AND 120),
  emergency_contact_phone  text CHECK (emergency_contact_phone IS NULL OR emergency_contact_phone ~ '^\+[1-9][0-9]{7,14}$'),
  created_at               timestamptz NOT NULL DEFAULT now(),
  created_by               uuid,
  updated_at               timestamptz NOT NULL DEFAULT now(),
  updated_by               uuid,
  version                  integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_employees_person CHECK ((membership_id IS NULL) = (full_name IS NOT NULL)
    AND (membership_id IS NULL OR (phone IS NULL AND email IS NULL))),
  CONSTRAINT ck_employees_left CHECK ((left_on IS NULL) = (leaving_reason IS NULL) AND (left_on IS NULL OR left_on >= joined_on)),
  CONSTRAINT ck_employees_bank CHECK ((bank_account_enc IS NULL) = (bank_account_last4 IS NULL)),
  CONSTRAINT ck_employees_manager CHECK (reports_to IS NULL OR reports_to <> id),
  CONSTRAINT fk_employees_membership FOREIGN KEY (tenant_id, membership_id) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_employees_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_employees_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_employees_department FOREIGN KEY (tenant_id, department_id) REFERENCES app.departments (tenant_id, id)
);
CREATE UNIQUE INDEX ux_employees_tenant_id_id ON app.employees (tenant_id, id);
CREATE UNIQUE INDEX ux_employees_number ON app.employees (tenant_id, number);
-- One employee record per person (HR-01).
CREATE UNIQUE INDEX ux_employees_membership ON app.employees (tenant_id, membership_id) WHERE membership_id IS NOT NULL;
CREATE INDEX ix_employees_branch ON app.employees (tenant_id, branch_id, department_id);
ALTER TABLE app.employees ADD CONSTRAINT fk_employees_manager
  FOREIGN KEY (tenant_id, reports_to) REFERENCES app.employees (tenant_id, id);
SELECT app.enable_tenant_rls('app.employees');

-- ---------------------------------------------------------------------------------------------- credentials (R15-61)
CREATE TABLE app.employee_credentials (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  employee_id    uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('registration', 'licence', 'certification', 'other')),
  title          text NOT NULL CHECK (length(btrim(title)) BETWEEN 2 AND 120),
  number         text CHECK (number IS NULL OR length(btrim(number)) BETWEEN 1 AND 60),
  authority      text CHECK (authority IS NULL OR length(btrim(authority)) BETWEEN 2 AND 120),
  issued_on      date,
  expires_on     date,
  -- The expiry date an alert was last sent for; a renewal (new expiry) is alerted again.
  alerted_for    date,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  version        integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_employee_credentials_dates CHECK (expires_on IS NULL OR issued_on IS NULL OR expires_on >= issued_on),
  CONSTRAINT fk_employee_credentials_employee FOREIGN KEY (tenant_id, employee_id) REFERENCES app.employees (tenant_id, id)
);
CREATE UNIQUE INDEX ux_employee_credentials_tenant_id_id ON app.employee_credentials (tenant_id, id);
CREATE INDEX ix_employee_credentials_employee ON app.employee_credentials (tenant_id, employee_id);
CREATE INDEX ix_employee_credentials_expiry ON app.employee_credentials (tenant_id, expires_on) WHERE is_active;
SELECT app.enable_tenant_rls('app.employee_credentials');

-- ---------------------------------------------------------------------------------------------- shifts and rosters (R15-62)
CREATE TABLE app.shifts (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES app.organizations (id),
  branch_id            uuid NOT NULL,
  code                 text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,9}$'),
  name                 text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  starts_at            time NOT NULL,
  -- An end at or before the start crosses midnight.
  ends_at              time NOT NULL CHECK (ends_at <> starts_at),
  late_grace_minutes   integer NOT NULL DEFAULT 10 CHECK (late_grace_minutes BETWEEN 0 AND 120),
  is_active            boolean NOT NULL DEFAULT true,
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  updated_by           uuid,
  version              integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_shifts_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
CREATE UNIQUE INDEX ux_shifts_tenant_id_id ON app.shifts (tenant_id, id);
CREATE UNIQUE INDEX ux_shifts_code ON app.shifts (tenant_id, branch_id, lower(code));
SELECT app.enable_tenant_rls('app.shifts');

-- The plan: one entry per employee and day, a shift or a weekly off. A roster is a plan, not a record, so an entry
-- can be replaced or removed.
CREATE TABLE app.roster_entries (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  employee_id   uuid NOT NULL,
  work_date     date NOT NULL,
  shift_id      uuid,
  weekly_off    boolean NOT NULL DEFAULT false,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  CONSTRAINT ck_roster_entries_kind CHECK ((shift_id IS NULL) = weekly_off),
  CONSTRAINT fk_roster_entries_employee FOREIGN KEY (tenant_id, employee_id) REFERENCES app.employees (tenant_id, id),
  CONSTRAINT fk_roster_entries_shift FOREIGN KEY (tenant_id, shift_id) REFERENCES app.shifts (tenant_id, id)
);
CREATE UNIQUE INDEX ux_roster_entries_day ON app.roster_entries (tenant_id, employee_id, work_date);
SELECT app.enable_tenant_rls('app.roster_entries');

-- ---------------------------------------------------------------------------------------------- attendance (R15-63)
CREATE TABLE app.attendance (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES app.organizations (id),
  employee_id        uuid NOT NULL,
  work_date          date NOT NULL,
  status             text NOT NULL
                       CHECK (status IN ('present', 'absent', 'half_day', 'leave', 'weekly_off', 'holiday')),
  shift_id           uuid,
  in_at              timestamptz,
  out_at             timestamptz,
  late_minutes       integer NOT NULL DEFAULT 0 CHECK (late_minutes >= 0),
  overtime_minutes   integer NOT NULL DEFAULT 0 CHECK (overtime_minutes >= 0),
  source             text NOT NULL CHECK (source IN ('manual', 'import')),
  note               text CHECK (note IS NULL OR length(note) <= 300),
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid,
  version            integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_attendance_times CHECK (out_at IS NULL OR in_at IS NULL OR out_at > in_at),
  CONSTRAINT fk_attendance_employee FOREIGN KEY (tenant_id, employee_id) REFERENCES app.employees (tenant_id, id),
  CONSTRAINT fk_attendance_shift FOREIGN KEY (tenant_id, shift_id) REFERENCES app.shifts (tenant_id, id)
);
CREATE UNIQUE INDEX ux_attendance_tenant_id_id ON app.attendance (tenant_id, id);
CREATE UNIQUE INDEX ux_attendance_day ON app.attendance (tenant_id, employee_id, work_date);
SELECT app.enable_tenant_rls('app.attendance');

-- ---------------------------------------------------------------------------------------------- leave (R15-64)
CREATE TABLE app.leave_types (
  id                  uuid PRIMARY KEY,
  tenant_id           uuid NOT NULL REFERENCES app.organizations (id),
  code                text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,9}$'),
  name                text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 60),
  -- Days a year; 0 means no balance is kept (for example unpaid leave).
  yearly_days         numeric(5, 1) NOT NULL CHECK (yearly_days BETWEEN 0 AND 366),
  carry_forward_max   numeric(5, 1) NOT NULL DEFAULT 0 CHECK (carry_forward_max BETWEEN 0 AND 366),
  is_paid             boolean NOT NULL DEFAULT true,
  is_active           boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid,
  version             integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_leave_types_tenant_id_id ON app.leave_types (tenant_id, id);
CREATE UNIQUE INDEX ux_leave_types_code ON app.leave_types (tenant_id, lower(code));
SELECT app.enable_tenant_rls('app.leave_types');

-- Opening balances and corrections (insert-only), in days for a calendar year.
CREATE TABLE app.leave_adjustments (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES app.organizations (id),
  employee_id     uuid NOT NULL,
  leave_type_id   uuid NOT NULL,
  year            integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  days            numeric(5, 1) NOT NULL CHECK (days <> 0 AND days BETWEEN -366 AND 366),
  reason          text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid NOT NULL,
  CONSTRAINT fk_leave_adjustments_employee FOREIGN KEY (tenant_id, employee_id) REFERENCES app.employees (tenant_id, id),
  CONSTRAINT fk_leave_adjustments_type FOREIGN KEY (tenant_id, leave_type_id) REFERENCES app.leave_types (tenant_id, id)
);
CREATE INDEX ix_leave_adjustments_employee ON app.leave_adjustments (tenant_id, employee_id, year);
SELECT app.enable_tenant_rls('app.leave_adjustments');

CREATE TABLE app.leave_requests (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES app.organizations (id),
  employee_id     uuid NOT NULL,
  leave_type_id   uuid NOT NULL,
  from_date       date NOT NULL,
  to_date         date NOT NULL,
  half_day        boolean NOT NULL DEFAULT false,
  days            numeric(5, 1) NOT NULL CHECK (days > 0),
  reason          text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  decided_at      timestamptz,
  decided_by      uuid,
  decision_note   text CHECK (decision_note IS NULL OR length(btrim(decision_note)) BETWEEN 3 AND 500),
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid,
  version         integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_leave_requests_range CHECK (to_date >= from_date AND to_date - from_date <= 366
    AND (NOT half_day OR from_date = to_date)),
  -- A cancelled request keeps the approval it may have had; a pending one has none.
  CONSTRAINT ck_leave_requests_decision CHECK ((status <> 'pending' OR decided_at IS NULL)
    AND (status NOT IN ('approved', 'rejected') OR decided_at IS NOT NULL)
    AND (status <> 'rejected' OR decision_note IS NOT NULL)),
  CONSTRAINT fk_leave_requests_employee FOREIGN KEY (tenant_id, employee_id) REFERENCES app.employees (tenant_id, id),
  CONSTRAINT fk_leave_requests_type FOREIGN KEY (tenant_id, leave_type_id) REFERENCES app.leave_types (tenant_id, id)
);
CREATE UNIQUE INDEX ux_leave_requests_tenant_id_id ON app.leave_requests (tenant_id, id);
CREATE INDEX ix_leave_requests_employee ON app.leave_requests (tenant_id, employee_id, from_date);
CREATE INDEX ix_leave_requests_pending ON app.leave_requests (tenant_id, status) WHERE status = 'pending';
SELECT app.enable_tenant_rls('app.leave_requests');
-- A rejected or cancelled request is final; an approved one can still be cancelled.
CREATE TRIGGER trg_leave_requests_final BEFORE UPDATE OR DELETE ON app.leave_requests
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('rejected,cancelled', '');

-- ---------------------------------------------------------------------------------------------- payroll (R15-65, P15-1)
CREATE TABLE app.pay_components (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  code          text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,11}$'),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 60),
  kind          text NOT NULL CHECK (kind IN ('earning', 'deduction')),
  -- A fixed monthly amount per employee, or a percentage of fixed components.
  calc          text NOT NULL CHECK (calc IN ('fixed', 'percent')),
  percent_of    uuid[] NOT NULL DEFAULT '{}',
  -- Reduced for days of loss of pay.
  prorated      boolean NOT NULL DEFAULT true,
  sort_order    integer NOT NULL DEFAULT 0,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  version       integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_pay_components_percent CHECK ((calc = 'percent') = (cardinality(percent_of) > 0))
);
CREATE UNIQUE INDEX ux_pay_components_tenant_id_id ON app.pay_components (tenant_id, id);
CREATE UNIQUE INDEX ux_pay_components_code ON app.pay_components (tenant_id, lower(code));
SELECT app.enable_tenant_rls('app.pay_components');

-- An employee's pay structure: a monthly amount for fixed components, a rate for percentage components.
CREATE TABLE app.employee_pay (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  employee_id    uuid NOT NULL,
  component_id   uuid NOT NULL,
  amount_minor   bigint CHECK (amount_minor IS NULL OR amount_minor BETWEEN 0 AND 100000000000),
  rate_bp        integer CHECK (rate_bp IS NULL OR rate_bp BETWEEN 1 AND 100000),
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  version        integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_employee_pay_value CHECK (num_nonnulls(amount_minor, rate_bp) = 1),
  CONSTRAINT fk_employee_pay_employee FOREIGN KEY (tenant_id, employee_id) REFERENCES app.employees (tenant_id, id),
  CONSTRAINT fk_employee_pay_component FOREIGN KEY (tenant_id, component_id) REFERENCES app.pay_components (tenant_id, id)
);
CREATE UNIQUE INDEX ux_employee_pay_tenant_id_id ON app.employee_pay (tenant_id, id);
CREATE UNIQUE INDEX ux_employee_pay_component ON app.employee_pay (tenant_id, employee_id, component_id);
SELECT app.enable_tenant_rls('app.employee_pay');

CREATE TABLE app.payroll_runs (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES app.organizations (id),
  number             text NOT NULL,
  hospital_id        uuid NOT NULL,
  branch_id          uuid NOT NULL,
  year               integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  month              integer NOT NULL CHECK (month BETWEEN 1 AND 12),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'cancelled')),
  employees          integer NOT NULL DEFAULT 0,
  gross_minor        bigint NOT NULL DEFAULT 0,
  deductions_minor   bigint NOT NULL DEFAULT 0,
  net_minor          bigint NOT NULL DEFAULT 0,
  computed_at        timestamptz,
  computed_by        uuid,
  approved_at        timestamptz,
  approved_by        uuid,
  cancel_reason      text CHECK (cancel_reason IS NULL OR length(btrim(cancel_reason)) BETWEEN 3 AND 500),
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid,
  version            integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_payroll_runs_approved CHECK ((status = 'approved') = (approved_at IS NOT NULL)
    AND (status = 'cancelled') = (cancel_reason IS NOT NULL)),
  CONSTRAINT fk_payroll_runs_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_payroll_runs_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
CREATE UNIQUE INDEX ux_payroll_runs_tenant_id_id ON app.payroll_runs (tenant_id, id);
CREATE UNIQUE INDEX ux_payroll_runs_number ON app.payroll_runs (tenant_id, number);
-- One live run per branch and month.
CREATE UNIQUE INDEX ux_payroll_runs_period ON app.payroll_runs (tenant_id, branch_id, year, month)
  WHERE status <> 'cancelled';
SELECT app.enable_tenant_rls('app.payroll_runs');
-- HR-02: an approved run is final; corrections are arrears in a later run.
CREATE TRIGGER trg_payroll_runs_final BEFORE UPDATE OR DELETE ON app.payroll_runs
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('approved,cancelled', '');

-- Earnings and deductions added to a run by hand (arrears, recoveries); kept when the run is recalculated.
CREATE TABLE app.payroll_adjustments (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES app.organizations (id),
  run_id          uuid NOT NULL,
  employee_id     uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('earning', 'deduction')),
  label           text NOT NULL CHECK (length(btrim(label)) BETWEEN 2 AND 60),
  amount_minor    bigint NOT NULL CHECK (amount_minor > 0),
  reason          text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid NOT NULL,
  CONSTRAINT fk_payroll_adjustments_run FOREIGN KEY (tenant_id, run_id) REFERENCES app.payroll_runs (tenant_id, id),
  CONSTRAINT fk_payroll_adjustments_employee FOREIGN KEY (tenant_id, employee_id) REFERENCES app.employees (tenant_id, id)
);
CREATE UNIQUE INDEX ux_payroll_adjustments_tenant_id_id ON app.payroll_adjustments (tenant_id, id);
CREATE INDEX ix_payroll_adjustments_run ON app.payroll_adjustments (tenant_id, run_id);
SELECT app.enable_tenant_rls('app.payroll_adjustments');

-- Payslips and their lines are recomputed while the run is a draft, then frozen with it.
CREATE TABLE app.payslips (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES app.organizations (id),
  run_id             uuid NOT NULL,
  employee_id        uuid NOT NULL,
  -- Snapshot of the employee at the time of the run.
  employee_name      text NOT NULL,
  employee_number    text NOT NULL,
  designation        text NOT NULL,
  department_name    text,
  bank_account_last4 text,
  days_in_month      integer NOT NULL CHECK (days_in_month BETWEEN 28 AND 31),
  paid_days          numeric(4, 1) NOT NULL CHECK (paid_days >= 0),
  lop_days           numeric(4, 1) NOT NULL CHECK (lop_days >= 0),
  gross_minor        bigint NOT NULL CHECK (gross_minor >= 0),
  deductions_minor   bigint NOT NULL CHECK (deductions_minor >= 0),
  net_minor          bigint NOT NULL,
  CONSTRAINT ck_payslips_days CHECK (paid_days + lop_days = days_in_month),
  CONSTRAINT fk_payslips_run FOREIGN KEY (tenant_id, run_id) REFERENCES app.payroll_runs (tenant_id, id),
  CONSTRAINT fk_payslips_employee FOREIGN KEY (tenant_id, employee_id) REFERENCES app.employees (tenant_id, id)
);
CREATE UNIQUE INDEX ux_payslips_tenant_id_id ON app.payslips (tenant_id, id);
CREATE UNIQUE INDEX ux_payslips_employee ON app.payslips (tenant_id, run_id, employee_id);
CREATE INDEX ix_payslips_employee ON app.payslips (tenant_id, employee_id);
SELECT app.enable_tenant_rls('app.payslips');

CREATE TABLE app.payslip_lines (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES app.organizations (id),
  payslip_id      uuid NOT NULL,
  line_no         integer NOT NULL,
  component_id    uuid,
  adjustment_id   uuid,
  code            text,
  name            text NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('earning', 'deduction')),
  amount_minor    bigint NOT NULL CHECK (amount_minor >= 0),
  CONSTRAINT ck_payslip_lines_source CHECK (num_nonnulls(component_id, adjustment_id) = 1),
  CONSTRAINT fk_payslip_lines_payslip FOREIGN KEY (tenant_id, payslip_id) REFERENCES app.payslips (tenant_id, id),
  CONSTRAINT fk_payslip_lines_component FOREIGN KEY (tenant_id, component_id) REFERENCES app.pay_components (tenant_id, id),
  CONSTRAINT fk_payslip_lines_adjustment FOREIGN KEY (tenant_id, adjustment_id) REFERENCES app.payroll_adjustments (tenant_id, id)
);
CREATE UNIQUE INDEX ux_payslip_lines_line ON app.payslip_lines (tenant_id, payslip_id, line_no);
SELECT app.enable_tenant_rls('app.payslip_lines');

-- Payslips, their lines and adjustments change only while their run is a draft (HR-02).
CREATE FUNCTION app.payroll_draft_only() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  row_data jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
  run uuid := (row_data ->> 'run_id')::uuid;
BEGIN
  IF run IS NULL THEN
    SELECT p.run_id INTO run FROM app.payslips p
      WHERE p.tenant_id = (row_data ->> 'tenant_id')::uuid AND p.id = (row_data ->> 'payslip_id')::uuid;
  END IF;
  IF EXISTS (SELECT 1 FROM app.payroll_runs r
             WHERE r.tenant_id = (row_data ->> 'tenant_id')::uuid AND r.id = run AND r.status <> 'draft') THEN
    RAISE EXCEPTION 'payroll run is final' USING ERRCODE = 'P0001', HINT = 'immutable_record';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER trg_payslips_draft BEFORE INSERT OR UPDATE OR DELETE ON app.payslips
  FOR EACH ROW EXECUTE FUNCTION app.payroll_draft_only();
CREATE TRIGGER trg_payslip_lines_draft BEFORE INSERT OR UPDATE OR DELETE ON app.payslip_lines
  FOR EACH ROW EXECUTE FUNCTION app.payroll_draft_only();
CREATE TRIGGER trg_payroll_adjustments_draft BEFORE INSERT OR UPDATE OR DELETE ON app.payroll_adjustments
  FOR EACH ROW EXECUTE FUNCTION app.payroll_draft_only();

-- ---------------------------------------------------------------------------------------------- entitlement (R15-66)
INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('feature.module.hr', '{"enabled": true}', 'HR: employees, rosters, attendance, leave and payroll (Phase 15D)')
ON CONFLICT (key) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON app.employees, app.employee_credentials, app.shifts, app.attendance, app.leave_types,
  app.leave_requests, app.pay_components, app.employee_pay, app.payroll_runs
  TO app_user, platform_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.roster_entries TO app_user, platform_user;
-- Payslips are replaced while their run is a draft; the trigger refuses any change once it is approved.
GRANT SELECT, INSERT, DELETE ON app.payslips, app.payslip_lines, app.payroll_adjustments TO app_user, platform_user;
GRANT SELECT, INSERT ON app.leave_adjustments TO app_user, platform_user;
