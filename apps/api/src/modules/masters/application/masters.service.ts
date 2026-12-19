import { Injectable } from '@nestjs/common';
import type { MasterListQuery, MasterResource } from '@hms/contracts';
import { and, asc, eq, ilike, or, sql, SQL } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import { AuditService, diffChanges } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { OutboxService } from '../../../platform/events';
import { Errors } from '../../../platform/http';
import {
  diagnosisTerms,
  medicines,
  patientCategories,
  serviceCategories,
  services,
  specialties,
  taxCodes,
  visitTypes,
} from '../infrastructure/schema';
import { TerminologyService } from './terminology.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any> & {
  id: string;
  isActive: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};
type Input = Record<string, any>;
type MasterTable = PgTable & {
  id: AnyPgColumn;
  tenantId: AnyPgColumn;
  isActive: AnyPgColumn;
  version: AnyPgColumn;
};

interface Ctx {
  db: Db;
  terminology: TerminologyService;
  ref: (table: MasterTable, id: string | null | undefined, field: string, noun: string) => Promise<void>;
}

interface MasterConfig {
  table: MasterTable;
  noun: string;
  resourceType: string;
  search: AnyPgColumn[];
  order: AnyPgColumn;
  /** Column values for a new row (after validating references). */
  insert: (input: Input, ctx: Ctx) => Promise<Input>;
  update: (input: Input, before: Row, ctx: Ctx) => Promise<Input>;
  conflict: (input: Input) => { message: string; field: string };
  /** Maps database rows to API items (batched so references resolve in one query). */
  toItems: (rows: Row[], ctx: Ctx) => Promise<unknown[]>;
  audited: string[];
}

const pick = (input: Input, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => input[k] !== undefined).map((k) => [k, input[k]]));
const stamps = (r: Row) => ({
  id: r.id,
  isActive: r.isActive,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
  version: r.version,
});
const codeConflict = (noun: string) => (i: Input) => ({
  message: `${noun} code ${i.code} is already used.`,
  field: 'code',
});

const codeName = (
  table: MasterTable & { code: AnyPgColumn; name: AnyPgColumn },
  noun: string,
  resourceType: string,
): MasterConfig => ({
  table,
  noun,
  resourceType,
  search: [table.code, table.name],
  order: table.name,
  insert: async (i) => ({ code: i.code, name: i.name }),
  update: async (i) => pick(i, ['name']),
  conflict: codeConflict(noun),
  toItems: async (rows) => rows.map((r) => ({ ...stamps(r), code: r.code, name: r.name })),
  audited: ['name', 'isActive'],
});

const SERVICE_DETAIL = ['sampleType', 'modality', 'resultUnit', 'referenceRange', 'turnaroundHours'] as const;

/**
 * Organization masters with the same life cycle (MD-04, MD-05): create, edit, deactivate/reactivate, never delete;
 * codes immutable and unique per organization. Each resource adds its own fields and reference checks.
 */
@Injectable()
export class MastersService {
  private readonly configs: Record<MasterResource, MasterConfig>;

  constructor(
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly access: AccessService,
    private readonly terminology: TerminologyService,
  ) {
    this.configs = {
      specialties: codeName(specialties, 'Specialty', 'specialty'),
      'service-categories': codeName(serviceCategories, 'Billing category', 'service_category'),
      'patient-categories': codeName(patientCategories, 'Patient category', 'patient_category'),
      'tax-codes': {
        table: taxCodes,
        noun: 'Tax code',
        resourceType: 'tax_code',
        search: [taxCodes.code, taxCodes.name],
        order: taxCodes.code,
        insert: async (i) => ({ code: i.code, name: i.name, rateBp: i.rateBp, sacHsn: i.sacHsn ?? null }),
        update: async (i) => pick(i, ['name', 'rateBp', 'sacHsn']),
        conflict: codeConflict('Tax code'),
        toItems: async (rows) =>
          rows.map((r) => ({ ...stamps(r), code: r.code, name: r.name, rateBp: r.rateBp, sacHsn: r.sacHsn })),
        audited: ['name', 'rateBp', 'sacHsn', 'isActive'],
      },
      services: {
        table: services,
        noun: 'Service',
        resourceType: 'service',
        search: [services.code, services.name],
        order: services.name,
        insert: async (i, c) => {
          await c.ref(serviceCategories, i.categoryId, 'categoryId', 'Billing category');
          await c.ref(taxCodes, i.taxCodeId, 'taxCodeId', 'Tax code');
          return {
            code: i.code,
            name: i.name,
            kind: i.kind,
            categoryId: i.categoryId,
            taxCodeId: i.taxCodeId ?? null,
            unit: i.unit ?? 'each',
            ...Object.fromEntries(SERVICE_DETAIL.map((k) => [k, i[k] ?? null])),
          };
        },
        update: async (i, _b, c) => {
          if (i.categoryId) await c.ref(serviceCategories, i.categoryId, 'categoryId', 'Billing category');
          if (i.taxCodeId) await c.ref(taxCodes, i.taxCodeId, 'taxCodeId', 'Tax code');
          return pick(i, ['name', 'categoryId', 'taxCodeId', 'unit', ...SERVICE_DETAIL]);
        },
        conflict: codeConflict('Service'),
        toItems: async (rows) =>
          rows.map((r) => ({
            ...stamps(r),
            code: r.code,
            name: r.name,
            kind: r.kind,
            categoryId: r.categoryId,
            taxCodeId: r.taxCodeId,
            unit: r.unit,
            ...Object.fromEntries(SERVICE_DETAIL.map((k) => [k, r[k]])),
          })),
        audited: ['name', 'categoryId', 'taxCodeId', 'unit', ...SERVICE_DETAIL, 'isActive'],
      },
      'visit-types': {
        table: visitTypes,
        noun: 'Visit type',
        resourceType: 'visit_type',
        search: [visitTypes.code, visitTypes.name],
        order: visitTypes.name,
        insert: async (i, c) => {
          await c.ref(services, i.serviceId, 'serviceId', 'Service');
          return {
            code: i.code,
            name: i.name,
            category: i.category,
            defaultMinutes: i.defaultMinutes,
            followUpDays: i.followUpDays ?? null,
            serviceId: i.serviceId ?? null,
          };
        },
        update: async (i, _b, c) => {
          if (i.serviceId) await c.ref(services, i.serviceId, 'serviceId', 'Service');
          return pick(i, ['name', 'category', 'defaultMinutes', 'followUpDays', 'serviceId']);
        },
        conflict: codeConflict('Visit type'),
        toItems: async (rows) =>
          rows.map((r) => ({
            ...stamps(r),
            code: r.code,
            name: r.name,
            category: r.category,
            defaultMinutes: r.defaultMinutes,
            followUpDays: r.followUpDays,
            serviceId: r.serviceId,
          })),
        audited: ['name', 'category', 'defaultMinutes', 'followUpDays', 'serviceId', 'isActive'],
      },
      medicines: {
        table: medicines,
        noun: 'Medicine',
        resourceType: 'medicine',
        search: [medicines.genericName, medicines.brandName],
        order: medicines.genericName,
        insert: async (i, c) => {
          await c.ref(taxCodes, i.taxCodeId, 'taxCodeId', 'Tax code');
          const ref = i.reference
            ? await c.terminology.reference(c.db, 'drug_reference', i.reference, 'reference')
            : null;
          return {
            genericName: i.genericName,
            brandName: i.brandName ?? null,
            dosageForm: i.dosageForm,
            strength: i.strength ?? null,
            route: i.route ?? null,
            manufacturer: i.manufacturer ?? null,
            schedule: i.schedule ?? 'none',
            taxCodeId: i.taxCodeId ?? null,
            refVersionId: ref?.versionId ?? null,
            refCode: ref?.code ?? null,
            refDisplay: ref?.display ?? null,
            barcode: i.barcode ?? null,
          };
        },
        update: async (i, _b, c) => {
          if (i.taxCodeId) await c.ref(taxCodes, i.taxCodeId, 'taxCodeId', 'Tax code');
          const out = pick(i, ['brandName', 'route', 'manufacturer', 'schedule', 'taxCodeId', 'barcode']);
          if (i.reference !== undefined) {
            const ref = i.reference
              ? await c.terminology.reference(c.db, 'drug_reference', i.reference, 'reference')
              : null;
            Object.assign(out, {
              refVersionId: ref?.versionId ?? null,
              refCode: ref?.code ?? null,
              refDisplay: ref?.display ?? null,
            });
          }
          return out;
        },
        conflict: () => ({
          message: 'This medicine (generic name, brand, strength and form) is already in the formulary.',
          field: 'genericName',
        }),
        toItems: async (rows, c) => {
          const refs = await c.terminology.describe(
            c.db,
            rows.map((r) => ({ versionId: r.refVersionId, code: r.refCode, display: r.refDisplay })),
          );
          return rows.map((r, n) => ({
            ...stamps(r),
            genericName: r.genericName,
            brandName: r.brandName,
            dosageForm: r.dosageForm,
            strength: r.strength,
            route: r.route,
            manufacturer: r.manufacturer,
            schedule: r.schedule,
            taxCodeId: r.taxCodeId,
            reference: refs[n],
            barcode: r.barcode,
          }));
        },
        audited: [
          'brandName',
          'route',
          'manufacturer',
          'schedule',
          'taxCodeId',
          'refCode',
          'barcode',
          'isActive',
        ],
      },
      'diagnosis-terms': {
        table: diagnosisTerms,
        noun: 'Diagnosis term',
        resourceType: 'diagnosis_term',
        search: [diagnosisTerms.display, diagnosisTerms.code],
        order: diagnosisTerms.display,
        insert: async (i, c) => {
          const ref = i.reference
            ? await c.terminology.reference(c.db, 'icd10', i.reference, 'reference')
            : null;
          return {
            display: i.display,
            codeVersionId: ref?.versionId ?? null,
            code: ref?.code ?? null,
            codeDisplay: ref?.display ?? null,
          };
        },
        update: async (i, _b, c) => {
          const ref = i.reference
            ? await c.terminology.reference(c.db, 'icd10', i.reference, 'reference')
            : null;
          return {
            codeVersionId: ref?.versionId ?? null,
            code: ref?.code ?? null,
            codeDisplay: ref?.display ?? null,
          };
        },
        conflict: (i) => ({ message: `“${i.display}” is already in the diagnosis list.`, field: 'display' }),
        toItems: async (rows, c) => {
          const refs = await c.terminology.describe(
            c.db,
            rows.map((r) => ({ versionId: r.codeVersionId, code: r.code, display: r.codeDisplay })),
          );
          return rows.map((r, n) => ({ ...stamps(r), display: r.display, reference: refs[n] }));
        },
        audited: ['code', 'isActive'],
      },
    };
  }

  private ctx(db: Db): Ctx {
    return {
      db,
      terminology: this.terminology,
      ref: async (table, id, field, noun) => {
        if (!id) return;
        const [row] = (await db
          .select({ isActive: table.isActive })
          .from(table as PgTable)
          .where(eq(table.id, id))) as { isActive: boolean }[];
        if (!row) throw Errors.validation([{ field, code: 'not_found', message: `${noun} not found.` }]);
        if (!row.isActive)
          throw Errors.validation([{ field, code: 'inactive', message: `${noun} is inactive.` }]);
      },
    };
  }

  config(resource: MasterResource): MasterConfig {
    return this.configs[resource];
  }

  async list(db: Db, resource: MasterResource, q: MasterListQuery) {
    const c = this.configs[resource];
    const offset = decodeOffset(q.cursor);
    const term = q.search ? `%${q.search.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%` : undefined;
    const where: (SQL | undefined)[] = [
      q.isActive === undefined ? undefined : eq(c.table.isActive, q.isActive),
      term ? or(...c.search.map((col) => ilike(col, term))) : undefined,
    ];
    const rows = (await db
      .select()
      .from(c.table as never)
      .where(and(...where))
      .orderBy(asc(c.order), asc(c.table.id))
      .limit(q.limit + 1)
      .offset(offset)) as Row[];
    const hasMore = rows.length > q.limit;
    const data = await c.toItems(rows.slice(0, q.limit), this.ctx(db));
    return { data, page: { nextCursor: hasMore ? encodeOffset(offset + q.limit) : null, limit: q.limit } };
  }

  async get(db: Db, resource: MasterResource, id: string) {
    const c = this.configs[resource];
    const row = await this.row(db, c, id);
    return (await c.toItems([row], this.ctx(db)))[0];
  }

  private async row(db: Db, c: MasterConfig, id: string): Promise<Row> {
    const [row] = (await db
      .select()
      .from(c.table as never)
      .where(eq(c.table.id, id))) as Row[];
    if (!row) throw Errors.notFound(c.noun);
    return row;
  }

  async create(db: Db, tenantId: string, resource: MasterResource, input: Input) {
    this.access.assertOrganization('master:edit');
    const c = this.configs[resource];
    const values = await c.insert(input, this.ctx(db));
    const actor = RequestContextStore.get()?.actor?.id ?? null;
    const [row] = (await db
      .insert(c.table)
      .values({ id: newId(), tenantId, ...values, createdBy: actor, updatedBy: actor } as never)
      .onConflictDoNothing()
      .returning()) as Row[];
    if (!row) {
      const { message, field } = c.conflict(input);
      throw Errors.conflict(message, { field });
    }
    await this.audit.record(db, {
      tenantId,
      action: `${c.resourceType}.created`,
      resourceType: c.resourceType,
      resourceId: row.id,
    });
    await this.outbox.add(db, {
      tenantId,
      type: `${c.resourceType}.created`,
      aggregateType: c.resourceType,
      aggregateId: row.id,
      payload: { id: row.id },
    });
    return (await c.toItems([row], this.ctx(db)))[0];
  }

  async update(
    db: Db,
    tenantId: string,
    resource: MasterResource,
    id: string,
    input: Input,
    expectedVersion: number,
  ) {
    this.access.assertOrganization('master:edit');
    const c = this.configs[resource];
    const before = await this.row(db, c, id);
    const values = await c.update(input, before, this.ctx(db));
    return this.write(db, tenantId, c, before, expectedVersion, `${c.resourceType}.updated`, values);
  }

  async setActive(
    db: Db,
    tenantId: string,
    resource: MasterResource,
    id: string,
    active: boolean,
    expectedVersion: number,
    reason?: string,
  ) {
    this.access.assertOrganization('master:edit');
    const c = this.configs[resource];
    const before = await this.row(db, c, id);
    if (before.isActive === active)
      throw Errors.invalidTransition(`${c.noun} is already ${active ? 'active' : 'inactive'}.`);
    return this.write(
      db,
      tenantId,
      c,
      before,
      expectedVersion,
      `${c.resourceType}.${active ? 'activated' : 'deactivated'}`,
      { isActive: active },
      reason,
    );
  }

  private async write(
    db: Db,
    tenantId: string,
    c: MasterConfig,
    before: Row,
    expectedVersion: number,
    action: string,
    values: Input,
    reason?: string,
  ) {
    const [row] = (await db
      .update(c.table)
      .set({
        ...values,
        version: sql`${c.table.version} + 1`,
        updatedAt: new Date(),
        updatedBy: RequestContextStore.get()?.actor?.id ?? null,
      } as never)
      .where(and(eq(c.table.id, before.id), eq(c.table.version, expectedVersion)))
      .returning()) as Row[];
    if (!row) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action,
      resourceType: c.resourceType,
      resourceId: row.id,
      reason,
      changes: diffChanges(before, row, c.audited as never),
    });
    await this.outbox.add(db, {
      tenantId,
      type: action,
      aggregateType: c.resourceType,
      aggregateId: row.id,
      payload: { id: row.id, isActive: row.isActive },
    });
    return (await c.toItems([row], this.ctx(db)))[0];
  }
}

const encodeOffset = (n: number) => Buffer.from(`o:${n}`).toString('base64url');
function decodeOffset(cursor?: string): number {
  if (!cursor) return 0;
  const m = /^o:(\d{1,7})$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  if (!m) throw Errors.badRequest('Invalid cursor.');
  return Number(m[1]);
}
