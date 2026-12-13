import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { SettingsService } from '../../../platform/settings';
import { CashDay } from '../../billing';
import {
  admissionEvents,
  AdmissionEventKind,
  AdmissionRow,
  admissions,
  wards,
} from '../infrastructure/schema';
import { actorId, IpdSource } from './ipd-source';

export const OPEN_STATUSES = ['admitted', 'discharge_initiated'] as const;
export const isOpenAdmission = (a: AdmissionRow) => (OPEN_STATUSES as readonly string[]).includes(a.status);

/**
 * Access to an admission for the Phase 14B services (nursing, medication, ward supply): checked at the department of
 * care, so department-scoped nurses see their patients (as in AdmissionsService).
 */
@Injectable()
export class AdmissionAccess {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly source: IpdSource,
    private readonly settings: SettingsService,
    private readonly cashDay: CashDay,
  ) {}

  async load(db: Db, id: string, permission: string, lock = false): Promise<AdmissionRow> {
    const q = db.select().from(admissions).where(eq(admissions.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw Errors.notFound('Admission');
    const e = await this.source.encounter(db, row.encounterId);
    const c = e?.departmentId
      ? await this.access.chain(db, 'department', e.departmentId)
      : await this.access.chain(db, 'branch', row.branchId);
    if (!c) throw Errors.notFound('Admission');
    this.access.assert(permission, c, 'Admission');
    return row;
  }

  /** An admission that is still open (admitted or being discharged). */
  async open(db: Db, id: string, permission: string, lock = false): Promise<AdmissionRow> {
    const a = await this.load(db, id, permission, lock);
    if (!isOpenAdmission(a)) throw Errors.invalidTransition('This admission is closed.');
    return a;
  }

  /** A ward the caller may act on, checked at its department or else its branch. */
  async ward(db: Db, id: string, permission: string) {
    const [w] = await db.select().from(wards).where(eq(wards.id, id));
    if (!w) throw Errors.notFound('Ward');
    const c = w.departmentId
      ? await this.access.chain(db, 'department', w.departmentId)
      : await this.access.chain(db, 'branch', w.branchId);
    if (!c) throw Errors.notFound('Ward');
    this.access.assert(permission, c, 'Ward');
    return w;
  }

  timeZone(db: Db, tenantId: string, branchId: string): Promise<string> {
    return this.cashDay.timeZone(db, tenantId, branchId);
  }

  lateEntryMinutes(db: Db, tenantId: string, branchId: string): Promise<number> {
    return this.settings.value<number>(db, tenantId, 'nursing.lateEntryMinutes', {
      scopeType: 'branch',
      scopeId: branchId,
    });
  }

  /** Adds an event to the admission's history and the audit log. */
  async event(
    db: Db,
    tenantId: string,
    a: AdmissionRow,
    kind: AdmissionEventKind,
    details: Record<string, unknown>,
    reason?: string,
  ) {
    await db.insert(admissionEvents).values({
      id: newId(),
      tenantId,
      admissionId: a.id,
      kind,
      details,
      reason: reason ?? null,
      createdBy: actorId(),
    });
    await this.audit.record(db, {
      tenantId,
      action: `admission.${kind}`,
      resourceType: 'admission',
      resourceId: a.id,
      branchId: a.branchId,
      changes: { number: a.number, ...details },
      reason,
    });
  }

  /** Validates the time an entry describes: not in the future, not before the admission (NU-02). */
  assertActualAt(a: AdmissionRow, at: Date, now: Date, field = 'actualAt') {
    if (at.getTime() > now.getTime() + 5 * 60_000)
      throw Errors.validation([{ field, code: 'future', message: 'The time cannot be in the future.' }]);
    if (at < a.admittedAt)
      throw Errors.validation([
        { field, code: 'before_admission', message: 'The time is before the admission.' },
      ]);
  }
}
