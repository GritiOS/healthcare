import { Injectable, OnModuleInit } from '@nestjs/common';
import type { DiagnosisEntry, PrescriptionContent, PrescriptionItemInput } from '@hms/contracts';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { NotificationRow, NotificationService, NotificationTemplates } from '../../../platform/notifications';
import { PaperSize, PdfService, PdfWriter } from '../../../platform/pdf';
import { SettingsService } from '../../../platform/settings';
import { ClinicalDocumentRow, clinicalDocuments } from '../infrastructure/schema';
import { ClinicalDocumentsService } from './clinical-documents.service';
import { ClinicalSource, Letterhead, PatientInfo, PrescriberInfo, VisitInfo } from './clinical-source';
import { SensitiveRecordsService } from './sensitive-records.service';

const TEMPLATE = 'prescription.shared';
const PRINTABLE = ['final', 'superseded'];

const TIMING: Record<string, string> = {
  before_food: 'before food',
  after_food: 'after food',
  with_food: 'with food',
  empty_stomach: 'on an empty stomach',
  bedtime: 'at bedtime',
};

/** Calendar dates (service and review dates) are printed as they are, without a time-zone shift. */
const date = (d: string) =>
  new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
const dateTime = (d: Date, timeZone: string) =>
  d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  });

/** Age in years (months under two years), as printed on the prescription. */
export function ageText(birthDate: string | null, estimated: boolean, on = new Date()): string | null {
  if (!birthDate) return null;
  const b = new Date(`${birthDate}T00:00:00Z`);
  let months = (on.getUTCFullYear() - b.getUTCFullYear()) * 12 + on.getUTCMonth() - b.getUTCMonth();
  if (on.getUTCDate() < b.getUTCDate()) months -= 1;
  const text = months < 24 ? `${Math.max(months, 0)} mo` : `${Math.floor(months / 12)} y`;
  return estimated ? `${text} (approx.)` : text;
}

function lineText(item: PrescriptionItemInput): string[] {
  const name = [item.genericName, item.strength, item.form].filter(Boolean).join(' ');
  const how = [item.dose, item.frequency, item.timing ? TIMING[item.timing] : null, item.route]
    .filter(Boolean)
    .join(', ');
  const duration =
    item.duration === 'continue'
      ? 'Continue'
      : item.duration
        ? `${item.duration.value} ${item.duration.unit}`
        : '';
  return [
    item.brandName ? `${name}\n(${item.brandName})` : name,
    [how, item.instructions].filter(Boolean).join('\n'),
    duration,
    item.quantity ?? '',
  ];
}

interface PrintData {
  row: ClinicalDocumentRow;
  visit: VisitInfo;
  letterhead: Letterhead;
  prescriber: PrescriberInfo | null;
  patient: PatientInfo;
  vitals: Record<string, number> | null;
  diagnoses: DiagnosisEntry[];
  orders: { name: string; priority: string; note: string | null }[];
  paperSize: PaperSize;
  footerNote: string;
  timeZone: string;
  replacedBy: number | null;
}

/**
 * Prescriptions for readers outside the clinical team (pharmacists), the printed prescription and email sharing
 * (Phase 11, R11-10, R11-12). PDFs are rendered from signed versions only and are never stored (PR-01).
 */
@Injectable()
export class PrescriptionsService implements OnModuleInit {
  constructor(
    private readonly docs: ClinicalDocumentsService,
    private readonly source: ClinicalSource,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly pdf: PdfService,
    private readonly notifications: NotificationService,
    private readonly templates: NotificationTemplates,
    private readonly sensitive: SensitiveRecordsService,
  ) {}

  onModuleInit(): void {
    this.templates.register(TEMPLATE, (db, n) => this.renderShare(db, n));
  }

  private async visit(db: Db, encounterId: string): Promise<VisitInfo> {
    const v = await this.source.visit(db, encounterId);
    if (!v) throw Errors.notFound('Visit');
    const chain = v.departmentId
      ? await this.access.chain(db, 'department', v.departmentId)
      : await this.access.chain(db, 'branch', v.branchId);
    if (!chain) throw Errors.notFound('Visit');
    this.access.assert('prescription:view', chain, 'Visit');
    return v;
  }

  private async prescription(db: Db, id: string) {
    const [row] = await db.select().from(clinicalDocuments).where(eq(clinicalDocuments.id, id));
    if (!row || row.kind !== 'prescription') throw Errors.notFound('Prescription');
    const visit = await this.visit(db, row.encounterId);
    return { row, visit };
  }

  /** The signed prescription of a visit (the current version), for the pharmacy and the print button. */
  async forVisit(db: Db, tenantId: string, encounterId: string) {
    const v = await this.visit(db, encounterId);
    const rows = await db
      .select()
      .from(clinicalDocuments)
      .where(
        and(
          eq(clinicalDocuments.encounterId, encounterId),
          eq(clinicalDocuments.kind, 'prescription'),
          eq(clinicalDocuments.status, 'final'),
        ),
      );
    await this.audit.record(db, {
      tenantId,
      action: 'prescription.listed',
      resourceType: 'encounter',
      resourceId: encounterId,
      branchId: v.branchId,
    });
    return { data: await this.docs.describe(db, tenantId, rows) };
  }

  /** Signed prescriptions of a patient across visits the caller may read. */
  forPatient(db: Db, tenantId: string, patientId: string, limit: number) {
    return this.docs.forPatient(
      db,
      tenantId,
      patientId,
      { kind: 'prescription', limit },
      'prescription:view',
    );
  }

  // ------------------------------------------------------------------------------------------------ PDF
  private async gather(
    db: Db,
    tenantId: string,
    row: ClinicalDocumentRow,
    visit: VisitInfo,
  ): Promise<PrintData> {
    const scope = { scopeType: 'branch' as const, scopeId: row.branchId };
    const [letterhead, prescriber, patient, orders, paperSize, footerNote, showDiagnosis, timeZone] =
      await Promise.all([
        this.source.letterhead(db, row.branchId),
        this.source.prescriber(db, row.authorMembershipId),
        this.source.patient(db, row.patientId),
        this.source.visitOrders(db, row.encounterId),
        this.settings.value<PaperSize>(db, tenantId, 'print.paperSize', scope),
        this.settings.value<string>(db, tenantId, 'print.footerNote', scope),
        this.settings.value<boolean>(db, tenantId, 'prescription.showDiagnosis', scope),
        this.settings.value<string>(db, tenantId, 'general.timeZone', scope),
      ]);
    const current = (kind: 'vitals' | 'diagnosis') =>
      db
        .select()
        .from(clinicalDocuments)
        .where(
          and(
            eq(clinicalDocuments.encounterId, row.encounterId),
            eq(clinicalDocuments.kind, kind),
            eq(clinicalDocuments.status, 'final'),
          ),
        )
        .orderBy(desc(clinicalDocuments.recordedAt))
        .limit(1);
    const [[vitals], [diagnosis], [next]] = await Promise.all([
      current('vitals'),
      showDiagnosis ? current('diagnosis') : Promise.resolve([]),
      row.status === 'superseded'
        ? db
            .select({ versionNo: clinicalDocuments.versionNo })
            .from(clinicalDocuments)
            .where(
              and(
                eq(clinicalDocuments.documentId, row.documentId),
                inArray(clinicalDocuments.status, ['final', 'superseded']),
              ),
            )
            .orderBy(desc(clinicalDocuments.versionNo))
            .limit(1)
        : Promise.resolve([]),
    ]);
    return {
      row,
      visit,
      letterhead,
      prescriber,
      patient: patient!,
      vitals: (vitals?.content as Record<string, number>) ?? null,
      diagnoses: ((diagnosis?.content as { entries?: DiagnosisEntry[] })?.entries ?? []) as DiagnosisEntry[],
      orders,
      paperSize,
      footerNote,
      timeZone,
      replacedBy: next ? next.versionNo : null,
    };
  }

  private draw(w: PdfWriter, d: PrintData) {
    const { row, letterhead: l, prescriber: p, patient } = d;
    const content = row.content as PrescriptionContent;
    w.title(l.organization);
    w.text(l.hospital === l.branch ? l.hospital : `${l.hospital} — ${l.branch}`, { bold: true });
    if (l.address) w.text(l.address, { muted: true });
    w.pairs([
      ['Phone', l.phone],
      ['Email', l.email],
    ]);
    w.rule();
    if (row.status === 'superseded')
      w.banner(
        `Replaced: this is version ${row.versionNo}. Version ${d.replacedBy ?? row.versionNo + 1} replaced it and is the valid prescription.`,
      );
    w.text(p?.name ?? '', { bold: true });
    w.pairs([
      ['Qualifications', p?.qualifications],
      [
        'Registration',
        p?.registrationNumber
          ? `${p.registrationNumber}${p.registrationCouncil ? ` (${p.registrationCouncil})` : ''}`
          : null,
      ],
    ]);
    w.space(0.4);
    w.pairs([
      ['Prescription', row.documentNumber],
      ['Visit', d.visit.number],
      ['Date', date(d.visit.serviceDate)],
    ]);
    w.pairs([
      ['Patient', patient.name],
      ['UHID', patient.uhid],
      ['Age', ageText(patient.birthDate, patient.birthDateEstimated)],
      ['Sex', patient.sex.charAt(0).toUpperCase() + patient.sex.slice(1)],
    ]);
    if (d.vitals) {
      const v = d.vitals;
      w.pairs([
        ['BP', v.systolicMmHg && v.diastolicMmHg ? `${v.systolicMmHg}/${v.diastolicMmHg} mmHg` : null],
        ['Pulse', v.pulsePerMin ? `${v.pulsePerMin}/min` : null],
        ['Temp', v.temperatureC ? `${v.temperatureC} °C` : null],
        ['SpO₂', v.spo2Percent ? `${v.spo2Percent}%` : null],
        ['Weight', v.weightKg ? `${v.weightKg} kg` : null],
        ['Height', v.heightCm ? `${v.heightCm} cm` : null],
      ]);
    }
    if (d.diagnoses.length) {
      w.heading('Diagnosis');
      for (const e of d.diagnoses)
        w.text(
          `${e.type === 'primary' ? '• ' : '◦ '}${e.display}${e.code ? ` [${e.code.system} ${e.code.code}]` : ''}${e.certainty !== 'confirmed' ? ` (${e.certainty})` : ''}`,
        );
    }
    w.heading('Rx');
    w.table(
      [
        { header: '#', width: 4 },
        { header: 'Medicine', width: 34 },
        { header: 'How to take', width: 36 },
        { header: 'Duration', width: 13 },
        { header: 'Qty', width: 13 },
      ],
      content.items.map((item, i) => [String(i + 1), ...lineText(item)]),
    );
    if (d.orders.length) {
      w.heading('Investigations advised');
      for (const o of d.orders)
        w.text(`• ${o.name}${o.priority === 'urgent' ? ' (urgent)' : ''}${o.note ? ` — ${o.note}` : ''}`);
    }
    if (content.advice) {
      w.heading('Advice');
      w.text(content.advice);
    }
    if (content.reviewDate) {
      w.space(0.5);
      w.pairs([['Review on', date(content.reviewDate)]]);
    }
    w.space(1.2);
    w.rule();
    w.text(
      `Electronically signed by ${p?.name ?? ''} on ${dateTime(row.signedAt!, d.timeZone)} · version ${row.versionNo} · SHA-256 ${row.contentSha256?.slice(0, 16)}`,
      { muted: true, size: 7.5 },
    );
    if (row.amendReason) w.text(`Amended: ${row.amendReason}`, { muted: true, size: 7.5 });
    if (d.footerNote) w.text(d.footerNote, { muted: true, size: 7.5 });
  }

  private async render(db: Db, tenantId: string, row: ClinicalDocumentRow, visit: VisitInfo) {
    const data = await this.gather(db, tenantId, row, visit);
    const bytes = await this.pdf.render(
      data.paperSize,
      { title: `Prescription ${row.documentNumber}` },
      (w) => this.draw(w, data),
    );
    return {
      bytes,
      fileName: `prescription-${row.documentNumber?.replace(/[^A-Za-z0-9-]+/g, '-')}-v${row.versionNo}.pdf`,
    };
  }

  /** PR-01: signed versions only; reading the PDF is audited as a view. */
  async pdfFor(db: Db, tenantId: string, id: string) {
    const { row, visit } = await this.prescription(db, id);
    await this.sensitive.assertReadable(db, row);
    if (!PRINTABLE.includes(row.status))
      throw Errors.invalidTransition(
        row.status === 'draft'
          ? 'Sign the prescription before printing it.'
          : 'This prescription is not valid.',
      );
    await this.audit.record(db, {
      tenantId,
      action: 'prescription.printed',
      resourceType: 'clinical_document',
      resourceId: row.id,
      branchId: row.branchId,
      changes: { versionNo: row.versionNo },
    });
    return this.render(db, tenantId, row, visit);
  }

  // ------------------------------------------------------------------------------------------------ sharing
  /** R11-12 / SH-01: queue the signed prescription to the patient's recorded email. */
  async share(db: Db, tenantId: string, id: string) {
    const { row } = await this.prescription(db, id);
    await this.sensitive.assertReadable(db, row);
    if (row.status !== 'final')
      throw Errors.invalidTransition('Only the current signed prescription can be shared.');
    const patient = await this.source.patient(db, row.patientId);
    if (!patient?.email)
      throw Errors.conflict('The patient has no email address on record.', { code: 'no_email' });
    if (patient.optOuts.includes('email'))
      throw Errors.conflict('The patient opted out of email.', { code: 'opted_out' });
    await this.notifications.enqueue(db, tenantId, {
      channel: 'email',
      template: TEMPLATE,
      recipient: patient.email,
      resourceType: 'clinical_document',
      resourceId: row.id,
      branchId: row.branchId,
      dedupeKey: `prescription:${row.id}:share:${Date.now()}`,
    });
    await this.audit.record(db, {
      tenantId,
      action: 'prescription.shared',
      resourceType: 'clinical_document',
      resourceId: row.id,
      branchId: row.branchId,
      changes: { channel: 'email' },
    });
    const [user, domain] = patient.email.split('@');
    return { queued: true, recipient: `${user!.slice(0, 2)}***@${domain}` };
  }

  /** Rendered when the worker sends the message, so a voided prescription is never sent. */
  private async renderShare(db: Db, n: NotificationRow) {
    const [row] = await db.select().from(clinicalDocuments).where(eq(clinicalDocuments.id, n.resourceId));
    if (!row || row.kind !== 'prescription' || row.status !== 'final') return null;
    const visit = await this.source.visit(db, row.encounterId);
    if (!visit) return null;
    const { bytes, fileName } = await this.render(db, n.tenantId, row, visit);
    const l = await this.source.letterhead(db, row.branchId);
    const patient = await this.source.patient(db, row.patientId);
    return {
      subject: `Your prescription from ${l.hospital}`,
      text: [
        `Dear ${patient?.name ?? 'patient'},`,
        '',
        `Your prescription ${row.documentNumber} from your visit on ${date(visit.serviceDate)} is attached.`,
        '',
        `${l.organization}`,
        'This is an automated message.',
      ].join('\n'),
      attachments: [{ filename: fileName, contentType: 'application/pdf', content: bytes }],
    };
  }
}
