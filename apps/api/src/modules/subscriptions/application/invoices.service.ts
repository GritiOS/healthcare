import { Injectable } from '@nestjs/common';
import type { RecordPaymentInput, SaasInvoice } from '@hms/contracts';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db, newId } from '../../../platform/database';
import { OutboxService } from '../../../platform/events';
import { Cursor, Errors, page } from '../../../platform/http';
import { formatNumber, periodFor } from '../../../platform/numbering';
import { OrganizationDirectory } from '../../organization';
import { buildLines, LineInput } from '../domain/billing';
import { InvoiceRow, saasInvoices, saasPayments, SubscriptionRow } from '../infrastructure/schema';
import { PlatformSettingsService } from './platform-settings.service';

const IST = 'Asia/Kolkata';

/** SaaS invoices and manual payments (SR-10, SR-11). Runs as platform_user. */
@Injectable()
export class InvoicesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly settings: PlatformSettingsService,
    private readonly directory: OrganizationDirectory,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  /**
   * Issues an invoice inside the caller's platform transaction (tenant context set). The number is gap-free per
   * financial year; issuer and customer details are frozen on the invoice.
   */
  async issue(
    db: Db,
    sub: SubscriptionRow,
    kind: 'subscription' | 'renewal' | 'upgrade' | 'addon' | 'manual',
    items: LineInput[],
    opts: { now: Date; periodStart?: Date | null; periodEnd?: Date | null },
  ): Promise<InvoiceRow> {
    const totals = buildLines(items);
    const fy = periodFor('financial_year', opts.now, 4, IST);
    const seq = (
      await db.execute<{ value: string }>(sql`
        INSERT INTO platform.saas_invoice_sequences (financial_year, next_value) VALUES (${fy}, 2)
        ON CONFLICT (financial_year) DO UPDATE SET next_value = platform.saas_invoice_sequences.next_value + 1
        RETURNING next_value - 1 AS value`)
    ).rows[0]!.value;
    const number = formatNumber('SAAS/{FY}/{SEQ:5}', {
      seq: Number(seq),
      date: opts.now,
      timeZone: IST,
      fyStartMonth: 4,
    });
    const issuer = await this.settings.get('billing.issuer', db);
    const customer = (await this.directory.billingProfile(db, sub.tenantId)) ?? {};
    const { days } = await this.settings.get('billing.invoiceDueDays', db);
    const [row] = await db
      .insert(saasInvoices)
      .values({
        id: newId(),
        tenantId: sub.tenantId,
        subscriptionId: sub.id,
        number,
        kind,
        status: totals.totalMinor === 0 ? 'paid' : 'issued',
        issuedAt: opts.now,
        dueAt: new Date(opts.now.getTime() + days * 86_400_000),
        periodStart: opts.periodStart ?? null,
        periodEnd: opts.periodEnd ?? null,
        currency: sub.currency,
        subtotalMinor: totals.subtotalMinor,
        taxMinor: totals.taxMinor,
        totalMinor: totals.totalMinor,
        lines: totals.lines,
        issuer,
        customer,
      })
      .returning();
    await this.audit.record(db, {
      tenantId: sub.tenantId,
      action: 'saas_invoice.issued',
      resourceType: 'saas_invoice',
      resourceId: row!.id,
      changes: { number, kind, totalMinor: totals.totalMinor },
    });
    await this.outbox.add(db, {
      tenantId: sub.tenantId,
      type: 'saas_invoice.issued',
      aggregateType: 'saas_invoice',
      aggregateId: row!.id,
      payload: { invoiceId: row!.id, number },
    });
    return row!;
  }

  /** Records a payment against an invoice; returns the tenant id so the caller can re-evaluate the subscription. */
  async recordPayment(
    invoiceId: string,
    input: RecordPaymentInput,
    expectedVersion: number,
  ): Promise<{ tenantId: string }> {
    const tenantId = await this.tenantOf(invoiceId);
    await this.db.platformTransaction(async (db) => {
      const [inv] = await db.select().from(saasInvoices).where(eq(saasInvoices.id, invoiceId)).for('update');
      if (!inv) throw Errors.notFound('Invoice');
      if (inv.version !== expectedVersion) throw Errors.versionMismatch();
      if (inv.status !== 'issued')
        throw Errors.invalidTransition(`A ${inv.status} invoice cannot take payments.`);
      const balance = inv.totalMinor - inv.paidMinor;
      if (input.amountMinor > balance) {
        throw Errors.validation([
          {
            field: 'amountMinor',
            code: 'over_payment',
            message: `The outstanding balance is ${balance} paise.`,
          },
        ]);
      }
      await db.insert(saasPayments).values({
        id: newId(),
        invoiceId,
        tenantId: inv.tenantId,
        amountMinor: input.amountMinor,
        method: input.method,
        reference: input.reference,
        receivedAt: new Date(input.receivedAt),
        recordedBy: RequestContextStore.requireUserId(),
      });
      const paid = inv.paidMinor + input.amountMinor;
      await db
        .update(saasInvoices)
        .set({
          paidMinor: paid,
          status: paid === inv.totalMinor ? 'paid' : 'issued',
          updatedAt: new Date(),
          version: sql`${saasInvoices.version} + 1`,
        })
        .where(eq(saasInvoices.id, invoiceId));
      await this.audit.record(db, {
        tenantId: inv.tenantId,
        action: 'saas_payment.recorded',
        resourceType: 'saas_invoice',
        resourceId: invoiceId,
        changes: { amountMinor: input.amountMinor, method: input.method, reference: input.reference },
      });
      await this.outbox.add(db, {
        tenantId: inv.tenantId,
        type: 'saas_payment.recorded',
        aggregateType: 'saas_invoice',
        aggregateId: invoiceId,
        payload: { invoiceId },
      });
    }, tenantId);
    return { tenantId };
  }

  async void(invoiceId: string, reason: string, expectedVersion: number): Promise<{ tenantId: string }> {
    const tenantId = await this.tenantOf(invoiceId);
    await this.db.platformTransaction(async (db) => {
      const [inv] = await db.select().from(saasInvoices).where(eq(saasInvoices.id, invoiceId)).for('update');
      if (!inv) throw Errors.notFound('Invoice');
      if (inv.version !== expectedVersion) throw Errors.versionMismatch();
      if (inv.status !== 'issued' || inv.paidMinor > 0)
        throw Errors.invalidTransition('Only unpaid issued invoices can be voided.');
      await db
        .update(saasInvoices)
        .set({
          status: 'void',
          voidReason: reason,
          updatedAt: new Date(),
          version: sql`${saasInvoices.version} + 1`,
        })
        .where(eq(saasInvoices.id, invoiceId));
      await this.audit.record(db, {
        tenantId: inv.tenantId,
        action: 'saas_invoice.voided',
        resourceType: 'saas_invoice',
        resourceId: invoiceId,
        reason,
      });
    }, tenantId);
    return { tenantId };
  }

  async list(q: { status?: string; tenantId?: string; cursor?: string; limit: number }) {
    const after = Cursor.decode(q.cursor);
    return this.db.platformTransaction(async (db) => {
      const rows = await db
        .select()
        .from(saasInvoices)
        .where(
          and(
            q.status ? eq(saasInvoices.status, q.status) : undefined,
            q.tenantId ? eq(saasInvoices.tenantId, q.tenantId) : undefined,
            after ? gt(saasInvoices.id, after) : undefined,
          ),
        )
        .orderBy(asc(saasInvoices.id))
        .limit(q.limit + 1);
      return page(await this.toPublic(db, rows), q.limit);
    });
  }

  async forTenant(tenantId: string, db?: Db): Promise<SaasInvoice[]> {
    const run = async (tx: Db) =>
      this.toPublic(
        tx,
        await tx
          .select()
          .from(saasInvoices)
          .where(eq(saasInvoices.tenantId, tenantId))
          .orderBy(desc(saasInvoices.issuedAt))
          .limit(100),
      );
    return db ? run(db) : this.db.platformTransaction(run);
  }

  async get(invoiceId: string, tenantId?: string): Promise<SaasInvoice> {
    return this.db.platformTransaction(async (db) => {
      const [row] = await db.select().from(saasInvoices).where(eq(saasInvoices.id, invoiceId));
      if (!row || (tenantId && row.tenantId !== tenantId)) throw Errors.notFound('Invoice');
      return (await this.toPublic(db, [row]))[0]!;
    });
  }

  async openInvoices(db: Db, subscriptionId: string): Promise<InvoiceRow[]> {
    return db
      .select()
      .from(saasInvoices)
      .where(and(eq(saasInvoices.subscriptionId, subscriptionId), eq(saasInvoices.status, 'issued')))
      .orderBy(asc(saasInvoices.dueAt));
  }

  private async tenantOf(invoiceId: string): Promise<string> {
    const [row] = await this.db.platformTransaction((db) =>
      db.select({ t: saasInvoices.tenantId }).from(saasInvoices).where(eq(saasInvoices.id, invoiceId)),
    );
    if (!row) throw Errors.notFound('Invoice');
    return row.t;
  }

  private async toPublic(db: Db, rows: InvoiceRow[]): Promise<SaasInvoice[]> {
    if (!rows.length) return [];
    const pays = await db
      .select()
      .from(saasPayments)
      .where(
        inArray(
          saasPayments.invoiceId,
          rows.map((r) => r.id),
        ),
      );
    const now = Date.now();
    return rows.map((r) => ({
      id: r.id,
      tenantId: r.tenantId,
      number: r.number,
      kind: r.kind as SaasInvoice['kind'],
      status: r.status as SaasInvoice['status'],
      issuedAt: r.issuedAt.toISOString(),
      dueAt: r.dueAt.toISOString(),
      periodStart: r.periodStart?.toISOString() ?? null,
      periodEnd: r.periodEnd?.toISOString() ?? null,
      currency: r.currency,
      subtotalMinor: r.subtotalMinor,
      taxMinor: r.taxMinor,
      totalMinor: r.totalMinor,
      paidMinor: r.paidMinor,
      balanceMinor: r.status === 'issued' ? r.totalMinor - r.paidMinor : 0,
      overdue: r.status === 'issued' && r.dueAt.getTime() < now,
      lines: r.lines as SaasInvoice['lines'],
      issuer: r.issuer as Record<string, unknown>,
      customer: r.customer as Record<string, unknown>,
      voidReason: r.voidReason,
      payments: pays
        .filter((p) => p.invoiceId === r.id)
        .map((p) => ({
          id: p.id,
          amountMinor: p.amountMinor,
          method: p.method,
          reference: p.reference,
          receivedAt: p.receivedAt.toISOString(),
        })),
      version: r.version,
    }));
  }
}
