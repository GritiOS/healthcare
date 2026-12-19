import { Injectable } from '@nestjs/common';
import type { RecordAccess, RecordAccessPurpose } from '@hms/contracts';
import { and, desc, eq, gt, inArray, sql, SQL } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { patients, recordAccessRequests, recordAccessReviews } from '../infrastructure/schema';

/** How long a declared reason opens the records: break-glass for an hour, an archived record for a day. */
export const ACCESS_MINUTES: Record<RecordAccessPurpose, number> = { break_glass: 60, archived: 24 * 60 };
const memberId = () => {
  const actor = RequestContextStore.get()?.actor;
  return actor?.type === 'user' ? actor.id : null;
};

/**
 * R16-22 and R16-23: a member opens a patient's restricted records (sensitive ones outside their treating team, or an
 * archived record) by declaring a reason. Every access is logged with its reason and audited (EN-02), and the
 * privacy officer reviews each one once.
 */
@Injectable()
export class RecordAccessService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
  ) {}

  /** Patients among `patientIds` whose records the caller has opened for this purpose and may still read. */
  async openFor(db: Db, patientIds: string[], purpose: RecordAccessPurpose): Promise<Set<string>> {
    const me = memberId();
    if (!me || !patientIds.length) return new Set();
    const rows = await db
      .select({ patientId: recordAccessRequests.patientId })
      .from(recordAccessRequests)
      .where(
        and(
          eq(recordAccessRequests.membershipId, me),
          eq(recordAccessRequests.purpose, purpose),
          inArray(recordAccessRequests.patientId, [...new Set(patientIds)]),
          gt(recordAccessRequests.expiresAt, sql`now()`),
        ),
      );
    return new Set(rows.map((r) => r.patientId));
  }

  /** When the caller's access for a purpose ends, if open. */
  async openUntil(db: Db, patientId: string, purpose: RecordAccessPurpose): Promise<Date | null> {
    const me = memberId();
    if (!me) return null;
    const [row] = await db
      .select({ expiresAt: recordAccessRequests.expiresAt })
      .from(recordAccessRequests)
      .where(
        and(
          eq(recordAccessRequests.membershipId, me),
          eq(recordAccessRequests.purpose, purpose),
          eq(recordAccessRequests.patientId, patientId),
          gt(recordAccessRequests.expiresAt, sql`now()`),
        ),
      )
      .orderBy(desc(recordAccessRequests.expiresAt))
      .limit(1);
    return row?.expiresAt ?? null;
  }

  async status(db: Db, patientId: string) {
    const [p] = await db
      .select({ archivedAt: patients.archivedAt })
      .from(patients)
      .where(eq(patients.id, patientId));
    if (!p) throw Errors.notFound('Patient');
    const [glass, archived] = await Promise.all([
      this.openUntil(db, patientId, 'break_glass'),
      this.openUntil(db, patientId, 'archived'),
    ]);
    return {
      breakGlassUntil: glass?.toISOString() ?? null,
      archivedAccessUntil: archived?.toISOString() ?? null,
      archived: !!p.archivedAt,
    };
  }

  /** Opens the records for the caller after a declared reason (EN-02). */
  async request(db: Db, tenantId: string, patientId: string, purpose: RecordAccessPurpose, reason: string) {
    const me = memberId();
    if (!me) throw Errors.permissionDenied();
    const [p] = await db.select().from(patients).where(eq(patients.id, patientId));
    if (!p) throw Errors.notFound('Patient');
    if (purpose === 'archived' && !p.archivedAt)
      throw Errors.invalidTransition('This record is not archived; it can be opened as usual.');
    const [row] = await db
      .insert(recordAccessRequests)
      .values({
        id: newId(),
        tenantId,
        patientId,
        membershipId: me,
        purpose,
        reason,
        expiresAt: sql`now() + make_interval(mins => ${ACCESS_MINUTES[purpose]})` as unknown as Date,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: purpose === 'break_glass' ? 'record_access.break_glass' : 'record_access.archived_opened',
      resourceType: 'patient',
      resourceId: patientId,
      branchId: p.registrationBranchId,
      changes: { reason, until: row!.expiresAt.toISOString() },
    });
    return { id: row!.id, expiresAt: row!.expiresAt.toISOString() };
  }

  /** The privacy officer's list (R16-22): organization-wide holders of `privacy:review` only. */
  async list(db: Db, q: { purpose?: RecordAccessPurpose; reviewed: 'yes' | 'no' | 'all'; limit: number }) {
    this.access.assertOrganization('privacy:review');
    const where = sql`(${q.purpose ?? null}::text IS NULL OR a.purpose = ${q.purpose ?? null}::text)
         AND (${q.reviewed}::text = 'all' OR (${q.reviewed}::text = 'yes') = (v.id IS NOT NULL))`;
    return { data: await this.query(db, where, q.limit) };
  }

  private async query(db: Db, where: SQL, limit: number): Promise<RecordAccess[]> {
    const r = await db.execute<{
      id: string;
      purpose: RecordAccessPurpose;
      patient_id: string;
      patient_name: string;
      uhid: string;
      member_id: string;
      member_name: string;
      reason: string;
      granted_at: Date;
      expires_at: Date;
      outcome: 'appropriate' | 'inappropriate' | null;
      note: string | null;
      reviewer_id: string | null;
      reviewer_name: string | null;
      reviewed_at: Date | null;
    }>(sql`
      SELECT a.id::text, a.purpose, a.patient_id::text, p.name AS patient_name, p.uhid, a.membership_id::text AS member_id,
             u.name AS member_name, a.reason, a.granted_at, a.expires_at, v.outcome, v.note,
             v.reviewed_by::text AS reviewer_id, ru.name AS reviewer_name, v.reviewed_at
        FROM app.record_access_requests a
        JOIN app.patients p ON p.id = a.patient_id
        JOIN app.memberships m ON m.id = a.membership_id JOIN identity.users u ON u.id = m.user_id
        LEFT JOIN app.record_access_reviews v ON v.request_id = a.id
        LEFT JOIN app.memberships rm ON rm.id = v.reviewed_by LEFT JOIN identity.users ru ON ru.id = rm.user_id
       WHERE ${where}
       ORDER BY a.granted_at DESC, a.id DESC LIMIT ${limit}`);
    return r.rows.map((x) => ({
      id: x.id,
      purpose: x.purpose,
      patient: { id: x.patient_id, name: x.patient_name, uhid: x.uhid },
      member: { id: x.member_id, name: x.member_name },
      reason: x.reason,
      grantedAt: new Date(x.granted_at).toISOString(),
      expiresAt: new Date(x.expires_at).toISOString(),
      review: x.outcome
        ? {
            outcome: x.outcome,
            note: x.note,
            reviewer: { id: x.reviewer_id ?? '', name: x.reviewer_name ?? '' },
            reviewedAt: new Date(x.reviewed_at!).toISOString(),
          }
        : null,
    }));
  }

  async review(
    db: Db,
    tenantId: string,
    id: string,
    input: { outcome: 'appropriate' | 'inappropriate'; note?: string },
  ) {
    this.access.assertOrganization('privacy:review');
    const me = memberId();
    if (!me) throw Errors.permissionDenied();
    const [a] = await db.select().from(recordAccessRequests).where(eq(recordAccessRequests.id, id));
    if (!a) throw Errors.notFound('Record access');
    if (a.membershipId === me) throw Errors.invalidTransition('Nobody reviews their own access.');
    try {
      await db.insert(recordAccessReviews).values({
        id: newId(),
        tenantId,
        requestId: id,
        outcome: input.outcome,
        note: input.note || null,
        reviewedBy: me,
      });
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('This access has already been reviewed.', { code: 'reviewed' });
      throw e;
    }
    await this.audit.record(db, {
      tenantId,
      action: 'record_access.reviewed',
      resourceType: 'record_access',
      resourceId: id,
      changes: { outcome: input.outcome },
    });
    return (await this.query(db, sql`a.id = ${id}::uuid`, 1))[0]!;
  }
}
