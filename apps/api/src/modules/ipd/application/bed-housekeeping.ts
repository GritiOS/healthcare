import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import type { Db } from '../../../platform/database';
import { BedRow, beds } from '../infrastructure/schema';
import { actorId } from './ipd-source';

/** A bed that needs cleaning or has been cleaned. */
export interface BedEvent {
  tenantId: string;
  bedId: string;
  wardId: string;
  branchId: string;
}

export interface BedHousekeepingListener {
  /** The bed went to `cleaning` (a patient or emergency case left it). */
  cleaning(db: Db, bed: BedEvent): Promise<void>;
  /** The bed was marked clean from the bed board. */
  cleaned(db: Db, bed: BedEvent): Promise<void>;
}

/**
 * The bed-cleaning hook (R15-46): the housekeeping module registers here, so IPD needs no import of it. A bed left by
 * a patient creates a cleaning task; a bed marked clean on the bed board closes it; a task done marks the bed clean.
 */
@Injectable()
export class BedHousekeeping {
  private readonly listeners: BedHousekeepingListener[] = [];

  constructor(private readonly audit: AuditService) {}

  register(listener: BedHousekeepingListener): void {
    this.listeners.push(listener);
  }

  private event(bed: BedRow): BedEvent {
    return { tenantId: bed.tenantId, bedId: bed.id, wardId: bed.wardId, branchId: bed.branchId };
  }

  async cleaning(db: Db, bed: BedRow): Promise<void> {
    for (const l of this.listeners) await l.cleaning(db, this.event(bed));
  }

  async cleaned(db: Db, bed: BedRow): Promise<void> {
    for (const l of this.listeners) await l.cleaned(db, this.event(bed));
  }

  /**
   * Marks a bed in `cleaning` available when its housekeeping task is done. The caller has checked the housekeeping
   * permission; a bed no longer in cleaning (already cleaned on the board, or blocked) is left as it is.
   */
  async markClean(db: Db, bedId: string): Promise<boolean> {
    const [after] = await db
      .update(beds)
      .set({
        status: 'available',
        statusChangedAt: new Date(),
        version: sql`${beds.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(beds.id, bedId), eq(beds.status, 'cleaning')))
      .returning();
    if (!after) return false;
    await this.audit.record(db, {
      tenantId: after.tenantId,
      action: 'bed.cleaned',
      resourceType: 'bed',
      resourceId: after.id,
      branchId: after.branchId,
    });
    return true;
  }
}
