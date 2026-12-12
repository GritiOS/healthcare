-- Phase 08: appointments, doctor leave, tokens and queue, waitlist, notifications
-- (docs/phases/PHASE_08_APPOINTMENTS.md). Nothing here is deleted: appointments end as cancelled, rescheduled,
-- no-show or fulfilled; leave, waitlist and queue entries are cancelled or closed.

CREATE UNIQUE INDEX ux_visit_types_tenant_id_id ON app.visit_types (tenant_id, id);

-- Doctors opt in to online booking (R8-2).
ALTER TABLE app.doctor_profiles ADD COLUMN online_booking boolean NOT NULL DEFAULT false;

-- Per-patient channel opt-outs (AP-09): values 'email', 'sms', 'whatsapp'.
ALTER TABLE app.patients ADD COLUMN communication_opt_outs text[] NOT NULL DEFAULT '{}'
  CHECK (communication_opt_outs <@ ARRAY['email', 'sms', 'whatsapp']::text[]);

CREATE TABLE app.doctor_leaves (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES app.organizations (id),
  membership_id   uuid NOT NULL,
  branch_id       uuid,
  kind            text NOT NULL CHECK (kind IN ('leave', 'block')),
  starts_at       timestamptz NOT NULL,
  ends_at         timestamptz NOT NULL,
  reason          text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  cancelled_at    timestamptz,
  cancelled_by    uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid,
  version         integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_doctor_leaves_range CHECK (ends_at > starts_at),
  CONSTRAINT fk_doctor_leaves_membership FOREIGN KEY (tenant_id, membership_id) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_doctor_leaves_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
CREATE INDEX ix_doctor_leaves_doctor ON app.doctor_leaves (tenant_id, membership_id, starts_at);
SELECT app.enable_tenant_rls('app.doctor_leaves');
CREATE TRIGGER trg_doctor_leaves_final BEFORE UPDATE OR DELETE ON app.doctor_leaves
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('cancelled', '');

CREATE TABLE app.appointments (
  id                     uuid PRIMARY KEY,
  tenant_id              uuid NOT NULL REFERENCES app.organizations (id),
  number                 text NOT NULL,
  hospital_id            uuid NOT NULL,
  branch_id              uuid NOT NULL,
  doctor_membership_id   uuid NOT NULL,
  visit_type_id          uuid,
  patient_id             uuid,
  starts_at              timestamptz NOT NULL,
  ends_at                timestamptz NOT NULL,
  status                 text NOT NULL CHECK (status IN ('requested', 'booked', 'checked_in', 'fulfilled', 'cancelled', 'no_show', 'rescheduled')),
  source                 text NOT NULL CHECK (source IN ('desk', 'phone', 'online')),
  overbooked             boolean NOT NULL DEFAULT false,
  overbook_reason        text,
  notes                  text CHECK (notes IS NULL OR length(notes) <= 1000),
  -- Online requests (R8-1): verified contact and details typed by the requester; never matched automatically.
  requester_name         text,
  requester_sex          text CHECK (requester_sex IS NULL OR requester_sex IN ('male', 'female', 'other')),
  requester_birth_year   integer CHECK (requester_birth_year IS NULL OR requester_birth_year BETWEEN 1900 AND 2100),
  requester_mobile       text,
  requester_email        text,
  rescheduled_from_id    uuid,
  rescheduled_to_id      uuid,
  cancel_reason          text,
  cancelled_by_patient   boolean NOT NULL DEFAULT false,
  cancelled_at           timestamptz,
  checked_in_at          timestamptz,
  no_show_at             timestamptz,
  confirmed_at           timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  updated_by             uuid,
  version                integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_appointments_range CHECK (ends_at > starts_at),
  CONSTRAINT ck_appointments_patient CHECK (patient_id IS NOT NULL OR source = 'online'),
  CONSTRAINT ck_appointments_online CHECK (source <> 'online' OR (requester_name IS NOT NULL AND requester_email IS NOT NULL)),
  CONSTRAINT ck_appointments_checked_in CHECK (status NOT IN ('checked_in', 'fulfilled') OR patient_id IS NOT NULL),
  CONSTRAINT ck_appointments_overbook CHECK (NOT overbooked OR overbook_reason IS NOT NULL),
  CONSTRAINT ck_appointments_cancel CHECK (status <> 'cancelled' OR cancel_reason IS NOT NULL),
  CONSTRAINT fk_appointments_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_appointments_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_appointments_doctor FOREIGN KEY (tenant_id, doctor_membership_id) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_appointments_visit_type FOREIGN KEY (tenant_id, visit_type_id) REFERENCES app.visit_types (tenant_id, id),
  CONSTRAINT fk_appointments_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id)
);
CREATE UNIQUE INDEX ux_appointments_tenant_id_id ON app.appointments (tenant_id, id);
CREATE UNIQUE INDEX ux_appointments_number ON app.appointments (tenant_id, number);
ALTER TABLE app.appointments
  ADD CONSTRAINT fk_appointments_rescheduled_from FOREIGN KEY (tenant_id, rescheduled_from_id) REFERENCES app.appointments (tenant_id, id),
  ADD CONSTRAINT fk_appointments_rescheduled_to FOREIGN KEY (tenant_id, rescheduled_to_id) REFERENCES app.appointments (tenant_id, id);
CREATE INDEX ix_appointments_doctor_time ON app.appointments (tenant_id, doctor_membership_id, starts_at);
CREATE INDEX ix_appointments_branch_time ON app.appointments (tenant_id, branch_id, starts_at);
CREATE INDEX ix_appointments_patient ON app.appointments (tenant_id, patient_id);
CREATE INDEX ix_appointments_requester_email ON app.appointments (tenant_id, lower(requester_email)) WHERE source = 'online';
SELECT app.enable_tenant_rls('app.appointments');
-- AP-03: final statuses. The patient may still move on merge (Phase 07 registry).
CREATE TRIGGER trg_appointments_final BEFORE UPDATE OR DELETE ON app.appointments
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('cancelled,rescheduled,fulfilled', 'patient_id');

CREATE TABLE app.queue_entries (
  id                     uuid PRIMARY KEY,
  tenant_id              uuid NOT NULL REFERENCES app.organizations (id),
  branch_id              uuid NOT NULL,
  doctor_membership_id   uuid NOT NULL,
  service_date           date NOT NULL,
  token_number           integer NOT NULL CHECK (token_number > 0),
  patient_id             uuid NOT NULL,
  appointment_id         uuid,
  source                 text NOT NULL CHECK (source IN ('appointment', 'walk_in')),
  priority               boolean NOT NULL DEFAULT false,
  priority_reason        text,
  status                 text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'called', 'completed', 'left')),
  checked_in_at          timestamptz NOT NULL DEFAULT now(),
  called_at              timestamptz,
  call_count             integer NOT NULL DEFAULT 0,
  completed_at           timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  updated_by             uuid,
  version                integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_queue_entries_priority CHECK (NOT priority OR priority_reason IS NOT NULL),
  CONSTRAINT ck_queue_entries_source CHECK ((source = 'appointment') = (appointment_id IS NOT NULL)),
  CONSTRAINT fk_queue_entries_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_queue_entries_doctor FOREIGN KEY (tenant_id, doctor_membership_id) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_queue_entries_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_queue_entries_appointment FOREIGN KEY (tenant_id, appointment_id) REFERENCES app.appointments (tenant_id, id)
);
-- AP-08: tokens unique per branch, doctor and day; one token per appointment (AP-06).
CREATE UNIQUE INDEX ux_queue_entries_token ON app.queue_entries (tenant_id, branch_id, doctor_membership_id, service_date, token_number);
CREATE UNIQUE INDEX ux_queue_entries_appointment ON app.queue_entries (tenant_id, appointment_id) WHERE appointment_id IS NOT NULL;
CREATE INDEX ix_queue_entries_patient ON app.queue_entries (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.queue_entries');

CREATE TABLE app.waitlist_entries (
  id                     uuid PRIMARY KEY,
  tenant_id              uuid NOT NULL REFERENCES app.organizations (id),
  branch_id              uuid NOT NULL,
  doctor_membership_id   uuid,
  department_id          uuid,
  patient_id             uuid NOT NULL,
  earliest_date          date NOT NULL,
  latest_date            date NOT NULL,
  notes                  text CHECK (notes IS NULL OR length(notes) <= 1000),
  status                 text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'booked', 'cancelled')),
  appointment_id         uuid,
  close_reason           text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  updated_by             uuid,
  version                integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_waitlist_range CHECK (latest_date >= earliest_date),
  CONSTRAINT ck_waitlist_target CHECK (doctor_membership_id IS NOT NULL OR department_id IS NOT NULL),
  CONSTRAINT ck_waitlist_booked CHECK ((status = 'booked') = (appointment_id IS NOT NULL)),
  CONSTRAINT fk_waitlist_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_waitlist_doctor FOREIGN KEY (tenant_id, doctor_membership_id) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_waitlist_department FOREIGN KEY (tenant_id, department_id) REFERENCES app.departments (tenant_id, id),
  CONSTRAINT fk_waitlist_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_waitlist_appointment FOREIGN KEY (tenant_id, appointment_id) REFERENCES app.appointments (tenant_id, id)
);
CREATE INDEX ix_waitlist_branch ON app.waitlist_entries (tenant_id, branch_id, status, earliest_date);
CREATE INDEX ix_waitlist_patient ON app.waitlist_entries (tenant_id, patient_id);
SELECT app.enable_tenant_rls('app.waitlist_entries');
CREATE TRIGGER trg_waitlist_final BEFORE UPDATE OR DELETE ON app.waitlist_entries
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('booked,cancelled', 'patient_id');

-- Notification service (ADJ-06). Bodies are rendered when sent, from the referenced record; only the
-- address is stored here.
CREATE TABLE app.notifications (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES app.organizations (id),
  branch_id       uuid,
  channel         text NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp')),
  template        text NOT NULL CHECK (template ~ '^[a-z][a-z0-9_.]{2,60}$'),
  recipient       text NOT NULL,
  resource_type   text NOT NULL,
  resource_id     uuid NOT NULL,
  essential       boolean NOT NULL DEFAULT false,
  dedupe_key      text NOT NULL,
  scheduled_for   timestamptz NOT NULL DEFAULT now(),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'skipped', 'cancelled')),
  skip_reason     text,
  attempts        integer NOT NULL DEFAULT 0,
  last_error      text,
  sent_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE app.notifications ADD CONSTRAINT fk_notifications_branch
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id);
CREATE UNIQUE INDEX ux_notifications_dedupe ON app.notifications (tenant_id, dedupe_key);
CREATE INDEX ix_notifications_due ON app.notifications (tenant_id, scheduled_for) WHERE status = 'pending';
CREATE INDEX ix_notifications_resource ON app.notifications (tenant_id, resource_type, resource_id);
CREATE INDEX ix_notifications_created ON app.notifications (tenant_id, created_at DESC);
SELECT app.enable_tenant_rls('app.notifications');

-- Online booking is a subscription feature, enabled unless a plan or override turns it off (R8-2).
INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('feature.online_booking', '{"enabled": true}', 'Public online booking page (Phase 08)')
ON CONFLICT (key) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON app.doctor_leaves, app.appointments, app.queue_entries, app.waitlist_entries,
  app.notifications TO app_user, platform_user;
