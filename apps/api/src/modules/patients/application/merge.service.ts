import { Injectable } from '@nestjs/common';
import { and, desc, eq, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { MovedRecords, patientMerges, PatientRow, patients } from '../infrastructure/schema';
import { PatientsService } from './patients.service';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
const TABLE_NAME = /^[a-z_]+$/;

/**
 * Tables that hold rows linked to a patient by `patient_id` (PT-09). Later modules (visits, appointments, orders,
 * bills) register theirs so that merge and unmerge move them too.
 */
@Injectable()
export class PatientLinkRegistry {
  private readonly tables = new Set<string>([
    'patient_identifiers',
    'patient_contacts',
    'patient_coverages',
    'patient_allergies',
    'patient_medications',
    'patient_history',
    'patient_consents',
    'patient_documents',
  ]);

  private readonly timeline = new Map<string, string>();

  /**
   * A table in the `app` schema with `tenant_id`, `id` and `patient_id` columns. With `timelineResourceType`, the
   * audit events of its rows appear on the patient timeline.
   */
  register(table: string, opts: { timelineResourceType?: string } = {}): void {
    if (!TABLE_NAME.test(table)) throw new Error(`Invalid table name ${table}`);
    this.tables.add(table);
    if (opts.timelineResourceType) this.timeline.set(table, opts.timelineResourceType);
  }

  list(): string[] {
    return [...this.tables].sort();
  }

  timelineSources(): { table: string; resourceType: string }[] {
    return [...this.timeline].map(([table, resourceType]) => ({ table, resourceType }));
  }
}

/** Merge and unmerge of duplicate patients (P7-3, PT-09), always with a reason and a full audit trail. */
@Injectable()
export class MergeService {
  constructor(
    private readonly patients: PatientsService,
    private readonly registry: PatientLinkRegistry,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  /** `patient:merge` must cover the registration branches of both patients. */
  private async assertCovers(db: Db, ...rows: PatientRow[]) {
    for (const r of rows) {
      const chain = await this.access.chain(db, 'branch', r.registrationBranchId);
      if (!chain || !this.access.covers('patient:merge', chain)) throw Errors.permissionDenied();
    }
  }

  async merge(db: Db, tenantId: string, input: { survivorId: string; mergedId: string; reason: string }) {
    if (input.survivorId === input.mergedId)
      throw Errors.validation([
        { field: 'mergedId', code: 'same_patient', message: 'Choose two different patients.' },
      ]);
    const survivor = await this.patients.load(db, input.survivorId);
    const merged = await this.patients.load(db, input.mergedId);
    await this.assertCovers(db, survivor, merged);
    if (survivor.status === 'merged')
      throw Errors.invalidTransition(
        'The surviving patient has itself been merged. Choose the active record.',
      );
    if (merged.status === 'merged') throw Errors.invalidTransition('This patient has already been merged.');
    if (survivor.legalHoldAt || merged.legalHoldAt)
      throw Errors.invalidTransition(
        'A patient on legal hold cannot be merged. Ask medical records to release it.',
      );
    // Lock both rows in a stable order so concurrent merges cannot interleave.
    await db.execute(
      sql`SELECT id FROM app.patients WHERE id IN (${survivor.id}, ${merged.id}) ORDER BY id FOR UPDATE`,
    );

    const moved: MovedRecords = { tables: {}, survivorAllergyStatus: survivor.allergyStatus };
    for (const table of this.registry.list()) {
      const r = await db.execute<{ id: string }>(
        sql`UPDATE ${sql.identifier('app')}.${sql.identifier(table)} SET patient_id = ${survivor.id}
            WHERE patient_id = ${merged.id} RETURNING id`,
      );
      if (r.rows.length) moved.tables[table] = r.rows.map((x) => x.id);
    }
    const actor = actorId();
    await db
      .update(patients)
      .set({
        status: 'merged',
        mergedIntoId: survivor.id,
        version: sql`${patients.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actor,
      })
      .where(eq(patients.id, merged.id));
    await this.syncAllergyStatus(db, survivor.id, merged.allergyStatus);
    const id = newId();
    await db.insert(patientMerges).values({
      id,
      tenantId,
      survivorId: survivor.id,
      mergedId: merged.id,
      reason: input.reason,
      moved,
      createdBy: actor,
      updatedBy: actor,
    });
    const counts = Object.fromEntries(Object.entries(moved.tables).map(([t, ids]) => [t, ids.length]));
    for (const [p, action] of [
      [survivor, 'patient.merged_in'],
      [merged, 'patient.merged_into'],
    ] as const)
      await this.audit.record(db, {
        tenantId,
        action,
        resourceType: 'patient',
        resourceId: p.id,
        branchId: p.registrationBranchId,
        reason: input.reason,
        changes: { mergeId: id, survivorUhid: survivor.uhid, mergedUhid: merged.uhid, moved: counts },
      });
    return this.get(db, id);
  }

  /** The survivor gets the most informative allergy status of the two (active allergies win). */
  private async syncAllergyStatus(db: Db, survivorId: string, otherStatus: PatientRow['allergyStatus']) {
    const r = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM app.patient_allergies WHERE patient_id = ${survivorId} AND status = 'active'`,
    );
    const survivor = await this.patients.load(db, survivorId);
    const next =
      r.rows[0]!.n > 0
        ? 'has_allergies'
        : survivor.allergyStatus === 'unknown' && otherStatus === 'none_known'
          ? 'none_known'
          : survivor.allergyStatus;
    if (next !== survivor.allergyStatus)
      await db.update(patients).set({ allergyStatus: next }).where(eq(patients.id, survivorId));
  }

  async unmerge(db: Db, tenantId: string, mergeId: string, reason: string) {
    const [m] = await db.select().from(patientMerges).where(eq(patientMerges.id, mergeId));
    if (!m) throw Errors.notFound('Merge');
    if (m.status !== 'merged') throw Errors.invalidTransition('This merge has already been undone.');
    const survivor = await this.patients.load(db, m.survivorId);
    const merged = await this.patients.load(db, m.mergedId);
    await this.assertCovers(db, survivor, merged);
    if (survivor.status === 'merged')
      throw Errors.invalidTransition(
        'The surviving patient was later merged into another record. Undo that merge first.',
      );
    await db.execute(
      sql`SELECT id FROM app.patients WHERE id IN (${survivor.id}, ${merged.id}) ORDER BY id FOR UPDATE`,
    );
    for (const [table, ids] of Object.entries(m.moved.tables)) {
      if (!TABLE_NAME.test(table) || !ids.length) continue;
      await db.execute(
        sql`UPDATE ${sql.identifier('app')}.${sql.identifier(table)} SET patient_id = ${merged.id}
            WHERE patient_id = ${survivor.id} AND id IN (${sql.join(
              ids.map((i) => sql`${i}`),
              sql`, `,
            )})`,
      );
    }
    const actor = actorId();
    await db
      .update(patients)
      .set({
        status: 'active',
        mergedIntoId: null,
        version: sql`${patients.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actor,
      })
      .where(eq(patients.id, merged.id));
    // Restore the survivor's own allergy status unless it still has active allergies.
    const r = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM app.patient_allergies WHERE patient_id = ${survivor.id} AND status = 'active'`,
    );
    await db
      .update(patients)
      .set({
        allergyStatus: r.rows[0]!.n > 0 ? 'has_allergies' : m.moved.survivorAllergyStatus,
        version: sql`${patients.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actor,
      })
      .where(eq(patients.id, survivor.id));
    await db
      .update(patientMerges)
      .set({
        status: 'unmerged',
        unmergedAt: new Date(),
        unmergedBy: actor,
        unmergeReason: reason,
        version: sql`${patientMerges.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actor,
      })
      .where(eq(patientMerges.id, mergeId));
    for (const p of [survivor, merged])
      await this.audit.record(db, {
        tenantId,
        action: 'patient.unmerged',
        resourceType: 'patient',
        resourceId: p.id,
        branchId: p.registrationBranchId,
        reason,
        changes: { mergeId, survivorUhid: survivor.uhid, mergedUhid: merged.uhid },
      });
    return this.get(db, mergeId);
  }

  private async rows(db: Db, where: ReturnType<typeof eq>) {
    const s = alias(patients, 's');
    const md = alias(patients, 'md');
    const rows = await db
      .select({
        m: patientMerges,
        s: { id: s.id, uhid: s.uhid, name: s.name },
        md: { id: md.id, uhid: md.uhid, name: md.name },
      })
      .from(patientMerges)
      .innerJoin(s, eq(s.id, patientMerges.survivorId))
      .innerJoin(md, eq(md.id, patientMerges.mergedId))
      .where(where)
      .orderBy(desc(patientMerges.createdAt));
    return rows.map(({ m, s: sv, md: mg }) => ({
      id: m.id,
      survivor: sv,
      merged: mg,
      reason: m.reason,
      moved: Object.fromEntries(Object.entries(m.moved.tables).map(([t, ids]) => [t, ids.length])),
      status: m.status,
      createdAt: m.createdAt.toISOString(),
      createdBy: m.createdBy,
      unmergedAt: m.unmergedAt?.toISOString() ?? null,
      unmergeReason: m.unmergeReason,
    }));
  }

  async get(db: Db, mergeId: string) {
    const [row] = await this.rows(db, eq(patientMerges.id, mergeId));
    if (!row) throw Errors.notFound('Merge');
    return row;
  }

  async forPatient(db: Db, patientId: string) {
    await this.patients.load(db, patientId);
    return {
      data: await this.rows(
        db,
        or(eq(patientMerges.survivorId, patientId), eq(patientMerges.mergedId, patientId)) as ReturnType<
          typeof eq
        >,
      ),
    };
  }

  /** Ids whose history belongs on this patient's timeline (itself plus patients currently merged into it). */
  async historyIds(db: Db, patientId: string): Promise<string[]> {
    const ids = [patientId];
    for (let i = 0; i < ids.length && i < 50; i++) {
      const rows = await db
        .select({ id: patientMerges.mergedId })
        .from(patientMerges)
        .where(and(eq(patientMerges.survivorId, ids[i]!), eq(patientMerges.status, 'merged')));
      rows.forEach((r) => ids.push(r.id));
    }
    return ids;
  }
}
