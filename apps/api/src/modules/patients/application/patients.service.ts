import { Injectable } from '@nestjs/common';
import type {
  ContactInput,
  CoverageInput,
  DuplicateCandidate,
  DuplicateCheckInput,
  IdentifierInput,
  Patient,
  PatientSearchInput,
  PatientSummary,
  RegisterPatientInput,
  UpdatePatientInput,
} from '@hms/contracts';
import { normalizeMobile, updateContactSchema, updateCoverageSchema } from '@hms/contracts';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AuditService, diffChanges } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { AppError, Errors } from '../../../platform/http';
import { RecordAccessService } from './record-access.service';
import { DocumentNumberService } from '../../../platform/numbering';
import { birthYearsMatch, duplicateScore, estimatedBirthDate, normalizeIdentifier } from '../domain/rules';
import {
  patientContacts,
  patientCoverages,
  patientIdentifiers,
  patientMerges,
  PatientRow,
  patients,
} from '../infrastructure/schema';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
const iso = (d: Date) => d.toISOString();

export const toSummary = (p: PatientRow): PatientSummary => ({
  id: p.id,
  uhid: p.uhid,
  name: p.name,
  sex: p.sex,
  birthDate: p.birthDate,
  birthDateEstimated: p.birthDateEstimated,
  mobile: p.mobile,
  isUnknown: p.isUnknown,
  status: p.status,
  registrationBranchId: p.registrationBranchId,
  createdAt: iso(p.createdAt),
});

const DEMOGRAPHIC_KEYS = [
  'name',
  'sex',
  'birthDate',
  'birthDateEstimated',
  'mobile',
  'alternateMobile',
  'email',
  'address',
  'bloodGroup',
  'maritalStatus',
  'occupation',
  'preferredLanguage',
  'categoryId',
  'notes',
  'isUnknown',
  'communicationOptOuts',
] as const satisfies (keyof PatientRow)[];

/**
 * Patient identity (Phase 07): registration with a UHID, demographics, identifiers, contacts and coverage, search
 * and duplicate detection. Identity is organization-wide (ADR-0012): any holder of `patient:view` finds the patient
 * at any branch; registration is limited to branches the user covers.
 */
@Injectable()
export class PatientsService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly numbers: DocumentNumberService,
    private readonly recordAccess: RecordAccessService,
  ) {}

  /** R16-23: an archived record opens only after the caller declares a reason (audited). */
  async assertReadable(db: Db, row: PatientRow): Promise<void> {
    if (!row.archivedAt) return;
    if (await this.recordAccess.openUntil(db, row.id, 'archived')) return;
    throw new AppError(
      'permission-denied',
      'This record is archived. Declare a reason to open it.',
      undefined,
      {
        code: 'archived',
      },
    );
  }

  // ------------------------------------------------------------------------------------------------------ loading
  async load(db: Db, id: string): Promise<PatientRow> {
    const [row] = await db.select().from(patients).where(eq(patients.id, id));
    if (!row) throw Errors.notFound('Patient');
    return row;
  }

  /** A patient that may still be changed: merged records are read-only and point to the survivor (PT-02). */
  async loadActive(db: Db, id: string): Promise<PatientRow> {
    const row = await this.load(db, id);
    if (row.status === 'merged') {
      const survivor = await this.load(db, row.mergedIntoId!);
      throw Errors.invalidTransition(
        `This record was merged into ${survivor.uhid}. Make changes on the surviving record.`,
      );
    }
    return row;
  }

  /** Branch chain for a branch in the caller's tenant; refuses unknown and inactive branches. */
  async branchChain(db: Db, branchId: string, permission: string, field = 'branchId') {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.validation([{ field, code: 'not_found', message: 'Branch not found.' }]);
    this.access.assert(permission, chain, 'Branch');
    const r = await db.execute<{ is_active: boolean }>(
      sql`SELECT is_active FROM app.branches WHERE id = ${branchId}`,
    );
    if (!r.rows[0]?.is_active)
      throw Errors.validation([{ field, code: 'inactive', message: 'The branch is inactive.' }]);
    return chain;
  }

  private async assertCategory(db: Db, categoryId: string | null | undefined) {
    if (!categoryId) return;
    const r = await db.execute<{ is_active: boolean }>(
      sql`SELECT is_active FROM app.patient_categories WHERE id = ${categoryId}`,
    );
    if (!r.rows[0]?.is_active)
      throw Errors.validation([
        { field: 'categoryId', code: 'not_found', message: 'Patient category not found or inactive.' },
      ]);
  }

  // ------------------------------------------------------------------------------------------------- registration
  /**
   * `permission`: the emergency department registers (unknown) patients under `emergency:register` (ER-01).
   */
  async register(
    db: Db,
    tenantId: string,
    input: RegisterPatientInput,
    permission = 'patient:create',
  ): Promise<Patient> {
    await this.branchChain(db, input.branchId, permission);
    await this.assertCategory(db, input.categoryId);
    const birth = this.birthFields(input);
    const identifiers = input.identifiers.map((i) => ({ ...i, value: normalizeIdentifier(i.type, i.value) }));
    const seen = new Set<string>();
    identifiers.forEach((i, idx) => {
      const k = `${i.type}:${i.value.toUpperCase()}`;
      if (seen.has(k))
        throw Errors.validation([
          { field: `identifiers.${idx}.value`, code: 'duplicate', message: 'Identifier entered twice.' },
        ]);
      seen.add(k);
    });
    for (const [idx, i] of identifiers.entries())
      await this.assertIdentifierFree(db, i, `identifiers.${idx}.value`);

    let overridden: string[] = [];
    if (!input.isUnknown) {
      const candidates = await this.duplicates(db, {
        name: input.name,
        sex: input.sex,
        birthDate: birth.birthDate ?? undefined,
        mobile: input.mobile,
        identifiers: [],
      });
      if (candidates.length && !input.confirmNotDuplicate)
        throw Errors.conflict(
          'Possible duplicate patients were found. Review them, then confirm this is a different person.',
          { code: 'possible_duplicate', candidates: candidates.length },
        );
      overridden = candidates.map((c) => c.patient.id);
    }

    const { number: uhid } = await this.numbers.issue(db, tenantId, 'patient', input.branchId);
    const actor = actorId();
    const id = newId();
    const [row] = await db
      .insert(patients)
      .values({
        id,
        tenantId,
        uhid,
        registrationBranchId: input.branchId,
        name: input.name,
        isUnknown: input.isUnknown,
        sex: input.sex,
        ...birth,
        mobile: input.mobile ?? null,
        alternateMobile: input.alternateMobile ?? null,
        email: input.email ?? null,
        address: input.address ?? null,
        bloodGroup: input.bloodGroup ?? null,
        maritalStatus: input.maritalStatus ?? null,
        occupation: input.occupation ?? null,
        preferredLanguage: input.preferredLanguage ?? null,
        categoryId: input.categoryId ?? null,
        notes: input.notes ?? null,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    if (identifiers.length)
      await db.insert(patientIdentifiers).values(
        identifiers.map((i) => ({
          id: newId(),
          tenantId,
          patientId: id,
          type: i.type,
          value: i.value,
          label: i.label ?? null,
          createdBy: actor,
          updatedBy: actor,
        })),
      );
    if (input.contacts.length)
      await db
        .insert(patientContacts)
        .values(input.contacts.map((c) => this.contactValues(tenantId, id, c, actor)));
    await this.audit.record(db, {
      tenantId,
      action: 'patient.registered',
      resourceType: 'patient',
      resourceId: id,
      branchId: input.branchId,
      changes: {
        uhid,
        isUnknown: input.isUnknown,
        identifiers: identifiers.map((i) => i.type),
        contacts: input.contacts.length,
        ...(overridden.length ? { duplicateWarningsOverridden: overridden } : {}),
      },
    });
    return this.describe(db, row!);
  }

  private birthFields(input: { birthDate?: string | null; ageYears?: number; ageMonths?: number }): {
    birthDate?: string | null;
    birthDateEstimated?: boolean;
  } {
    if (input.ageYears !== undefined)
      return {
        birthDate: estimatedBirthDate(input.ageYears, input.ageMonths ?? 0),
        birthDateEstimated: true,
      };
    if (input.birthDate !== undefined) return { birthDate: input.birthDate, birthDateEstimated: false };
    return {};
  }

  // ---------------------------------------------------------------------------------------------------- reading
  async get(db: Db, tenantId: string, id: string): Promise<Patient> {
    const row = await this.load(db, id);
    await this.assertReadable(db, row);
    // PHI access log (PT-11).
    await this.audit.record(db, {
      tenantId,
      action: 'patient.viewed',
      resourceType: 'patient',
      resourceId: id,
      branchId: row.registrationBranchId,
    });
    return this.describe(db, row);
  }

  async describe(db: Db, row: PatientRow): Promise<Patient> {
    const [ids, contacts, coverages, mergedFrom, mergedInto] = await Promise.all([
      db
        .select()
        .from(patientIdentifiers)
        .where(eq(patientIdentifiers.patientId, row.id))
        .orderBy(asc(patientIdentifiers.createdAt)),
      db
        .select()
        .from(patientContacts)
        .where(eq(patientContacts.patientId, row.id))
        .orderBy(asc(patientContacts.createdAt)),
      db
        .select()
        .from(patientCoverages)
        .where(eq(patientCoverages.patientId, row.id))
        .orderBy(asc(patientCoverages.createdAt)),
      db
        .select({ mergeId: patientMerges.id, id: patients.id, uhid: patients.uhid, name: patients.name })
        .from(patientMerges)
        .innerJoin(patients, eq(patients.id, patientMerges.mergedId))
        .where(and(eq(patientMerges.survivorId, row.id), eq(patientMerges.status, 'merged'))),
      row.mergedIntoId
        ? db
            .select({ id: patients.id, uhid: patients.uhid, name: patients.name })
            .from(patients)
            .where(eq(patients.id, row.mergedIntoId))
        : Promise.resolve([]),
    ]);
    const payers = await this.payerRefs(
      db,
      coverages.map((c) => c.payerId).filter((x): x is string => !!x),
    );
    return {
      ...toSummary(row),
      alternateMobile: row.alternateMobile,
      email: row.email,
      address: row.address,
      bloodGroup: row.bloodGroup,
      maritalStatus: row.maritalStatus,
      occupation: row.occupation,
      preferredLanguage: row.preferredLanguage,
      categoryId: row.categoryId,
      notes: row.notes,
      allergyStatus: row.allergyStatus,
      communicationOptOuts: row.communicationOptOuts,
      identifiers: ids.map((i) => ({
        id: i.id,
        type: i.type,
        value: i.value,
        label: i.label,
        isActive: i.isActive,
        createdAt: iso(i.createdAt),
      })),
      contacts: contacts.map((c) => ({
        id: c.id,
        name: c.name,
        relationship: c.relationship,
        mobile: c.mobile,
        email: c.email,
        address: c.address,
        isEmergency: c.isEmergency,
        isGuardian: c.isGuardian,
        isActive: c.isActive,
        createdAt: iso(c.createdAt),
        updatedAt: iso(c.updatedAt),
        version: c.version,
      })),
      coverages: coverages.map((c) => ({
        id: c.id,
        payerName: c.payerName,
        payer: (c.payerId && payers.get(c.payerId)) || null,
        planName: c.planName,
        policyNumber: c.policyNumber,
        memberId: c.memberId,
        validFrom: c.validFrom,
        validTo: c.validTo,
        isActive: c.isActive,
        createdAt: iso(c.createdAt),
        updatedAt: iso(c.updatedAt),
        version: c.version,
      })),
      mergedInto: mergedInto[0] ?? null,
      mergedFrom,
      legalHold:
        row.legalHoldReason && row.legalHoldAt
          ? { reason: row.legalHoldReason, at: iso(row.legalHoldAt) }
          : null,
      updatedAt: iso(row.updatedAt),
      version: row.version,
    };
  }

  // --------------------------------------------------------------------------------------------------- updating
  async update(db: Db, tenantId: string, id: string, input: UpdatePatientInput, expectedVersion: number) {
    const before = await this.loadActive(db, id);
    if (before.version !== expectedVersion) throw Errors.versionMismatch();
    if (input.categoryId !== undefined) await this.assertCategory(db, input.categoryId);
    const { ageYears, ageMonths, birthDate, ...rest } = input;
    const birth = this.birthFields({ birthDate, ageYears, ageMonths });
    const next = { ...before, ...rest, ...birth };
    if (!next.isUnknown && !next.birthDate)
      throw Errors.validation([
        { field: 'birthDate', code: 'required', message: 'Enter the birth date or the age.' },
      ]);
    const [after] = await db
      .update(patients)
      .set({
        ...rest,
        ...birth,
        version: sql`${patients.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(patients.id, id), eq(patients.version, expectedVersion)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    const changes = diffChanges(before, after, [...DEMOGRAPHIC_KEYS]);
    await this.audit.record(db, {
      tenantId,
      action: before.isUnknown && !after.isUnknown ? 'patient.identified' : 'patient.updated',
      resourceType: 'patient',
      resourceId: id,
      branchId: before.registrationBranchId,
      changes,
    });
    return this.describe(db, after);
  }

  /** R14-45: a legal hold keeps the record from being merged away until medical records releases it. */
  async setLegalHold(db: Db, tenantId: string, id: string, hold: boolean, reason: string) {
    const before = await this.loadActive(db, id);
    await this.branchChain(db, before.registrationBranchId, 'mrd:manage', 'patientId');
    if (hold === !!before.legalHoldAt)
      throw Errors.invalidTransition(
        hold ? 'This patient is already on legal hold.' : 'There is no legal hold.',
      );
    const [after] = await db
      .update(patients)
      .set({
        legalHoldReason: hold ? reason : null,
        legalHoldAt: hold ? new Date() : null,
        legalHoldBy: hold ? actorId() : null,
        version: sql`${patients.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(eq(patients.id, id))
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: hold ? 'patient.legal_hold_placed' : 'patient.legal_hold_released',
      resourceType: 'patient',
      resourceId: id,
      branchId: before.registrationBranchId,
      reason,
    });
    return this.describe(db, after!);
  }

  /** Bumps the patient's version so that child changes are visible to optimistic locking on the record. */
  private async touch(db: Db, id: string) {
    await db
      .update(patients)
      .set({ version: sql`${patients.version} + 1`, updatedAt: new Date(), updatedBy: actorId() })
      .where(eq(patients.id, id));
  }

  // ------------------------------------------------------------------------------------------------ identifiers
  private async assertIdentifierFree(db: Db, i: { type: string; value: string }, field: string) {
    const [hit] = await db
      .select({ uhid: patients.uhid })
      .from(patientIdentifiers)
      .innerJoin(patients, eq(patients.id, patientIdentifiers.patientId))
      .where(
        and(
          eq(patientIdentifiers.type, i.type as never),
          sql`upper(${patientIdentifiers.value}) = upper(${i.value})`,
          eq(patientIdentifiers.isActive, true),
        ),
      );
    if (hit)
      throw Errors.validation([
        {
          field,
          code: 'identifier_in_use',
          message: `This identifier is already recorded for patient ${hit.uhid}.`,
        },
      ]);
  }

  async addIdentifier(db: Db, tenantId: string, patientId: string, input: IdentifierInput) {
    const p = await this.loadActive(db, patientId);
    const value = normalizeIdentifier(input.type, input.value);
    await this.assertIdentifierFree(db, { type: input.type, value }, 'value');
    const actor = actorId();
    const id = newId();
    await db.insert(patientIdentifiers).values({
      id,
      tenantId,
      patientId,
      type: input.type,
      value,
      label: input.label ?? null,
      createdBy: actor,
      updatedBy: actor,
    });
    await this.touch(db, patientId);
    await this.audit.record(db, {
      tenantId,
      action: 'patient.identifier_added',
      resourceType: 'patient',
      resourceId: patientId,
      branchId: p.registrationBranchId,
      changes: { identifierId: id, type: input.type },
    });
    return this.describe(db, await this.load(db, patientId));
  }

  async deactivateIdentifier(
    db: Db,
    tenantId: string,
    patientId: string,
    identifierId: string,
    reason: string,
  ) {
    const p = await this.loadActive(db, patientId);
    const [row] = await db
      .update(patientIdentifiers)
      .set({
        isActive: false,
        version: sql`${patientIdentifiers.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(
        and(
          eq(patientIdentifiers.id, identifierId),
          eq(patientIdentifiers.patientId, patientId),
          eq(patientIdentifiers.isActive, true),
        ),
      )
      .returning();
    if (!row) throw Errors.notFound('Identifier');
    await this.touch(db, patientId);
    await this.audit.record(db, {
      tenantId,
      action: 'patient.identifier_deactivated',
      resourceType: 'patient',
      resourceId: patientId,
      branchId: p.registrationBranchId,
      reason,
      changes: { identifierId, type: row.type },
    });
    return this.describe(db, await this.load(db, patientId));
  }

  // ----------------------------------------------------------------------------------------- contacts + coverage
  private contactValues(tenantId: string, patientId: string, c: ContactInput, actor: string | null) {
    return {
      id: newId(),
      tenantId,
      patientId,
      name: c.name,
      relationship: c.relationship,
      mobile: c.mobile ?? null,
      email: c.email ?? null,
      address: c.address ?? null,
      isEmergency: c.isEmergency,
      isGuardian: c.isGuardian,
      createdBy: actor,
      updatedBy: actor,
    };
  }

  async addContact(db: Db, tenantId: string, patientId: string, input: ContactInput) {
    const p = await this.loadActive(db, patientId);
    const values = this.contactValues(tenantId, patientId, input, actorId());
    await db.insert(patientContacts).values(values);
    await this.touch(db, patientId);
    await this.audit.record(db, {
      tenantId,
      action: 'patient.contact_added',
      resourceType: 'patient',
      resourceId: patientId,
      branchId: p.registrationBranchId,
      changes: { contactId: values.id, relationship: input.relationship },
    });
    return this.describe(db, await this.load(db, patientId));
  }

  async updateContact(
    db: Db,
    tenantId: string,
    patientId: string,
    contactId: string,
    input: z.infer<typeof updateContactSchema>,
    expectedVersion: number,
  ) {
    const p = await this.loadActive(db, patientId);
    const [before] = await db
      .select()
      .from(patientContacts)
      .where(and(eq(patientContacts.id, contactId), eq(patientContacts.patientId, patientId)));
    if (!before) throw Errors.notFound('Contact');
    const [after] = await db
      .update(patientContacts)
      .set({
        ...input,
        version: sql`${patientContacts.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(patientContacts.id, contactId), eq(patientContacts.version, expectedVersion)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.touch(db, patientId);
    await this.audit.record(db, {
      tenantId,
      action: 'patient.contact_updated',
      resourceType: 'patient',
      resourceId: patientId,
      branchId: p.registrationBranchId,
      changes: {
        contactId,
        ...diffChanges(before, after, [
          'name',
          'relationship',
          'mobile',
          'email',
          'address',
          'isEmergency',
          'isGuardian',
          'isActive',
        ]),
      },
    });
    return this.describe(db, await this.load(db, patientId));
  }

  /** Payer master entries (Phase 15A) by id, read from the insurance module's table. */
  private async payerRefs(db: Db, ids: string[]) {
    const out = new Map<string, { id: string; name: string; kind: string; isActive: boolean }>();
    if (!ids.length) return out;
    const r = await db.execute<{ id: string; name: string; kind: string; is_active: boolean }>(
      sql`SELECT id, name, kind, is_active FROM app.payers WHERE id = ANY(${`{${ids.join(',')}}`}::uuid[])`,
    );
    for (const x of r.rows) out.set(x.id, { id: x.id, name: x.name, kind: x.kind, isActive: x.is_active });
    return out;
  }

  /** The payer a coverage is linked to (R15-3): active, its name becomes the coverage's payer name. */
  private async linkedPayer(db: Db, payerId: string) {
    const payer = (await this.payerRefs(db, [payerId])).get(payerId);
    if (!payer || !payer.isActive)
      throw Errors.validation([
        { field: 'payerId', code: 'not_found', message: 'Payer not found or inactive.' },
      ]);
    return payer;
  }

  async addCoverage(db: Db, tenantId: string, patientId: string, input: CoverageInput) {
    const p = await this.loadActive(db, patientId);
    const payer = input.payerId ? await this.linkedPayer(db, input.payerId) : null;
    const actor = actorId();
    const id = newId();
    await db.insert(patientCoverages).values({
      id,
      tenantId,
      patientId,
      payerName: payer?.name ?? input.payerName!,
      payerId: payer?.id ?? null,
      planName: input.planName ?? null,
      policyNumber: input.policyNumber ?? null,
      memberId: input.memberId ?? null,
      validFrom: input.validFrom ?? null,
      validTo: input.validTo ?? null,
      createdBy: actor,
      updatedBy: actor,
    });
    await this.touch(db, patientId);
    await this.audit.record(db, {
      tenantId,
      action: 'patient.coverage_added',
      resourceType: 'patient',
      resourceId: patientId,
      branchId: p.registrationBranchId,
      changes: { coverageId: id, payerName: payer?.name ?? input.payerName!, payerId: payer?.id ?? null },
    });
    return this.describe(db, await this.load(db, patientId));
  }

  async updateCoverage(
    db: Db,
    tenantId: string,
    patientId: string,
    coverageId: string,
    input: z.infer<typeof updateCoverageSchema>,
    expectedVersion: number,
  ) {
    const p = await this.loadActive(db, patientId);
    const [before] = await db
      .select()
      .from(patientCoverages)
      .where(and(eq(patientCoverages.id, coverageId), eq(patientCoverages.patientId, patientId)));
    if (!before) throw Errors.notFound('Coverage');
    const from = input.validFrom !== undefined ? input.validFrom : before.validFrom;
    const to = input.validTo !== undefined ? input.validTo : before.validTo;
    if (from && to && to < from)
      throw Errors.validation([
        { field: 'validTo', code: 'invalid', message: 'Valid to must be on or after valid from.' },
      ]);
    const patch = { ...input };
    if (input.payerId) patch.payerName = (await this.linkedPayer(db, input.payerId)).name;
    const [after] = await db
      .update(patientCoverages)
      .set({
        ...patch,
        version: sql`${patientCoverages.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(patientCoverages.id, coverageId), eq(patientCoverages.version, expectedVersion)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.touch(db, patientId);
    await this.audit.record(db, {
      tenantId,
      action: 'patient.coverage_updated',
      resourceType: 'patient',
      resourceId: patientId,
      branchId: p.registrationBranchId,
      changes: {
        coverageId,
        ...diffChanges(before, after, [
          'payerName',
          'payerId',
          'planName',
          'policyNumber',
          'memberId',
          'validFrom',
          'validTo',
          'isActive',
        ]),
      },
    });
    return this.describe(db, await this.load(db, patientId));
  }

  // ----------------------------------------------------------------------------------------------------- search
  /** Survivor of a merged patient (follows chains of merges). */
  async survivorOf(db: Db, row: PatientRow): Promise<PatientRow> {
    let current = row;
    for (let i = 0; current.status === 'merged' && i < 20; i++)
      current = await this.load(db, current.mergedIntoId!);
    return current;
  }

  async search(db: Db, q: PatientSearchInput) {
    type Hit = PatientSummary & {
      matchedBy: 'uhid' | 'merged_uhid' | 'mobile' | 'identifier' | 'name';
      matchedUhid: string | null;
    };
    const hits: Hit[] = [];
    const add = (p: PatientRow, matchedBy: Hit['matchedBy'], matchedUhid: string | null = null) => {
      if (hits.some((h) => h.id === p.id)) return;
      if (p.status === 'merged' && !q.includeMerged) return;
      // R16-23: archived records leave everyday lists; they are found under Retention.
      if (p.archivedAt) return;
      hits.push({ ...toSummary(p), matchedBy, matchedUhid });
    };
    const text = q.query.trim();
    const want = (by: PatientSearchInput['by']) => q.by === 'auto' || q.by === by;

    if (want('uhid')) {
      const rows = await db
        .select()
        .from(patients)
        .where(sql`upper(${patients.uhid}) = upper(${text})`);
      for (const r of rows) {
        if (r.status === 'merged') {
          add(await this.survivorOf(db, r), 'merged_uhid', r.uhid);
          if (q.includeMerged) add(r, 'uhid');
        } else add(r, 'uhid');
      }
    }
    const mobile = normalizeMobile(text);
    if (want('mobile') && /^\+[1-9]\d{7,14}$/.test(mobile)) {
      const rows = await db
        .select()
        .from(patients)
        .where(sql`(${patients.mobile} = ${mobile} OR ${patients.alternateMobile} = ${mobile})`)
        .orderBy(asc(patients.name))
        .limit(q.limit);
      rows.forEach((r) => add(r, 'mobile'));
    }
    if (want('identifier')) {
      const variants = [text, text.replace(/[\s-]/g, '')];
      const digits = text.replace(/\D/g, '');
      if (digits.length === 14) variants.push(normalizeIdentifier('abha_number', digits));
      const rows = await db
        .select({ p: patients })
        .from(patientIdentifiers)
        .innerJoin(patients, eq(patients.id, patientIdentifiers.patientId))
        .where(
          and(
            eq(patientIdentifiers.isActive, true),
            sql`upper(${patientIdentifiers.value}) IN (${sql.join(
              variants.map((v) => sql`upper(${v})`),
              sql`, `,
            )})`,
          ),
        )
        .limit(q.limit);
      for (const r of rows) add(await this.survivorOf(db, r.p), 'identifier');
    }
    if ((q.by === 'auto' && hits.length === 0) || q.by === 'name') {
      const rows = await db
        .select()
        .from(patients)
        .where(
          sql`(lower(${patients.name}) % lower(${text}) OR lower(${patients.name}) LIKE ${
            text.toLowerCase().replace(/[%_\\]/g, '\\$&') + '%'
          })`,
        )
        .orderBy(sql`similarity(lower(${patients.name}), lower(${text})) DESC`, asc(patients.name))
        .limit(q.limit);
      rows.forEach((r) => add(r, 'name'));
    }
    return { data: hits.slice(0, q.limit) };
  }

  /** Likely duplicates (PT-03), best first. Merged patients are never candidates. */
  async duplicates(db: Db, q: DuplicateCheckInput): Promise<DuplicateCandidate[]> {
    const birthDate = q.birthDate ?? (q.ageYears !== undefined ? estimatedBirthDate(q.ageYears) : undefined);
    const birthEstimated = !q.birthDate && q.ageYears !== undefined;
    const identifiers = q.identifiers.map((i) => ({
      type: i.type,
      value: normalizeIdentifier(i.type, i.value),
    }));
    const idMatches = new Set<string>();
    if (identifiers.length) {
      const rows = await db
        .select({ patientId: patientIdentifiers.patientId })
        .from(patientIdentifiers)
        .where(
          and(
            eq(patientIdentifiers.isActive, true),
            sql`(${sql.join(
              identifiers.map(
                (i) =>
                  sql`(${patientIdentifiers.type} = ${i.type} AND upper(${patientIdentifiers.value}) = upper(${i.value}))`,
              ),
              sql` OR `,
            )})`,
          ),
        );
      rows.forEach((r) => idMatches.add(r.patientId));
    }
    const ors = [
      ...(q.mobile
        ? [sql`${patients.mobile} = ${q.mobile}`, sql`${patients.alternateMobile} = ${q.mobile}`]
        : []),
      ...(q.name ? [sql`lower(${patients.name}) % lower(${q.name})`] : []),
      ...(idMatches.size ? [inArray(patients.id, [...idMatches])] : []),
    ];
    if (!ors.length) return [];
    const rows = await db
      .select({
        p: patients,
        similarity: q.name
          ? sql<number>`similarity(lower(${patients.name}), lower(${q.name}))`
          : sql<number>`0`,
      })
      .from(patients)
      .where(
        and(
          eq(patients.status, 'active'),
          q.excludePatientId ? sql`${patients.id} <> ${q.excludePatientId}` : undefined,
          sql`(${sql.join(ors, sql` OR `)})`,
        ),
      )
      .limit(100);
    const out: DuplicateCandidate[] = [];
    for (const { p, similarity } of rows) {
      const scored = duplicateScore({
        identifier: idMatches.has(p.id),
        mobile: !!q.mobile && (p.mobile === q.mobile || p.alternateMobile === q.mobile),
        nameSimilarity: Number(similarity),
        birthYear: birthYearsMatch(birthDate ?? null, birthEstimated, p.birthDate, p.birthDateEstimated),
        sex: q.sex && q.sex !== 'unknown' && p.sex !== 'unknown' ? q.sex === p.sex : null,
      });
      if (scored) out.push({ patient: toSummary(p), ...scored });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, 10);
  }
}
