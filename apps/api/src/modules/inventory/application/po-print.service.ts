import { Injectable } from '@nestjs/common';
import { AuditService } from '../../../platform/audit';
import { Db } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { PaperSize, PdfService } from '../../../platform/pdf';
import { taxOn } from '../domain/rules';
import { InventorySource } from './inventory-source';
import { PurchasingService } from './purchasing.service';
import { StoresService } from './stores.service';

const money = (minor: number) =>
  `₹${(minor / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Purchase order PDF (R13-21), rendered on request and never stored. */
@Injectable()
export class PoPrintService {
  constructor(
    private readonly audit: AuditService,
    private readonly pdf: PdfService,
    private readonly purchasing: PurchasingService,
    private readonly source: InventorySource,
    private readonly stores: StoresService,
  ) {}

  async render(db: Db, tenantId: string, id: string): Promise<{ bytes: Buffer; fileName: string }> {
    const po = await this.purchasing.getOrder(db, id);
    if (po.status === 'draft')
      throw Errors.invalidTransition('Submit the purchase order before printing it.');
    const vendor = await this.stores.vendor(db, po.vendor.id);
    const head = await this.source.letterhead(db, po.branchId);
    const size = await this.source.setting<PaperSize>(db, tenantId, 'print.paperSize', po.branchId);
    const tz = await this.source.timeZone(db, tenantId, po.branchId);
    await this.audit.record(db, {
      tenantId,
      action: 'purchase_order.printed',
      resourceType: 'purchase_order',
      resourceId: po.id,
      branchId: po.branchId,
    });
    const bytes = await this.pdf.render(size, { title: `Purchase order ${po.number}` }, (w) => {
      w.title(head.organization);
      w.text(head.hospital === head.branch ? head.hospital : `${head.hospital} — ${head.branch}`, {
        bold: true,
      });
      if (head.address) w.text(head.address, { muted: true });
      w.pairs([
        ['Phone', head.phone],
        ['GSTIN', head.gstin],
      ]);
      w.rule();
      w.text('Purchase order', { bold: true, size: 12 });
      w.space(0.3);
      if (po.status === 'cancelled') w.banner(`Cancelled: ${po.cancelReason}`, 'danger');
      else if (po.status === 'submitted') w.banner('Awaiting approval', 'warning');
      w.pairs([
        ['Number', po.number],
        ['Date', new Date(po.createdAt).toLocaleDateString('en-IN', { timeZone: tz })],
        ['Deliver to', po.store.name],
        ['Expected by', po.expectedDate],
      ]);
      w.pairs([
        ['Vendor', vendor.name],
        ['GSTIN', vendor.gstin],
        ['Drug licence', vendor.drugLicence],
      ]);
      if (vendor.address) w.text(vendor.address, { muted: true });
      w.space(0.5);
      w.table(
        [
          { header: '#', width: 4 },
          { header: 'Medicine', width: 44 },
          { header: 'Qty', width: 9, align: 'right' },
          { header: 'Rate', width: 13, align: 'right' },
          { header: 'Tax', width: 12, align: 'right' },
          { header: 'Amount', width: 18, align: 'right' },
        ],
        po.lines.map((l) => {
          const amount = l.rateMinor * l.quantity;
          return [
            String(l.lineNo),
            l.medicine
              ? [l.medicine.name, l.medicine.strength, l.medicine.form].filter(Boolean).join(' · ')
              : `${l.item?.name ?? ''} (${l.item?.unit ?? ''})`,
            String(l.quantity),
            money(l.rateMinor),
            l.taxRateBp ? `${l.taxRateBp / 100}%` : '—',
            money(amount + taxOn(amount, l.taxRateBp)),
          ];
        }),
      );
      w.text(`Total ${money(po.totalMinor)}`, { align: 'right', bold: true });
      if (po.note) {
        w.space(0.5);
        w.text(po.note);
      }
      if (po.approvedBy) {
        w.space(1);
        w.text(`Approved by ${po.approvedBy.name}`, { muted: true });
      }
    });
    return { bytes, fileName: `${po.number.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf` };
  }
}
