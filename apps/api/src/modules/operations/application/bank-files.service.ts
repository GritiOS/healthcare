import { Inject, Injectable } from '@nestjs/common';
import type { BankFilePreview } from '@hms/contracts';
import { sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { ENV, Env } from '../../../platform/config';
import { RequestContextStore } from '../../../platform/context';
import { FieldCipher } from '../../../platform/crypto';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { bankCsv } from '../domain/vouchers';

type Row = Record<string, unknown>;
const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
interface Payee {
  name: string;
  accountEnc: string | null;
  last4: string | null;
  ifsc: string | null;
  amountMinor: number;
  reference: string;
}

/**
 * R16-51 bank payment files (P16-8): approved payroll runs and vendor payments as a bulk-payment CSV. Bank accounts
 * are decrypted only into the file; the preview shows the last four digits. Every file made is logged and audited.
 */
@Injectable()
export class BankFilesService {
  private readonly cipher: FieldCipher;

  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    @Inject(ENV) env: Env,
  ) {
    this.cipher = new FieldCipher(Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64'));
  }

  private split(payees: Payee[]) {
    const ok = payees.filter((p) => p.accountEnc && p.ifsc && p.amountMinor > 0);
    const missing = payees
      .filter((p) => !ok.includes(p))
      .map((p) => ({
        name: p.name,
        reason: p.amountMinor <= 0 ? 'Nothing to pay.' : 'No bank account or IFSC recorded.',
      }));
    return { ok, missing };
  }

  private preview(payees: Payee[]): BankFilePreview {
    const { ok, missing } = this.split(payees);
    return {
      rows: ok.map((p) => ({
        name: p.name,
        accountLast4: p.last4 ?? '',
        ifsc: p.ifsc!,
        amountMinor: p.amountMinor,
        reference: p.reference,
      })),
      totalMinor: ok.reduce((t, p) => t + p.amountMinor, 0),
      missing,
    };
  }

  private async payroll(db: Db, runId: string): Promise<{ number: string; payees: Payee[] }> {
    this.access.assertOrganization('bank_file:export');
    const [run] = (
      await db.execute<Row>(
        sql`SELECT number, status, year, month FROM app.payroll_runs WHERE id = ${runId}::uuid`,
      )
    ).rows;
    if (!run) throw Errors.notFound('Payroll run');
    if (run.status !== 'approved')
      throw Errors.invalidTransition('Only an approved payroll run can be paid.');
    const slips = await db.execute<Row>(
      sql`SELECT p.employee_name, p.net_minor, e.bank_account_enc, e.bank_account_last4, e.bank_ifsc
            FROM app.payslips p JOIN app.employees e ON e.id = p.employee_id
           WHERE p.run_id = ${runId}::uuid ORDER BY p.employee_name`,
    );
    const ref = `SALARY ${String(run.year)}-${String(run.month).padStart(2, '0')}`;
    return {
      number: String(run.number),
      payees: slips.rows.map((r) => ({
        name: String(r.employee_name),
        accountEnc: (r.bank_account_enc as string | null) ?? null,
        last4: (r.bank_account_last4 as string | null) ?? null,
        ifsc: (r.bank_ifsc as string | null) ?? null,
        amountMinor: Number(r.net_minor),
        reference: ref,
      })),
    };
  }

  private async vendors(db: Db, goodsReceiptIds: string[]): Promise<{ numbers: string[]; payees: Payee[] }> {
    this.access.assertOrganization('bank_file:export');
    const grns = await db.execute<Row>(
      sql`SELECT g.id::text, g.number, g.total_minor, g.vendor_invoice_no, v.id::text AS vendor_id, v.name,
                 v.bank_account_enc, v.bank_account_last4, v.bank_ifsc
            FROM app.goods_receipts g JOIN app.vendors v ON v.id = g.vendor_id
           WHERE g.id = ANY(${`{${goodsReceiptIds.join(',')}}`}::uuid[]) ORDER BY v.name, g.number`,
    );
    if (grns.rows.length !== new Set(goodsReceiptIds).size) throw Errors.notFound('Goods receipt');
    const byVendor = new Map<string, Payee & { invoices: string[] }>();
    for (const g of grns.rows) {
      const key = String(g.vendor_id);
      const p = byVendor.get(key) ?? {
        name: String(g.name),
        accountEnc: (g.bank_account_enc as string | null) ?? null,
        last4: (g.bank_account_last4 as string | null) ?? null,
        ifsc: (g.bank_ifsc as string | null) ?? null,
        amountMinor: 0,
        reference: '',
        invoices: [],
      };
      p.amountMinor += Number(g.total_minor);
      p.invoices.push(String(g.vendor_invoice_no));
      byVendor.set(key, p);
    }
    const payees = [...byVendor.values()].map((p) => ({
      ...p,
      reference: `INV ${p.invoices.join(' ')}`.slice(0, 30),
    }));
    return { numbers: grns.rows.map((g) => String(g.number)), payees };
  }

  async payrollPreview(db: Db, runId: string) {
    return this.preview((await this.payroll(db, runId)).payees);
  }

  async vendorPreview(db: Db, goodsReceiptIds: string[]) {
    return this.preview((await this.vendors(db, goodsReceiptIds)).payees);
  }

  private async file(
    db: Db,
    tenantId: string,
    kind: 'payroll' | 'vendor',
    payees: Payee[],
    subject: { runId?: string; goodsReceiptIds?: string[]; label: string },
  ) {
    const { ok, missing } = this.split(payees);
    if (!ok.length) throw Errors.invalidTransition('No payee has bank details; nothing to pay.');
    const body = bankCsv(
      ok.map((p) => ({
        name: p.name,
        account: this.cipher.decrypt(p.accountEnc!),
        ifsc: p.ifsc!,
        amountMinor: p.amountMinor,
        reference: p.reference,
      })),
    );
    const id = newId();
    const total = ok.reduce((t, p) => t + p.amountMinor, 0);
    await db.execute(
      sql`INSERT INTO app.bank_files (id, tenant_id, kind, payroll_run_id, goods_receipt_ids, rows, total_minor, skipped, created_by)
          VALUES (${id}, ${tenantId}, ${kind}, ${subject.runId ?? null}, ${`{${(subject.goodsReceiptIds ?? []).join(',')}}`}::uuid[],
                  ${ok.length}, ${total}, ${missing.length}, ${actorId()})`,
    );
    await this.audit.record(db, {
      tenantId,
      action: 'bank_file.created',
      resourceType: kind === 'payroll' ? 'payroll_run' : 'bank_file',
      resourceId: subject.runId ?? id,
      changes: { kind, rows: ok.length, totalMinor: total, skipped: missing.length },
    });
    return { body, fileName: `bank-${kind}-${subject.label.replace(/[^A-Za-z0-9-]+/g, '-')}.csv` };
  }

  async payrollFile(db: Db, tenantId: string, runId: string) {
    const p = await this.payroll(db, runId);
    return this.file(db, tenantId, 'payroll', p.payees, { runId, label: p.number });
  }

  async vendorFile(db: Db, tenantId: string, goodsReceiptIds: string[]) {
    const v = await this.vendors(db, goodsReceiptIds);
    return this.file(db, tenantId, 'vendor', v.payees, {
      goodsReceiptIds,
      label: new Date().toISOString().slice(0, 10),
    });
  }

  async vendorBank(db: Db, vendorId: string) {
    this.access.assertOrganization('bank_file:export');
    const [v] = (
      await db.execute<Row>(
        sql`SELECT id::text, bank_account_last4, bank_ifsc FROM app.vendors WHERE id = ${vendorId}::uuid`,
      )
    ).rows;
    if (!v) throw Errors.notFound('Vendor');
    return {
      vendorId: String(v.id),
      bankAccountLast4: (v.bank_account_last4 as string | null) ?? null,
      bankIfsc: (v.bank_ifsc as string | null) ?? null,
    };
  }

  async saveVendorBank(
    db: Db,
    tenantId: string,
    vendorId: string,
    input: { bankAccount: string | null; bankIfsc: string | null },
  ) {
    await this.vendorBank(db, vendorId);
    if ((input.bankAccount === null) !== (input.bankIfsc === null))
      throw Errors.validation([
        { field: 'bankIfsc', code: 'required', message: 'Give both the account and the IFSC, or neither.' },
      ]);
    await db.execute(
      sql`UPDATE app.vendors SET bank_account_enc = ${input.bankAccount ? this.cipher.encrypt(input.bankAccount) : null},
                 bank_account_last4 = ${input.bankAccount ? input.bankAccount.slice(-4) : null}, bank_ifsc = ${input.bankIfsc},
                 updated_at = now(), updated_by = ${actorId()}, version = version + 1
           WHERE id = ${vendorId}::uuid`,
    );
    // The account number is never written to the audit log.
    await this.audit.record(db, {
      tenantId,
      action: 'vendor.bank_details_saved',
      resourceType: 'vendor',
      resourceId: vendorId,
      changes: { bankAccount: input.bankAccount ? 'changed' : 'removed', bankIfsc: input.bankIfsc },
    });
    return this.vendorBank(db, vendorId);
  }

  async log(db: Db) {
    this.access.assertOrganization('bank_file:export');
    const r = await db.execute<Row>(
      sql`SELECT f.id::text, f.kind, coalesce(pr.number, array_length(f.goods_receipt_ids, 1)::text || ' goods receipts') AS reference,
                 f.rows, f.total_minor, f.skipped, f.created_at, u.name
            FROM app.bank_files f LEFT JOIN app.payroll_runs pr ON pr.id = f.payroll_run_id
            LEFT JOIN app.memberships m ON m.id = f.created_by LEFT JOIN identity.users u ON u.id = m.user_id
           ORDER BY f.created_at DESC LIMIT 100`,
    );
    return {
      data: r.rows.map((x) => ({
        id: String(x.id),
        kind: x.kind as 'payroll' | 'vendor',
        reference: String(x.reference ?? ''),
        rows: Number(x.rows),
        totalMinor: Number(x.total_minor),
        skipped: Number(x.skipped),
        createdAt: new Date(x.created_at as string).toISOString(),
        createdBy: (x.name as string | null) ?? null,
      })),
    };
  }
}
