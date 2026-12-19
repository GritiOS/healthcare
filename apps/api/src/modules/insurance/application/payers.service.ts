import { Injectable } from '@nestjs/common';
import type { CreatePayerInput, Payer, PayerKind, UpdatePayerInput } from '@hms/contracts';
import { and, asc, eq, inArray, SQL } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { PayerRow, payers } from '../infrastructure/schema';
import { actorId, InsuranceSource, uniq } from './insurance-source';

/** Payer master (R15-1) and payer price lists (R15-2). Organization-wide; never deleted. */
@Injectable()
export class PayersService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly source: InsuranceSource,
  ) {}

  async describe(db: Db, rows: PayerRow[]): Promise<Payer[]> {
    const tpaIds = uniq(rows.map((r) => r.tpaId));
    const [tpas, categories] = await Promise.all([
      tpaIds.length
        ? db.select({ id: payers.id, name: payers.name }).from(payers).where(inArray(payers.id, tpaIds))
        : [],
      this.source.categoryNames(db, uniq(rows.map((r) => r.priceCategoryId))),
    ]);
    const tpaName = new Map(tpas.map((t) => [t.id, t.name]));
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      kind: r.kind,
      tpa: r.tpaId ? { id: r.tpaId, name: tpaName.get(r.tpaId) ?? '' } : null,
      contactPerson: r.contactPerson,
      email: r.email,
      phone: r.phone,
      address: r.address,
      claimNote: r.claimNote,
      creditDays: r.creditDays,
      priceCategory: r.priceCategoryId
        ? { id: r.priceCategoryId, name: categories.get(r.priceCategoryId) ?? '' }
        : null,
      nhcxCode: r.nhcxCode,
      isActive: r.isActive,
      version: r.version,
    }));
  }

  async list(db: Db, q: { kind?: PayerKind; active?: 'true' | 'false' }) {
    const where: SQL[] = [];
    if (q.kind) where.push(eq(payers.kind, q.kind));
    if (q.active) where.push(eq(payers.isActive, q.active === 'true'));
    const rows = await db
      .select()
      .from(payers)
      .where(where.length ? and(...where) : undefined)
      .orderBy(asc(payers.name));
    return { data: await this.describe(db, rows) };
  }

  async load(db: Db, id: string): Promise<PayerRow> {
    const [row] = await db.select().from(payers).where(eq(payers.id, id));
    if (!row) throw Errors.notFound('Payer');
    return row;
  }

  async get(db: Db, id: string): Promise<Payer> {
    return (await this.describe(db, [await this.load(db, id)]))[0]!;
  }

  /** The TPA must be an active payer of kind `tpa`, and only insurers and schemes have one (R15-1). */
  private async checkLinks(
    db: Db,
    self: string | null,
    kind: PayerKind,
    tpaId: string | null,
    categoryId: string | null,
  ) {
    if (tpaId) {
      if (kind !== 'insurer' && kind !== 'government_scheme')
        throw Errors.validation([
          { field: 'tpaId', code: 'kind', message: 'Only an insurer or a scheme is administered by a TPA.' },
        ]);
      const [tpa] = await db.select().from(payers).where(eq(payers.id, tpaId));
      if (!tpa || tpa.kind !== 'tpa' || !tpa.isActive || tpa.id === self)
        throw Errors.validation([{ field: 'tpaId', code: 'not_found', message: 'Choose an active TPA.' }]);
    }
    if (categoryId && !(await this.source.categoryActive(db, categoryId)))
      throw Errors.validation([
        { field: 'priceCategoryId', code: 'not_found', message: 'Patient category not found or inactive.' },
      ]);
  }

  async create(db: Db, tenantId: string, input: CreatePayerInput): Promise<Payer> {
    this.access.assertOrganization('payer:manage');
    await this.checkLinks(db, null, input.kind, input.tpaId, input.priceCategoryId);
    try {
      const [row] = await db
        .insert(payers)
        .values({ id: newId(), tenantId, ...input, createdBy: actorId(), updatedBy: actorId() })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'payer.created',
        resourceType: 'payer',
        resourceId: row!.id,
        changes: { code: input.code, name: input.name, kind: input.kind },
      });
      return this.get(db, row!.id);
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('A payer with this code exists.', { code: 'duplicate' });
      throw e;
    }
  }

  async update(db: Db, tenantId: string, id: string, version: number, input: UpdatePayerInput) {
    this.access.assertOrganization('payer:manage');
    const row = await this.load(db, id);
    if (row.version !== version) throw Errors.versionMismatch();
    const kind = input.kind ?? row.kind;
    const tpaId = input.tpaId !== undefined ? input.tpaId : row.tpaId;
    if (input.kind && input.kind !== row.kind && row.kind === 'tpa') {
      const [served] = await db.select({ id: payers.id }).from(payers).where(eq(payers.tpaId, id)).limit(1);
      if (served)
        throw Errors.invalidTransition('Payers name this TPA. Change them before changing its kind.');
    }
    await this.checkLinks(
      db,
      id,
      kind,
      tpaId,
      input.priceCategoryId !== undefined ? input.priceCategoryId : null,
    );
    const [after] = await db
      .update(payers)
      .set({ ...input, version: version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(payers.id, id), eq(payers.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'payer.updated',
      resourceType: 'payer',
      resourceId: id,
      changes: input,
    });
    return this.get(db, id);
  }
}
