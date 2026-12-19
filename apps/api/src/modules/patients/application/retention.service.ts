import { Injectable } from '@nestjs/common';
import type { RetentionDue } from '@hms/contracts';
import { eq, sql, SQL } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import type { Db } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { SettingsService } from '../../../platform/settings';
import { patients } from '../infrastructure/schema';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
type Periods = RetentionDue['periods'];

/**
 * R16-23: retention periods per kind of record are the organization's own settings (none shipped). Patients whose
 * records have passed their period are listed for archiving; a legal hold (Phase 14C) stops archiving; archiving
 * moves a patient out of everyday lists and deletes nothing (EN-03).
 */
@Injectable()
export class RetentionService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
  ) {}

  async periods(db: Db, tenantId: string): Promise<Periods> {
    const scope = { scopeType: 'organization' as const, scopeId: tenantId };
    const [outpatientYears, inpatientYears, medicoLegalYears] = await Promise.all(
      ['retention.outpatientYears', 'retention.inpatientYears', 'retention.medicoLegalYears'].map((k) =>
        this.settings.value<number>(db, tenantId, k, scope),
      ),
    );
    return {
      outpatientYears: outpatientYears!,
      inpatientYears: inpatientYears!,
      medicoLegalYears: medicoLegalYears!,
    };
  }

  /** Patients the caller covers with `retention:manage`, by their registration branch. */
  private async scope(db: Db): Promise<SQL> {
    const filter = await this.access.listFilter(db, 'retention:manage');
    if (filter.all) return sql`true`;
    const branches = `{${[...filter.branchIds].join(',')}}`;
    const hospitals = `{${[...filter.hospitalIds].join(',')}}`;
    return sql`(pt.registration_branch_id = ANY(${branches}::uuid[])
                OR pt.registration_branch_id IN (SELECT id FROM app.branches WHERE hospital_id = ANY(${hospitals}::uuid[])))`;
  }

  /**
   * The longest period that applies wins: the outpatient period for everyone, the inpatient period after an admission,
   * the medico-legal period after a medico-legal case. A period of 0 keeps the records without limit.
   */
  private async candidates(db: Db, tenantId: string, where: SQL, limit: number) {
    const p = await this.periods(db, tenantId);
    const tz = await this.settings.value<string>(db, tenantId, 'general.timeZone', {
      scopeType: 'organization',
      scopeId: tenantId,
    });
    const today = sql`(now() AT TIME ZONE ${tz})::date`;
    const r = await db.execute<{
      id: string;
      uhid: string;
      name: string;
      kind: 'outpatient' | 'inpatient' | 'medico_legal';
      last: string;
      due: string | null;
      hold: boolean;
    }>(sql`
      WITH p AS (
        SELECT pt.id, pt.uhid, pt.name, pt.legal_hold_at IS NOT NULL AS hold,
               greatest((pt.created_at AT TIME ZONE ${tz})::date,
                        coalesce((SELECT max(e.service_date) FROM app.encounters e WHERE e.patient_id = pt.id),
                                 (pt.created_at AT TIME ZONE ${tz})::date)) AS last,
               EXISTS (SELECT 1 FROM app.admissions a WHERE a.patient_id = pt.id AND a.status <> 'cancelled') AS ip,
               EXISTS (SELECT 1 FROM app.emergency_cases c WHERE c.patient_id = pt.id AND c.is_mlc) AS mlc
          FROM app.patients pt
         WHERE pt.status <> 'merged' AND pt.archived_at IS NULL AND ${where}),
      y AS (
        SELECT p.*, CASE WHEN ${p.outpatientYears}::int = 0 OR (p.ip AND ${p.inpatientYears}::int = 0)
                           OR (p.mlc AND ${p.medicoLegalYears}::int = 0) THEN NULL
                         ELSE greatest(${p.outpatientYears}::int, CASE WHEN p.ip THEN ${p.inpatientYears}::int ELSE 0 END,
                                       CASE WHEN p.mlc THEN ${p.medicoLegalYears}::int ELSE 0 END) END AS years
          FROM p)
      SELECT id::text, uhid, name, CASE WHEN mlc THEN 'medico_legal' WHEN ip THEN 'inpatient' ELSE 'outpatient' END AS kind,
             last::text AS last, (last + make_interval(years => years))::date::text AS due, hold
        FROM y
       WHERE years IS NOT NULL AND (last + make_interval(years => years))::date <= ${today}
       ORDER BY due, uhid LIMIT ${limit}`);
    return { periods: p, rows: r.rows };
  }

  async due(db: Db, tenantId: string): Promise<RetentionDue> {
    const { periods, rows } = await this.candidates(db, tenantId, await this.scope(db), 500);
    return {
      periods,
      data: rows.map((x) => ({
        patientId: x.id,
        uhid: x.uhid,
        name: x.name,
        kind: x.kind,
        lastActivity: x.last,
        dueSince: x.due!,
        legalHold: x.hold,
      })),
    };
  }

  async archive(db: Db, tenantId: string, input: { patientIds: string[]; reason: string }) {
    const ids = [...new Set(input.patientIds)];
    const scope = await this.scope(db);
    const { rows } = await this.candidates(
      db,
      tenantId,
      sql`pt.id = ANY(${`{${ids.join(',')}}`}::uuid[]) AND ${scope}`,
      ids.length,
    );
    const due = new Map(rows.map((r) => [r.id, r]));
    const archived: string[] = [];
    const skipped: { patientId: string; reason: 'legal_hold' | 'not_due' | 'archived' | 'not_found' }[] = [];
    for (const id of ids) {
      const [p] = await db.select().from(patients).where(eq(patients.id, id)).for('update');
      if (!p || p.status === 'merged') skipped.push({ patientId: id, reason: 'not_found' });
      else if (p.archivedAt) skipped.push({ patientId: id, reason: 'archived' });
      else if (p.legalHoldAt) skipped.push({ patientId: id, reason: 'legal_hold' });
      else if (!due.has(id)) skipped.push({ patientId: id, reason: 'not_due' });
      else {
        await db
          .update(patients)
          .set({ archivedAt: new Date(), archivedBy: actorId(), archiveReason: input.reason })
          .where(eq(patients.id, id));
        await this.audit.record(db, {
          tenantId,
          action: 'patient.archived',
          resourceType: 'patient',
          resourceId: id,
          branchId: p.registrationBranchId,
          changes: { reason: input.reason, dueSince: due.get(id)!.due },
        });
        archived.push(id);
      }
    }
    return { archived, skipped };
  }

  async archivedList(db: Db) {
    const r = await db.execute<{
      id: string;
      uhid: string;
      name: string;
      archived_at: Date;
      reason: string;
    }>(sql`
      SELECT pt.id::text, pt.uhid, pt.name, pt.archived_at, pt.archive_reason AS reason FROM app.patients pt
       WHERE pt.archived_at IS NOT NULL AND ${await this.scope(db)}
       ORDER BY pt.archived_at DESC, pt.uhid LIMIT 500`);
    return {
      data: r.rows.map((x) => ({
        patientId: x.id,
        uhid: x.uhid,
        name: x.name,
        archivedAt: new Date(x.archived_at).toISOString(),
        reason: x.reason,
      })),
    };
  }

  /** Brings an archived patient back into everyday use. */
  async restore(db: Db, tenantId: string, id: string, reason: string) {
    const [inScope] = (
      await db.execute<{ id: string }>(
        sql`SELECT pt.id FROM app.patients pt WHERE pt.id = ${id}::uuid AND ${await this.scope(db)}`,
      )
    ).rows;
    const [p] = inScope ? await db.select().from(patients).where(eq(patients.id, id)).for('update') : [];
    if (!p) throw Errors.notFound('Patient');
    if (!p.archivedAt) throw Errors.invalidTransition('This record is not archived.');
    await db
      .update(patients)
      .set({ archivedAt: null, archivedBy: null, archiveReason: null })
      .where(eq(patients.id, id));
    await this.audit.record(db, {
      tenantId,
      action: 'patient.restored',
      resourceType: 'patient',
      resourceId: id,
      branchId: p.registrationBranchId,
      changes: { reason },
    });
    return { patientId: id };
  }
}
