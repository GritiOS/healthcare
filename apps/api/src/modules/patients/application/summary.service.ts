import { Injectable } from '@nestjs/common';
import type { ClinicalSummary, SummaryKind } from '@hms/contracts';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { AuditService, diffChanges } from '../../../platform/audit';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { patientAllergies, patientHistory, patientMedications, patients } from '../infrastructure/schema';
import { PatientsService } from './patients.service';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;

const TABLES = {
  allergies: patientAllergies,
  medications: patientMedications,
  history: patientHistory,
} as const;
type Table = (typeof TABLES)[SummaryKind];

const FIELDS: Record<SummaryKind, string[]> = {
  allergies: ['category', 'substance', 'medicineId', 'reaction', 'severity', 'note', 'status'],
  medications: ['name', 'medicineId', 'dose', 'frequency', 'route', 'startedOn', 'note', 'status'],
  history: ['category', 'description', 'codeSystem', 'code', 'onset', 'status'],
};
const SINGULAR: Record<SummaryKind, string> = {
  allergies: 'allergy',
  medications: 'medication',
  history: 'history',
};

type Row = Record<string, unknown> & {
  id: string;
  status: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  errorReason: string | null;
};

const toEntry = (r: Row) => {
  const { tenantId: _t, patientId: _p, updatedBy: _u, ...rest } = r;
  return { ...rest, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString() };
};

/**
 * Patient-level clinical summary (PT-06): allergy status, allergies, current medications and histories. Entries are
 * corrected by editing (audited) or marked entered-in-error with a reason; nothing is deleted. Free text with
 * optional coding — the product supplies no clinical content.
 */
@Injectable()
export class SummaryService {
  constructor(
    private readonly patients: PatientsService,
    private readonly audit: AuditService,
  ) {}

  async get(db: Db, patientId: string, includeErrored = false): Promise<ClinicalSummary> {
    const p = await this.patients.load(db, patientId);
    const read = (t: Table) =>
      db
        .select()
        .from(t)
        .where(and(eq(t.patientId, patientId), includeErrored ? undefined : ne(t.status, 'entered_in_error')))
        .orderBy(asc(t.createdAt)) as unknown as Promise<Row[]>;
    const [allergies, medications, history] = await Promise.all([
      read(patientAllergies),
      read(patientMedications),
      read(patientHistory),
    ]);
    return {
      allergyStatus: p.allergyStatus,
      version: p.version,
      allergies: allergies.map(toEntry),
      medications: medications.map(toEntry),
      history: history.map(toEntry),
    } as ClinicalSummary;
  }

  private async assertMedicine(db: Db, medicineId: unknown) {
    if (!medicineId) return;
    const r = await db.execute<{ is_active: boolean }>(
      sql`SELECT is_active FROM app.medicines WHERE id = ${medicineId as string}`,
    );
    if (!r.rows[0]?.is_active)
      throw Errors.validation([
        { field: 'medicineId', code: 'not_found', message: 'Medicine not found or inactive.' },
      ]);
  }

  private async activeAllergies(db: Db, patientId: string) {
    const r = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM app.patient_allergies WHERE patient_id = ${patientId} AND status = 'active'`,
    );
    return r.rows[0]!.n;
  }

  /** Keeps the allergy status consistent with the recorded allergies (PT-06). */
  private async syncAllergyStatus(db: Db, patientId: string) {
    if ((await this.activeAllergies(db, patientId)) > 0)
      await db
        .update(patients)
        .set({ allergyStatus: 'has_allergies' })
        .where(and(eq(patients.id, patientId), ne(patients.allergyStatus, 'has_allergies')));
  }

  private async bump(db: Db, patientId: string) {
    await db
      .update(patients)
      .set({ version: sql`${patients.version} + 1`, updatedAt: new Date(), updatedBy: actorId() })
      .where(eq(patients.id, patientId));
  }

  async setAllergyStatus(
    db: Db,
    tenantId: string,
    patientId: string,
    status: 'unknown' | 'none_known',
    expectedVersion: number,
  ) {
    const p = await this.patients.loadActive(db, patientId);
    if (p.version !== expectedVersion) throw Errors.versionMismatch();
    if ((await this.activeAllergies(db, patientId)) > 0)
      throw Errors.invalidTransition(
        'The patient has active allergies. Mark them inactive or entered in error before changing the status.',
      );
    await db.update(patients).set({ allergyStatus: status }).where(eq(patients.id, patientId));
    await this.bump(db, patientId);
    await this.audit.record(db, {
      tenantId,
      action: 'patient.allergy_status_changed',
      resourceType: 'patient',
      resourceId: patientId,
      branchId: p.registrationBranchId,
      changes: { allergyStatus: { from: p.allergyStatus, to: status } },
    });
    return this.get(db, patientId);
  }

  async add(db: Db, tenantId: string, patientId: string, kind: SummaryKind, input: Record<string, unknown>) {
    const p = await this.patients.loadActive(db, patientId);
    await this.assertMedicine(db, input.medicineId);
    const actor = actorId();
    const id = newId();
    await db
      .insert(TABLES[kind] as typeof patientAllergies)
      .values({ id, tenantId, patientId, ...input, createdBy: actor, updatedBy: actor } as never);
    if (kind === 'allergies') await this.syncAllergyStatus(db, patientId);
    await this.bump(db, patientId);
    await this.audit.record(db, {
      tenantId,
      action: `patient.${SINGULAR[kind]}_added`,
      resourceType: 'patient',
      resourceId: patientId,
      branchId: p.registrationBranchId,
      changes: { entryId: id, ...input },
    });
    return this.get(db, patientId);
  }

  private async entry(db: Db, kind: SummaryKind, patientId: string, entryId: string): Promise<Row> {
    const t = TABLES[kind];
    const [row] = (await db
      .select()
      .from(t)
      .where(and(eq(t.id, entryId), eq(t.patientId, patientId)))) as unknown as Row[];
    if (!row) throw Errors.notFound('Entry');
    if (row.status === 'entered_in_error')
      throw Errors.invalidTransition('Entries marked entered in error cannot be changed.');
    return row;
  }

  async update(
    db: Db,
    tenantId: string,
    patientId: string,
    kind: SummaryKind,
    entryId: string,
    input: Record<string, unknown>,
    expectedVersion: number,
  ) {
    const p = await this.patients.loadActive(db, patientId);
    const before = await this.entry(db, kind, patientId, entryId);
    if (before.version !== expectedVersion) throw Errors.versionMismatch();
    if (input.medicineId) await this.assertMedicine(db, input.medicineId);
    const t = TABLES[kind] as typeof patientAllergies;
    const [after] = (await db
      .update(t)
      .set({ ...input, version: sql`${t.version} + 1`, updatedAt: new Date(), updatedBy: actorId() } as never)
      .where(and(eq(t.id, entryId), eq(t.version, expectedVersion)))
      .returning()) as unknown as Row[];
    if (!after) throw Errors.versionMismatch();
    if (kind === 'allergies') await this.syncAllergyStatus(db, patientId);
    await this.bump(db, patientId);
    await this.audit.record(db, {
      tenantId,
      action: `patient.${SINGULAR[kind]}_updated`,
      resourceType: 'patient',
      resourceId: patientId,
      branchId: p.registrationBranchId,
      changes: { entryId, ...diffChanges(before, after!, FIELDS[kind]) },
    });
    return this.get(db, patientId);
  }

  async enteredInError(
    db: Db,
    tenantId: string,
    patientId: string,
    kind: SummaryKind,
    entryId: string,
    reason: string,
  ) {
    const p = await this.patients.loadActive(db, patientId);
    const before = await this.entry(db, kind, patientId, entryId);
    const t = TABLES[kind] as typeof patientAllergies;
    await db
      .update(t)
      .set({
        status: 'entered_in_error',
        errorReason: reason,
        version: sql`${t.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(eq(t.id, entryId));
    await this.bump(db, patientId);
    await this.audit.record(db, {
      tenantId,
      action: `patient.${SINGULAR[kind]}_entered_in_error`,
      resourceType: 'patient',
      resourceId: patientId,
      branchId: p.registrationBranchId,
      reason,
      changes: { entryId, status: { from: before.status, to: 'entered_in_error' } },
    });
    return this.get(db, patientId);
  }
}
