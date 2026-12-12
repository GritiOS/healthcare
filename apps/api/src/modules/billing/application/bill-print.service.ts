import { Injectable } from '@nestjs/common';
import type { Bill, Payment } from '@hms/contracts';
import { eq } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { PaperSize, PdfService, PdfWriter } from '../../../platform/pdf';
import { SettingsService } from '../../../platform/settings';
import { payments } from '../infrastructure/schema';
import { BillsService } from './bills.service';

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
};

/** Bill and receipt PDFs (R11-13, R9-11): rendered from the stored bill and its issuer snapshot, never stored. */
@Injectable()
export class BillPrintService {
  constructor(
    private readonly bills: BillsService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly pdf: PdfService,
  ) {}

  private header(w: PdfWriter, bill: Bill, title: string) {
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
        ['Visit', bill.encounterNumber],
      ]);
      w.pairs([
        ['Patient', bill.patient.name],
        ['UHID', bill.patient.uhid],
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
          l.description,
          l.sacHsn ?? '',
          String(l.quantity),
          money(l.unitPriceMinor),
          l.taxRateBp ? `${money(l.taxMinor)} (${l.taxRateBp / 100}%)` : '—',
          money(l.amountMinor + l.taxMinor),
        ]),
      );
      w.text(`Subtotal ${money(bill.subtotalMinor)}`, { align: 'right' });
      w.text(`Tax ${money(bill.taxMinor)}`, { align: 'right' });
      w.text(`Total ${money(bill.totalMinor)}`, { align: 'right', bold: true });
      w.text(`Paid ${money(bill.paidMinor)}`, { align: 'right' });
      if (bill.status !== 'cancelled')
        w.text(`Balance ${money(bill.balanceMinor)}`, { align: 'right', bold: true });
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
            MODES[p.mode] ?? p.mode,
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
      w.pairs([
        ['Patient', bill.patient.name],
        ['UHID', bill.patient.uhid],
      ]);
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
}
