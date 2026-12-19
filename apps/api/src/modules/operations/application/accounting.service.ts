import { Injectable } from '@nestjs/common';
import { ACCOUNTING_LEDGERS, type LedgerKey, LEDGER_KEYS } from '@hms/contracts';
import { sql, type SQL } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { SettingsService } from '../../../platform/settings';
import {
  balanced,
  billVoucher,
  creditNoteVoucher,
  depositVoucher,
  payrollVoucher,
  purchaseVoucher,
  receiptVoucher,
  refundVoucher,
  settlementVoucher,
  toCsv,
  toTallyXml,
  type Voucher,
} from '../domain/vouchers';

type Row = Record<string, unknown>;
const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
const n = (v: unknown) => Number(v ?? 0);
const s = (v: unknown) => String(v ?? '');
export interface AccountingQuery {
  from: string;
  to: string;
  hospitalId?: string;
  format: 'tally' | 'csv';
}

/**
 * R16-50 accounting export: the day books of a period (bills, credit notes, receipts, deposits, refunds, payer
 * settlements with TDS, purchases and approved payroll) as balanced vouchers, with the organization's ledger names,
 * as a CSV journal or Tally XML. OP-01: exporting changes none of the records; each export is logged and a period
 * can be exported again.
 */
@Injectable()
export class AccountingService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  /** Organization-wide holders export everything; a holder for a hospital exports that hospital. */
  private async assertScope(db: Db, tenantId: string, hospitalId?: string) {
    if (this.access.covers('accounting:export', { organizationId: tenantId })) return;
    if (!hospitalId)
      throw Errors.validation([
        { field: 'hospitalId', code: 'required', message: 'Choose the hospital to export.' },
      ]);
    const chain = await this.access.chain(db, 'hospital', hospitalId);
    if (!chain) throw Errors.notFound('Hospital');
    this.access.assert('accounting:export', chain, 'Hospital');
  }

  async ledgers(db: Db) {
    const saved = await this.names(db);
    return {
      data: LEDGER_KEYS.map((key) => ({
        key,
        label: ACCOUNTING_LEDGERS[key].label,
        name: saved[key] ?? ACCOUNTING_LEDGERS[key].default,
        isDefault: !saved[key],
      })),
    };
  }

  private async names(db: Db): Promise<Partial<Record<LedgerKey, string>>> {
    const r = await db.execute<{ key: string; name: string }>(
      sql`SELECT key, name FROM app.accounting_ledgers`,
    );
    return Object.fromEntries(r.rows.map((x) => [x.key, x.name]));
  }

  async saveLedgers(db: Db, tenantId: string, ledgers: Partial<Record<LedgerKey, string>>) {
    this.access.assertOrganization('accounting:export');
    for (const [key, name] of Object.entries(ledgers)) {
      if (!name) continue;
      await db.execute(
        sql`INSERT INTO app.accounting_ledgers (id, tenant_id, key, name, updated_by)
            VALUES (${newId()}, ${tenantId}, ${key}, ${name}, ${actorId()})
            ON CONFLICT (tenant_id, key) DO UPDATE SET name = EXCLUDED.name, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      );
    }
    await this.audit.record(db, {
      tenantId,
      action: 'accounting.ledgers_saved',
      resourceType: 'organization',
      resourceId: tenantId,
      changes: { keys: Object.keys(ledgers) },
    });
    return this.ledgers(db);
  }

  /** The vouchers of the period, in date order. */
  async vouchers(db: Db, tenantId: string, q: AccountingQuery): Promise<Voucher[]> {
    await this.assertScope(db, tenantId, q.hospitalId);
    const tz = await this.settings.value<string>(db, tenantId, 'general.timeZone', {
      scopeType: 'organization',
      scopeId: tenantId,
    });
    const day = (col: string) => sql.raw(`(${col} AT TIME ZONE '${tz.replace(/'/g, '')}')::date`);
    const within = (col: string, alias: string): SQL =>
      sql`${day(col)} BETWEEN ${q.from}::date AND ${q.to}::date${
        q.hospitalId ? sql` AND ${sql.raw(alias)}.hospital_id = ${q.hospitalId}::uuid` : sql``
      }`;
    const rows = async (query: SQL) => (await db.execute<Row>(query)).rows;
    const out: Voucher[] = [];
    for (const b of await rows(
      sql`SELECT b.number, ${day('b.issued_at')}::text AS date, b.kind, b.total_minor, b.tax_minor, b.payer_minor,
                 b.patient_name FROM app.bills b
           WHERE b.status <> 'cancelled' AND ${within('b.issued_at', 'b')}`,
    ))
      out.push(
        billVoucher({
          number: s(b.number),
          date: s(b.date),
          kind: s(b.kind),
          totalMinor: n(b.total_minor),
          taxMinor: n(b.tax_minor),
          payerMinor: n(b.payer_minor),
          patient: s(b.patient_name),
        }),
      );
    for (const c of await rows(
      sql`SELECT c.number, ${day('c.issued_at')}::text AS date, b.kind, c.total_minor, c.tax_minor, c.payer_minor,
                 b.patient_name FROM app.credit_notes c JOIN app.bills b ON b.id = c.bill_id
           WHERE c.status = 'issued' AND ${within('c.issued_at', 'c')}`,
    ))
      out.push(
        creditNoteVoucher({
          number: s(c.number),
          date: s(c.date),
          kind: s(c.kind),
          totalMinor: n(c.total_minor),
          taxMinor: n(c.tax_minor),
          payerMinor: n(c.payer_minor),
          patient: s(c.patient_name),
        }),
      );
    for (const p of await rows(
      sql`SELECT y.receipt_number AS number, ${day('y.received_at')}::text AS date, y.amount_minor, y.mode, b.patient_name
            FROM app.payments y JOIN app.bills b ON b.id = y.bill_id
           WHERE y.status = 'received' AND ${within('y.received_at', 'y')}`,
    ))
      out.push(
        receiptVoucher({
          number: s(p.number),
          date: s(p.date),
          amountMinor: n(p.amount_minor),
          mode: s(p.mode),
          patient: s(p.patient_name),
        }),
      );
    for (const d of await rows(
      sql`SELECT d.receipt_number AS number, ${day('d.received_at')}::text AS date, d.amount_minor, d.mode, p.name
            FROM app.deposits d JOIN app.patients p ON p.id = d.patient_id
           WHERE d.status = 'received' AND ${within('d.received_at', 'd')}`,
    ))
      out.push(
        depositVoucher({
          number: s(d.number),
          date: s(d.date),
          amountMinor: n(d.amount_minor),
          mode: s(d.mode),
          patient: s(d.name),
        }),
      );
    for (const r of await rows(
      sql`SELECT r.number, ${day('r.paid_at')}::text AS date, r.amount_minor, r.mode, r.deposit_id IS NOT NULL AS from_deposit,
                 p.name FROM app.refunds r JOIN app.patients p ON p.id = r.patient_id
           WHERE r.status = 'paid' AND ${within('r.paid_at', 'r')}`,
    ))
      out.push(
        refundVoucher({
          number: s(r.number),
          date: s(r.date),
          amountMinor: n(r.amount_minor),
          mode: s(r.mode),
          patient: s(r.name),
          fromDeposit: Boolean(r.from_deposit),
        }),
      );
    for (const x of await rows(
      sql`SELECT c.number, x.settled_on::text AS date, py.name AS payer, x.received_minor, x.tds_minor, x.disallowed_minor,
                 x.disallowed_action, x.payer_reference
            FROM app.claim_settlements x JOIN app.claims c ON c.id = x.claim_id JOIN app.payers py ON py.id = c.payer_id
           WHERE x.settled_on BETWEEN ${q.from}::date AND ${q.to}::date
             ${q.hospitalId ? sql`AND c.hospital_id = ${q.hospitalId}::uuid` : sql``}`,
    ))
      out.push(
        settlementVoucher({
          number: s(x.number),
          date: s(x.date),
          payer: s(x.payer),
          receivedMinor: n(x.received_minor),
          tdsMinor: n(x.tds_minor),
          disallowedMinor: n(x.disallowed_minor),
          disallowedAction: (x.disallowed_action as string | null) ?? null,
          reference: (x.payer_reference as string | null) ?? null,
        }),
      );
    for (const g of await rows(
      sql`SELECT g.number, ${day('g.received_at')}::text AS date, v.name AS vendor, g.vendor_invoice_no, g.subtotal_minor,
                 g.tax_minor, g.total_minor
            FROM app.goods_receipts g JOIN app.vendors v ON v.id = g.vendor_id
           WHERE g.total_minor > 0 AND ${within('g.received_at', 'g')}`,
    ))
      out.push(
        purchaseVoucher({
          number: s(g.number),
          date: s(g.date),
          vendor: s(g.vendor),
          invoice: s(g.vendor_invoice_no),
          subtotalMinor: n(g.subtotal_minor),
          taxMinor: n(g.tax_minor),
          totalMinor: n(g.total_minor),
        }),
      );
    for (const p of await rows(
      sql`SELECT r.number, ${day('r.approved_at')}::text AS date, r.year, r.month, r.gross_minor, r.deductions_minor,
                 r.net_minor FROM app.payroll_runs r
           WHERE r.status = 'approved' AND ${within('r.approved_at', 'r')}`,
    ))
      out.push(
        payrollVoucher({
          number: s(p.number),
          date: s(p.date),
          period: `${s(p.year)}-${String(p.month).padStart(2, '0')}`,
          grossMinor: n(p.gross_minor),
          deductionsMinor: n(p.deductions_minor),
          netMinor: n(p.net_minor),
        }),
      );
    const all = out.filter((v) => v.lines.length > 0);
    if (all.some((v) => !balanced(v)))
      throw Errors.invalidTransition('A voucher does not balance; nothing was exported.');
    return all.sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
  }

  private async earlier(db: Db, q: AccountingQuery) {
    const r = await db.execute<{
      date_from: string;
      date_to: string;
      format: string;
      exported_at: Date;
      name: string | null;
    }>(
      sql`SELECT e.date_from::text, e.date_to::text, e.format, e.exported_at, u.name
            FROM app.accounting_exports e LEFT JOIN app.memberships m ON m.id = e.exported_by
            LEFT JOIN identity.users u ON u.id = m.user_id
           WHERE e.date_from <= ${q.to}::date AND e.date_to >= ${q.from}::date ORDER BY e.exported_at DESC LIMIT 20`,
    );
    return r.rows.map((x) => ({
      from: x.date_from,
      to: x.date_to,
      format: x.format,
      at: new Date(x.exported_at).toISOString(),
      by: x.name,
    }));
  }

  async preview(db: Db, tenantId: string, q: AccountingQuery) {
    const vouchers = await this.vouchers(db, tenantId, q);
    const groups = new Map<string, { type: string; source: string; count: number; amountMinor: number }>();
    let debit = 0;
    let credit = 0;
    for (const v of vouchers) {
      const key = `${v.type}|${v.source}`;
      const g = groups.get(key) ?? { type: v.type, source: v.source, count: 0, amountMinor: 0 };
      const total = v.lines.reduce((t, l) => t + l.debitMinor, 0);
      g.count += 1;
      g.amountMinor += total;
      groups.set(key, g);
      debit += total;
      credit += v.lines.reduce((t, l) => t + l.creditMinor, 0);
    }
    return {
      vouchers: vouchers.length,
      byType: [...groups.values()],
      debitMinor: debit,
      creditMinor: credit,
      exportedBefore: await this.earlier(db, q),
    };
  }

  /** The export file; the export is logged and audited (the records themselves are untouched). */
  async export(db: Db, tenantId: string, q: AccountingQuery) {
    const vouchers = await this.vouchers(db, tenantId, q);
    const names = await this.names(db);
    const org = await db.execute<{ legal_name: string }>(
      sql`SELECT legal_name FROM app.organizations WHERE id = ${tenantId}::uuid`,
    );
    const body =
      q.format === 'tally'
        ? toTallyXml(vouchers, names, org.rows[0]?.legal_name ?? 'Company')
        : toCsv(vouchers, names);
    const id = newId();
    await db.execute(
      sql`INSERT INTO app.accounting_exports (id, tenant_id, hospital_id, date_from, date_to, format, vouchers, totals, exported_by)
          VALUES (${id}, ${tenantId}, ${q.hospitalId ?? null}, ${q.from}::date, ${q.to}::date, ${q.format}, ${vouchers.length},
                  ${JSON.stringify({ debitMinor: vouchers.reduce((t, v) => t + v.lines.reduce((x, l) => x + l.debitMinor, 0), 0) })}::jsonb,
                  ${actorId()})`,
    );
    await this.audit.record(db, {
      tenantId,
      action: 'accounting.exported',
      resourceType: 'accounting_export',
      resourceId: id,
      changes: { from: q.from, to: q.to, format: q.format, vouchers: vouchers.length },
    });
    return {
      body,
      contentType: q.format === 'tally' ? 'application/xml' : 'text/csv',
      fileName: `day-book-${q.from}-to-${q.to}.${q.format === 'tally' ? 'xml' : 'csv'}`,
    };
  }

  async log(db: Db) {
    const scope = await this.access.listFilter(db, 'accounting:export');
    const where = scope.all
      ? sql`true`
      : sql`e.hospital_id = ANY(${`{${[...scope.hospitalIds].join(',')}}`}::uuid[])`;
    const r = await db.execute<Row>(
      sql`SELECT e.id::text, e.date_from::text, e.date_to::text, e.format, e.vouchers, h.name AS hospital, e.exported_at, u.name
            FROM app.accounting_exports e LEFT JOIN app.hospitals h ON h.id = e.hospital_id
            LEFT JOIN app.memberships m ON m.id = e.exported_by LEFT JOIN identity.users u ON u.id = m.user_id
           WHERE ${where} ORDER BY e.exported_at DESC LIMIT 100`,
    );
    return {
      data: r.rows.map((x) => ({
        id: s(x.id),
        from: s(x.date_from),
        to: s(x.date_to),
        format: x.format as 'tally' | 'csv',
        vouchers: n(x.vouchers),
        hospital: (x.hospital as string | null) ?? null,
        exportedAt: new Date(x.exported_at as string).toISOString(),
        exportedBy: (x.name as string | null) ?? null,
      })),
    };
  }
}
