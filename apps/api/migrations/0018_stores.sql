-- Phase 15C: stores, assets and support services (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md §10–§12). General items
-- in the one stock ledger (ADJ-10), store kinds, indents, transfers between stores, the asset register with maintenance
-- (ADJ-14), housekeeping tasks and ambulance trips. Stock changes only through movements (ST-01); a transfer is in
-- transit until received (ST-02); assets, tickets and work records are never deleted (ST-03: no DELETE is granted).

-- ---------------------------------------------------------------------------------------------- general items (R15-40)
CREATE TABLE app.items (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES app.organizations (id),
  code            text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  unit            text NOT NULL CHECK (length(btrim(unit)) BETWEEN 1 AND 20),
  category        text CHECK (category IS NULL OR length(btrim(category)) BETWEEN 1 AND 60),
  hsn_code        text CHECK (hsn_code IS NULL OR hsn_code ~ '^[0-9]{4,8}$'),
  tax_code_id     uuid,
  -- Batch-tracked items are received with a batch number (and an expiry date if they have one); other items get one
  -- batch per receipt numbered by the goods receipt.
  batch_tracked   boolean NOT NULL DEFAULT false,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid,
  version         integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_items_tax FOREIGN KEY (tenant_id, tax_code_id) REFERENCES app.tax_codes (tenant_id, id)
);
CREATE UNIQUE INDEX ux_items_tenant_id_id ON app.items (tenant_id, id);
CREATE UNIQUE INDEX ux_items_code ON app.items (tenant_id, lower(code));
CREATE INDEX ix_items_name ON app.items (tenant_id, lower(name));
SELECT app.enable_tenant_rls('app.items');

-- ---------------------------------------------------------------------------------------------- stores (R15-41)
ALTER TABLE app.stores DROP CONSTRAINT stores_kind_check;
ALTER TABLE app.stores ADD CONSTRAINT stores_kind_check CHECK (kind IN ('pharmacy', 'central', 'department', 'ot'));
ALTER TABLE app.stores ADD COLUMN department_id uuid;
ALTER TABLE app.stores ADD CONSTRAINT ck_stores_department CHECK ((kind = 'department') = (department_id IS NOT NULL));
ALTER TABLE app.stores ADD CONSTRAINT fk_stores_department
  FOREIGN KEY (tenant_id, department_id) REFERENCES app.departments (tenant_id, id);

-- ---------------------------------------------------------------------------------------------- one stock ledger (ADJ-10)
-- Every stock row names exactly one medicine or one general item.
ALTER TABLE app.stock_batches ALTER COLUMN medicine_id DROP NOT NULL;
ALTER TABLE app.stock_batches ADD COLUMN item_id uuid;
ALTER TABLE app.stock_batches ALTER COLUMN expiry_date DROP NOT NULL;
ALTER TABLE app.stock_batches ADD CONSTRAINT ck_stock_batches_article CHECK (num_nonnulls(medicine_id, item_id) = 1);
ALTER TABLE app.stock_batches ADD CONSTRAINT ck_stock_batches_expiry CHECK (medicine_id IS NULL OR expiry_date IS NOT NULL);
-- General items have no MRP (0); the rate rule applies to medicines.
ALTER TABLE app.stock_batches DROP CONSTRAINT ck_stock_batches_rate;
ALTER TABLE app.stock_batches ADD CONSTRAINT ck_stock_batches_rate
  CHECK (medicine_id IS NULL OR purchase_rate_minor <= mrp_minor);
ALTER TABLE app.stock_batches DROP CONSTRAINT stock_batches_mrp_minor_check;
ALTER TABLE app.stock_batches ADD CONSTRAINT ck_stock_batches_mrp
  CHECK (mrp_minor >= 0 AND (medicine_id IS NULL OR mrp_minor > 0));
ALTER TABLE app.stock_batches ADD CONSTRAINT fk_stock_batches_item
  FOREIGN KEY (tenant_id, item_id) REFERENCES app.items (tenant_id, id);
CREATE UNIQUE INDEX ux_stock_batches_item_identity ON app.stock_batches (tenant_id, store_id, item_id, upper(batch_no))
  WHERE item_id IS NOT NULL;
CREATE INDEX ix_stock_batches_item_fifo ON app.stock_batches (tenant_id, store_id, item_id, created_at)
  WHERE item_id IS NOT NULL AND quantity > 0;

CREATE OR REPLACE FUNCTION app.stock_batches_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'stock batches are never deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.store_id, NEW.medicine_id, NEW.item_id, NEW.batch_no, NEW.expiry_date, NEW.mrp_minor, NEW.purchase_rate_minor,
      NEW.tax_rate_bp)
     IS DISTINCT FROM
     (OLD.store_id, OLD.medicine_id, OLD.item_id, OLD.batch_no, OLD.expiry_date, OLD.mrp_minor, OLD.purchase_rate_minor,
      OLD.tax_rate_bp) THEN
    RAISE EXCEPTION 'batch identity and prices are fixed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE app.stock_movements ALTER COLUMN medicine_id DROP NOT NULL;
ALTER TABLE app.stock_movements ADD COLUMN item_id uuid;
ALTER TABLE app.stock_movements ADD CONSTRAINT ck_stock_movements_article CHECK (num_nonnulls(medicine_id, item_id) = 1);
ALTER TABLE app.stock_movements ADD CONSTRAINT fk_stock_movements_item
  FOREIGN KEY (tenant_id, item_id) REFERENCES app.items (tenant_id, id);
CREATE INDEX ix_stock_movements_item ON app.stock_movements (tenant_id, item_id, created_at) WHERE item_id IS NOT NULL;

ALTER TABLE app.stock_reorder_levels ALTER COLUMN medicine_id DROP NOT NULL;
ALTER TABLE app.stock_reorder_levels ADD COLUMN item_id uuid;
ALTER TABLE app.stock_reorder_levels ADD CONSTRAINT ck_stock_reorder_levels_article
  CHECK (num_nonnulls(medicine_id, item_id) = 1);
ALTER TABLE app.stock_reorder_levels ADD CONSTRAINT fk_stock_reorder_levels_item
  FOREIGN KEY (tenant_id, item_id) REFERENCES app.items (tenant_id, id);
CREATE UNIQUE INDEX ux_stock_reorder_levels_item ON app.stock_reorder_levels (tenant_id, store_id, item_id)
  WHERE item_id IS NOT NULL;

ALTER TABLE app.goods_receipt_lines ALTER COLUMN medicine_id DROP NOT NULL;
ALTER TABLE app.goods_receipt_lines ADD COLUMN item_id uuid;
ALTER TABLE app.goods_receipt_lines ADD CONSTRAINT ck_goods_receipt_lines_article
  CHECK (num_nonnulls(medicine_id, item_id) = 1);
ALTER TABLE app.goods_receipt_lines DROP CONSTRAINT goods_receipt_lines_mrp_minor_check;
ALTER TABLE app.goods_receipt_lines ADD CONSTRAINT ck_goods_receipt_lines_mrp
  CHECK (mrp_minor >= 0 AND (medicine_id IS NULL OR mrp_minor > 0));
ALTER TABLE app.goods_receipt_lines ADD CONSTRAINT fk_goods_receipt_lines_item
  FOREIGN KEY (tenant_id, item_id) REFERENCES app.items (tenant_id, id);

ALTER TABLE app.purchase_return_lines ALTER COLUMN medicine_id DROP NOT NULL;
ALTER TABLE app.purchase_return_lines ADD COLUMN item_id uuid;
ALTER TABLE app.purchase_return_lines ADD CONSTRAINT ck_purchase_return_lines_article
  CHECK (num_nonnulls(medicine_id, item_id) = 1);
ALTER TABLE app.purchase_return_lines ADD CONSTRAINT fk_purchase_return_lines_item
  FOREIGN KEY (tenant_id, item_id) REFERENCES app.items (tenant_id, id);

ALTER TABLE app.stock_adjustment_lines ALTER COLUMN medicine_id DROP NOT NULL;
ALTER TABLE app.stock_adjustment_lines ADD COLUMN item_id uuid;
ALTER TABLE app.stock_adjustment_lines ADD CONSTRAINT ck_stock_adjustment_lines_article
  CHECK (num_nonnulls(medicine_id, item_id) = 1);
ALTER TABLE app.stock_adjustment_lines ADD CONSTRAINT fk_stock_adjustment_lines_item
  FOREIGN KEY (tenant_id, item_id) REFERENCES app.items (tenant_id, id);

-- ---------------------------------------------------------------------------------------------- indents (R15-42)
-- A department or ward asks a store for stock; the store issues it in full or in part, closes the rest or rejects.
CREATE TABLE app.indents (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES app.organizations (id),
  number          text NOT NULL,
  hospital_id     uuid NOT NULL,
  branch_id       uuid NOT NULL,
  store_id        uuid NOT NULL,
  department_id   uuid,
  ward_id         uuid,
  note            text CHECK (note IS NULL OR length(note) <= 500),
  status          text NOT NULL DEFAULT 'submitted'
                    CHECK (status IN ('submitted', 'partly_issued', 'issued', 'closed', 'rejected', 'cancelled')),
  requested_at    timestamptz NOT NULL DEFAULT now(),
  requested_by    uuid NOT NULL,
  closed_at       timestamptz,
  closed_by       uuid,
  close_reason    text CHECK (close_reason IS NULL OR length(btrim(close_reason)) BETWEEN 3 AND 500),
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid,
  version         integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_indents_for CHECK (num_nonnulls(department_id, ward_id) >= 1),
  CONSTRAINT fk_indents_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_indents_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_indents_store FOREIGN KEY (tenant_id, store_id) REFERENCES app.stores (tenant_id, id),
  CONSTRAINT fk_indents_department FOREIGN KEY (tenant_id, department_id) REFERENCES app.departments (tenant_id, id),
  CONSTRAINT fk_indents_ward FOREIGN KEY (tenant_id, ward_id) REFERENCES app.wards (tenant_id, id)
);
CREATE UNIQUE INDEX ux_indents_tenant_id_id ON app.indents (tenant_id, id);
CREATE UNIQUE INDEX ux_indents_number ON app.indents (tenant_id, number);
CREATE INDEX ix_indents_store ON app.indents (tenant_id, store_id, status);
SELECT app.enable_tenant_rls('app.indents');
CREATE TRIGGER trg_indents_final BEFORE UPDATE OR DELETE ON app.indents
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('issued,closed,rejected,cancelled', '');

CREATE TABLE app.indent_lines (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  indent_id        uuid NOT NULL,
  line_no          integer NOT NULL CHECK (line_no BETWEEN 1 AND 200),
  medicine_id      uuid,
  item_id          uuid,
  quantity         integer NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  issued_quantity  integer NOT NULL DEFAULT 0,
  CONSTRAINT ck_indent_lines_article CHECK (num_nonnulls(medicine_id, item_id) = 1),
  CONSTRAINT ck_indent_lines_issued CHECK (issued_quantity BETWEEN 0 AND quantity),
  CONSTRAINT fk_indent_lines_indent FOREIGN KEY (tenant_id, indent_id) REFERENCES app.indents (tenant_id, id),
  CONSTRAINT fk_indent_lines_medicine FOREIGN KEY (tenant_id, medicine_id) REFERENCES app.medicines (tenant_id, id),
  CONSTRAINT fk_indent_lines_item FOREIGN KEY (tenant_id, item_id) REFERENCES app.items (tenant_id, id)
);
CREATE UNIQUE INDEX ux_indent_lines_tenant_id_id ON app.indent_lines (tenant_id, id);
CREATE UNIQUE INDEX ux_indent_lines_line ON app.indent_lines (tenant_id, indent_id, line_no);
SELECT app.enable_tenant_rls('app.indent_lines');

-- Each issue against an indent (insert-only), one line per batch taken.
CREATE TABLE app.indent_issues (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES app.organizations (id),
  indent_id    uuid NOT NULL,
  issued_at    timestamptz NOT NULL DEFAULT now(),
  issued_by    uuid NOT NULL,
  CONSTRAINT fk_indent_issues_indent FOREIGN KEY (tenant_id, indent_id) REFERENCES app.indents (tenant_id, id)
);
CREATE UNIQUE INDEX ux_indent_issues_tenant_id_id ON app.indent_issues (tenant_id, id);
CREATE INDEX ix_indent_issues_indent ON app.indent_issues (tenant_id, indent_id);
SELECT app.enable_tenant_rls('app.indent_issues');

CREATE TABLE app.indent_issue_lines (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  indent_issue_id  uuid NOT NULL,
  indent_line_id   uuid NOT NULL,
  batch_id         uuid NOT NULL,
  quantity         integer NOT NULL CHECK (quantity > 0),
  -- Purchase value of the units issued, for consumption by department.
  value_minor      bigint NOT NULL CHECK (value_minor >= 0),
  CONSTRAINT fk_indent_issue_lines_issue FOREIGN KEY (tenant_id, indent_issue_id) REFERENCES app.indent_issues (tenant_id, id),
  CONSTRAINT fk_indent_issue_lines_line FOREIGN KEY (tenant_id, indent_line_id) REFERENCES app.indent_lines (tenant_id, id),
  CONSTRAINT fk_indent_issue_lines_batch FOREIGN KEY (tenant_id, batch_id) REFERENCES app.stock_batches (tenant_id, id)
);
CREATE INDEX ix_indent_issue_lines_issue ON app.indent_issue_lines (tenant_id, indent_issue_id);
SELECT app.enable_tenant_rls('app.indent_issue_lines');

-- ---------------------------------------------------------------------------------------------- transfers (R15-43, ST-02)
CREATE TABLE app.stock_transfers (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  number           text NOT NULL,
  hospital_id      uuid NOT NULL,
  branch_id        uuid NOT NULL,
  from_store_id    uuid NOT NULL,
  to_store_id      uuid NOT NULL,
  note             text CHECK (note IS NULL OR length(note) <= 500),
  status           text NOT NULL DEFAULT 'in_transit' CHECK (status IN ('in_transit', 'received')),
  dispatched_at    timestamptz NOT NULL DEFAULT now(),
  dispatched_by    uuid NOT NULL,
  received_at      timestamptz,
  received_by      uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  version          integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_stock_transfers_stores CHECK (from_store_id <> to_store_id),
  CONSTRAINT ck_stock_transfers_received CHECK ((status = 'received') = (received_at IS NOT NULL)),
  CONSTRAINT fk_stock_transfers_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_stock_transfers_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_stock_transfers_from FOREIGN KEY (tenant_id, from_store_id) REFERENCES app.stores (tenant_id, id),
  CONSTRAINT fk_stock_transfers_to FOREIGN KEY (tenant_id, to_store_id) REFERENCES app.stores (tenant_id, id)
);
CREATE UNIQUE INDEX ux_stock_transfers_tenant_id_id ON app.stock_transfers (tenant_id, id);
CREATE UNIQUE INDEX ux_stock_transfers_number ON app.stock_transfers (tenant_id, number);
CREATE INDEX ix_stock_transfers_to ON app.stock_transfers (tenant_id, to_store_id, status);
CREATE INDEX ix_stock_transfers_from ON app.stock_transfers (tenant_id, from_store_id, status);
SELECT app.enable_tenant_rls('app.stock_transfers');
CREATE TRIGGER trg_stock_transfers_final BEFORE UPDATE OR DELETE ON app.stock_transfers
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('received', '');

-- One line per batch dispatched. On receipt: received + discrepancy = dispatched (ST-02).
CREATE TABLE app.stock_transfer_lines (
  id                      uuid PRIMARY KEY,
  tenant_id               uuid NOT NULL REFERENCES app.organizations (id),
  transfer_id             uuid NOT NULL,
  line_no                 integer NOT NULL CHECK (line_no BETWEEN 1 AND 200),
  medicine_id             uuid,
  item_id                 uuid,
  from_batch_id           uuid NOT NULL,
  quantity                integer NOT NULL CHECK (quantity > 0),
  to_batch_id             uuid,
  received_quantity       integer,
  discrepancy_quantity    integer,
  discrepancy_reason      text CHECK (discrepancy_reason IS NULL OR length(btrim(discrepancy_reason)) BETWEEN 3 AND 500),
  CONSTRAINT ck_stock_transfer_lines_article CHECK (num_nonnulls(medicine_id, item_id) = 1),
  CONSTRAINT ck_stock_transfer_lines_receipt CHECK (
    (received_quantity IS NULL AND discrepancy_quantity IS NULL AND discrepancy_reason IS NULL)
    OR (received_quantity >= 0 AND discrepancy_quantity >= 0
        AND received_quantity + discrepancy_quantity = quantity
        AND (discrepancy_quantity = 0) = (discrepancy_reason IS NULL))),
  CONSTRAINT ck_stock_transfer_lines_to_batch CHECK (to_batch_id IS NULL OR received_quantity > 0),
  CONSTRAINT fk_stock_transfer_lines_transfer FOREIGN KEY (tenant_id, transfer_id) REFERENCES app.stock_transfers (tenant_id, id),
  CONSTRAINT fk_stock_transfer_lines_medicine FOREIGN KEY (tenant_id, medicine_id) REFERENCES app.medicines (tenant_id, id),
  CONSTRAINT fk_stock_transfer_lines_item FOREIGN KEY (tenant_id, item_id) REFERENCES app.items (tenant_id, id),
  CONSTRAINT fk_stock_transfer_lines_from FOREIGN KEY (tenant_id, from_batch_id) REFERENCES app.stock_batches (tenant_id, id),
  CONSTRAINT fk_stock_transfer_lines_to FOREIGN KEY (tenant_id, to_batch_id) REFERENCES app.stock_batches (tenant_id, id)
);
CREATE UNIQUE INDEX ux_stock_transfer_lines_line ON app.stock_transfer_lines (tenant_id, transfer_id, line_no);
SELECT app.enable_tenant_rls('app.stock_transfer_lines');

ALTER TABLE app.stock_movements DROP CONSTRAINT stock_movements_kind_check;
ALTER TABLE app.stock_movements ADD CONSTRAINT stock_movements_kind_check CHECK (kind IN ('receipt', 'sale',
  'sale_return', 'purchase_return', 'adjustment', 'write_off', 'ward_issue', 'ward_return', 'ot_issue', 'ot_return',
  'indent_issue', 'transfer_out', 'transfer_in'));
ALTER TABLE app.stock_movements DROP CONSTRAINT ck_stock_movements_sign;
ALTER TABLE app.stock_movements ADD CONSTRAINT ck_stock_movements_sign CHECK (
  (kind IN ('receipt', 'sale_return', 'ward_return', 'ot_return', 'transfer_in') AND quantity > 0)
  OR (kind IN ('sale', 'purchase_return', 'write_off', 'ward_issue', 'ot_issue', 'indent_issue', 'transfer_out')
      AND quantity < 0)
  OR kind = 'adjustment');
ALTER TABLE app.stock_movements DROP CONSTRAINT stock_movements_ref_type_check;
ALTER TABLE app.stock_movements ADD CONSTRAINT stock_movements_ref_type_check CHECK (ref_type IN ('goods_receipt',
  'bill', 'credit_note', 'purchase_return', 'stock_adjustment', 'ward_supply', 'ward_return', 'ot_supply', 'ot_return',
  'indent_issue', 'stock_transfer'));

-- ---------------------------------------------------------------------------------------------- assets (R15-44, ADJ-14)
CREATE TABLE app.assets (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL REFERENCES app.organizations (id),
  number            text NOT NULL,
  hospital_id       uuid NOT NULL,
  branch_id         uuid NOT NULL,
  name              text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  kind              text NOT NULL CHECK (kind IN ('equipment', 'ambulance', 'vehicle', 'furniture', 'it', 'other')),
  category          text CHECK (category IS NULL OR length(btrim(category)) BETWEEN 1 AND 60),
  department_id     uuid,
  ward_id           uuid,
  theatre_id        uuid,
  location_note     text CHECK (location_note IS NULL OR length(location_note) <= 200),
  serial_no         text CHECK (serial_no IS NULL OR length(btrim(serial_no)) BETWEEN 1 AND 100),
  make              text CHECK (make IS NULL OR length(make) <= 100),
  model             text CHECK (model IS NULL OR length(model) <= 100),
  registration_no   text CHECK (registration_no IS NULL OR length(btrim(registration_no)) BETWEEN 1 AND 20),
  vendor_id         uuid,
  purchase_date     date,
  cost_minor        bigint CHECK (cost_minor IS NULL OR cost_minor >= 0),
  warranty_until    date,
  amc_until         date,
  amc_vendor_id     uuid,
  status            text NOT NULL DEFAULT 'in_use' CHECK (status IN ('in_use', 'under_repair', 'condemned')),
  condemned_at      timestamptz,
  condemned_by      uuid,
  condemn_reason    text CHECK (condemn_reason IS NULL OR length(btrim(condemn_reason)) BETWEEN 3 AND 500),
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid,
  version           integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_assets_condemned CHECK ((status = 'condemned') = (condemned_at IS NOT NULL)
    AND (condemned_at IS NULL) = (condemn_reason IS NULL)),
  CONSTRAINT fk_assets_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_assets_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_assets_department FOREIGN KEY (tenant_id, department_id) REFERENCES app.departments (tenant_id, id),
  CONSTRAINT fk_assets_ward FOREIGN KEY (tenant_id, ward_id) REFERENCES app.wards (tenant_id, id),
  CONSTRAINT fk_assets_theatre FOREIGN KEY (tenant_id, theatre_id) REFERENCES app.theatres (tenant_id, id),
  CONSTRAINT fk_assets_vendor FOREIGN KEY (tenant_id, vendor_id) REFERENCES app.vendors (tenant_id, id),
  CONSTRAINT fk_assets_amc_vendor FOREIGN KEY (tenant_id, amc_vendor_id) REFERENCES app.vendors (tenant_id, id)
);
CREATE UNIQUE INDEX ux_assets_tenant_id_id ON app.assets (tenant_id, id);
CREATE UNIQUE INDEX ux_assets_number ON app.assets (tenant_id, number);
CREATE INDEX ix_assets_branch ON app.assets (tenant_id, branch_id, kind, status);
SELECT app.enable_tenant_rls('app.assets');
-- A condemned asset stays in the register unchanged.
CREATE TRIGGER trg_assets_final BEFORE UPDATE OR DELETE ON app.assets
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('condemned', '');

-- Preventive maintenance and calibration schedules (R15-45): due every N days from the last work done.
CREATE TABLE app.asset_schedules (
  id            uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES app.organizations (id),
  asset_id      uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('preventive', 'calibration')),
  every_days    integer NOT NULL CHECK (every_days BETWEEN 1 AND 3660),
  next_due      date NOT NULL,
  last_done     date,
  note          text CHECK (note IS NULL OR length(note) <= 500),
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  version       integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_asset_schedules_asset FOREIGN KEY (tenant_id, asset_id) REFERENCES app.assets (tenant_id, id)
);
CREATE UNIQUE INDEX ux_asset_schedules_tenant_id_id ON app.asset_schedules (tenant_id, id);
CREATE UNIQUE INDEX ux_asset_schedules_kind ON app.asset_schedules (tenant_id, asset_id, kind) WHERE is_active;
CREATE INDEX ix_asset_schedules_due ON app.asset_schedules (tenant_id, next_due) WHERE is_active;
SELECT app.enable_tenant_rls('app.asset_schedules');

-- Breakdown tickets (R15-45): raised by any user with asset:report; resolved by a work record or cancelled.
CREATE TABLE app.asset_tickets (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES app.organizations (id),
  number          text NOT NULL,
  asset_id        uuid NOT NULL,
  problem         text NOT NULL CHECK (length(btrim(problem)) BETWEEN 3 AND 1000),
  -- The asset is out of service while the ticket is open.
  out_of_service  boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'cancelled')),
  raised_at       timestamptz NOT NULL DEFAULT now(),
  raised_by       uuid NOT NULL,
  closed_at       timestamptz,
  closed_by       uuid,
  cancel_reason   text CHECK (cancel_reason IS NULL OR length(btrim(cancel_reason)) BETWEEN 3 AND 500),
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid,
  version         integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_asset_tickets_closed CHECK ((status = 'open') = (closed_at IS NULL)
    AND (status = 'cancelled') = (cancel_reason IS NOT NULL)),
  CONSTRAINT fk_asset_tickets_asset FOREIGN KEY (tenant_id, asset_id) REFERENCES app.assets (tenant_id, id)
);
CREATE UNIQUE INDEX ux_asset_tickets_tenant_id_id ON app.asset_tickets (tenant_id, id);
CREATE UNIQUE INDEX ux_asset_tickets_number ON app.asset_tickets (tenant_id, number);
CREATE INDEX ix_asset_tickets_asset ON app.asset_tickets (tenant_id, asset_id, status);
SELECT app.enable_tenant_rls('app.asset_tickets');
CREATE TRIGGER trg_asset_tickets_final BEFORE UPDATE OR DELETE ON app.asset_tickets
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('resolved,cancelled', '');

-- Work done on an asset (insert-only): breakdown repairs, preventive maintenance, calibration.
CREATE TABLE app.asset_work_records (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES app.organizations (id),
  asset_id           uuid NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('breakdown', 'preventive', 'calibration', 'other')),
  ticket_id          uuid,
  schedule_id        uuid,
  done_on            date NOT NULL,
  action             text NOT NULL CHECK (length(btrim(action)) BETWEEN 3 AND 2000),
  parts              text CHECK (parts IS NULL OR length(parts) <= 1000),
  cost_minor         bigint NOT NULL DEFAULT 0 CHECK (cost_minor >= 0),
  vendor_id          uuid,
  downtime_minutes   integer NOT NULL DEFAULT 0 CHECK (downtime_minutes BETWEEN 0 AND 525600),
  recorded_at        timestamptz NOT NULL DEFAULT now(),
  recorded_by        uuid NOT NULL,
  CONSTRAINT ck_asset_work_records_ticket CHECK ((kind = 'breakdown') = (ticket_id IS NOT NULL)),
  CONSTRAINT fk_asset_work_records_asset FOREIGN KEY (tenant_id, asset_id) REFERENCES app.assets (tenant_id, id),
  CONSTRAINT fk_asset_work_records_ticket FOREIGN KEY (tenant_id, ticket_id) REFERENCES app.asset_tickets (tenant_id, id),
  CONSTRAINT fk_asset_work_records_schedule FOREIGN KEY (tenant_id, schedule_id) REFERENCES app.asset_schedules (tenant_id, id),
  CONSTRAINT fk_asset_work_records_vendor FOREIGN KEY (tenant_id, vendor_id) REFERENCES app.vendors (tenant_id, id)
);
CREATE INDEX ix_asset_work_records_asset ON app.asset_work_records (tenant_id, asset_id, done_on);
SELECT app.enable_tenant_rls('app.asset_work_records');

-- ---------------------------------------------------------------------------------------------- housekeeping (R15-46)
CREATE TABLE app.housekeeping_tasks (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  hospital_id    uuid NOT NULL,
  branch_id      uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('bed_cleaning', 'area_cleaning', 'other')),
  bed_id         uuid,
  ward_id        uuid,
  area           text CHECK (area IS NULL OR length(btrim(area)) BETWEEN 1 AND 120),
  description    text CHECK (description IS NULL OR length(description) <= 500),
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done', 'cancelled')),
  assigned_to    uuid,
  started_at     timestamptz,
  done_at        timestamptz,
  done_by        uuid,
  cancel_reason  text CHECK (cancel_reason IS NULL OR length(btrim(cancel_reason)) BETWEEN 3 AND 500),
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  version        integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_housekeeping_tasks_place CHECK ((kind = 'bed_cleaning') = (bed_id IS NOT NULL)
    AND (bed_id IS NOT NULL OR area IS NOT NULL)),
  CONSTRAINT ck_housekeeping_tasks_done CHECK ((status = 'done') = (done_at IS NOT NULL)
    AND (status = 'cancelled') = (cancel_reason IS NOT NULL)),
  CONSTRAINT fk_housekeeping_tasks_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_housekeeping_tasks_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_housekeeping_tasks_bed FOREIGN KEY (tenant_id, bed_id) REFERENCES app.beds (tenant_id, id),
  CONSTRAINT fk_housekeeping_tasks_ward FOREIGN KEY (tenant_id, ward_id) REFERENCES app.wards (tenant_id, id),
  CONSTRAINT fk_housekeeping_tasks_assignee FOREIGN KEY (tenant_id, assigned_to) REFERENCES app.memberships (tenant_id, id)
);
CREATE UNIQUE INDEX ux_housekeeping_tasks_tenant_id_id ON app.housekeeping_tasks (tenant_id, id);
-- One open cleaning task per bed.
CREATE UNIQUE INDEX ux_housekeeping_tasks_bed ON app.housekeeping_tasks (tenant_id, bed_id)
  WHERE bed_id IS NOT NULL AND status IN ('open', 'in_progress');
CREATE INDEX ix_housekeeping_tasks_branch ON app.housekeeping_tasks (tenant_id, branch_id, status, created_at);
SELECT app.enable_tenant_rls('app.housekeeping_tasks');
CREATE TRIGGER trg_housekeeping_tasks_final BEFORE UPDATE OR DELETE ON app.housekeeping_tasks
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('done,cancelled', '');

-- ---------------------------------------------------------------------------------------------- ambulance (R15-47)
CREATE TABLE app.ambulance_trips (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL REFERENCES app.organizations (id),
  number            text NOT NULL,
  hospital_id       uuid NOT NULL,
  branch_id         uuid NOT NULL,
  vehicle_id        uuid NOT NULL,
  patient_id        uuid,
  encounter_id      uuid,
  pickup            text NOT NULL CHECK (length(btrim(pickup)) BETWEEN 1 AND 300),
  dropoff           text NOT NULL CHECK (length(btrim(dropoff)) BETWEEN 1 AND 300),
  driver_id         uuid,
  driver_name       text CHECK (driver_name IS NULL OR length(btrim(driver_name)) BETWEEN 1 AND 120),
  note              text CHECK (note IS NULL OR length(note) <= 500),
  status            text NOT NULL DEFAULT 'scheduled'
                      CHECK (status IN ('scheduled', 'on_trip', 'completed', 'cancelled')),
  scheduled_at      timestamptz NOT NULL,
  started_at        timestamptz,
  start_odometer    integer CHECK (start_odometer IS NULL OR start_odometer >= 0),
  ended_at          timestamptz,
  end_odometer      integer,
  service_id        uuid,
  charge_id         uuid,
  cancel_reason     text CHECK (cancel_reason IS NULL OR length(btrim(cancel_reason)) BETWEEN 3 AND 500),
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid,
  version           integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_ambulance_trips_encounter CHECK (encounter_id IS NULL OR patient_id IS NOT NULL),
  CONSTRAINT ck_ambulance_trips_odometer CHECK (end_odometer IS NULL OR end_odometer >= start_odometer),
  CONSTRAINT ck_ambulance_trips_times CHECK (ended_at IS NULL OR ended_at >= started_at),
  CONSTRAINT ck_ambulance_trips_charge CHECK (charge_id IS NULL OR encounter_id IS NOT NULL),
  CONSTRAINT fk_ambulance_trips_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_ambulance_trips_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_ambulance_trips_vehicle FOREIGN KEY (tenant_id, vehicle_id) REFERENCES app.assets (tenant_id, id),
  CONSTRAINT fk_ambulance_trips_patient FOREIGN KEY (tenant_id, patient_id) REFERENCES app.patients (tenant_id, id),
  CONSTRAINT fk_ambulance_trips_encounter FOREIGN KEY (tenant_id, encounter_id) REFERENCES app.encounters (tenant_id, id),
  CONSTRAINT fk_ambulance_trips_driver FOREIGN KEY (tenant_id, driver_id) REFERENCES app.memberships (tenant_id, id),
  CONSTRAINT fk_ambulance_trips_service FOREIGN KEY (tenant_id, service_id) REFERENCES app.services (tenant_id, id),
  CONSTRAINT fk_ambulance_trips_charge FOREIGN KEY (tenant_id, charge_id) REFERENCES app.charges (tenant_id, id)
);
CREATE UNIQUE INDEX ux_ambulance_trips_tenant_id_id ON app.ambulance_trips (tenant_id, id);
CREATE UNIQUE INDEX ux_ambulance_trips_number ON app.ambulance_trips (tenant_id, number);
-- A vehicle is on one trip at a time.
CREATE UNIQUE INDEX ux_ambulance_trips_vehicle_busy ON app.ambulance_trips (tenant_id, vehicle_id) WHERE status = 'on_trip';
CREATE INDEX ix_ambulance_trips_branch ON app.ambulance_trips (tenant_id, branch_id, scheduled_at);
CREATE INDEX ix_ambulance_trips_patient ON app.ambulance_trips (tenant_id, patient_id) WHERE patient_id IS NOT NULL;
SELECT app.enable_tenant_rls('app.ambulance_trips');
-- A completed or cancelled trip is final; a patient merge still moves it.
CREATE TRIGGER trg_ambulance_trips_final BEFORE UPDATE OR DELETE ON app.ambulance_trips
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('completed,cancelled', 'patient_id');

-- Origin `ambulance`: a trip's charge on the patient's visit.
ALTER TABLE app.charges DROP CONSTRAINT charges_origin_check;
ALTER TABLE app.charges ADD CONSTRAINT charges_origin_check
  CHECK (origin IN ('consultation', 'manual', 'order', 'bed', 'medicine', 'ot', 'ambulance'));

-- ---------------------------------------------------------------------------------------------- entitlement (R15-48)
INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('feature.module.stores', '{"enabled": true}', 'General stores, assets, housekeeping and ambulance (Phase 15C)')
ON CONFLICT (key) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON app.items, app.indents, app.indent_lines, app.stock_transfers, app.stock_transfer_lines,
  app.assets, app.asset_schedules, app.asset_tickets, app.housekeeping_tasks, app.ambulance_trips
  TO app_user, platform_user;
GRANT SELECT, INSERT ON app.indent_issues, app.indent_issue_lines, app.asset_work_records TO app_user, platform_user;
