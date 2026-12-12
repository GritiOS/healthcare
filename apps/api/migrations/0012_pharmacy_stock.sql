-- Phase 13B: pharmacy, stock core and procurement core (docs/phases/PHASE_13_BILLING_PHARMACY.md §8–§12).
-- Stock changes only through movements (ST-01); posted receipts, returns, adjustments and movements are never changed
-- or deleted (ST-02). Pharmacy sales are bills of kind 'pharmacy', so payments, receipts, credit notes (customer
-- returns), refunds, day-end closing and finance reports work as for OPD bills.

-- ---------------------------------------------------------------------------------------------- stores (R13-20)
CREATE TABLE app.stores (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES app.organizations (id),
  hospital_id  uuid NOT NULL,
  branch_id    uuid NOT NULL,
  code         text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  kind         text NOT NULL DEFAULT 'pharmacy' CHECK (kind IN ('pharmacy')),
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  version      integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_stores_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_stores_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
CREATE UNIQUE INDEX ux_stores_tenant_id_id ON app.stores (tenant_id, id);
CREATE UNIQUE INDEX ux_stores_code ON app.stores (tenant_id, branch_id, lower(code));
SELECT app.enable_tenant_rls('app.stores');

-- ---------------------------------------------------------------------------------------------- vendors (R13-21)
CREATE TABLE app.vendors (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  code           text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  gstin          text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  drug_licence   text CHECK (drug_licence IS NULL OR length(drug_licence) <= 100),
  contact_name   text CHECK (contact_name IS NULL OR length(contact_name) <= 120),
  phone          text CHECK (phone IS NULL OR length(phone) <= 20),
  email          text CHECK (email IS NULL OR length(email) <= 254),
  address        text CHECK (address IS NULL OR length(address) <= 500),
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  version        integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_vendors_tenant_id_id ON app.vendors (tenant_id, id);
CREATE UNIQUE INDEX ux_vendors_code ON app.vendors (tenant_id, lower(code));
SELECT app.enable_tenant_rls('app.vendors');

-- ---------------------------------------------------------------------------------------------- reorder levels
CREATE TABLE app.stock_reorder_levels (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  store_id       uuid NOT NULL,
  medicine_id    uuid NOT NULL,
  reorder_level  integer NOT NULL CHECK (reorder_level >= 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  version        integer NOT NULL DEFAULT 1,
  CONSTRAINT fk_stock_reorder_levels_store FOREIGN KEY (tenant_id, store_id) REFERENCES app.stores (tenant_id, id),
  CONSTRAINT fk_stock_reorder_levels_medicine FOREIGN KEY (tenant_id, medicine_id) REFERENCES app.medicines (tenant_id, id)
);
CREATE UNIQUE INDEX ux_stock_reorder_levels ON app.stock_reorder_levels (tenant_id, store_id, medicine_id);
SELECT app.enable_tenant_rls('app.stock_reorder_levels');

-- ---------------------------------------------------------------------------------------------- batches (R13-20, ST-01)
-- The running quantity per batch; changed only together with a stock movement, never below zero.
CREATE TABLE app.stock_batches (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES app.organizations (id),
  store_id             uuid NOT NULL,
  medicine_id          uuid NOT NULL,
  batch_no             text NOT NULL CHECK (length(btrim(batch_no)) BETWEEN 1 AND 40),
  expiry_date          date NOT NULL,
  mrp_minor            bigint NOT NULL CHECK (mrp_minor > 0),
  purchase_rate_minor  bigint NOT NULL CHECK (purchase_rate_minor >= 0),
  tax_rate_bp          integer NOT NULL CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  quantity             integer NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  blocked              boolean NOT NULL DEFAULT false,
  block_reason         text CHECK (block_reason IS NULL OR length(btrim(block_reason)) BETWEEN 3 AND 500),
  blocked_at           timestamptz,
  blocked_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  updated_by           uuid,
  version              integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_stock_batches_block CHECK (blocked = (block_reason IS NOT NULL)),
  CONSTRAINT ck_stock_batches_rate CHECK (purchase_rate_minor <= mrp_minor),
  CONSTRAINT fk_stock_batches_store FOREIGN KEY (tenant_id, store_id) REFERENCES app.stores (tenant_id, id),
  CONSTRAINT fk_stock_batches_medicine FOREIGN KEY (tenant_id, medicine_id) REFERENCES app.medicines (tenant_id, id)
);
CREATE UNIQUE INDEX ux_stock_batches_tenant_id_id ON app.stock_batches (tenant_id, id);
CREATE UNIQUE INDEX ux_stock_batches_identity ON app.stock_batches (tenant_id, store_id, medicine_id, upper(batch_no));
CREATE INDEX ix_stock_batches_fefo ON app.stock_batches (tenant_id, store_id, medicine_id, expiry_date) WHERE quantity > 0;
CREATE INDEX ix_stock_batches_expiry ON app.stock_batches (tenant_id, store_id, expiry_date) WHERE quantity > 0;
SELECT app.enable_tenant_rls('app.stock_batches');
-- Identity, prices and tax of a batch never change; only the quantity and the block.
CREATE OR REPLACE FUNCTION app.stock_batches_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'stock batches are never deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.store_id, NEW.medicine_id, NEW.batch_no, NEW.expiry_date, NEW.mrp_minor, NEW.purchase_rate_minor, NEW.tax_rate_bp)
     IS DISTINCT FROM
     (OLD.store_id, OLD.medicine_id, OLD.batch_no, OLD.expiry_date, OLD.mrp_minor, OLD.purchase_rate_minor, OLD.tax_rate_bp) THEN
    RAISE EXCEPTION 'batch identity and prices are fixed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_stock_batches_guard BEFORE UPDATE OR DELETE ON app.stock_batches
  FOR EACH ROW EXECUTE FUNCTION app.stock_batches_guard();

-- ---------------------------------------------------------------------------------------------- movements (ST-01, ST-02)
CREATE TABLE app.stock_movements (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES app.organizations (id),
  store_id       uuid NOT NULL,
  batch_id       uuid NOT NULL,
  medicine_id    uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('receipt', 'sale', 'sale_return', 'purchase_return', 'adjustment', 'write_off')),
  quantity       integer NOT NULL CHECK (quantity <> 0),
  balance_after  integer NOT NULL CHECK (balance_after >= 0),
  ref_type       text NOT NULL CHECK (ref_type IN ('goods_receipt', 'bill', 'credit_note', 'purchase_return', 'stock_adjustment')),
  ref_id         uuid NOT NULL,
  ref_number     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  CONSTRAINT ck_stock_movements_sign CHECK (
    (kind IN ('receipt', 'sale_return') AND quantity > 0)
    OR (kind IN ('sale', 'purchase_return', 'write_off') AND quantity < 0)
    OR kind = 'adjustment'),
  CONSTRAINT fk_stock_movements_store FOREIGN KEY (tenant_id, store_id) REFERENCES app.stores (tenant_id, id),
  CONSTRAINT fk_stock_movements_batch FOREIGN KEY (tenant_id, batch_id) REFERENCES app.stock_batches (tenant_id, id),
  CONSTRAINT fk_stock_movements_medicine FOREIGN KEY (tenant_id, medicine_id) REFERENCES app.medicines (tenant_id, id)
);
CREATE INDEX ix_stock_movements_batch ON app.stock_movements (tenant_id, batch_id, created_at);
CREATE INDEX ix_stock_movements_store_day ON app.stock_movements (tenant_id, store_id, created_at);
CREATE INDEX ix_stock_movements_ref ON app.stock_movements (tenant_id, ref_type, ref_id);
SELECT app.enable_tenant_rls('app.stock_movements');

-- ---------------------------------------------------------------------------------------------- purchase orders (R13-21)
-- Lines are JSON (checked by the API) while the order is a draft; received quantities come from goods receipts.
CREATE TABLE app.purchase_orders (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES app.organizations (id),
  number          text NOT NULL,
  hospital_id     uuid NOT NULL,
  branch_id       uuid NOT NULL,
  store_id        uuid NOT NULL,
  vendor_id       uuid NOT NULL,
  lines           jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) BETWEEN 1 AND 200),
  total_minor     bigint NOT NULL CHECK (total_minor >= 0),
  expected_date   date,
  note            text CHECK (note IS NULL OR length(note) <= 1000),
  status          text NOT NULL DEFAULT 'draft'
                    CHECK (status IN ('draft', 'submitted', 'approved', 'partly_received', 'closed', 'cancelled')),
  submitted_at    timestamptz,
  submitted_by    uuid,
  approved_at     timestamptz,
  approved_by     uuid,
  closed_at       timestamptz,
  closed_by       uuid,
  cancel_reason   text,
  cancelled_at    timestamptz,
  cancelled_by    uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid,
  version         integer NOT NULL DEFAULT 1,
  CONSTRAINT ck_purchase_orders_submitted CHECK (status IN ('draft', 'cancelled') OR submitted_at IS NOT NULL),
  CONSTRAINT ck_purchase_orders_approved CHECK (status NOT IN ('approved', 'partly_received', 'closed') OR approved_at IS NOT NULL),
  CONSTRAINT ck_purchase_orders_cancel CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL)),
  CONSTRAINT fk_purchase_orders_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_purchase_orders_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_purchase_orders_store FOREIGN KEY (tenant_id, store_id) REFERENCES app.stores (tenant_id, id),
  CONSTRAINT fk_purchase_orders_vendor FOREIGN KEY (tenant_id, vendor_id) REFERENCES app.vendors (tenant_id, id)
);
CREATE UNIQUE INDEX ux_purchase_orders_tenant_id_id ON app.purchase_orders (tenant_id, id);
CREATE UNIQUE INDEX ux_purchase_orders_number ON app.purchase_orders (tenant_id, number);
CREATE INDEX ix_purchase_orders_store ON app.purchase_orders (tenant_id, store_id, created_at);
SELECT app.enable_tenant_rls('app.purchase_orders');
CREATE TRIGGER trg_purchase_orders_final BEFORE UPDATE OR DELETE ON app.purchase_orders
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('closed,cancelled', '');
CREATE TRIGGER trg_purchase_orders_sent BEFORE UPDATE OR DELETE ON app.purchase_orders
  FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('submitted,approved,partly_received',
    'status,approved_at,approved_by,closed_at,closed_by,cancel_reason,cancelled_at,cancelled_by');

-- ---------------------------------------------------------------------------------------------- goods receipts (R13-21)
-- Posted on creation and final.
CREATE TABLE app.goods_receipts (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES app.organizations (id),
  number               text NOT NULL,
  hospital_id          uuid NOT NULL,
  branch_id            uuid NOT NULL,
  store_id             uuid NOT NULL,
  vendor_id            uuid NOT NULL,
  purchase_order_id    uuid,
  vendor_invoice_no    text NOT NULL CHECK (length(btrim(vendor_invoice_no)) BETWEEN 1 AND 50),
  vendor_invoice_date  date NOT NULL,
  subtotal_minor       bigint NOT NULL CHECK (subtotal_minor >= 0),
  tax_minor            bigint NOT NULL CHECK (tax_minor >= 0),
  total_minor          bigint NOT NULL CHECK (total_minor >= 0),
  note                 text CHECK (note IS NULL OR length(note) <= 1000),
  received_at          timestamptz NOT NULL DEFAULT now(),
  received_by          uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_goods_receipts_total CHECK (total_minor = subtotal_minor + tax_minor),
  CONSTRAINT fk_goods_receipts_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_goods_receipts_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_goods_receipts_store FOREIGN KEY (tenant_id, store_id) REFERENCES app.stores (tenant_id, id),
  CONSTRAINT fk_goods_receipts_vendor FOREIGN KEY (tenant_id, vendor_id) REFERENCES app.vendors (tenant_id, id),
  CONSTRAINT fk_goods_receipts_po FOREIGN KEY (tenant_id, purchase_order_id) REFERENCES app.purchase_orders (tenant_id, id)
);
CREATE UNIQUE INDEX ux_goods_receipts_tenant_id_id ON app.goods_receipts (tenant_id, id);
CREATE UNIQUE INDEX ux_goods_receipts_number ON app.goods_receipts (tenant_id, number);
CREATE UNIQUE INDEX ux_goods_receipts_invoice ON app.goods_receipts (tenant_id, vendor_id, upper(vendor_invoice_no));
CREATE INDEX ix_goods_receipts_store ON app.goods_receipts (tenant_id, store_id, received_at);
CREATE INDEX ix_goods_receipts_po ON app.goods_receipts (tenant_id, purchase_order_id) WHERE purchase_order_id IS NOT NULL;
SELECT app.enable_tenant_rls('app.goods_receipts');

CREATE TABLE app.goods_receipt_lines (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL REFERENCES app.organizations (id),
  goods_receipt_id  uuid NOT NULL,
  line_no           integer NOT NULL CHECK (line_no > 0),
  po_line_no        integer CHECK (po_line_no IS NULL OR po_line_no > 0),
  medicine_id       uuid NOT NULL,
  batch_id          uuid NOT NULL,
  quantity          integer NOT NULL CHECK (quantity > 0),
  free_quantity     integer NOT NULL DEFAULT 0 CHECK (free_quantity >= 0),
  rate_minor        bigint NOT NULL CHECK (rate_minor >= 0),
  tax_rate_bp       integer NOT NULL CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  mrp_minor         bigint NOT NULL CHECK (mrp_minor > 0),
  amount_minor      bigint NOT NULL CHECK (amount_minor >= 0),
  tax_minor         bigint NOT NULL CHECK (tax_minor >= 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_goods_receipt_lines_grn FOREIGN KEY (tenant_id, goods_receipt_id) REFERENCES app.goods_receipts (tenant_id, id),
  CONSTRAINT fk_goods_receipt_lines_medicine FOREIGN KEY (tenant_id, medicine_id) REFERENCES app.medicines (tenant_id, id),
  CONSTRAINT fk_goods_receipt_lines_batch FOREIGN KEY (tenant_id, batch_id) REFERENCES app.stock_batches (tenant_id, id)
);
CREATE UNIQUE INDEX ux_goods_receipt_lines_line ON app.goods_receipt_lines (tenant_id, goods_receipt_id, line_no);
SELECT app.enable_tenant_rls('app.goods_receipt_lines');

-- ---------------------------------------------------------------------------------------------- purchase returns (R13-21)
CREATE TABLE app.purchase_returns (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL REFERENCES app.organizations (id),
  number            text NOT NULL,
  hospital_id       uuid NOT NULL,
  branch_id         uuid NOT NULL,
  store_id          uuid NOT NULL,
  vendor_id         uuid NOT NULL,
  goods_receipt_id  uuid,
  reason            text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  subtotal_minor    bigint NOT NULL CHECK (subtotal_minor >= 0),
  tax_minor         bigint NOT NULL CHECK (tax_minor >= 0),
  total_minor       bigint NOT NULL CHECK (total_minor >= 0),
  returned_at       timestamptz NOT NULL DEFAULT now(),
  returned_by       uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_purchase_returns_total CHECK (total_minor = subtotal_minor + tax_minor),
  CONSTRAINT fk_purchase_returns_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_purchase_returns_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_purchase_returns_store FOREIGN KEY (tenant_id, store_id) REFERENCES app.stores (tenant_id, id),
  CONSTRAINT fk_purchase_returns_vendor FOREIGN KEY (tenant_id, vendor_id) REFERENCES app.vendors (tenant_id, id),
  CONSTRAINT fk_purchase_returns_grn FOREIGN KEY (tenant_id, goods_receipt_id) REFERENCES app.goods_receipts (tenant_id, id)
);
CREATE UNIQUE INDEX ux_purchase_returns_tenant_id_id ON app.purchase_returns (tenant_id, id);
CREATE UNIQUE INDEX ux_purchase_returns_number ON app.purchase_returns (tenant_id, number);
CREATE INDEX ix_purchase_returns_store ON app.purchase_returns (tenant_id, store_id, returned_at);
SELECT app.enable_tenant_rls('app.purchase_returns');

CREATE TABLE app.purchase_return_lines (
  id                  uuid PRIMARY KEY,
  tenant_id           uuid NOT NULL REFERENCES app.organizations (id),
  purchase_return_id  uuid NOT NULL,
  line_no             integer NOT NULL CHECK (line_no > 0),
  batch_id            uuid NOT NULL,
  medicine_id         uuid NOT NULL,
  quantity            integer NOT NULL CHECK (quantity > 0),
  rate_minor          bigint NOT NULL CHECK (rate_minor >= 0),
  tax_rate_bp         integer NOT NULL CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  amount_minor        bigint NOT NULL CHECK (amount_minor >= 0),
  tax_minor           bigint NOT NULL CHECK (tax_minor >= 0),
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_purchase_return_lines_return FOREIGN KEY (tenant_id, purchase_return_id) REFERENCES app.purchase_returns (tenant_id, id),
  CONSTRAINT fk_purchase_return_lines_batch FOREIGN KEY (tenant_id, batch_id) REFERENCES app.stock_batches (tenant_id, id),
  CONSTRAINT fk_purchase_return_lines_medicine FOREIGN KEY (tenant_id, medicine_id) REFERENCES app.medicines (tenant_id, id)
);
CREATE UNIQUE INDEX ux_purchase_return_lines_line ON app.purchase_return_lines (tenant_id, purchase_return_id, line_no);
SELECT app.enable_tenant_rls('app.purchase_return_lines');

-- ---------------------------------------------------------------------------------------------- adjustments (R13-22)
CREATE TABLE app.stock_adjustments (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES app.organizations (id),
  number       text NOT NULL,
  hospital_id  uuid NOT NULL,
  branch_id    uuid NOT NULL,
  store_id     uuid NOT NULL,
  note         text CHECK (note IS NULL OR length(note) <= 1000),
  adjusted_at  timestamptz NOT NULL DEFAULT now(),
  adjusted_by  uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_stock_adjustments_hospital FOREIGN KEY (tenant_id, hospital_id) REFERENCES app.hospitals (tenant_id, id),
  CONSTRAINT fk_stock_adjustments_branch FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT fk_stock_adjustments_store FOREIGN KEY (tenant_id, store_id) REFERENCES app.stores (tenant_id, id)
);
CREATE UNIQUE INDEX ux_stock_adjustments_tenant_id_id ON app.stock_adjustments (tenant_id, id);
CREATE UNIQUE INDEX ux_stock_adjustments_number ON app.stock_adjustments (tenant_id, number);
CREATE INDEX ix_stock_adjustments_store ON app.stock_adjustments (tenant_id, store_id, adjusted_at);
SELECT app.enable_tenant_rls('app.stock_adjustments');

CREATE TABLE app.stock_adjustment_lines (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES app.organizations (id),
  stock_adjustment_id  uuid NOT NULL,
  line_no              integer NOT NULL CHECK (line_no > 0),
  batch_id             uuid NOT NULL,
  medicine_id          uuid NOT NULL,
  kind                 text NOT NULL CHECK (kind IN ('count', 'damage', 'expiry')),
  quantity             integer NOT NULL CHECK (quantity <> 0),
  reason               text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_stock_adjustment_lines_writeoff CHECK (kind = 'count' OR quantity < 0),
  CONSTRAINT fk_stock_adjustment_lines_adj FOREIGN KEY (tenant_id, stock_adjustment_id) REFERENCES app.stock_adjustments (tenant_id, id),
  CONSTRAINT fk_stock_adjustment_lines_batch FOREIGN KEY (tenant_id, batch_id) REFERENCES app.stock_batches (tenant_id, id),
  CONSTRAINT fk_stock_adjustment_lines_medicine FOREIGN KEY (tenant_id, medicine_id) REFERENCES app.medicines (tenant_id, id)
);
CREATE UNIQUE INDEX ux_stock_adjustment_lines_line ON app.stock_adjustment_lines (tenant_id, stock_adjustment_id, line_no);
SELECT app.enable_tenant_rls('app.stock_adjustment_lines');

-- ---------------------------------------------------------------------------------------------- pharmacy bills (R13-23 to R13-26)
-- A pharmacy sale is a bill of kind 'pharmacy': for a registered patient (with or without a visit and prescription)
-- or for a walk-in customer (name, optional phone; D-05).
ALTER TABLE app.bills
  ADD COLUMN kind              text NOT NULL DEFAULT 'opd' CHECK (kind IN ('opd', 'pharmacy')),
  ADD COLUMN store_id          uuid,
  ADD COLUMN prescription_id   uuid,
  ADD COLUMN customer_phone    text CHECK (customer_phone IS NULL OR length(customer_phone) <= 20),
  ADD COLUMN prescriber_name   text CHECK (prescriber_name IS NULL OR length(btrim(prescriber_name)) BETWEEN 1 AND 120),
  ADD COLUMN prescriber_reg_no text CHECK (prescriber_reg_no IS NULL OR length(btrim(prescriber_reg_no)) BETWEEN 1 AND 50),
  ALTER COLUMN patient_id DROP NOT NULL,
  ALTER COLUMN encounter_id DROP NOT NULL,
  ALTER COLUMN patient_uhid DROP NOT NULL,
  ADD CONSTRAINT ck_bills_kind CHECK (
    (kind = 'opd' AND patient_id IS NOT NULL AND encounter_id IS NOT NULL AND store_id IS NULL)
    OR (kind = 'pharmacy' AND store_id IS NOT NULL)),
  -- patient_name holds the walk-in customer's name when there is no patient.
  ADD CONSTRAINT ck_bills_patient CHECK ((patient_id IS NULL) = (patient_uhid IS NULL)),
  ADD CONSTRAINT ck_bills_customer CHECK (patient_id IS NULL OR customer_phone IS NULL),
  ADD CONSTRAINT ck_bills_prescriber CHECK ((prescriber_name IS NULL) = (prescriber_reg_no IS NULL)),
  ADD CONSTRAINT fk_bills_store FOREIGN KEY (tenant_id, store_id) REFERENCES app.stores (tenant_id, id),
  ADD CONSTRAINT fk_bills_prescription FOREIGN KEY (tenant_id, prescription_id) REFERENCES app.clinical_documents (tenant_id, id);
CREATE INDEX ix_bills_prescription ON app.bills (tenant_id, prescription_id) WHERE prescription_id IS NOT NULL;
CREATE INDEX ix_bills_store_day ON app.bills (tenant_id, store_id, issued_at) WHERE store_id IS NOT NULL;

ALTER TABLE app.bill_lines
  ALTER COLUMN charge_id DROP NOT NULL,
  ADD COLUMN medicine_id        uuid,
  ADD COLUMN batch_id           uuid,
  ADD COLUMN schedule           text CHECK (schedule IS NULL OR schedule IN ('none', 'G', 'H', 'H1')),
  ADD COLUMN prescription_item  integer CHECK (prescription_item IS NULL OR prescription_item >= 0),
  ADD COLUMN substitute_reason  text CHECK (substitute_reason IS NULL OR length(btrim(substitute_reason)) BETWEEN 3 AND 300),
  ADD COLUMN excess_reason      text CHECK (excess_reason IS NULL OR length(btrim(excess_reason)) BETWEEN 3 AND 300),
  ADD CONSTRAINT ck_bill_lines_source CHECK ((charge_id IS NULL) = (batch_id IS NOT NULL)),
  ADD CONSTRAINT ck_bill_lines_medicine CHECK ((batch_id IS NULL) = (medicine_id IS NULL) AND (batch_id IS NULL) = (schedule IS NULL)),
  ADD CONSTRAINT fk_bill_lines_medicine FOREIGN KEY (tenant_id, medicine_id) REFERENCES app.medicines (tenant_id, id),
  ADD CONSTRAINT fk_bill_lines_batch FOREIGN KEY (tenant_id, batch_id) REFERENCES app.stock_batches (tenant_id, id);
CREATE INDEX ix_bill_lines_batch ON app.bill_lines (tenant_id, batch_id) WHERE batch_id IS NOT NULL;

-- Money documents of walk-in customers have no patient.
ALTER TABLE app.payments ALTER COLUMN patient_id DROP NOT NULL;
ALTER TABLE app.credit_notes ALTER COLUMN patient_id DROP NOT NULL;
ALTER TABLE app.refunds ALTER COLUMN patient_id DROP NOT NULL;
ALTER TABLE app.refunds ADD CONSTRAINT ck_refunds_patient CHECK (deposit_id IS NULL OR patient_id IS NOT NULL);
-- Returned units go back to their batch unless damaged (R13-26).
ALTER TABLE app.credit_note_lines ADD COLUMN damaged boolean NOT NULL DEFAULT false;

-- A prescription taken off the pharmacy queue with the rest not dispensed (R13-23).
CREATE TABLE app.prescription_closures (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES app.organizations (id),
  prescription_id  uuid NOT NULL,
  reason           text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  closed_at        timestamptz NOT NULL DEFAULT now(),
  closed_by        uuid,
  CONSTRAINT fk_prescription_closures_doc FOREIGN KEY (tenant_id, prescription_id) REFERENCES app.clinical_documents (tenant_id, id)
);
CREATE UNIQUE INDEX ux_prescription_closures ON app.prescription_closures (tenant_id, prescription_id);
SELECT app.enable_tenant_rls('app.prescription_closures');

-- ---------------------------------------------------------------------------------------------- entitlement (R13-29)
INSERT INTO platform.entitlement_defaults (key, value, description) VALUES
  ('feature.module.pharmacy', '{"enabled": true}', 'Pharmacy, stock and purchase (Phase 13)')
ON CONFLICT (key) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON app.stores, app.vendors, app.stock_reorder_levels, app.stock_batches,
  app.purchase_orders TO app_user, platform_user;
GRANT SELECT, INSERT ON app.stock_movements, app.goods_receipts, app.goods_receipt_lines, app.purchase_returns,
  app.purchase_return_lines, app.stock_adjustments, app.stock_adjustment_lines, app.prescription_closures
  TO app_user, platform_user;
