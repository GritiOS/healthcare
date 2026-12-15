import { Injectable } from '@nestjs/common';
import type { StockReport, StockReportKind, StockReportQuery } from '@hms/contracts';
import { sql, SQL } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db } from '../../../platform/database';
import { InventorySource } from './inventory-source';
import { StockService } from './stock.service';
import { StoresService } from './stores.service';

type Column = StockReport['columns'][number];
type Spec = { title: string; columns: Column[]; totals?: string[]; query: SQL; dated: boolean };

const c = (key: string, label: string, type: Column['type'] = 'text'): Column => ({ key, label, type });
const MED = sql`coalesce(m.brand_name || ' (' || m.generic_name || ')', m.generic_name)`;
/** A medicine's name, or a general item's name and unit (R15-40). */
const ART = sql`coalesce(${MED}, it.name || ' (' || it.unit || ')')`;

/**
 * Stock reports (R13-28): on hand, ledger, expiry, reorder, sales and purchase registers and the H1 register; from
 * Phase 15C general items too, consumption by department (indent issues) and stock in transit (R15-42, R15-43).
 */
@Injectable()
export class StockReportsService {
  constructor(
    private readonly audit: AuditService,
    private readonly source: InventorySource,
    private readonly stores: StoresService,
    private readonly stock: StockService,
  ) {}

  async run(db: Db, tenantId: string, kind: StockReportKind, q: StockReportQuery): Promise<StockReport> {
    const store = await this.stores.load(db, q.storeId, 'stock:view');
    const day = await this.stock.day(db, tenantId, store.branchId);
    const tz = await this.source.timeZone(db, tenantId, store.branchId);
    const from = q.from ?? day.today;
    const to = q.to ?? (kind === 'expiry' ? day.nearUntil : day.today);
    const s = q.storeId;
    const local = (col: SQL) => sql`(${col} AT TIME ZONE ${tz})`;
    const inRange = (col: SQL) => sql`${local(col)}::date BETWEEN ${from}::date AND ${to}::date`;
    const specs: Record<StockReportKind, Spec> = {
      stock: {
        title: 'Stock on hand',
        dated: false,
        columns: [
          c('medicine', 'Medicine or item'),
          c('batch', 'Batch'),
          c('expiry', 'Expiry', 'date'),
          c('quantity', 'Quantity', 'number'),
          c('purchase_value', 'Value at purchase rate', 'money'),
          c('mrp_value', 'Value at MRP', 'money'),
          c('status', 'Status'),
        ],
        totals: ['quantity', 'purchase_value', 'mrp_value'],
        query: sql`SELECT ${ART} AS medicine, b.batch_no AS batch, b.expiry_date::text AS expiry, b.quantity,
                          b.quantity * b.purchase_rate_minor AS purchase_value, b.quantity * b.mrp_minor AS mrp_value,
                          CASE WHEN b.blocked THEN 'Blocked' WHEN b.expiry_date <= ${day.today}::date THEN 'Expired'
                               WHEN b.expiry_date <= ${day.nearUntil}::date THEN 'Near expiry' ELSE '' END AS status
                     FROM app.stock_batches b LEFT JOIN app.medicines m ON m.id = b.medicine_id
                     LEFT JOIN app.items it ON it.id = b.item_id
                    WHERE b.store_id = ${s} AND b.quantity > 0
                    ORDER BY 1, b.expiry_date NULLS LAST, b.batch_no`,
      },
      ledger: {
        title: 'Stock ledger',
        dated: true,
        columns: [
          c('at', 'Date and time'),
          c('medicine', 'Medicine or item'),
          c('batch', 'Batch'),
          c('kind', 'Movement'),
          c('quantity', 'Quantity', 'number'),
          c('balance', 'Balance', 'number'),
          c('reference', 'Reference'),
        ],
        query: sql`SELECT to_char(${local(sql`x.created_at`)}, 'YYYY-MM-DD HH24:MI') AS at, ${ART} AS medicine,
                          b.batch_no AS batch, replace(x.kind, '_', ' ') AS kind, x.quantity, x.balance_after AS balance,
                          x.ref_number AS reference
                     FROM app.stock_movements x JOIN app.stock_batches b ON b.id = x.batch_id
                     LEFT JOIN app.medicines m ON m.id = x.medicine_id LEFT JOIN app.items it ON it.id = x.item_id
                    WHERE x.store_id = ${s} AND ${inRange(sql`x.created_at`)}
                    ORDER BY x.created_at, x.id`,
      },
      expiry: {
        title: 'Expiry',
        dated: false,
        columns: [
          c('medicine', 'Medicine or item'),
          c('batch', 'Batch'),
          c('expiry', 'Expiry', 'date'),
          c('quantity', 'Quantity', 'number'),
          c('mrp_value', 'Value at MRP', 'money'),
          c('status', 'Status'),
        ],
        totals: ['quantity', 'mrp_value'],
        query: sql`SELECT ${ART} AS medicine, b.batch_no AS batch, b.expiry_date::text AS expiry, b.quantity,
                          b.quantity * b.mrp_minor AS mrp_value,
                          CASE WHEN b.expiry_date <= ${day.today}::date THEN 'Expired' ELSE 'Near expiry' END AS status
                     FROM app.stock_batches b LEFT JOIN app.medicines m ON m.id = b.medicine_id
                     LEFT JOIN app.items it ON it.id = b.item_id
                    WHERE b.store_id = ${s} AND b.quantity > 0 AND b.expiry_date <= ${to}::date
                    ORDER BY b.expiry_date, 1`,
      },
      reorder: {
        title: 'Reorder',
        dated: false,
        columns: [
          c('medicine', 'Medicine or item'),
          c('available', 'Available', 'number'),
          c('reorder_level', 'Reorder level', 'number'),
          c('short', 'Short by', 'number'),
        ],
        query: sql`SELECT ${ART} AS medicine, coalesce(a.q, 0) AS available, r.reorder_level,
                          r.reorder_level - coalesce(a.q, 0) AS short
                     FROM app.stock_reorder_levels r LEFT JOIN app.medicines m ON m.id = r.medicine_id
                     LEFT JOIN app.items it ON it.id = r.item_id
                     LEFT JOIN (SELECT coalesce(medicine_id, item_id) AS article, sum(quantity) AS q
                                  FROM app.stock_batches
                                 WHERE store_id = ${s} AND NOT blocked
                                   AND (expiry_date IS NULL OR expiry_date > ${day.today}::date)
                                 GROUP BY 1) a ON a.article = coalesce(r.medicine_id, r.item_id)
                    WHERE r.store_id = ${s} AND coalesce(a.q, 0) < r.reorder_level
                    ORDER BY 1`,
      },
      sales: {
        title: 'Sales register',
        dated: true,
        columns: [
          c('date', 'Date', 'date'),
          c('bill', 'Bill'),
          c('customer', 'Patient or customer'),
          c('medicine', 'Medicine'),
          c('batch', 'Batch'),
          c('quantity', 'Quantity', 'number'),
          c('returned', 'Returned', 'number'),
          c('taxable', 'Taxable value', 'money'),
          c('tax', 'Tax', 'money'),
          c('total', 'Total', 'money'),
        ],
        totals: ['quantity', 'returned', 'taxable', 'tax', 'total'],
        query: sql`SELECT ${local(sql`bl.issued_at`)}::date::text AS date, bl.number AS bill,
                          bl.patient_name || coalesce(' (' || bl.patient_uhid || ')', '') AS customer,
                          ${MED} AS medicine, b.batch_no AS batch, l.quantity,
                          coalesce((SELECT sum(cl.quantity) FROM app.credit_note_lines cl
                                      JOIN app.credit_notes cn ON cn.id = cl.credit_note_id
                                     WHERE cl.bill_line_id = l.id AND cn.status = 'issued'), 0) AS returned,
                          l.amount_minor AS taxable, l.tax_minor AS tax, l.amount_minor + l.tax_minor AS total
                     FROM app.bill_lines l JOIN app.bills bl ON bl.id = l.bill_id
                     JOIN app.stock_batches b ON b.id = l.batch_id JOIN app.medicines m ON m.id = l.medicine_id
                    WHERE bl.store_id = ${s} AND bl.status <> 'cancelled' AND ${inRange(sql`bl.issued_at`)}
                    ORDER BY bl.issued_at, bl.number, l.line_no`,
      },
      purchases: {
        title: 'Purchase register',
        dated: true,
        columns: [
          c('date', 'Date', 'date'),
          c('receipt', 'Goods receipt'),
          c('vendor', 'Vendor'),
          c('invoice', 'Vendor invoice'),
          c('medicine', 'Medicine or item'),
          c('batch', 'Batch'),
          c('quantity', 'Quantity', 'number'),
          c('free', 'Free', 'number'),
          c('amount', 'Amount', 'money'),
          c('tax', 'Tax', 'money'),
          c('total', 'Total', 'money'),
        ],
        totals: ['quantity', 'free', 'amount', 'tax', 'total'],
        query: sql`SELECT ${local(sql`g.received_at`)}::date::text AS date, g.number AS receipt, v.name AS vendor,
                          g.vendor_invoice_no AS invoice, ${ART} AS medicine, b.batch_no AS batch, l.quantity,
                          l.free_quantity AS free, l.amount_minor AS amount, l.tax_minor AS tax,
                          l.amount_minor + l.tax_minor AS total
                     FROM app.goods_receipt_lines l JOIN app.goods_receipts g ON g.id = l.goods_receipt_id
                     JOIN app.vendors v ON v.id = g.vendor_id JOIN app.stock_batches b ON b.id = l.batch_id
                     LEFT JOIN app.medicines m ON m.id = l.medicine_id LEFT JOIN app.items it ON it.id = l.item_id
                    WHERE g.store_id = ${s} AND ${inRange(sql`g.received_at`)}
                    ORDER BY g.received_at, g.number, l.line_no`,
      },
      h1_register: {
        title: 'Schedule H1 register',
        dated: true,
        columns: [
          c('date', 'Date', 'date'),
          c('bill', 'Bill'),
          c('medicine', 'Medicine'),
          c('batch', 'Batch'),
          c('quantity', 'Quantity', 'number'),
          c('customer', 'Patient or customer'),
          c('prescriber', 'Prescriber'),
          c('registration', 'Registration no.'),
        ],
        query: sql`SELECT ${local(sql`bl.issued_at`)}::date::text AS date, bl.number AS bill, ${MED} AS medicine,
                          b.batch_no AS batch, l.quantity,
                          bl.patient_name || coalesce(' (' || bl.patient_uhid || ')', '') AS customer,
                          coalesce(bl.prescriber_name, u.name) AS prescriber,
                          coalesce(bl.prescriber_reg_no, dp.registration_number) AS registration
                     FROM app.bill_lines l JOIN app.bills bl ON bl.id = l.bill_id
                     JOIN app.stock_batches b ON b.id = l.batch_id JOIN app.medicines m ON m.id = l.medicine_id
                     LEFT JOIN app.clinical_documents d ON d.id = bl.prescription_id
                     LEFT JOIN app.memberships ms ON ms.id = d.signed_by
                     LEFT JOIN identity.users u ON u.id = ms.user_id
                     LEFT JOIN app.doctor_profiles dp ON dp.membership_id = ms.id
                    WHERE bl.store_id = ${s} AND l.schedule = 'H1' AND bl.status <> 'cancelled'
                      AND ${inRange(sql`bl.issued_at`)}
                    ORDER BY bl.issued_at, bl.number, l.line_no`,
      },
      consumption: {
        title: 'Consumption by department',
        dated: true,
        columns: [
          c('department', 'Department or ward'),
          c('medicine', 'Medicine or item'),
          c('quantity', 'Quantity', 'number'),
          c('value', 'Value at purchase rate', 'money'),
        ],
        totals: ['quantity', 'value'],
        query: sql`SELECT coalesce(d.name, w.name) AS department, ${ART} AS medicine, sum(il.quantity) AS quantity,
                          sum(il.value_minor) AS value
                     FROM app.indent_issue_lines il JOIN app.indent_issues ii ON ii.id = il.indent_issue_id
                     JOIN app.indents i ON i.id = ii.indent_id JOIN app.indent_lines ln ON ln.id = il.indent_line_id
                     LEFT JOIN app.departments d ON d.id = i.department_id LEFT JOIN app.wards w ON w.id = i.ward_id
                     LEFT JOIN app.medicines m ON m.id = ln.medicine_id LEFT JOIN app.items it ON it.id = ln.item_id
                    WHERE i.store_id = ${s} AND ${inRange(sql`ii.issued_at`)}
                    GROUP BY 1, 2 ORDER BY 1, 2`,
      },
      in_transit: {
        title: 'Stock in transit',
        dated: false,
        columns: [
          c('transfer', 'Transfer'),
          c('dispatched', 'Dispatched', 'date'),
          c('from_store', 'From'),
          c('to_store', 'To'),
          c('medicine', 'Medicine or item'),
          c('batch', 'Batch'),
          c('quantity', 'Quantity', 'number'),
          c('value', 'Value at purchase rate', 'money'),
        ],
        totals: ['quantity', 'value'],
        query: sql`SELECT t.number AS transfer, ${local(sql`t.dispatched_at`)}::date::text AS dispatched,
                          fs.name AS from_store, ts.name AS to_store, ${ART} AS medicine, b.batch_no AS batch,
                          l.quantity, l.quantity * b.purchase_rate_minor AS value
                     FROM app.stock_transfer_lines l JOIN app.stock_transfers t ON t.id = l.transfer_id
                     JOIN app.stores fs ON fs.id = t.from_store_id JOIN app.stores ts ON ts.id = t.to_store_id
                     JOIN app.stock_batches b ON b.id = l.from_batch_id
                     LEFT JOIN app.medicines m ON m.id = l.medicine_id LEFT JOIN app.items it ON it.id = l.item_id
                    WHERE t.status = 'in_transit' AND (t.from_store_id = ${s} OR t.to_store_id = ${s})
                    ORDER BY t.dispatched_at, t.number, l.line_no`,
      },
    };
    const spec = specs[kind];
    const result = await db.execute<Record<string, unknown>>(spec.query);
    const rows = result.rows.map((r) => {
      const out: Record<string, string | number | null> = {};
      for (const col of spec.columns) {
        const v = r[col.key];
        out[col.key] =
          v === null || v === undefined
            ? null
            : col.type === 'money' || col.type === 'number'
              ? Number(v)
              : String(v);
      }
      return out;
    });
    const totals = spec.totals
      ? Object.fromEntries(spec.totals.map((k) => [k, rows.reduce((t, x) => t + (Number(x[k]) || 0), 0)]))
      : null;
    if (q.format === 'csv')
      await this.audit.record(db, {
        tenantId,
        action: 'stock_report.exported',
        resourceType: 'stock_report',
        branchId: store.branchId,
        changes: { kind, storeId: s, from: spec.dated ? from : null, to, rows: rows.length },
      });
    return {
      kind,
      title: spec.title,
      storeId: s,
      from: spec.dated ? from : null,
      to: spec.dated || kind === 'expiry' ? to : null,
      columns: spec.columns,
      rows,
      totals,
    };
  }

  /** CSV with money in rupees; text cells quoted and formula-like cells prefixed so spreadsheets do not run them. */
  toCsv(report: StockReport): string {
    const cell = (v: string | number | null, type: Column['type']) => {
      if (v === null) return '';
      if (type === 'money') return (Number(v) / 100).toFixed(2);
      if (typeof v === 'number') return String(v);
      const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const lines = [report.columns.map((x) => cell(x.label, 'text')).join(',')];
    for (const row of report.rows)
      lines.push(report.columns.map((x) => cell(row[x.key] ?? null, x.type)).join(','));
    if (report.totals)
      lines.push(
        report.columns
          .map((x, i) =>
            i === 0
              ? cell('Total', 'text')
              : x.key in report.totals!
                ? cell(report.totals![x.key]!, x.type)
                : '',
          )
          .join(','),
      );
    return `${lines.join('\r\n')}\r\n`;
  }
}
