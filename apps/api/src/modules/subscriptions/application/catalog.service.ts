import { Injectable } from '@nestjs/common';
import type { Addon, CreatePriceInput, EntitlementValue, Plan, PlanVersion, Price } from '@hms/contracts';
import { entitlementMapSchema } from '@hms/contracts';
import { and, asc, count, desc, eq, inArray, lte, ne, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { DatabaseService, Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import {
  addonEntitlements,
  addons,
  planEntitlements,
  plans,
  planVersions,
  prices,
  subscriptions,
} from '../infrastructure/schema';

type PriceRow = typeof prices.$inferSelect;
const toPrice = (p: PriceRow): Price => ({
  id: p.id,
  billingCycle: p.billingCycle as Price['billingCycle'],
  currency: p.currency,
  amountMinor: p.amountMinor,
  taxRateBp: p.taxRateBp,
  effectiveFrom: p.effectiveFrom.toISOString(),
});

/** Prices currently in force: the newest row per billing cycle with effective_from ≤ now. */
export function currentPrices(rows: PriceRow[], now = new Date()): PriceRow[] {
  const byCycle = new Map<string, PriceRow>();
  for (const p of [...rows].sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())) {
    if (p.effectiveFrom <= now && !byCycle.has(p.billingCycle)) byCycle.set(p.billingCycle, p);
  }
  return [...byCycle.values()];
}

/** Plans, immutable published versions, entitlements, prices and add-ons (SR-01). */
@Injectable()
export class CatalogService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  // ------------------------------------------------------------------------------------------ plans

  async listPlans(opts: { publicOnly?: boolean } = {}): Promise<Plan[]> {
    return this.db.platformTransaction(async (db) => {
      const rows = await db
        .select()
        .from(plans)
        .where(opts.publicOnly ? and(eq(plans.isPublic, true), eq(plans.status, 'active')) : undefined)
        .orderBy(asc(plans.sortOrder), asc(plans.name));
      return Promise.all(rows.map((p) => this.withVersions(db, p)));
    });
  }

  async getPlan(id: string): Promise<Plan> {
    return this.db.platformTransaction(async (db) => {
      const [p] = await db.select().from(plans).where(eq(plans.id, id));
      if (!p) throw Errors.notFound('Plan');
      return this.withVersions(db, p);
    });
  }

  async createPlan(input: {
    code: string;
    name: string;
    description?: string;
    isPublic: boolean;
    sortOrder: number;
  }): Promise<Plan> {
    const id = await this.db.platformTransaction(async (db) => {
      const id = newId();
      const inserted = await db
        .insert(plans)
        .values({
          id,
          code: input.code,
          name: input.name,
          description: input.description ?? null,
          isPublic: input.isPublic,
          sortOrder: input.sortOrder,
        })
        .onConflictDoNothing()
        .returning({ id: plans.id });
      if (!inserted.length) throw Errors.conflict(`Plan code ${input.code} is already in use.`);
      await db.insert(planVersions).values({ id: newId(), planId: id, number: 1, status: 'draft' });
      await this.audit.record(db, {
        tenantId: null,
        action: 'plan.created',
        resourceType: 'plan',
        resourceId: id,
        changes: { code: input.code },
      });
      return id;
    });
    return this.getPlan(id);
  }

  async updatePlan(id: string, input: Record<string, unknown>, expectedVersion: number): Promise<Plan> {
    await this.db.platformTransaction(async (db) => {
      const [row] = await db
        .update(plans)
        .set({ ...input, updatedAt: new Date(), version: sql`${plans.version} + 1` })
        .where(and(eq(plans.id, id), eq(plans.version, expectedVersion)))
        .returning();
      if (!row) throw Errors.versionMismatch();
      await this.audit.record(db, {
        tenantId: null,
        action: 'plan.updated',
        resourceType: 'plan',
        resourceId: id,
        changes: input,
      });
    });
    return this.getPlan(id);
  }

  /** New draft version copied from the latest version (entitlements and durations; prices are added separately). */
  async createDraft(planId: string): Promise<PlanVersion> {
    const id = await this.db.platformTransaction(async (db) => {
      const [latest] = await db
        .select()
        .from(planVersions)
        .where(eq(planVersions.planId, planId))
        .orderBy(desc(planVersions.number))
        .limit(1);
      if (!latest) throw Errors.notFound('Plan');
      if (latest.status === 'draft') throw Errors.conflict('This plan already has a draft version.');
      const id = newId();
      await db.insert(planVersions).values({
        id,
        planId,
        number: latest.number + 1,
        status: 'draft',
        graceDays: latest.graceDays,
        restrictedDays: latest.restrictedDays,
      });
      const ents = await db
        .select()
        .from(planEntitlements)
        .where(eq(planEntitlements.planVersionId, latest.id));
      if (ents.length)
        await db
          .insert(planEntitlements)
          .values(ents.map((e) => ({ planVersionId: id, key: e.key, value: e.value })));
      await this.audit.record(db, {
        tenantId: null,
        action: 'plan_version.drafted',
        resourceType: 'plan_version',
        resourceId: id,
      });
      return id;
    });
    return this.getVersion(id);
  }

  async getVersion(id: string, db?: Db): Promise<PlanVersion> {
    const run = async (tx: Db) => {
      const [v] = await tx.select().from(planVersions).where(eq(planVersions.id, id));
      if (!v) throw Errors.notFound('Plan version');
      return (await this.versionDetails(tx, [v]))[0]!;
    };
    return db ? run(db) : this.db.platformTransaction(run);
  }

  async updateVersion(
    id: string,
    input: { graceDays?: number; restrictedDays?: number; notes?: string | null },
    expectedVersion: number,
  ) {
    await this.db.platformTransaction(async (db) => {
      await this.assertDraft(db, id);
      const [row] = await db
        .update(planVersions)
        .set({ ...input, updatedAt: new Date(), version: sql`${planVersions.version} + 1` })
        .where(and(eq(planVersions.id, id), eq(planVersions.version, expectedVersion)))
        .returning();
      if (!row) throw Errors.versionMismatch();
    });
    return this.getVersion(id);
  }

  /** Replaces the entitlement set of a draft version. */
  async setVersionEntitlements(id: string, map: Record<string, EntitlementValue>): Promise<PlanVersion> {
    const parsed = this.parseEntitlements(map);
    await this.db.platformTransaction(async (db) => {
      await this.assertDraft(db, id);
      await db.delete(planEntitlements).where(eq(planEntitlements.planVersionId, id));
      const entries = Object.entries(parsed);
      if (entries.length)
        await db
          .insert(planEntitlements)
          .values(entries.map(([key, value]) => ({ planVersionId: id, key, value })));
      await db
        .update(planVersions)
        .set({ updatedAt: new Date(), version: sql`${planVersions.version} + 1` })
        .where(eq(planVersions.id, id));
      await this.audit.record(db, {
        tenantId: null,
        action: 'plan_version.entitlements_set',
        resourceType: 'plan_version',
        resourceId: id,
        changes: parsed,
      });
    });
    return this.getVersion(id);
  }

  /** Publishing makes the version immutable and retires the previous published version for new sales. */
  async publish(id: string, expectedVersion: number): Promise<PlanVersion> {
    await this.db.platformTransaction(async (db) => {
      const v = await this.assertDraft(db, id);
      await db
        .update(planVersions)
        .set({ status: 'retired', updatedAt: new Date() })
        .where(and(eq(planVersions.planId, v.planId), eq(planVersions.status, 'published')));
      const [row] = await db
        .update(planVersions)
        .set({
          status: 'published',
          publishedAt: new Date(),
          updatedAt: new Date(),
          version: sql`${planVersions.version} + 1`,
        })
        .where(and(eq(planVersions.id, id), eq(planVersions.version, expectedVersion)))
        .returning();
      if (!row) throw Errors.versionMismatch();
      await this.audit.record(db, {
        tenantId: null,
        action: 'plan_version.published',
        resourceType: 'plan_version',
        resourceId: id,
      });
    });
    return this.getVersion(id);
  }

  /** Prices are append-only rows with an effective date; they may be added to published versions (SR-03). */
  async addPrice(
    target: { planVersionId?: string; addonId?: string },
    input: CreatePriceInput,
  ): Promise<Price> {
    return this.db.platformTransaction(async (db) => {
      if (target.planVersionId) {
        const [v] = await db.select().from(planVersions).where(eq(planVersions.id, target.planVersionId));
        if (!v) throw Errors.notFound('Plan version');
        if (v.status === 'retired') throw Errors.invalidTransition('Retired versions cannot get new prices.');
        if (input.billingCycle === 'one_time')
          throw Errors.validation([
            { field: 'billingCycle', code: 'invalid', message: 'Plans are billed monthly or annually.' },
          ]);
      } else {
        const [a] = await db.select().from(addons).where(eq(addons.id, target.addonId!));
        if (!a) throw Errors.notFound('Add-on');
      }
      const [row] = await db
        .insert(prices)
        .values({
          id: newId(),
          planVersionId: target.planVersionId ?? null,
          addonId: target.addonId ?? null,
          billingCycle: input.billingCycle,
          amountMinor: input.amountMinor,
          taxRateBp: input.taxRateBp,
          effectiveFrom: input.effectiveFrom ? new Date(input.effectiveFrom) : new Date(),
        })
        .returning();
      await this.audit.record(db, {
        tenantId: null,
        action: 'price.added',
        resourceType: target.planVersionId ? 'plan_version' : 'addon',
        resourceId: target.planVersionId ?? target.addonId,
        changes: { ...input },
      });
      return toPrice(row!);
    });
  }

  // ------------------------------------------------------------------------------------------ add-ons

  async listAddons(opts: { activeOnly?: boolean } = {}): Promise<Addon[]> {
    return this.db.platformTransaction(async (db) => {
      const rows = await db
        .select()
        .from(addons)
        .where(opts.activeOnly ? eq(addons.status, 'active') : undefined)
        .orderBy(asc(addons.name));
      return this.addonDetails(db, rows);
    });
  }

  async createAddon(input: {
    code: string;
    name: string;
    description?: string;
    kind: 'module' | 'quantity' | 'consumable';
  }): Promise<Addon> {
    return this.db.platformTransaction(async (db) => {
      const id = newId();
      const ins = await db
        .insert(addons)
        .values({
          id,
          code: input.code,
          name: input.name,
          description: input.description ?? null,
          kind: input.kind,
        })
        .onConflictDoNothing()
        .returning();
      if (!ins.length) throw Errors.conflict(`Add-on code ${input.code} is already in use.`);
      await this.audit.record(db, {
        tenantId: null,
        action: 'addon.created',
        resourceType: 'addon',
        resourceId: id,
        changes: input,
      });
      return (await this.addonDetails(db, ins))[0]!;
    });
  }

  async setAddonEntitlements(id: string, map: Record<string, EntitlementValue>): Promise<Addon> {
    const parsed = this.parseEntitlements(map);
    return this.db.platformTransaction(async (db) => {
      const [a] = await db.select().from(addons).where(eq(addons.id, id));
      if (!a) throw Errors.notFound('Add-on');
      const [{ inUse }] = (
        await db.execute<{ inUse: number }>(
          sql`SELECT count(*)::int AS "inUse" FROM platform.subscription_addons WHERE addon_id = ${id}`,
        )
      ).rows as [{ inUse: number }];
      if (inUse > 0)
        throw Errors.invalidTransition(
          'This add-on has been sold; create a new add-on instead of changing what it grants.',
        );
      await db.delete(addonEntitlements).where(eq(addonEntitlements.addonId, id));
      const entries = Object.entries(parsed);
      if (entries.length)
        await db
          .insert(addonEntitlements)
          .values(entries.map(([key, value]) => ({ addonId: id, key, value })));
      await this.audit.record(db, {
        tenantId: null,
        action: 'addon.entitlements_set',
        resourceType: 'addon',
        resourceId: id,
        changes: parsed,
      });
      return (await this.addonDetails(db, [a]))[0]!;
    });
  }

  async setAddonStatus(id: string, status: 'active' | 'retired', expectedVersion: number): Promise<Addon> {
    return this.db.platformTransaction(async (db) => {
      const [row] = await db
        .update(addons)
        .set({ status, updatedAt: new Date(), version: sql`${addons.version} + 1` })
        .where(and(eq(addons.id, id), eq(addons.version, expectedVersion)))
        .returning();
      if (!row) throw Errors.versionMismatch();
      return (await this.addonDetails(db, [row]))[0]!;
    });
  }

  // ------------------------------------------------------------------------------------------ helpers for subscriptions

  /** Published version of a plan (for sales). */
  async publishedVersionOf(db: Db, planCode: string) {
    const [row] = await db
      .select({ plan: plans, v: planVersions })
      .from(planVersions)
      .innerJoin(plans, eq(plans.id, planVersions.planId))
      .where(and(eq(plans.code, planCode), eq(planVersions.status, 'published')));
    if (!row || row.plan.status !== 'active')
      throw Errors.validation([
        { field: 'planCode', code: 'not_found', message: 'No published plan with this code.' },
      ]);
    return row;
  }

  async priceFor(
    db: Db,
    target: { planVersionId?: string; addonId?: string },
    cycle: string,
    now = new Date(),
  ) {
    const rows = await db
      .select()
      .from(prices)
      .where(
        and(
          target.planVersionId
            ? eq(prices.planVersionId, target.planVersionId)
            : eq(prices.addonId, target.addonId!),
          eq(prices.billingCycle, cycle),
          lte(prices.effectiveFrom, now),
        ),
      )
      .orderBy(desc(prices.effectiveFrom))
      .limit(1);
    return rows[0];
  }

  async entitlementsOf(db: Db, planVersionId: string): Promise<Record<string, EntitlementValue>> {
    const rows = await db
      .select()
      .from(planEntitlements)
      .where(eq(planEntitlements.planVersionId, planVersionId));
    return Object.fromEntries(rows.map((r) => [r.key, r.value as EntitlementValue]));
  }

  private parseEntitlements(map: Record<string, EntitlementValue>) {
    const parsed = entitlementMapSchema.safeParse(map);
    if (!parsed.success) {
      throw Errors.validation(
        parsed.error.issues.map((i) => ({
          field: ['entitlements', ...i.path].join('.'),
          code: i.code,
          message: i.message,
        })),
      );
    }
    return parsed.data;
  }

  private async assertDraft(db: Db, id: string) {
    const [v] = await db.select().from(planVersions).where(eq(planVersions.id, id)).for('update');
    if (!v) throw Errors.notFound('Plan version');
    if (v.status !== 'draft')
      throw Errors.invalidTransition('Published versions cannot be changed; create a new draft version.');
    return v;
  }

  private async withVersions(db: Db, p: typeof plans.$inferSelect): Promise<Plan> {
    const versions = await db
      .select()
      .from(planVersions)
      .where(eq(planVersions.planId, p.id))
      .orderBy(desc(planVersions.number));
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      description: p.description,
      isPublic: p.isPublic,
      sortOrder: p.sortOrder,
      status: p.status as Plan['status'],
      versions: await this.versionDetails(db, versions),
      version: p.version,
    };
  }

  private async versionDetails(db: Db, rows: (typeof planVersions.$inferSelect)[]): Promise<PlanVersion[]> {
    if (!rows.length) return [];
    const ids = rows.map((v) => v.id);
    const ents = await db.select().from(planEntitlements).where(inArray(planEntitlements.planVersionId, ids));
    const priceRows = await db.select().from(prices).where(inArray(prices.planVersionId, ids));
    const counts = await db
      .select({ id: subscriptions.planVersionId, n: count() })
      .from(subscriptions)
      .where(and(inArray(subscriptions.planVersionId, ids), ne(subscriptions.status, 'archived')))
      .groupBy(subscriptions.planVersionId);
    return rows.map((v) => ({
      id: v.id,
      number: v.number,
      status: v.status as PlanVersion['status'],
      graceDays: v.graceDays,
      restrictedDays: v.restrictedDays,
      notes: v.notes,
      publishedAt: v.publishedAt?.toISOString() ?? null,
      entitlements: Object.fromEntries(
        ents.filter((e) => e.planVersionId === v.id).map((e) => [e.key, e.value as EntitlementValue]),
      ),
      prices: currentPrices(priceRows.filter((p) => p.planVersionId === v.id)).map(toPrice),
      subscriberCount: Number(counts.find((c) => c.id === v.id)?.n ?? 0),
      version: v.version,
    }));
  }

  private async addonDetails(db: Db, rows: (typeof addons.$inferSelect)[]): Promise<Addon[]> {
    if (!rows.length) return [];
    const ids = rows.map((a) => a.id);
    const ents = await db.select().from(addonEntitlements).where(inArray(addonEntitlements.addonId, ids));
    const priceRows = await db.select().from(prices).where(inArray(prices.addonId, ids));
    return rows.map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
      description: a.description,
      kind: a.kind as Addon['kind'],
      status: a.status as Addon['status'],
      entitlements: Object.fromEntries(
        ents.filter((e) => e.addonId === a.id).map((e) => [e.key, e.value as EntitlementValue]),
      ),
      prices: currentPrices(priceRows.filter((p) => p.addonId === a.id)).map(toPrice),
      version: a.version,
    }));
  }
}
