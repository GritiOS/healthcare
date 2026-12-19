import { Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  extAppointmentPageSchema,
  extAppointmentSchema,
  extBillPageSchema,
  extBookAppointmentSchema,
  extListQuerySchema,
  extPatientPageSchema,
  extVisitPageSchema,
} from '@hms/contracts';
import { sql, SQL } from 'drizzle-orm';
import { z } from 'zod';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { ApiContract, Errors, Public, ZBody, ZQuery } from '../../../platform/http';
import { AppointmentsService } from '../../appointments';
import { ApiKeyGuard, RequireScope } from '../application/api-clients.service';

type ListQuery = z.infer<typeof extListQuerySchema>;
type Row = Record<string, unknown>;
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const cursorOf = (r: Row) => Buffer.from(`${iso(r.updated_at)}|${r.id}`).toString('base64url');
function after(q: ListQuery): SQL {
  const parts: SQL[] = [];
  if (q.updatedSince) parts.push(sql`t.updated_at > ${q.updatedSince}::timestamptz`);
  if (q.cursor) {
    const [at, id] = Buffer.from(q.cursor, 'base64url').toString('utf8').split('|');
    if (!at || !id || Number.isNaN(Date.parse(at)) || !/^[0-9a-f-]{36}$/.test(id))
      throw Errors.validation([{ field: 'cursor', code: 'invalid', message: 'Unknown cursor.' }]);
    parts.push(sql`(t.updated_at, t.id) > (${at}::timestamptz, ${id}::uuid)`);
  }
  return parts.length ? sql.join(parts, sql` AND `) : sql`true`;
}

/**
 * External API v1 (R16-31): a small, versioned subset for other systems, authenticated by API key. Lists are
 * ordered by last change and paged with a cursor; `updatedSince` gives changes since a moment.
 */
@ApiTags('External API v1')
@ApiBearerAuth()
@Public()
@UseGuards(ApiKeyGuard)
@Controller('api/ext/v1')
export class ExternalApiController {
  constructor(
    private readonly db: DatabaseService,
    private readonly appointments: AppointmentsService,
  ) {}

  private tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => fn(db, tenantId));
  }

  private async page(db: Db, q: ListQuery, from: SQL, map: (r: Row) => unknown) {
    const r = await db.execute<Row>(
      sql`${from} AND ${after(q)} ORDER BY t.updated_at, t.id LIMIT ${q.limit + 1}`,
    );
    const rows = r.rows.slice(0, q.limit);
    return {
      data: rows.map(map),
      nextCursor: r.rows.length > q.limit ? cursorOf(rows[rows.length - 1]!) : null,
    };
  }

  @Get('patients')
  @RequireScope('patients:read')
  @ApiContract({
    summary: 'Patients (merged and archived records left out)',
    query: extListQuerySchema,
    response: extPatientPageSchema,
  })
  patients(@ZQuery(extListQuerySchema) q: ListQuery) {
    return this.tx((db) =>
      this.page(
        db,
        q,
        sql`SELECT t.id::text, t.uhid, t.name, t.sex, t.birth_date::text AS birth_date, t.mobile, t.created_at, t.updated_at
              FROM app.patients t WHERE t.status <> 'merged' AND t.archived_at IS NULL`,
        (r) => ({
          id: r.id,
          uhid: r.uhid,
          name: r.name,
          sex: r.sex,
          birthDate: r.birth_date ?? null,
          mobile: r.mobile ?? null,
          registeredAt: iso(r.created_at),
        }),
      ),
    );
  }

  @Get('appointments')
  @RequireScope('appointments:read')
  @ApiContract({ summary: 'Appointments', query: extListQuerySchema, response: extAppointmentPageSchema })
  listAppointments(@ZQuery(extListQuerySchema) q: ListQuery) {
    return this.tx((db) =>
      this.page(
        db,
        q,
        sql`SELECT t.id::text, t.patient_id::text, t.doctor_membership_id::text AS doctor_id, t.branch_id::text,
                   t.starts_at, t.ends_at, t.status, t.updated_at FROM app.appointments t WHERE true`,
        (r) => ({
          id: r.id,
          patientId: r.patient_id ?? null,
          doctorId: r.doctor_id,
          branchId: r.branch_id,
          startsAt: iso(r.starts_at),
          endsAt: iso(r.ends_at),
          status: r.status,
        }),
      ),
    );
  }

  @Post('appointments')
  @RequireScope('appointments:write')
  @ApiContract({
    summary: 'Book an appointment in a free slot (the booking rules of the desk apply)',
    body: extBookAppointmentSchema,
    response: extAppointmentSchema,
    status: 201,
  })
  book(@ZBody(extBookAppointmentSchema) body: z.infer<typeof extBookAppointmentSchema>) {
    return this.tx(async (db, tenantId) => {
      const a = await this.appointments.book(db, tenantId, {
        branchId: body.branchId,
        doctorId: body.doctorId,
        patientId: body.patientId,
        startsAt: body.startsAt,
        visitTypeId: body.visitTypeId,
        notes: body.notes,
        source: 'phone',
      });
      return {
        id: a.id,
        patientId: a.patient?.id ?? null,
        doctorId: a.doctor.id,
        branchId: a.branch.id,
        startsAt: a.startsAt,
        endsAt: a.endsAt,
        status: a.status,
      };
    });
  }

  @Get('visits')
  @RequireScope('visits:read')
  @ApiContract({
    summary: 'Visits (OPD, direct, inpatient, emergency)',
    query: extListQuerySchema,
    response: extVisitPageSchema,
  })
  visits(@ZQuery(extListQuerySchema) q: ListQuery) {
    return this.tx((db) =>
      this.page(
        db,
        q,
        sql`SELECT t.id::text, t.number, t.type, t.patient_id::text, t.branch_id::text, t.service_date::text AS service_date,
                   t.status, t.updated_at FROM app.encounters t WHERE true`,
        (r) => ({
          id: r.id,
          number: r.number,
          type: r.type,
          patientId: r.patient_id,
          branchId: r.branch_id,
          serviceDate: r.service_date,
          status: r.status,
        }),
      ),
    );
  }

  @Get('bills')
  @RequireScope('bills:read')
  @ApiContract({
    summary: 'Issued and cancelled bills (drafts left out)',
    query: extListQuerySchema,
    response: extBillPageSchema,
  })
  bills(@ZQuery(extListQuerySchema) q: ListQuery) {
    return this.tx((db) =>
      this.page(
        db,
        q,
        sql`SELECT t.id::text, t.number, t.patient_id::text, t.branch_id::text, t.issued_at, t.total_minor, t.paid_minor,
                   t.status, t.updated_at FROM app.bills t WHERE t.issued_at IS NOT NULL`,
        (r) => ({
          id: r.id,
          number: r.number,
          patientId: r.patient_id,
          branchId: r.branch_id,
          issuedAt: iso(r.issued_at),
          totalMinor: Number(r.total_minor),
          paidMinor: Number(r.paid_minor),
          status: r.status,
        }),
      ),
    );
  }
}
