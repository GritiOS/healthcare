import { Injectable } from '@nestjs/common';
import {
  CreateDoctorSetInput,
  DoctorSet,
  DoctorSetKind,
  ORDER_KINDS,
  ORDER_PRIORITIES,
  prescriptionItemInputSchema,
} from '@hms/contracts';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../../platform/audit';
import { RequestContextStore } from '../../../platform/context';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DoctorSetRow, doctorSets } from '../infrastructure/schema';
import { OrdersSource } from './orders-source';

const me = () => RequestContextStore.get()!.actor!.id!;
const orderSetItem = z
  .object({ serviceId: z.uuid(), priority: z.enum(ORDER_PRIORITIES).default('routine') })
  .strict();

/**
 * A doctor's personal prescription and order sets (R11-9). Sets are private to their owner; applying a set fills
 * the prescription pad or the order form, where the doctor reviews every line before saving.
 */
@Injectable()
export class DoctorSetsService {
  constructor(
    private readonly audit: AuditService,
    private readonly source: OrdersSource,
  ) {}

  private describe(r: DoctorSetRow): DoctorSet {
    return { id: r.id, kind: r.kind, name: r.name, items: r.items, isActive: r.isActive, version: r.version };
  }

  /** Items checked for the set's kind; order sets name active lab, radiology or procedure services. */
  private async items(db: Db, kind: DoctorSetKind, items: unknown[]): Promise<Record<string, unknown>[]> {
    const schema = kind === 'prescription' ? prescriptionItemInputSchema : orderSetItem;
    const problems: { field: string; code: string; message: string }[] = [];
    const parsed = items.map((item, i) => {
      const r = schema.safeParse(item);
      if (!r.success)
        for (const issue of r.error.issues)
          problems.push({
            field: ['items', i, ...issue.path].join('.'),
            code: 'invalid',
            message: issue.message,
          });
      return r.data as Record<string, unknown>;
    });
    if (problems.length) throw Errors.validation(problems);
    if (kind === 'orders') {
      const services = await this.source.services(
        db,
        parsed.map((p) => p.serviceId as string),
      );
      parsed.forEach((p, i) => {
        const s = services.get(p.serviceId as string);
        if (!s?.isActive || !(ORDER_KINDS as readonly string[]).includes(s.kind))
          problems.push({
            field: `items.${i}.serviceId`,
            code: 'not_orderable',
            message: 'Choose an active lab, radiology or procedure service.',
          });
      });
      if (problems.length) throw Errors.validation(problems);
    }
    return parsed;
  }

  private async own(db: Db, id: string): Promise<DoctorSetRow> {
    const [row] = await db
      .select()
      .from(doctorSets)
      .where(and(eq(doctorSets.id, id), eq(doctorSets.ownerMembershipId, me())));
    if (!row) throw Errors.notFound('Set');
    return row;
  }

  private duplicate(err: unknown): never {
    if (isPgError(err, PG.UNIQUE_VIOLATION))
      throw Errors.conflict('You already have a set with this name.', { code: 'duplicate_name' });
    throw err;
  }

  async list(db: Db, kind?: DoctorSetKind) {
    const rows = await db
      .select()
      .from(doctorSets)
      .where(and(eq(doctorSets.ownerMembershipId, me()), kind ? eq(doctorSets.kind, kind) : undefined))
      .orderBy(asc(sql`lower(${doctorSets.name})`));
    return { data: rows.map((r) => this.describe(r)) };
  }

  async create(db: Db, tenantId: string, input: CreateDoctorSetInput) {
    const items = await this.items(db, input.kind, input.items);
    const [row] = await db
      .insert(doctorSets)
      .values({
        id: newId(),
        tenantId,
        ownerMembershipId: me(),
        kind: input.kind,
        name: input.name,
        items,
        createdBy: me(),
        updatedBy: me(),
      })
      .returning()
      .catch((e: unknown) => this.duplicate(e));
    await this.audit.record(db, {
      tenantId,
      action: 'doctor_set.created',
      resourceType: 'doctor_set',
      resourceId: row!.id,
      changes: { kind: input.kind, name: input.name, items: items.length },
    });
    return this.describe(row!);
  }

  async update(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: { name?: string; items?: Record<string, unknown>[]; isActive?: boolean },
  ) {
    const row = await this.own(db, id);
    if (row.version !== version) throw Errors.versionMismatch();
    const items = input.items ? await this.items(db, row.kind, input.items) : undefined;
    const [after] = await db
      .update(doctorSets)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(items ? { items } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        updatedAt: new Date(),
        updatedBy: me(),
        version: row.version + 1,
      })
      .where(and(eq(doctorSets.id, id), eq(doctorSets.version, version)))
      .returning()
      .catch((e: unknown) => this.duplicate(e));
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'doctor_set.updated',
      resourceType: 'doctor_set',
      resourceId: id,
      changes: { name: input.name, items: items?.length, isActive: input.isActive },
    });
    return this.describe(after);
  }
}
