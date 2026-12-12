import { Injectable } from '@nestjs/common';
import type {
  DecideDiscountApprovalInput,
  DiscountApproval,
  RequestDiscountApprovalInput,
} from '@hms/contracts';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { bills, DiscountApprovalRow, discountApprovals } from '../infrastructure/schema';
import { BillingSource } from './billing-source';
import { actorId, CashDay, iso } from './cash-day';
import { ChargesService } from './charges.service';

/** Discount approvals above the limit (R13-1, BL-02): requested, decided by another person, used once. */
@Injectable()
export class DiscountsService {
  constructor(
    private readonly audit: AuditService,
    private readonly charges: ChargesService,
    private readonly source: BillingSource,
    private readonly cashDay: CashDay,
  ) {}

  async describe(db: Db, rows: DiscountApprovalRow[]): Promise<DiscountApproval[]> {
    if (!rows.length) return [];
    const billIds = rows.flatMap((r) => (r.usedBillId ? [r.usedBillId] : []));
    const [names, encounters, billRows, patients] = await Promise.all([
      this.source.members(
        db,
        rows.flatMap((r) => [r.requestedBy, r.decidedBy]),
      ),
      this.source.encounterRefs(
        db,
        rows.map((r) => r.encounterId),
      ),
      billIds.length
        ? db.select({ id: bills.id, number: bills.number }).from(bills).where(inArray(bills.id, billIds))
        : [],
      Promise.all(
        [...new Set(rows.map((r) => r.patientId))].map(
          async (id) => [id, await this.source.patient(db, id)] as const,
        ),
      ),
    ]);
    const pmap = new Map(patients);
    const now = new Date();
    return rows.map((r) => ({
      id: r.id,
      branchId: r.branchId,
      patient: {
        id: r.patientId,
        name: pmap.get(r.patientId)?.name ?? '',
        uhid: pmap.get(r.patientId)?.uhid ?? '',
      },
      encounter: r.encounterId ? { id: r.encounterId, number: encounters.get(r.encounterId) ?? '' } : null,
      maxAmountMinor: r.maxAmountMinor,
      reason: r.reason,
      status: r.status,
      expired: (r.status === 'pending' || r.status === 'approved') && r.validUntil <= now,
      validUntil: r.validUntil.toISOString(),
      requestedAt: r.requestedAt.toISOString(),
      requestedBy: { id: r.requestedBy, name: names.get(r.requestedBy) ?? '' },
      decidedAt: iso(r.decidedAt),
      decidedBy: r.decidedBy ? { id: r.decidedBy, name: names.get(r.decidedBy) ?? '' } : null,
      decisionNote: r.decisionNote,
      usedBill: r.usedBillId
        ? { id: r.usedBillId, number: billRows.find((b) => b.id === r.usedBillId)?.number ?? '' }
        : null,
      version: r.version,
    }));
  }

  async list(db: Db, q: { branchId: string; patientId?: string; status?: DiscountApprovalRow['status'] }) {
    await this.charges.assertBranch(db, q.branchId, 'bill:view');
    const rows = await db
      .select()
      .from(discountApprovals)
      .where(
        and(
          eq(discountApprovals.branchId, q.branchId),
          q.patientId ? eq(discountApprovals.patientId, q.patientId) : undefined,
          q.status ? eq(discountApprovals.status, q.status) : undefined,
          sql`${discountApprovals.requestedAt} > now() - interval '7 days'`,
        ),
      )
      .orderBy(desc(discountApprovals.requestedAt))
      .limit(200);
    return { data: await this.describe(db, rows) };
  }

  async request(db: Db, tenantId: string, input: RequestDiscountApprovalInput): Promise<DiscountApproval> {
    await this.charges.assertBranch(db, input.branchId, 'bill:discount');
    if (!(await this.source.patient(db, input.patientId)))
      throw Errors.validation([{ field: 'patientId', code: 'not_found', message: 'Patient not found.' }]);
    if (input.encounterId) {
      const e = await db.execute<{ patient_id: string; branch_id: string }>(
        sql`SELECT patient_id, branch_id FROM app.encounters WHERE id = ${input.encounterId}`,
      );
      const v = e.rows[0];
      if (!v || v.patient_id !== input.patientId || v.branch_id !== input.branchId)
        throw Errors.validation([
          {
            field: 'encounterId',
            code: 'not_found',
            message: 'Visit not found for this patient and branch.',
          },
        ]);
    }
    const hospital = await db.execute<{ hospital_id: string }>(
      sql`SELECT hospital_id FROM app.branches WHERE id = ${input.branchId}`,
    );
    const actor = actorId()!;
    const [row] = await db
      .insert(discountApprovals)
      .values({
        id: newId(),
        tenantId,
        hospitalId: hospital.rows[0]!.hospital_id,
        branchId: input.branchId,
        patientId: input.patientId,
        encounterId: input.encounterId ?? null,
        maxAmountMinor: input.maxAmountMinor,
        reason: input.reason,
        requestedBy: actor,
        validUntil: await this.cashDay.endOfToday(db, tenantId, input.branchId),
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'discount_approval.requested',
      resourceType: 'discount_approval',
      resourceId: row!.id,
      branchId: input.branchId,
      reason: input.reason,
      changes: { patientId: input.patientId, maxAmountMinor: input.maxAmountMinor },
    });
    return (await this.describe(db, [row!]))[0]!;
  }

  /** Approves or rejects a pending request; nobody decides their own request. */
  async decide(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: DecideDiscountApprovalInput,
  ): Promise<DiscountApproval> {
    const [row] = await db.select().from(discountApprovals).where(eq(discountApprovals.id, id)).for('update');
    if (!row) throw Errors.notFound('Discount approval');
    await this.charges.assertBranch(db, row.branchId, 'discount:approve');
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status !== 'pending') throw Errors.invalidTransition('This request was already decided.');
    if (row.validUntil <= new Date()) throw Errors.invalidTransition('This request has expired.');
    if (row.requestedBy === actorId())
      throw Errors.invalidTransition(
        'Another person must decide your own request. You can give the discount directly.',
      );
    const now = new Date();
    const [after] = await db
      .update(discountApprovals)
      .set({
        status: input.decision === 'approve' ? 'approved' : 'rejected',
        decidedAt: now,
        decidedBy: actorId(),
        decisionNote: input.note ?? null,
        version: sql`${discountApprovals.version} + 1`,
        updatedAt: now,
        updatedBy: actorId(),
      })
      .where(and(eq(discountApprovals.id, id), eq(discountApprovals.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: input.decision === 'approve' ? 'discount_approval.approved' : 'discount_approval.rejected',
      resourceType: 'discount_approval',
      resourceId: id,
      branchId: row.branchId,
      ...(input.note ? { reason: input.note } : {}),
      changes: { maxAmountMinor: row.maxAmountMinor },
    });
    return (await this.describe(db, [after]))[0]!;
  }
}
