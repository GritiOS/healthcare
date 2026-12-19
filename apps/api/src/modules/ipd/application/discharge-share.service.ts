import { Injectable, OnModuleInit } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { NotificationRow, NotificationService, NotificationTemplates } from '../../../platform/notifications';
import { AbdmService } from '../../interop';
import { admissions } from '../infrastructure/schema';
import { AdmissionsService } from './admissions.service';
import { IpdPrintService } from './ipd-print.service';

const TEMPLATE = 'ipd.discharge_summary';
const actorId = () => RequestContextStore.get()?.actor?.id ?? null;

/**
 * R16-54 discharge summary sharing: the signed summary sent to the patient by email (as a PDF) and, when the
 * organization has WhatsApp configured, a WhatsApp notice; each sending is logged. When the patient has a verified
 * ABHA and ABDM is connected, the admission is announced to ABDM again so the summary can be shared under consent.
 */
@Injectable()
export class DischargeShareService implements OnModuleInit {
  constructor(
    private readonly admissionsService: AdmissionsService,
    private readonly print: IpdPrintService,
    private readonly notifications: NotificationService,
    private readonly templates: NotificationTemplates,
    private readonly audit: AuditService,
    private readonly abdm: AbdmService,
  ) {}

  onModuleInit(): void {
    this.templates.register(TEMPLATE, (db, n) => this.render(db, n));
  }

  private async render(db: Db, n: NotificationRow) {
    const [row] = await db.select().from(admissions).where(eq(admissions.id, n.resourceId));
    if (!row) return null;
    const doc = await this.print.signedSummaryPdf(db, n.tenantId, row);
    if (!doc) return null;
    const text = [
      `Dear ${doc.a.patient.name},`,
      '',
      n.channel === 'email'
        ? `Your discharge summary from ${doc.hospital} (admission ${doc.a.number}) is attached.`
        : `Your discharge summary from ${doc.hospital} (admission ${doc.a.number}) is ready. Ask the hospital for a copy if it has not reached your email.`,
      '',
      'Please keep it with your medical records and bring it to your follow-up visit.',
    ].join('\n');
    return {
      subject: `Your discharge summary from ${doc.hospital}`,
      text,
      ...(n.channel === 'email'
        ? {
            attachments: [
              { filename: doc.fileName, contentType: 'application/pdf', content: Buffer.from(doc.bytes) },
            ],
          }
        : {}),
    };
  }

  async share(
    db: Db,
    tenantId: string,
    admissionId: string,
    input: { channels: ('email' | 'whatsapp')[]; email?: string },
  ) {
    const row = await this.admissionsService.load(db, admissionId, 'discharge:initiate');
    const doc = await this.print.signedSummaryPdf(db, tenantId, row);
    if (!doc) throw Errors.invalidTransition('Sign the discharge summary before sending it.');
    const patient = (
      await db.execute<{ email: string | null; mobile: string | null }>(
        sql`SELECT email, mobile FROM app.patients WHERE id = ${row.patientId}::uuid`,
      )
    ).rows[0];
    const recipients: { channel: 'email' | 'whatsapp'; recipient: string }[] = [];
    for (const channel of [...new Set(input.channels)]) {
      const recipient = channel === 'email' ? (input.email ?? patient?.email) : patient?.mobile;
      if (!recipient)
        throw Errors.validation([
          {
            field: channel === 'email' ? 'email' : 'channels',
            code: 'required',
            message:
              channel === 'email'
                ? 'The patient has no email; enter one.'
                : 'The patient has no mobile number.',
          },
        ]);
      recipients.push({ channel, recipient });
    }
    const at = Date.now();
    for (const r of recipients) {
      await this.notifications.enqueue(db, tenantId, {
        channel: r.channel,
        template: TEMPLATE,
        recipient: r.recipient,
        resourceType: 'admission',
        resourceId: admissionId,
        branchId: row.branchId,
        essential: true,
        dedupeKey: `${TEMPLATE}:${doc.summaryId}:${r.channel}:${r.recipient}:${at}`,
      });
      await db.execute(
        sql`INSERT INTO app.discharge_summary_shares (id, tenant_id, admission_id, document_id, channel, recipient, shared_by)
            VALUES (${newId()}, ${tenantId}, ${admissionId}::uuid, ${doc.summaryId}::uuid, ${r.channel}, ${r.recipient}, ${actorId()})`,
      );
    }
    await this.audit.record(db, {
      tenantId,
      action: 'admission.summary_shared',
      resourceType: 'admission',
      resourceId: admissionId,
      branchId: row.branchId,
      changes: { channels: recipients.map((r) => r.channel) },
    });
    // R16-54: to ABDM as a care context record, when the patient has a verified ABHA and ABDM is connected.
    let abdm: 'linked' | 'not_applicable' = 'not_applicable';
    try {
      const view = await this.abdm.patient(db, tenantId, row.patientId);
      if (view.connected && (view.abhaNumber?.verification || view.abhaAddress?.verification)) {
        await this.abdm.linkCareContexts(db, tenantId, row.patientId);
        abdm = 'linked';
      }
    } catch {
      abdm = 'not_applicable';
    }
    return { ...(await this.list(db, admissionId)), abdm };
  }

  async list(db: Db, admissionId: string) {
    await this.admissionsService.load(db, admissionId, 'ipd:view');
    const r = await db.execute<{
      id: string;
      channel: 'email' | 'whatsapp';
      recipient: string;
      shared_at: Date;
      name: string | null;
    }>(
      sql`SELECT s.id::text, s.channel, s.recipient, s.shared_at, u.name FROM app.discharge_summary_shares s
            LEFT JOIN app.memberships m ON m.id = s.shared_by LEFT JOIN identity.users u ON u.id = m.user_id
           WHERE s.admission_id = ${admissionId}::uuid ORDER BY s.shared_at DESC`,
    );
    return {
      data: r.rows.map((x) => ({
        id: x.id,
        channel: x.channel,
        recipient: x.recipient,
        sharedAt: new Date(x.shared_at).toISOString(),
        sharedBy: x.name,
      })),
    };
  }
}
