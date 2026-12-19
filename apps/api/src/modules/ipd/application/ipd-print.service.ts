import { Injectable } from '@nestjs/common';
import { DISCHARGE_SUMMARY_SECTIONS, type Admission } from '@hms/contracts';
import { sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { PdfService, PdfWriter } from '../../../platform/pdf';
import { CashDay } from '../../billing';
import { AdmissionsService } from './admissions.service';
import { type AdmissionRow } from '../infrastructure/schema';
import { IpdSource } from './ipd-source';

const when = (iso: string | null, timeZone: string) =>
  iso
    ? new Date(iso).toLocaleString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZone,
      })
    : null;

/** Age in years (months under two years). */
export function ageText(birthDate: string | null, estimated: boolean, on = new Date()): string | null {
  if (!birthDate) return null;
  const b = new Date(`${birthDate}T00:00:00Z`);
  let months = (on.getUTCFullYear() - b.getUTCFullYear()) * 12 + on.getUTCMonth() - b.getUTCMonth();
  if (on.getUTCDate() < b.getUTCDate()) months -= 1;
  const text = months < 24 ? `${Math.max(months, 0)} mo` : `${Math.floor(months / 12)} y`;
  return estimated ? `${text} (approx.)` : text;
}
type Letterhead = {
  organization: string;
  hospital: string;
  branch: string;
  address: string | null;
  phone: string | null;
};
const SEX: Record<string, string> = { male: 'Male', female: 'Female', other: 'Other', unknown: 'Unknown' };
const DISCHARGE: Record<string, string> = {
  normal: 'Normal',
  on_request: 'On request',
  dama: 'Discharged against medical advice',
  referred: 'Referred',
  absconded: 'Absconded',
  death: 'Death',
};
const SECTION_TITLES: Record<(typeof DISCHARGE_SUMMARY_SECTIONS)[number], string> = {
  diagnosis: 'Diagnosis',
  presentingComplaints: 'Presenting complaints',
  course: 'Course in hospital',
  procedures: 'Procedures',
  investigations: 'Investigations',
  conditionAtDischarge: 'Condition at discharge',
  medicinesAndAdvice: 'Medicines and advice',
  followUp: 'Follow-up',
};

/** Admission form, wristband label and discharge summary (R14-13). Rendered on request, never stored. */
@Injectable()
export class IpdPrintService {
  constructor(
    private readonly admissions: AdmissionsService,
    private readonly audit: AuditService,
    private readonly pdf: PdfService,
    private readonly cashDay: CashDay,
    private readonly source: IpdSource,
  ) {}

  private async letterhead(db: Db, branchId: string): Promise<Letterhead> {
    const r =
      await db.execute<Letterhead>(sql`SELECT o.display_name AS organization, h.name AS hospital, b.name AS branch,
                  nullif(concat_ws(', ', coalesce(b.address_line1, h.address_line1), coalesce(b.address_line2, h.address_line2),
                  coalesce(b.city, h.city), coalesce(b.state, h.state), coalesce(b.postal_code, h.postal_code)), '') AS address,
                  coalesce(b.contact_phone, h.contact_phone, o.contact_phone) AS phone
             FROM app.branches b JOIN app.hospitals h ON h.id = b.hospital_id
             JOIN app.organizations o ON o.id = b.tenant_id WHERE b.id = ${branchId}::uuid`);
    return r.rows[0]!;
  }

  private head(w: PdfWriter, l: Letterhead, title: string) {
    w.title(l.organization);
    w.text(l.hospital === l.branch ? l.hospital : `${l.hospital} — ${l.branch}`, { bold: true });
    if (l.address) w.text(l.address, { muted: true });
    w.pairs([['Phone', l.phone]]);
    w.rule();
    w.text(title, { bold: true, size: 12 });
    w.space(0.3);
  }

  private patientLines(w: PdfWriter, a: Admission, tz: string) {
    w.pairs([
      ['IP number', a.number],
      ['Visit', a.encounter.number],
      ['Admitted', when(a.admittedAt, tz)],
    ]);
    w.pairs([
      ['Patient', a.patient.name],
      ['UHID', a.patient.uhid],
      ['Age', ageText(a.patient.birthDate, a.patient.birthDateEstimated)],
      ['Sex', SEX[a.patient.sex] ?? a.patient.sex],
    ]);
    w.pairs([
      ['Treating doctor', a.doctor.name],
      ['Department', a.department.name],
      ['Bed', a.bed ? `${a.bed.code} (${a.bed.ward.name}, ${a.bed.category.name})` : null],
    ]);
  }

  private async load(db: Db, tenantId: string, id: string, action: string) {
    const row = await this.admissions.load(db, id, 'ipd:view');
    const a = await this.admissions.one(db, row);
    const tz = await this.cashDay.timeZone(db, tenantId, a.branchId);
    await this.audit.record(db, {
      tenantId,
      action: `admission.${action}`,
      resourceType: 'admission',
      resourceId: a.id,
      branchId: a.branchId,
    });
    return { a, tz };
  }

  /** The admission form: details for the file and for the hospital's own consent form (P14-3). */
  async admissionForm(db: Db, tenantId: string, id: string) {
    const { a, tz } = await this.load(db, tenantId, id, 'form_printed');
    const l = await this.letterhead(db, a.branchId);
    return {
      fileName: `admission-${a.number.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`,
      bytes: await this.pdf.render('A4', { title: `Admission ${a.number}` }, (w) => {
        this.head(w, l, 'Admission form');
        this.patientLines(w, a, tz);
        w.pairs([
          ['Admitting doctor', a.admittingDoctor.name],
          [
            'Source',
            a.source === 'request' ? `Advised on visit ${a.sourceEncounter?.number ?? ''}` : 'Direct',
          ],
          ['Expected discharge', a.expectedDischargeDate],
        ]);
        if (a.attendant)
          w.pairs([
            ['Attendant', a.attendant.name],
            ['Relation', a.attendant.relation],
            ['Phone', a.attendant.phone],
          ]);
        w.pairs([['Consent form signed', a.consentObtained ? 'Yes' : 'No']]);
        w.space(2);
        w.text('Signature of patient or attendant: ______________________', { muted: true });
        w.space(1);
        w.text('Signature of admitting staff: ______________________', { muted: true });
      }),
    };
  }

  /** Wristband label (R14-13): Code 128 of the IP number, name, UHID, age and sex, date and doctor. */
  async wristband(db: Db, tenantId: string, id: string) {
    const { a, tz } = await this.load(db, tenantId, id, 'wristband_printed');
    const age = ageText(a.patient.birthDate, a.patient.birthDateEstimated)?.replace(' (approx.)', '') ?? '';
    return {
      fileName: `wristband-${a.number.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`,
      bytes: await this.pdf.render('LABEL', { title: `Wristband ${a.number}` }, (w) => {
        w.text(`${a.patient.name.slice(0, 22)}  ${a.patient.sex.charAt(0).toUpperCase()} ${age}`, {
          bold: true,
        });
        w.text(`${a.patient.uhid} · ${a.number}`.slice(0, 44));
        w.barcode(a.number, { height: 22 });
        w.text(`${(when(a.admittedAt, tz) ?? '').slice(0, 12)} · ${a.doctor.name}`.slice(0, 48), { size: 5 });
      }),
    };
  }

  /** The current discharge summary with the discharge details (R14-10); a draft prints marked as such. */
  async dischargeSummary(db: Db, tenantId: string, id: string) {
    const { a, tz } = await this.load(db, tenantId, id, 'summary_printed');
    const s = await this.source.dischargeSummary(db, a.encounter.id);
    if (!s) throw Errors.notFound('Discharge summary');
    const l = await this.letterhead(db, a.branchId);
    return {
      fileName: `discharge-summary-${a.number.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`,
      bytes: await this.pdf.render('A4', { title: `Discharge summary ${a.number}` }, (w) => {
        this.draw(w, l, a, s, tz);
      }),
    };
  }

  /** The signed discharge summary as a PDF for sending to the patient (R16-54); the caller has checked access. */
  async signedSummaryPdf(db: Db, tenantId: string, row: AdmissionRow) {
    const a = await this.admissions.one(db, row);
    const s = await this.source.dischargeSummary(db, a.encounter.id);
    if (!s || s.status !== 'final') return null;
    const tz = await this.cashDay.timeZone(db, tenantId, a.branchId);
    const l = await this.letterhead(db, a.branchId);
    return {
      a,
      summaryId: s.id,
      hospital: l.hospital,
      fileName: `discharge-summary-${a.number.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`,
      bytes: await this.pdf.render('A4', { title: `Discharge summary ${a.number}` }, (w) => {
        this.draw(w, l, a, s, tz);
      }),
    };
  }

  private draw(
    w: PdfWriter,
    l: Letterhead,
    a: Admission,
    s: {
      status: string;
      content: Record<string, string>;
      signedAt: string | null;
      versionNo: number;
      author: string;
    },
    tz: string,
  ) {
    this.head(w, l, 'Discharge summary');
    if (s.status !== 'final') w.banner('Draft — not signed. Not valid as a discharge summary.');
    this.patientLines(w, a, tz);
    if (a.discharge)
      w.pairs([
        ['Discharge', DISCHARGE[a.discharge.type] ?? a.discharge.type],
        ['Discharged', when(a.dischargedAt, tz)],
        ['Referred to', a.discharge.referredTo],
        ['Time of death', when(a.discharge.deathAt, tz)],
      ]);
    w.rule();
    for (const key of DISCHARGE_SUMMARY_SECTIONS) {
      const text = s.content[key];
      if (!text?.trim()) continue;
      w.heading(SECTION_TITLES[key]);
      w.text(text);
      w.space(0.3);
    }
    w.space(1);
    w.pairs([
      ['Signed by', s.status === 'final' ? s.author : null],
      ['Signed', when(s.signedAt, tz)],
      ['Version', s.versionNo > 1 ? String(s.versionNo) : null],
    ]);
  }
}
