import { Injectable } from '@nestjs/common';
import type { Modality } from '@hms/contracts';
import { createModalitySchema, updateModalitySchema } from '@hms/contracts';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { ModalityRow, modalities } from '../infrastructure/schema';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;

export const toModality = (r: ModalityRow): Modality => ({
  id: r.id,
  branchId: r.branchId,
  code: r.code,
  name: r.name,
  modalityType: r.modalityType,
  slotMinutes: r.slotMinutes,
  isActive: r.isActive,
  version: r.version,
});

/** Rooms and machines of a branch on which radiology orders are booked (R12-11). */
@Injectable()
export class ModalitiesService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  private async assertBranch(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert(permission, chain, 'Branch');
  }

  async list(db: Db, branchId?: string) {
    const rows = await db
      .select()
      .from(modalities)
      .where(branchId ? eq(modalities.branchId, branchId) : undefined)
      .orderBy(asc(modalities.name));
    return { data: rows.map(toModality) };
  }

  async load(db: Db, id: string): Promise<ModalityRow> {
    const [row] = await db.select().from(modalities).where(eq(modalities.id, id));
    if (!row) throw Errors.notFound('Modality');
    return row;
  }

  async create(db: Db, tenantId: string, input: z.infer<typeof createModalitySchema>) {
    await this.assertBranch(db, input.branchId, 'investigation_definition:edit');
    const actor = actorId();
    try {
      const [row] = await db
        .insert(modalities)
        .values({ id: newId(), tenantId, ...input, createdBy: actor, updatedBy: actor })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'modality.created',
        resourceType: 'modality',
        resourceId: row!.id,
        branchId: input.branchId,
        changes: { code: input.code, name: input.name },
      });
      return toModality(row!);
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('A modality with this code exists at the branch.', { code: 'duplicate_code' });
      throw e;
    }
  }

  async update(
    db: Db,
    tenantId: string,
    id: string,
    input: z.infer<typeof updateModalitySchema>,
    expected: number,
  ) {
    const row = await this.load(db, id);
    await this.assertBranch(db, row.branchId, 'investigation_definition:edit');
    const [after] = await db
      .update(modalities)
      .set({ ...input, version: sql`${modalities.version} + 1`, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(modalities.id, id), eq(modalities.version, expected)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'modality.updated',
      resourceType: 'modality',
      resourceId: id,
      branchId: row.branchId,
      changes: input,
    });
    return toModality(after);
  }
}
