import { Injectable } from '@nestjs/common';
import type { CreateItemInput, Item, UpdateItemInput } from '@hms/contracts';
import { and, asc, eq, ilike, or, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { ItemRow, items } from '../infrastructure/schema';
import { actorId } from './inventory-source';

/** The organization's general (non-pharmacy) item master (R15-40). */
@Injectable()
export class ItemsService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  private async describe(db: Db, rows: ItemRow[]): Promise<Item[]> {
    const ids = [...new Set(rows.flatMap((r) => (r.taxCodeId ? [r.taxCodeId] : [])))];
    const taxes = ids.length
      ? (
          await db.execute<{ id: string; code: string; rate_bp: number }>(
            sql`SELECT id, code, rate_bp FROM app.tax_codes WHERE id = ANY(${`{${ids.join(',')}}`}::uuid[])`,
          )
        ).rows
      : [];
    return rows.map((r) => {
      const t = taxes.find((x) => x.id === r.taxCodeId);
      return {
        id: r.id,
        code: r.code,
        name: r.name,
        unit: r.unit,
        category: r.category,
        hsnCode: r.hsnCode,
        taxCode: t ? { id: t.id, code: t.code, rateBp: t.rate_bp } : null,
        batchTracked: r.batchTracked,
        isActive: r.isActive,
        version: r.version,
      };
    });
  }

  async list(
    db: Db,
    q: { search?: string; category?: string; includeInactive?: boolean },
  ): Promise<{ data: Item[] }> {
    const rows = await db
      .select()
      .from(items)
      .where(
        and(
          q.includeInactive ? undefined : eq(items.isActive, true),
          q.search ? or(ilike(items.name, `%${q.search}%`), ilike(items.code, `%${q.search}%`)) : undefined,
          q.category ? eq(items.category, q.category) : undefined,
        ),
      )
      .orderBy(asc(items.name))
      .limit(1000);
    return { data: await this.describe(db, rows) };
  }

  async get(db: Db, id: string): Promise<Item> {
    const [row] = await db.select().from(items).where(eq(items.id, id));
    if (!row) throw Errors.notFound('Item');
    return (await this.describe(db, [row]))[0]!;
  }

  private async assertTax(db: Db, id: string | null | undefined) {
    if (!id) return;
    const r = await db.execute(sql`SELECT 1 FROM app.tax_codes WHERE id = ${id} AND is_active`);
    if (!r.rows.length)
      throw Errors.validation([{ field: 'taxCodeId', code: 'not_found', message: 'Tax code not found.' }]);
  }

  async create(db: Db, tenantId: string, input: CreateItemInput): Promise<Item> {
    this.access.assertOrganization('master:edit');
    await this.assertTax(db, input.taxCodeId);
    try {
      const [row] = await db
        .insert(items)
        .values({
          id: newId(),
          tenantId,
          code: input.code,
          name: input.name,
          unit: input.unit,
          category: input.category ?? null,
          hsnCode: input.hsnCode ?? null,
          taxCodeId: input.taxCodeId ?? null,
          batchTracked: input.batchTracked,
          createdBy: actorId(),
          updatedBy: actorId(),
        })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'item.created',
        resourceType: 'item',
        resourceId: row!.id,
        changes: { code: input.code, name: input.name },
      });
      return (await this.describe(db, [row!]))[0]!;
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION)) throw Errors.conflict('An item with this code exists.');
      throw e;
    }
  }

  async update(db: Db, tenantId: string, id: string, version: number, input: UpdateItemInput): Promise<Item> {
    this.access.assertOrganization('master:edit');
    const [row] = await db.select().from(items).where(eq(items.id, id)).for('update');
    if (!row) throw Errors.notFound('Item');
    if (row.version !== version) throw Errors.versionMismatch();
    await this.assertTax(db, input.taxCodeId);
    // Batch tracking decides how receipts are numbered; it cannot change once the item has stock rows.
    if (input.batchTracked !== undefined && input.batchTracked !== row.batchTracked) {
      const r = await db.execute(sql`SELECT 1 FROM app.stock_batches WHERE item_id = ${id} LIMIT 1`);
      if (r.rows.length)
        throw Errors.invalidTransition('Batch tracking cannot change once the item has been received.');
    }
    const [after] = await db
      .update(items)
      .set({ ...input, version: row.version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(items.id, id), eq(items.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'item.updated',
      resourceType: 'item',
      resourceId: id,
      changes: input,
    });
    return (await this.describe(db, [after]))[0]!;
  }
}
