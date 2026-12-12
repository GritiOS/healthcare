import { Injectable } from '@nestjs/common';
import type { CreateWaitlistInput, WaitlistEntry } from '@hms/contracts';
import { and, asc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { PatientsService } from '../../patients';
import { waitlistEntries, WaitlistRow } from '../infrastructure/schema';
import { ScheduleSource } from './schedule-source';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;

/** Waitlist per doctor or department (scope item 5): free slots show matching entries; booking closes them. */
@Injectable()
export class WaitlistService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly source: ScheduleSource,
    private readonly patients: PatientsService,
  ) {}

  private async assertBranch(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain)
      throw Errors.validation([{ field: 'branchId', code: 'not_found', message: 'Branch not found.' }]);
    this.access.assert(permission, chain, 'Branch');
  }

  private async describe(db: Db, rows: WaitlistRow[]): Promise<WaitlistEntry[]> {
    const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];
    const [doctors, departments, patients] = await Promise.all([
      this.source.doctors(db, uniq(rows.map((r) => r.doctorMembershipId))),
      this.source.departmentNames(db, uniq(rows.map((r) => r.departmentId))),
      this.source.patients(db, uniq(rows.map((r) => r.patientId))),
    ]);
    return rows.map((r) => {
      const p = patients.get(r.patientId);
      return {
        id: r.id,
        branchId: r.branchId,
        doctor: r.doctorMembershipId
          ? { id: r.doctorMembershipId, name: doctors.get(r.doctorMembershipId)?.name ?? '' }
          : null,
        department: r.departmentId
          ? { id: r.departmentId, name: departments.get(r.departmentId) ?? '' }
          : null,
        patient: { id: r.patientId, name: p?.name ?? '', uhid: p?.uhid ?? '', mobile: p?.mobile ?? null },
        earliestDate: r.earliestDate,
        latestDate: r.latestDate,
        notes: r.notes,
        status: r.status,
        appointmentId: r.appointmentId,
        closeReason: r.closeReason,
        createdAt: r.createdAt.toISOString(),
        version: r.version,
      };
    });
  }

  async create(db: Db, tenantId: string, input: CreateWaitlistInput): Promise<WaitlistEntry> {
    await this.assertBranch(db, input.branchId, 'appointment:book');
    await this.patients.loadActive(db, input.patientId);
    if (input.doctorId) {
      const d = await this.source.doctor(db, input.doctorId);
      if (!d?.isPrescriber)
        throw Errors.validation([{ field: 'doctorId', code: 'not_found', message: 'Doctor not found.' }]);
    }
    if (input.departmentId && !(await this.source.departmentNames(db, [input.departmentId])).size)
      throw Errors.validation([
        { field: 'departmentId', code: 'not_found', message: 'Department not found.' },
      ]);
    const actor = actorId();
    const [row] = await db
      .insert(waitlistEntries)
      .values({
        id: newId(),
        tenantId,
        branchId: input.branchId,
        doctorMembershipId: input.doctorId ?? null,
        departmentId: input.departmentId ?? null,
        patientId: input.patientId,
        earliestDate: input.earliestDate,
        latestDate: input.latestDate,
        notes: input.notes ?? null,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'waitlist.added',
      resourceType: 'waitlist_entry',
      resourceId: row!.id,
      branchId: input.branchId,
      changes: { patientId: input.patientId, doctorId: input.doctorId, departmentId: input.departmentId },
    });
    return (await this.describe(db, [row!]))[0]!;
  }

  async list(
    db: Db,
    q: { branchId: string; status: WaitlistRow['status']; doctorId?: string; date?: string },
  ) {
    await this.assertBranch(db, q.branchId, 'appointment:view');
    // A doctor's matches include entries for the doctor's departments (any doctor of the department).
    const departments = q.doctorId ? await this.source.doctorDepartments(db, q.doctorId) : [];
    const rows = await db
      .select()
      .from(waitlistEntries)
      .where(
        and(
          eq(waitlistEntries.branchId, q.branchId),
          eq(waitlistEntries.status, q.status),
          q.doctorId
            ? or(
                eq(waitlistEntries.doctorMembershipId, q.doctorId),
                departments.length
                  ? and(
                      isNull(waitlistEntries.doctorMembershipId),
                      inArray(waitlistEntries.departmentId, departments),
                    )
                  : undefined,
              )
            : undefined,
          q.date ? lte(waitlistEntries.earliestDate, q.date) : undefined,
          q.date ? gte(waitlistEntries.latestDate, q.date) : undefined,
        ),
      )
      .orderBy(asc(waitlistEntries.createdAt))
      .limit(500);
    return { data: await this.describe(db, rows) };
  }

  async cancel(db: Db, tenantId: string, id: string, version: number, reason: string) {
    const [row] = await db.select().from(waitlistEntries).where(eq(waitlistEntries.id, id));
    if (!row) throw Errors.notFound('Waitlist entry');
    await this.assertBranch(db, row.branchId, 'appointment:book');
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status !== 'waiting') throw Errors.invalidTransition('This waitlist entry is already closed.');
    const [after] = await db
      .update(waitlistEntries)
      .set({
        status: 'cancelled',
        closeReason: reason,
        version: sql`${waitlistEntries.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(waitlistEntries.id, id), eq(waitlistEntries.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'waitlist.cancelled',
      resourceType: 'waitlist_entry',
      resourceId: id,
      branchId: row.branchId,
      reason,
    });
    return (await this.describe(db, [after]))[0]!;
  }
}
