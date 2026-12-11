import { Injectable } from '@nestjs/common';
import type { PrivacyNotice, RecordConsentInput } from '@hms/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import { AuditService, diffChanges } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { patientConsents, privacyNotices } from '../infrastructure/schema';
import { PatientsService } from './patients.service';

type NoticeRow = typeof privacyNotices.$inferSelect;
const actorId = () => RequestContextStore.get()?.actor?.id ?? null;

const toNotice = (n: NoticeRow): PrivacyNotice => ({
  id: n.id,
  number: n.number,
  status: n.status,
  language: n.language,
  title: n.title,
  body: n.body,
  publishedAt: n.publishedAt?.toISOString() ?? null,
  createdAt: n.createdAt.toISOString(),
  updatedAt: n.updatedAt.toISOString(),
  version: n.version,
});

/**
 * DPDP privacy notice and consent records (P7-4, PT-08). Each organization writes its own notice (none is shipped).
 * Published versions are immutable; one is published at a time. Consent records are append-only, reference the
 * version shown, and never block treatment.
 */
@Injectable()
export class PrivacyService {
  constructor(
    private readonly patients: PatientsService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
  ) {}

  async list(db: Db) {
    const rows = await db.select().from(privacyNotices).orderBy(desc(privacyNotices.number));
    return { data: rows.map(toNotice) };
  }

  async current(db: Db) {
    const [row] = await db.select().from(privacyNotices).where(eq(privacyNotices.status, 'published'));
    return { notice: row ? toNotice(row) : null };
  }

  private async find(db: Db, id: string) {
    const [row] = await db.select().from(privacyNotices).where(eq(privacyNotices.id, id));
    if (!row) throw Errors.notFound('Privacy notice');
    return row;
  }

  async create(db: Db, tenantId: string, input: { title: string; body: string; language: string }) {
    this.access.assertOrganization('privacy_notice:edit');
    const [draft] = await db.select().from(privacyNotices).where(eq(privacyNotices.status, 'draft'));
    if (draft) throw Errors.conflict('A draft already exists. Edit or delete it first.');
    const r = await db.execute<{ n: number }>(
      sql`SELECT coalesce(max(number), 0)::int + 1 AS n FROM app.privacy_notices`,
    );
    const actor = actorId();
    const [row] = await db
      .insert(privacyNotices)
      .values({ id: newId(), tenantId, number: r.rows[0]!.n, ...input, createdBy: actor, updatedBy: actor })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'privacy_notice.created',
      resourceType: 'privacy_notice',
      resourceId: row!.id,
      changes: { number: row!.number },
    });
    return toNotice(row!);
  }

  async update(
    db: Db,
    tenantId: string,
    id: string,
    input: Partial<{ title: string; body: string; language: string }>,
    expectedVersion: number,
  ) {
    this.access.assertOrganization('privacy_notice:edit');
    const before = await this.find(db, id);
    if (before.status !== 'draft') throw Errors.invalidTransition('Published notices cannot be changed.');
    const [after] = await db
      .update(privacyNotices)
      .set({
        ...input,
        version: sql`${privacyNotices.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(privacyNotices.id, id), eq(privacyNotices.version, expectedVersion)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'privacy_notice.updated',
      resourceType: 'privacy_notice',
      resourceId: id,
      changes: diffChanges(before, after, ['title', 'language']),
    });
    return toNotice(after);
  }

  async publish(db: Db, tenantId: string, id: string, expectedVersion: number) {
    this.access.assertOrganization('privacy_notice:edit');
    const draft = await this.find(db, id);
    if (draft.status !== 'draft') throw Errors.invalidTransition('Only a draft can be published.');
    if (draft.version !== expectedVersion) throw Errors.versionMismatch();
    const actor = actorId();
    await db
      .update(privacyNotices)
      .set({
        status: 'retired',
        version: sql`${privacyNotices.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actor,
      })
      .where(eq(privacyNotices.status, 'published'));
    const [after] = await db
      .update(privacyNotices)
      .set({
        status: 'published',
        publishedAt: new Date(),
        publishedBy: actor,
        version: sql`${privacyNotices.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actor,
      })
      .where(eq(privacyNotices.id, id))
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'privacy_notice.published',
      resourceType: 'privacy_notice',
      resourceId: id,
      changes: { number: draft.number },
    });
    return toNotice(after!);
  }

  async deleteDraft(db: Db, tenantId: string, id: string) {
    this.access.assertOrganization('privacy_notice:edit');
    const draft = await this.find(db, id);
    if (draft.status !== 'draft') throw Errors.invalidTransition('Only a draft can be deleted.');
    await db.delete(privacyNotices).where(eq(privacyNotices.id, id));
    await this.audit.record(db, {
      tenantId,
      action: 'privacy_notice.draft_deleted',
      resourceType: 'privacy_notice',
      resourceId: id,
      changes: { number: draft.number },
    });
  }

  // ------------------------------------------------------------------------------------------------- consents
  async consents(db: Db, patientId: string) {
    await this.patients.load(db, patientId);
    const rows = await db
      .select({ c: patientConsents, number: privacyNotices.number })
      .from(patientConsents)
      .innerJoin(privacyNotices, eq(privacyNotices.id, patientConsents.privacyNoticeId))
      .where(eq(patientConsents.patientId, patientId))
      .orderBy(desc(patientConsents.recordedAt), desc(patientConsents.id));
    const data = rows.map(({ c, number }) => ({
      id: c.id,
      patientId: c.patientId,
      privacyNoticeId: c.privacyNoticeId,
      noticeNumber: number,
      decision: c.decision,
      givenBy: c.givenBy,
      givenByName: c.givenByName,
      method: c.method,
      branchId: c.branchId,
      note: c.note,
      recordedAt: c.recordedAt.toISOString(),
      recordedBy: c.createdBy,
    }));
    return { current: data[0] ?? null, data };
  }

  async recordConsent(db: Db, tenantId: string, patientId: string, input: RecordConsentInput) {
    await this.patients.loadActive(db, patientId);
    await this.patients.branchChain(db, input.branchId, 'patient:edit');
    const notice = await this.find(db, input.privacyNoticeId);
    if (notice.status === 'draft')
      throw Errors.validation([
        {
          field: 'privacyNoticeId',
          code: 'not_published',
          message: 'Record consent against a published notice.',
        },
      ]);
    const actor = actorId();
    const id = newId();
    await db.insert(patientConsents).values({
      id,
      tenantId,
      patientId,
      privacyNoticeId: notice.id,
      decision: input.decision,
      givenBy: input.givenBy,
      givenByName: input.givenByName ?? null,
      method: input.method,
      branchId: input.branchId,
      note: input.note ?? null,
      createdBy: actor,
      updatedBy: actor,
    });
    await this.audit.record(db, {
      tenantId,
      action: 'patient.consent_recorded',
      resourceType: 'patient',
      resourceId: patientId,
      branchId: input.branchId,
      changes: { consentId: id, decision: input.decision, noticeNumber: notice.number, method: input.method },
    });
    return this.consents(db, patientId);
  }
}
