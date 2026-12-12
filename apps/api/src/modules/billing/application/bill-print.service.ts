import { Injectable } from '@nestjs/common';
import type { Payment } from '@hms/contracts';
import type { IssuerSnapshot } from '../infrastructure/schema';
import { eq } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { PaperSize, PdfService, PdfWriter } from '../../../platform/pdf';
import { SettingsService } from '../../../platform/settings';
import { payments } from '../infrastructure/schema';
import { BillingSource } from './billing-source';
import { BillsService } from './bills.service';
import { CreditNotesService } from './credit-notes.service';
import { MoneyService } from './money.service';

export const money = (minor: number) =>
  `₹${(minor / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (iso: string, timeZone: string) =>
  new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  });
const MODES: Record<string, string> = {
  cash: 'Cash',
  card: 'Card',
  upi: 'UPI',
  bank_transfer: 'Bank transfer',
  deposit: 'Deposit',
  other: 'Other',
};
const safeName = (n: string) => n.replace(/[^A-Za-z0-9-]+/g, '-');

/** Patient name and UHID, or the walk-in customer of a pharmacy sale. */
const party = (
  patient: { name: string; uhid: string } | null,
  customer: string | null,
): [string, string][] =>
  patient
    ? [
        ['Patient', patient.name],
        ['UHID', patient.uhid],
      ]
    : [['Customer', customer ?? '']];

/** Bill and receipt PDFs (R11-13, R9-11): rendered from the stored bill and its issuer snapshot, never stored. */
@Injectable()
export class BillPrintService {
  constructor(
    private readonly bills: BillsService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly pdf: PdfService,
    private readonly creditNotes: CreditNotesService,
    private readonly money: MoneyService,
    private readonly source: BillingSource,
  ) {}

  private header(w: PdfWriter, bill: { issuer: IssuerSnapshot }, title: string) {
    const i = bill.issuer;
    w.title(i.organization);
    w.text(i.hospital === i.branch ? i.hospital : `${i.hospital} — ${i.branch}`, { bold: true });
    if (i.legalName && i.legalName !== i.organization) w.text(i.legalName, { muted: true });
    if (i.address) w.text(i.address, { muted: true });
    w.pairs([
      ['Phone', i.phone],
      ['GSTIN', i.gstin],
    ]);
    w.rule();
    w.text(title, { bold: true, size: 12 });
    w.space(0.3);
  }

  private paper(db: Db, tenantId: string, branchId: string) {
    return this.settings.value<PaperSize>(db, tenantId, 'print.paperSize', {
      scopeType: 'branch',
      scopeId: branchId,
    });
  }

  private zone(db: Db, tenantId: string, branchId: string) {
    return this.settings.value<string>(db, tenantId, 'general.timeZone', {
      scopeType: 'branch',
      scopeId: branchId,
    });
  }

  private footer(db: Db, tenantId: string, branchId: string) {
    return this.settings.value<string>(db, tenantId, 'print.footerNote', {
      scopeType: 'branch',
      scopeId: branchId,
    });
  }

  async billPdf(db: Db, tenantId: string, id: string) {
    const bill = await this.bills.get(db, id);
    const [size, footer, tz] = await Promise.all([
      this.paper(db, tenantId, bill.branchId),
      this.footer(db, tenantId, bill.branchId),
      this.zone(db, tenantId, bill.branchId),
    ]);
    const at = (iso: string) => when(iso, tz);
    await this.audit.record(db, {
      tenantId,
      action: 'bill.printed',
      resourceType: 'bill',
      resourceId: bill.id,
      branchId: bill.branchId,
    });
    const bytes = await this.pdf.render(size, { title: `Bill ${bill.number}` }, (w) => {
      this.header(w, bill, bill.issuer.gstin ? 'Tax invoice / Bill of supply' : 'Bill');
      if (bill.status === 'cancelled')
        w.banner(`Cancelled on ${at(bill.cancelledAt!)}: ${bill.cancelReason}`, 'danger');
      w.pairs([
        ['Bill', bill.number],
        ['Date', at(bill.issuedAt)],
        bill.encounterNumber ? ['Visit', bill.encounterNumber] : ['Sale', 'Pharmacy counter'],
      ]);
      w.pairs(party(bill.patient, bill.customer?.name ?? null));
      if (bill.prescriber)
        w.pairs([
          ['Prescriber', bill.prescriber.name],
          ['Registration no.', bill.prescriber.registrationNumber],
        ]);
      w.space(0.5);
      w.table(
        [
          { header: '#', width: 4 },
          { header: 'Description', width: 36 },
          { header: 'SAC/HSN', width: 11 },
          { header: 'Qty', width: 6, align: 'right' },
          { header: 'Rate', width: 13, align: 'right' },
          { header: 'Tax', width: 14, align: 'right' },
          { header: 'Amount', width: 16, align: 'right' },
        ],
        bill.lines.map((l) => [
          String(l.lineNo),
          l.batch ? `${l.description} · Batch ${l.batch.batchNo}, exp. ${l.batch.expiryDate}` : l.description,
          l.sacHsn ?? '',
          String(l.quantity),
          money(l.unitPriceMinor),
          l.taxRateBp ? `${money(l.taxMinor)} (${l.taxRateBp / 100}%)` : '—',
          money(l.amountMinor + l.taxMinor),
        ]),
      );
      if (bill.discountMinor)
        w.text(
          `Discount ${money(bill.discountMinor)} (${bill.discountReason}) — included in the amounts above`,
          {
            align: 'right',
          },
        );
      w.text(`Subtotal ${money(bill.subtotalMinor)}`, { align: 'right' });
      w.text(`Tax ${money(bill.taxMinor)}`, { align: 'right' });
      w.text(`Total ${money(bill.totalMinor)}`, { align: 'right', bold: true });
      if (bill.creditedMinor) w.text(`Credit notes ${money(bill.creditedMinor)}`, { align: 'right' });
      w.text(`Paid ${money(bill.paidMinor)}`, { align: 'right' });
      if (bill.refundedMinor) w.text(`Refunded ${money(bill.refundedMinor)}`, { align: 'right' });
      if (bill.payer)
        w.text(
          `Payer share (${bill.payer.name}) ${money(bill.payer.amountMinor - bill.payer.creditedMinor)}, due ${money(bill.payer.balanceMinor)}`,
          { align: 'right' },
        );
      if (bill.status !== 'cancelled') {
        w.text(`Balance ${money(bill.balanceMinor)}`, { align: 'right', bold: true });
        if (bill.refundDueMinor)
          w.text(`Refund due ${money(bill.refundDueMinor)}`, { align: 'right', bold: true });
      }
      const received = bill.payments.filter((p) => p.status === 'received');
      if (received.length) {
        w.heading('Payments');
        w.table(
          [
            { header: 'Receipt', width: 30 },
            { header: 'Date', width: 30 },
            { header: 'Mode', width: 20 },
            { header: 'Amount', width: 20, align: 'right' },
          ],
          received.map((p) => [
            p.receiptNumber,
            at(p.receivedAt),
            `${MODES[p.mode] ?? p.mode}${p.payer ? ' (payer)' : ''}`,
            money(p.amountMinor),
          ]),
        );
      }
      w.space(1);
      w.text('This is a computer-generated document.', { muted: true, size: 7.5 });
      if (footer) w.text(footer, { muted: true, size: 7.5 });
    });
    return { bytes, fileName: `bill-${bill.number.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf` };
  }

  async receiptPdf(db: Db, tenantId: string, paymentId: string) {
    const [row] = await db
      .select({ billId: payments.billId })
      .from(payments)
      .where(eq(payments.id, paymentId));
    if (!row) throw Errors.notFound('Payment');
    const bill = await this.bills.get(db, row.billId);
    const p: Payment = bill.payments.find((x) => x.id === paymentId)!;
    const [size, footer, tz] = await Promise.all([
      this.paper(db, tenantId, bill.branchId),
      this.footer(db, tenantId, bill.branchId),
      this.zone(db, tenantId, bill.branchId),
    ]);
    const at = (iso: string) => when(iso, tz);
    await this.audit.record(db, {
      tenantId,
      action: 'payment.receipt_printed',
      resourceType: 'payment',
      resourceId: p.id,
      branchId: bill.branchId,
    });
    const bytes = await this.pdf.render(size, { title: `Receipt ${p.receiptNumber}` }, (w) => {
      this.header(w, bill, 'Payment receipt');
      if (p.status === 'voided') w.banner(`Voided on ${at(p.voidedAt!)}: ${p.voidReason}`, 'danger');
      w.pairs([
        ['Receipt', p.receiptNumber],
        ['Date', at(p.receivedAt)],
      ]);
      w.pairs(party(bill.patient, bill.customer?.name ?? null));
      w.pairs([
        ['Against bill', bill.number],
        ['Visit', bill.encounterNumber],
      ]);
      w.space(0.6);
      w.text(`Amount received: ${money(p.amountMinor)}`, { bold: true, size: 12 });
      w.pairs([
        ['Mode', MODES[p.mode] ?? p.mode],
        ['Reference', p.reference],
      ]);
      w.space(0.4);
      w.pairs([
        ['Bill total', money(bill.totalMinor)],
        ['Paid to date', money(bill.paidMinor)],
        ['Balance', money(bill.balanceMinor)],
      ]);
      w.space(1);
      w.text('This is a computer-generated receipt.', { muted: true, size: 7.5 });
      if (footer) w.text(footer, { muted: true, size: 7.5 });
    });
    return { bytes, fileName: `receipt-${p.receiptNumber.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf` };
  }

  private async look(db: Db, tenantId: string, branchId: string) {
    const [size, footer, tz] = await Promise.all([
      this.paper(db, tenantId, branchId),
      this.footer(db, tenantId, branchId),
      this.zone(db, tenantId, branchId),
    ]);
    return { size, footer, at: (iso: string) => when(iso, tz) };
  }

  /** Credit note PDF (R13-2): lines, tax reversed and the original bill. */
  async creditNotePdf(db: Db, tenantId: string, id: string) {
    const cn = await this.creditNotes.get(db, id);
    const bill = await this.bills.get(db, cn.bill.id);
    const { size, footer, at } = await this.look(db, tenantId, cn.branchId);
    await this.audit.record(db, {
      tenantId,
      action: 'credit_note.printed',
      resourceType: 'credit_note',
      resourceId: cn.id,
      branchId: cn.branchId,
    });
    const bytes = await this.pdf.render(size, { title: `Credit note ${cn.number}` }, (w) => {
      this.header(w, bill, 'Credit note');
      if (cn.status === 'cancelled')
        w.banner(`Cancelled on ${at(cn.cancelledAt!)}: ${cn.cancelReason}`, 'danger');
      w.pairs([
        ['Credit note', cn.number],
        ['Date', at(cn.issuedAt)],
      ]);
      w.pairs([
        ['Against bill', cn.bill.number],
        ['Bill date', at(cn.bill.issuedAt)],
      ]);
      w.pairs(party(cn.patient, cn.customerName));
      w.pairs([['Reason', cn.reason]]);
      w.space(0.5);
      w.table(
        [
          { header: '#', width: 5 },
          { header: 'Description', width: 40 },
          { header: 'SAC/HSN', width: 13 },
          { header: 'Value', width: 14, align: 'right' },
          { header: 'Tax', width: 14, align: 'right' },
          { header: 'Amount', width: 14, align: 'right' },
        ],
        cn.lines.map((l) => [
          String(l.lineNo),
          l.description,
          l.sacHsn ?? '',
          money(l.amountMinor),
          l.taxRateBp ? `${money(l.taxMinor)} (${l.taxRateBp / 100}%)` : '—',
          money(l.amountMinor + l.taxMinor),
        ]),
      );
      w.text(`Value ${money(cn.subtotalMinor)}`, { align: 'right' });
      w.text(`Tax ${money(cn.taxMinor)}`, { align: 'right' });
      w.text(`Total credited ${money(cn.totalMinor)}`, { align: 'right', bold: true });
      if (cn.payerMinor) w.text(`Of which payer share ${money(cn.payerMinor)}`, { align: 'right' });
      w.space(1);
      w.text('This is a computer-generated document.', { muted: true, size: 7.5 });
      if (footer) w.text(footer, { muted: true, size: 7.5 });
    });
    return { bytes, fileName: `credit-note-${safeName(cn.number)}.pdf` };
  }

  /** Deposit receipt PDF (R13-6). */
  async depositPdf(db: Db, tenantId: string, id: string) {
    const d = await this.money.getDeposit(db, id);
    const issuer = await this.source.issuer(db, d.branchId);
    const { size, footer, at } = await this.look(db, tenantId, d.branchId);
    await this.audit.record(db, {
      tenantId,
      action: 'deposit.receipt_printed',
      resourceType: 'deposit',
      resourceId: d.id,
      branchId: d.branchId,
    });
    const bytes = await this.pdf.render(size, { title: `Deposit ${d.receiptNumber}` }, (w) => {
      this.header(w, { issuer }, 'Deposit receipt');
      if (d.status === 'voided') w.banner(`Voided on ${at(d.voidedAt!)}: ${d.voidReason}`, 'danger');
      w.pairs([
        ['Receipt', d.receiptNumber],
        ['Date', at(d.receivedAt)],
      ]);
      w.pairs([
        ['Patient', d.patient.name],
        ['UHID', d.patient.uhid],
      ]);
      w.space(0.6);
      w.text(`Deposit received: ${money(d.amountMinor)}`, { bold: true, size: 12 });
      w.pairs([
        ['Mode', MODES[d.mode] ?? d.mode],
        ['Reference', d.reference],
      ]);
      w.space(0.4);
      w.text('Advance against future bills at this hospital. The unused balance is refundable.', {
        muted: true,
      });
      w.space(1);
      w.text('This is a computer-generated receipt.', { muted: true, size: 7.5 });
      if (footer) w.text(footer, { muted: true, size: 7.5 });
    });
    return { bytes, fileName: `deposit-${safeName(d.receiptNumber)}.pdf` };
  }

  /** Refund voucher PDF (R13-4). */
  async refundPdf(db: Db, tenantId: string, id: string) {
    const r = await this.money.getRefund(db, id);
    const issuer = await this.source.issuer(db, r.branchId);
    const { size, footer, at } = await this.look(db, tenantId, r.branchId);
    await this.audit.record(db, {
      tenantId,
      action: 'refund.printed',
      resourceType: 'refund',
      resourceId: r.id,
      branchId: r.branchId,
    });
    const bytes = await this.pdf.render(size, { title: `Refund ${r.number}` }, (w) => {
      this.header(w, { issuer }, 'Refund voucher');
      if (r.status === 'voided') w.banner(`Voided on ${at(r.voidedAt!)}: ${r.voidReason}`, 'danger');
      w.pairs([
        ['Refund', r.number],
        ['Date', at(r.paidAt)],
      ]);
      w.pairs(party(r.patient, r.customerName));
      w.pairs([
        [r.bill ? 'Against bill' : 'Against deposit', r.bill?.number ?? r.deposit?.receiptNumber ?? ''],
      ]);
      w.space(0.6);
      w.text(`Amount refunded: ${money(r.amountMinor)}`, { bold: true, size: 12 });
      w.pairs([
        ['Mode', MODES[r.mode] ?? r.mode],
        ['Reference', r.reference],
      ]);
      w.pairs([['Reason', r.reason]]);
      w.space(1.5);
      w.text('Received by (signature): ____________________', {});
      w.space(1);
      w.text('This is a computer-generated document.', { muted: true, size: 7.5 });
      if (footer) w.text(footer, { muted: true, size: 7.5 });
    });
    return { bytes, fileName: `refund-${safeName(r.number)}.pdf` };
  }
}
