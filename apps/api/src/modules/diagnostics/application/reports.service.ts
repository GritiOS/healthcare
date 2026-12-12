import { Injectable, OnModuleInit } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { NotificationRow, NotificationService, NotificationTemplates } from '../../../platform/notifications';
import { PdfService, PdfWriter } from '../../../platform/pdf';
import { SettingsService } from '../../../platform/settings';
import { OrdersService, ServiceOrderRow } from '../../orders';
import { investigationResults, labSpecimens, ResultRow } from '../infrastructure/schema';
import { ageText, DiagnosticsSource, Letterhead, PatientInfo } from './diagnostics-source';
import { dateTime } from './processing.service';
import { ResultsService } from './results.service';

const SHARE_TEMPLATE = 'result.shared';
const FLAG_TEXT: Record<string, string> = {
  low: 'L',
  high: 'H',
  critical_low: 'LL (critical)',
  critical_high: 'HH (critical)',
  abnormal: 'Abnormal',
};

interface Entry {
  row: ResultRow;
  order: ServiceOrderRow;
  specimen: { number: string; collectedAt: Date; receivedAt: Date | null } | null;
  names: Map<string, string>;
  replacedBy: number | null;
}

/**
 * Lab and radiology reports (R12-12): rendered from released versions only and never stored; one order, or every
 * released lab result of a visit. Email to the patient as for prescriptions (R11-12).
 */
@Injectable()
export class ReportsService implements OnModuleInit {
  constructor(
    private readonly results: ResultsService,
    private readonly orders: OrdersService,
    private readonly source: DiagnosticsSource,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly pdf: PdfService,
    private readonly notifications: NotificationService,
    private readonly templates: NotificationTemplates,
  ) {}

  onModuleInit(): void {
    this.templates.register(SHARE_TEMPLATE, (db, n) => this.renderShare(db, n));
  }

  private async entry(db: Db, row: ResultRow): Promise<Entry> {
    const order = await this.orders.load(db, row.orderId);
    const [sp] = order.specimenId
      ? await db.select().from(labSpecimens).where(eq(labSpecimens.id, order.specimenId))
      : [];
    const names = await this.source.names(
      db,
      [row.enteredBy, row.verifiedBy].filter((x): x is string => !!x),
    );
    let replacedBy: number | null = null;
    if (row.status === 'superseded') {
      const [next] = await db
        .select({ n: investigationResults.versionNumber })
        .from(investigationResults)
        .where(and(eq(investigationResults.orderId, row.orderId), eq(investigationResults.status, 'final')));
      replacedBy = next?.n ?? null;
    }
    return {
      row,
      order,
      specimen: sp ? { number: sp.number, collectedAt: sp.collectedAt, receivedAt: sp.receivedAt } : null,
      names,
      replacedBy,
    };
  }

  private header(
    w: PdfWriter,
    l: Letterhead,
    p: PatientInfo,
    visitNumber: string,
    title: string,
    referredBy: string | null = null,
  ) {
    w.title(l.organization);
    w.text(l.hospital === l.branch ? l.hospital : `${l.hospital} — ${l.branch}`, { bold: true });
    if (l.address) w.text(l.address, { muted: true });
    w.pairs([
      ['Phone', l.phone],
      ['Email', l.email],
    ]);
    w.rule();
    w.text(title, { bold: true, size: 12 });
    w.space(0.3);
    w.pairs([
      ['Patient', p.name],
      ['UHID', p.uhid],
      ['Age', ageText(p.birthDate, p.birthDateEstimated)],
      ['Sex', p.sex.charAt(0).toUpperCase() + p.sex.slice(1)],
    ]);
    w.pairs([
      ['Visit', visitNumber],
      ['Referred by', referredBy],
    ]);
  }

  private body(w: PdfWriter, e: Entry, tz: string) {
    const { row, order } = e;
    w.heading(order.serviceName);
    if (row.status === 'superseded')
      w.banner(
        `Replaced: this is version ${row.versionNumber}. Version ${e.replacedBy ?? row.versionNumber + 1} corrected it and is the valid report.`,
      );
    else if (row.correctionReason)
      w.banner(`Corrected report (version ${row.versionNumber}): ${row.correctionReason}`);
    w.pairs([
      ['Order', order.number],
      ['Specimen', e.specimen?.number],
      ['Collected', e.specimen ? dateTime(e.specimen.collectedAt, tz) : null],
      ['Received', e.specimen?.receivedAt ? dateTime(e.specimen.receivedAt, tz) : null],
    ]);
    if (order.externalLab) w.pairs([['Tested at', order.externalLab]]);
    const c = row.content;
    if (c.kind === 'lab') {
      if (c.method || c.sampleType)
        w.pairs([
          ['Sample', c.sampleType],
          ['Method', c.method],
        ]);
      w.space(0.3);
      w.table(
        [
          { header: 'Test', width: 34 },
          { header: 'Result', width: 18 },
          { header: 'Flag', width: 12 },
          { header: 'Unit', width: 12 },
          { header: 'Reference', width: 24 },
        ],
        c.values
          .filter((v) => v.value !== null)
          .map((v) => [
            v.comment ? `${v.name}\n${v.comment}` : v.name,
            v.delta
              ? `${v.display}\n(Δ ${v.delta.changePercent > 0 ? '+' : ''}${v.delta.changePercent}%)`
              : v.display,
            v.flag ? FLAG_TEXT[v.flag]! : '',
            v.unit ?? '',
            v.range ?? '',
          ]),
      );
      if (c.comment) w.text(c.comment);
    } else {
      for (const s of c.sections)
        if (s.text.trim()) {
          w.heading(s.label);
          w.text(s.text);
        }
      w.heading('Impression');
      w.text(c.impression, { bold: true });
      if (c.imageLink) w.pairs([['Images', c.imageLink]]);
    }
    w.space(0.6);
    w.text(
      `Entered by ${e.names.get(row.enteredBy ?? '') ?? ''} · ${order.serviceKind === 'lab' ? 'Verified' : 'Reported'} by ${e.names.get(row.verifiedBy ?? '') ?? ''} on ${dateTime(row.verifiedAt!, tz)} · version ${row.versionNumber} · SHA-256 ${row.contentHash?.slice(0, 16)}`,
      { muted: true, size: 7.5 },
    );
  }

  private async render(db: Db, tenantId: string, rows: ResultRow[], encounterId: string) {
    const first = rows[0]!;
    const scope = { scopeType: 'branch' as const, scopeId: first.branchId };
    const [l, patient, visit, tz, footer, entries] = await Promise.all([
      this.source.letterhead(db, first.branchId),
      this.source.patient(db, first.patientId),
      this.source.encounter(db, encounterId),
      this.settings.value<string>(db, tenantId, 'general.timeZone', scope),
      this.settings.value<string>(db, tenantId, 'report.footerNote', scope),
      Promise.all(rows.map((r) => this.entry(db, r))),
    ]);
    const title = rows.length > 1 || first.kind === 'lab' ? 'Laboratory report' : 'Radiology report';
    const bytes = await this.pdf.render('A4', { title }, (w) => {
      this.header(w, l, patient!, visit?.number ?? '', title, visit?.referringDoctor ?? null);
      for (const e of entries) this.body(w, e, tz);
      w.space(0.8);
      w.rule();
      w.text('End of report.', { muted: true, size: 7.5, align: 'center' });
      if (footer) w.text(footer, { muted: true, size: 7.5 });
    });
    return bytes;
  }

  /** One released version (R12-12); reading it is audited. */
  async pdfFor(db: Db, tenantId: string, id: string) {
    const { row } = await this.results.printable(db, id);
    const order = await this.orders.load(db, row.orderId);
    await this.audit.record(db, {
      tenantId,
      action: 'result.printed',
      resourceType: 'service_order',
      resourceId: row.orderId,
      branchId: row.branchId,
      changes: { versionNumber: row.versionNumber },
    });
    const bytes = await this.render(db, tenantId, [row], row.encounterId);
    return {
      bytes,
      fileName: `report-${order.number.replace(/[^A-Za-z0-9-]+/g, '-')}-v${row.versionNumber}.pdf`,
    };
  }

  /** Every released lab result of a visit in one report. */
  async visitLabReport(db: Db, tenantId: string, encounterId: string) {
    const visit = await this.orders.visit(db, encounterId, 'result:view');
    const rows = await db
      .select()
      .from(investigationResults)
      .where(
        and(
          eq(investigationResults.encounterId, encounterId),
          eq(investigationResults.kind, 'lab'),
          eq(investigationResults.status, 'final'),
        ),
      )
      .orderBy(investigationResults.verifiedAt);
    if (!rows.length) throw Errors.invalidTransition('This visit has no released lab results.');
    await this.audit.record(db, {
      tenantId,
      action: 'result.printed',
      resourceType: 'encounter',
      resourceId: encounterId,
      branchId: visit.branchId,
      changes: { results: rows.length },
    });
    const bytes = await this.render(db, tenantId, rows, encounterId);
    return { bytes, fileName: `lab-report-${visit.number.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf` };
  }

  /** Email the current released version to the patient (SH-01). */
  async share(db: Db, tenantId: string, id: string) {
    const { row } = await this.results.printable(db, id);
    if (row.status !== 'final') throw Errors.invalidTransition('Only the current report can be shared.');
    const patient = await this.source.patient(db, row.patientId);
    if (!patient?.email)
      throw Errors.conflict('The patient has no email address on record.', { code: 'no_email' });
    if (patient.optOuts.includes('email'))
      throw Errors.conflict('The patient opted out of email.', { code: 'opted_out' });
    await this.notifications.enqueue(db, tenantId, {
      channel: 'email',
      template: SHARE_TEMPLATE,
      recipient: patient.email,
      resourceType: 'investigation_result',
      resourceId: row.id,
      branchId: row.branchId,
      dedupeKey: `result:${row.id}:share:${Date.now()}`,
    });
    await this.audit.record(db, {
      tenantId,
      action: 'result.shared',
      resourceType: 'service_order',
      resourceId: row.orderId,
      branchId: row.branchId,
      changes: { channel: 'email', versionNumber: row.versionNumber },
    });
    const [user, domain] = patient.email.split('@');
    return { queued: true, recipient: `${user!.slice(0, 2)}***@${domain}` };
  }

  /** Rendered when the worker sends the message, so a replaced report is never sent. */
  private async renderShare(db: Db, n: NotificationRow) {
    const [row] = await db
      .select()
      .from(investigationResults)
      .where(eq(investigationResults.id, n.resourceId));
    if (!row || row.status !== 'final') return null;
    const order = await this.orders.load(db, row.orderId);
    const bytes = await this.render(db, n.tenantId, [row], row.encounterId);
    const [l, patient] = await Promise.all([
      this.source.letterhead(db, row.branchId),
      this.source.patient(db, row.patientId),
    ]);
    return {
      subject: `Your ${order.serviceName} report from ${l.hospital}`,
      text: [
        `Dear ${patient?.name ?? 'patient'},`,
        '',
        `Your ${order.serviceName} report (order ${order.number}) is attached.`,
        '',
        `${l.organization}`,
        'This is an automated message.',
      ].join('\n'),
      attachments: [
        {
          filename: `report-${order.number.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`,
          contentType: 'application/pdf',
          content: bytes,
        },
      ],
    };
  }
}
