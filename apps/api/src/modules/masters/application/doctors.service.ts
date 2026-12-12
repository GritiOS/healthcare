import { Injectable } from '@nestjs/common';
import type { Doctor, PutDoctorProfileInput } from '@hms/contracts';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { StaffDirectory } from '../../access';
import { AuditService, diffChanges } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { doctorDepartments, doctorProfiles, doctorSpecialties, specialties } from '../infrastructure/schema';
import { SchedulesService } from './schedules.service';

/**
 * Doctor profiles: registration, specialties, departments and consultation length for members flagged as
 * prescribers. Staff identity stays in the access module.
 */
@Injectable()
export class DoctorsService {
  constructor(
    private readonly staff: StaffDirectory,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly schedules: SchedulesService,
  ) {}

  async list(
    db: Db,
    q: { specialtyId?: string; departmentId?: string; branchId?: string; search?: string },
  ): Promise<Doctor[]> {
    let ids: string[] | undefined;
    const narrow = (next: string[]) => (ids = ids ? ids.filter((id) => next.includes(id)) : next);
    if (q.specialtyId)
      narrow(
        (
          await db.select().from(doctorSpecialties).where(eq(doctorSpecialties.specialtyId, q.specialtyId))
        ).map((r) => r.membershipId),
      );
    if (q.departmentId)
      narrow(
        (
          await db.select().from(doctorDepartments).where(eq(doctorDepartments.departmentId, q.departmentId))
        ).map((r) => r.membershipId),
      );
    if (q.branchId)
      narrow(
        (
          await db.execute<{ membership_id: string }>(
            sql`SELECT DISTINCT dd.membership_id FROM app.doctor_departments dd
                JOIN app.departments d ON d.id = dd.department_id WHERE d.branch_id = ${q.branchId}`,
          )
        ).rows.map((r) => r.membership_id),
      );
    const members = await this.staff.prescribers(db, { ids, search: q.search });
    return this.describe(db, members);
  }

  async get(db: Db, membershipId: string): Promise<Doctor> {
    const member = await this.staff.member(db, membershipId);
    if (!member?.isPrescriber) throw Errors.notFound('Doctor');
    return (await this.describe(db, [member]))[0]!;
  }

  private async describe(
    db: Db,
    members: {
      membershipId: string;
      name: string;
      email: string;
      status: string;
      designation: string | null;
    }[],
  ): Promise<Doctor[]> {
    const ids = members.map((m) => m.membershipId);
    if (!ids.length) return [];
    const [profiles, specs, depts] = await Promise.all([
      db.select().from(doctorProfiles).where(inArray(doctorProfiles.membershipId, ids)),
      db.select().from(doctorSpecialties).where(inArray(doctorSpecialties.membershipId, ids)),
      db.select().from(doctorDepartments).where(inArray(doctorDepartments.membershipId, ids)),
    ]);
    const byId = new Map(profiles.map((p) => [p.membershipId, p]));
    return members.map((m) => {
      const p = byId.get(m.membershipId);
      return {
        membershipId: m.membershipId,
        name: m.name,
        email: m.email,
        status: m.status,
        designation: m.designation,
        profile: p
          ? {
              registrationCouncil: p.registrationCouncil,
              registrationNumber: p.registrationNumber,
              qualifications: p.qualifications,
              primarySpecialtyId: p.primarySpecialtyId,
              specialtyIds: specs.filter((s) => s.membershipId === m.membershipId).map((s) => s.specialtyId),
              departmentIds: depts
                .filter((d) => d.membershipId === m.membershipId)
                .map((d) => d.departmentId),
              consultationMinutes: p.consultationMinutes,
              onlineBooking: p.onlineBooking,
              version: p.version,
            }
          : null,
      };
    });
  }

  /** user:edit organization-wide, or over every department the doctor is (or was) attached to. */
  private async assertCanEdit(db: Db, departmentIds: string[]) {
    const tenantId = RequestContextStore.requireTenantId();
    if (this.access.covers('user:edit', { organizationId: tenantId })) return;
    if (!departmentIds.length) throw Errors.permissionDenied();
    for (const id of departmentIds) {
      const chain = await this.access.chain(db, 'department', id);
      if (!chain) throw Errors.notFound('Department');
      this.access.assert('user:edit', chain, 'Doctor');
    }
  }

  async putProfile(
    db: Db,
    tenantId: string,
    membershipId: string,
    input: PutDoctorProfileInput,
    expectedVersion?: number,
  ) {
    const member = await this.staff.member(db, membershipId);
    if (!member) throw Errors.notFound('Staff member');
    if (!member.isPrescriber)
      throw Errors.invalidTransition(
        'Only staff marked as prescribers can have a doctor profile. Mark them as a prescriber first.',
      );
    const specialtyIds = [
      ...new Set([...(input.primarySpecialtyId ? [input.primarySpecialtyId] : []), ...input.specialtyIds]),
    ];
    const departmentIds = [...new Set(input.departmentIds)];
    const [before] = await db
      .select()
      .from(doctorProfiles)
      .where(eq(doctorProfiles.membershipId, membershipId));
    const beforeDepts = (
      await db.select().from(doctorDepartments).where(eq(doctorDepartments.membershipId, membershipId))
    ).map((d) => d.departmentId);
    await this.assertCanEdit(db, [...new Set([...beforeDepts, ...departmentIds])]);
    if (before && expectedVersion !== undefined && before.version !== expectedVersion)
      throw Errors.versionMismatch();

    if (specialtyIds.length) {
      const found = await db
        .select({ id: specialties.id, isActive: specialties.isActive })
        .from(specialties)
        .where(inArray(specialties.id, specialtyIds));
      const bad = specialtyIds.findIndex((id) => !found.find((f) => f.id === id)?.isActive);
      if (bad >= 0) {
        const id = specialtyIds[bad]!;
        const field =
          id === input.primarySpecialtyId
            ? 'primarySpecialtyId'
            : `specialtyIds.${input.specialtyIds.indexOf(id)}`;
        throw Errors.validation([{ field, code: 'not_found', message: 'Specialty not found or inactive.' }]);
      }
    }
    if (departmentIds.length) {
      const found = (
        await db.execute<{ id: string; is_active: boolean }>(
          sql`SELECT id, is_active FROM app.departments WHERE id IN (${sql.join(
            departmentIds.map((id) => sql`${id}`),
            sql`, `,
          )})`,
        )
      ).rows;
      const bad = input.departmentIds.findIndex((id) => !found.find((f) => f.id === id)?.is_active);
      if (bad >= 0)
        throw Errors.validation([
          { field: `departmentIds.${bad}`, code: 'not_found', message: 'Department not found or inactive.' },
        ]);
    }

    const actor = RequestContextStore.get()?.actor?.id ?? null;
    const values = {
      registrationCouncil: input.registrationCouncil ?? null,
      registrationNumber: input.registrationNumber ?? null,
      qualifications: input.qualifications ?? null,
      primarySpecialtyId: input.primarySpecialtyId ?? null,
      consultationMinutes: input.consultationMinutes,
      onlineBooking: input.onlineBooking,
    };
    let after;
    if (before) {
      [after] = await db
        .update(doctorProfiles)
        .set({
          ...values,
          version: sql`${doctorProfiles.version} + 1`,
          updatedAt: new Date(),
          updatedBy: actor,
        })
        .where(and(eq(doctorProfiles.id, before.id), eq(doctorProfiles.version, before.version)))
        .returning();
      if (!after) throw Errors.versionMismatch();
    } else {
      [after] = await db
        .insert(doctorProfiles)
        .values({ id: newId(), tenantId, membershipId, ...values, createdBy: actor, updatedBy: actor })
        .returning();
    }
    await db.delete(doctorSpecialties).where(eq(doctorSpecialties.membershipId, membershipId));
    if (specialtyIds.length)
      await db
        .insert(doctorSpecialties)
        .values(specialtyIds.map((specialtyId) => ({ tenantId, membershipId, specialtyId })));
    await db.delete(doctorDepartments).where(eq(doctorDepartments.membershipId, membershipId));
    if (departmentIds.length)
      await db
        .insert(doctorDepartments)
        .values(departmentIds.map((departmentId) => ({ tenantId, membershipId, departmentId })));
    await this.audit.record(db, {
      tenantId,
      action: before ? 'doctor_profile.updated' : 'doctor_profile.created',
      resourceType: 'membership',
      resourceId: membershipId,
      changes: {
        ...(before
          ? diffChanges(before, after!, [
              'registrationCouncil',
              'registrationNumber',
              'qualifications',
              'primarySpecialtyId',
              'consultationMinutes',
              'onlineBooking',
            ])
          : {}),
        departmentIds: { from: beforeDepts, to: departmentIds },
      },
    });
    return this.get(db, membershipId);
  }

  async getAvailability(db: Db, membershipId: string) {
    await this.get(db, membershipId);
    return this.schedules.getAvailability(db, membershipId);
  }

  async putAvailability(
    db: Db,
    tenantId: string,
    membershipId: string,
    input: Parameters<SchedulesService['putAvailability']>[3],
  ) {
    await this.get(db, membershipId);
    return this.schedules.putAvailability(db, tenantId, membershipId, input);
  }
}
