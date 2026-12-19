import { Injectable } from '@nestjs/common';
import type { PaymentLink } from '@hms/contracts';
import { and, desc, eq } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db, newId } from '../../../platform/database';
import { AppError, Errors } from '../../../platform/http';
import { BillsService } from '../../billing';
import { ProviderError, razorpay } from '../domain/providers';
import { PaymentLinkRow, paymentLinks } from '../infrastructure/schema';
import { CredentialsVault } from './vault.service';

interface RazorpayEvent {
  event?: string;
  payload?: {
    payment_link?: { entity?: { id?: string; status?: string; amount_paid?: number } };
    payment?: { entity?: { id?: string; amount?: number } };
  };
}

/**
 * R16-33 online payments: a Razorpay payment link for an issued bill's patient balance; the gateway's signed callback
 * records the payment once (IN-12). Refunds stay manual.
 */
@Injectable()
export class PaymentLinksService {
  constructor(
    private readonly db: DatabaseService,
    private readonly vault: CredentialsVault,
    private readonly bills: BillsService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
  ) {}

  private describe(r: PaymentLinkRow): PaymentLink {
    return {
      id: r.id,
      billId: r.billId,
      provider: r.provider,
      shortUrl: r.shortUrl,
      amountMinor: r.amountMinor,
      status: r.status,
      paidAt: r.paidAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async forBill(db: Db, billId: string) {
    await this.bills.get(db, billId);
    const rows = await db
      .select()
      .from(paymentLinks)
      .where(eq(paymentLinks.billId, billId))
      .orderBy(desc(paymentLinks.createdAt));
    return { data: rows.map((r) => this.describe(r)) };
  }

  async create(db: Db, tenantId: string, billId: string) {
    const bill = await this.bills.get(db, billId);
    const chain = await this.access.chain(db, 'branch', bill.branchId);
    if (!chain) throw Errors.notFound('Bill');
    this.access.assert('payment:collect', chain, 'Bill');
    if (bill.status === 'cancelled') throw Errors.invalidTransition('This bill is cancelled.');
    const amount = bill.patientBalanceMinor;
    if (amount <= 0) throw Errors.invalidTransition('Nothing is due from the patient on this bill.');
    const saved = await this.vault.load(db, 'razorpay');
    if (!saved || !saved.row.isEnabled)
      throw Errors.invalidTransition(
        'Online payments are not set up. Save the Razorpay keys under Integrations.',
      );
    const id = newId();
    let link: { id: string; shortUrl: string };
    try {
      link = await razorpay.createLink(
        this.vault.base('razorpay'),
        { keyId: String(saved.settings.keyId), keySecret: saved.secrets.keySecret! },
        {
          amountMinor: amount,
          reference: id,
          description: `Bill ${bill.number}`,
          notes: { tenantId, billId, linkId: id },
        },
      );
    } catch (e) {
      throw Errors.badRequest(
        `The payment link could not be made: ${e instanceof ProviderError ? e.message : 'unexpected error'}.`,
      );
    }
    const [row] = await db
      .insert(paymentLinks)
      .values({
        id,
        tenantId,
        billId,
        provider: 'razorpay',
        providerLinkId: link.id,
        shortUrl: link.shortUrl,
        amountMinor: amount,
        createdBy: RequestContextStore.get()?.actor?.id ?? null,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'payment_link.created',
      resourceType: 'bill',
      resourceId: billId,
      branchId: bill.branchId,
      changes: { amountMinor: amount, provider: 'razorpay' },
    });
    return this.describe(row!);
  }

  /**
   * The gateway's callback (`payment_link.paid`). IN-12: accepted only with a valid signature for the organization's
   * webhook secret, and recorded once: a repeated callback for a paid link changes nothing.
   */
  async callback(tenantId: string, token: string, rawBody: Buffer, signature: string | undefined) {
    return this.db.tenantTransaction(tenantId, async (db) => {
      const saved = await this.vault.load(db, 'razorpay');
      if (!saved || saved.row.callbackToken !== token) throw Errors.notFound('Callback');
      if (
        !saved.secrets.webhookSecret ||
        !razorpay.signatureOk(saved.secrets.webhookSecret, rawBody, signature)
      )
        throw new AppError('unauthenticated', 'Bad signature.');
      let event: RazorpayEvent;
      try {
        event = JSON.parse(rawBody.toString('utf8')) as RazorpayEvent;
      } catch {
        throw Errors.badRequest('Not JSON.');
      }
      if (event.event !== 'payment_link.paid') return { recorded: false };
      const linkId = event.payload?.payment_link?.entity?.id;
      const paymentId = event.payload?.payment?.entity?.id;
      const amount =
        event.payload?.payment?.entity?.amount ?? event.payload?.payment_link?.entity?.amount_paid;
      if (!linkId || !paymentId || !amount) throw Errors.badRequest('The callback has no payment.');
      const [link] = await db
        .select()
        .from(paymentLinks)
        .where(and(eq(paymentLinks.provider, 'razorpay'), eq(paymentLinks.providerLinkId, linkId)))
        .for('update');
      if (!link) throw Errors.notFound('Payment link');
      if (link.status === 'paid') return { recorded: false };
      const paid = await this.bills.collectOnline(db, tenantId, link.billId, {
        amountMinor: amount,
        reference: `razorpay:${paymentId}`,
      });
      await db
        .update(paymentLinks)
        .set({ status: 'paid', providerPaymentId: paymentId, paymentId: paid.paymentId, paidAt: new Date() })
        .where(eq(paymentLinks.id, link.id));
      return { recorded: true };
    });
  }
}
