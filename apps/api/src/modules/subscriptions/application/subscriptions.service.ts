import { Inject, Injectable } from '@nestjs/common';
import {
  ENTITLEMENT_CATALOGUE,
  EntitlementValue,
  READ_ONLY_SUBSCRIPTION_STATES,
  Subscription,
  SubscriptionStatus,
} from '@hms/contracts';
import { and, desc, eq, gt, isNull, ne, or, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db, newId } from '../../../platform/database';
import { OutboxService } from '../../../platform/events';
import { AppError, Errors } from '../../../platform/http';
import { SubscriptionStatusCache } from '../../../platform/tenancy';
import { UsageService } from '../../../platform/usage';
import { addCycle, Cycle, monthlyEquivalent, upgradeCharge } from '../domain/billing';
import { evaluateStatus, readOnlyUntil, StatusInputs } from '../domain/lifecycle';
import {
  addonEntitlements,
  addons,
  entitlementOverrides,
  plans,
  planVersions,
  subscriptionAddons,
  SubscriptionRow,
  subscriptions,
} from '../infrastructure/schema';
import { CatalogService } from './catalog.service';
import { InvoicesService } from './invoices.service';
import { PAYMENT_GATEWAY, PaymentGateway } from './payment-gateway';
import { PlatformSettingsService } from './platform-settings.service';

const LIMIT_KEYS = ENTITLEMENT_CATALOGUE.filter((e) => e.kind === 'limit');
const FEATURE_KEYS = ENTITLEMENT_CATALOGUE.filter((e) => e.kind === 'feature').map((e) => e.key);
/** Live counts that a downgrade must fit (SR-05). */
const GAUGE_LIMITS = ['doctors', 'staff_users', 'hospitals', 'branches', 'beds'];

/** Subscriptions: trial, conversion, plan changes, add-ons, cancellation, overrides and status (SR-02…SR-09). */
@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly catalog: CatalogService,
    private readonly invoices: InvoicesService,
    private readonly settings: PlatformSettingsService,
    private readonly usage: UsageService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly statusCache: SubscriptionStatusCache,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
  ) {}

  // ------------------------------------------------------------------------------------------ trial

  /** Starts the default trial inside the registration transaction (AC-02). */
  async startTrial(db: Db, tenantId: string, now = new Date()): Promise<void> {
    const trial = await this.settings.get('trial', db);
    const { v } = await this.catalog.publishedVersionOf(db, trial.planCode);
    const id = newId();
    await db.insert(subscriptions).values({
      id,
      tenantId,
      planVersionId: v.id,
      status: 'trialing',
      isTrial: true,
      trialEndsAt: new Date(now.getTime() + trial.days * 86_400_000),
      statusChangedAt: now,
    });
    await this.audit.record(db, {
      tenantId,
      action: 'subscription.trial_started',
      resourceType: 'subscription',
      resourceId: id,
      changes: trial,
    });
    await this.outbox.add(db, {
      tenantId,
      type: 'subscription.trial_started',
      aggregateType: 'subscription',
      aggregateId: id,
      payload: { subscriptionId: id, ...trial },
    });
  }

  // ------------------------------------------------------------------------------------------ read

  async view(tenantId: string, now = new Date()): Promise<Subscription> {
    const sub = await this.current(tenantId);
    const snapshot = await this.usage.snapshot(tenantId, now);
    return this.db.platformTransaction(async (db) => {
      const [pv] = await db
        .select({ v: planVersions, p: plans })
        .from(planVersions)
        .innerJoin(plans, eq(plans.id, planVersions.planId))
        .where(eq(planVersions.id, sub.planVersionId));
      const pending = sub.pendingPlanVersionId
        ? (
            await db
              .select({ p: plans })
              .from(planVersions)
              .innerJoin(plans, eq(plans.id, planVersions.planId))
              .where(eq(planVersions.id, sub.pendingPlanVersionId))
          )[0]
        : undefined;
      const value = async (key: string) =>
        (
          await db.execute<{ v: EntitlementValue | null }>(
            sql`SELECT platform.subscription_entitlement(${tenantId}::uuid, ${key}) AS v`,
          )
        ).rows[0]?.v ?? null;
      const usage = [];
      for (const l of LIMIT_KEYS) {
        const metric = l.key.slice('limit.'.length);
        const v = await value(l.key);
        usage.push({
          key: metric,
          label: l.label,
          used: snapshot[metric] ?? 0,
          limit: v && 'limit' in v ? v.limit : null,
        });
      }
      const features: Record<string, boolean> = {};
      for (const k of FEATURE_KEYS) {
        const v = await value(k);
        features[k] = !!(v && 'enabled' in v && v.enabled);
      }
      const subAddons = await db
        .select({ sa: subscriptionAddons, a: addons })
        .from(subscriptionAddons)
        .innerJoin(addons, eq(addons.id, subscriptionAddons.addonId))
        .where(
          and(
            eq(subscriptionAddons.subscriptionId, sub.id),
            or(isNull(subscriptionAddons.endsAt), gt(subscriptionAddons.endsAt, now)),
          ),
        );
      const open = await this.invoices.openInvoices(db, sub.id);
      const inputs = await this.statusInputs(db, sub);
      const payment = await this.gateway.paymentOptionFor(open[0] ?? null);
      return {
        id: sub.id,
        tenantId,
        status: sub.status as SubscriptionStatus,
        readOnly:
          READ_ONLY_SUBSCRIPTION_STATES.includes(sub.status as SubscriptionStatus) ||
          sub.status === 'archived',
        plan: { code: pv!.p.code, name: pv!.p.name, versionId: pv!.v.id, versionNumber: pv!.v.number },
        isTrial: sub.isTrial,
        trialEndsAt: sub.trialEndsAt?.toISOString() ?? null,
        billingCycle: (sub.billingCycle as Cycle | null) ?? null,
        price:
          sub.amountMinor !== null
            ? { amountMinor: sub.amountMinor, currency: sub.currency, taxRateBp: sub.taxRateBp ?? 0 }
            : null,
        currentPeriodStart: sub.currentPeriodStart?.toISOString() ?? null,
        currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
        cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
        cancelledAt: sub.cancelledAt?.toISOString() ?? null,
        readOnlyUntil: readOnlyUntil(inputs, sub.status as SubscriptionStatus)?.toISOString() ?? null,
        pendingChange:
          pending && sub.pendingBillingCycle
            ? {
                planCode: pending.p.code,
                planName: pending.p.name,
                billingCycle: sub.pendingBillingCycle as Cycle,
                holdReason: sub.pendingHoldReason,
              }
            : null,
        addons: subAddons.map((x) => ({
          id: x.sa.id,
          code: x.a.code,
          name: x.a.name,
          quantity: x.sa.quantity,
          endsAt: x.sa.endsAt?.toISOString() ?? null,
        })),
        usage,
        features,
        outstandingMinor: open.reduce((s, i) => s + (i.totalMinor - i.paidMinor), 0),
        paymentInstructions: payment.instructions,
        statusChangedAt: sub.statusChangedAt.toISOString(),
        version: sub.version,
      };
    }, tenantId);
  }

  async current(tenantId: string, db?: Db): Promise<SubscriptionRow> {
    const read = (tx: Db) =>
      tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.tenantId, tenantId))
        .orderBy(sql`(${subscriptions.status} = 'archived')`, desc(subscriptions.createdAt))
        .limit(1);
    const [row] = db ? await read(db) : await this.db.platformTransaction(read);
    if (!row) throw Errors.notFound('Subscription');
    return row;
  }

  // ------------------------------------------------------------------------------------------ plan changes

  /**
   * Conversion from trial, upgrade (immediate, prorated invoice) or downgrade (period end, usage pre-check)
   * (SR-03…SR-05). `issueInvoice: false` lets platform staff change a plan without billing (contract deals).
   */
  async changePlan(
    tenantId: string,
    input: { planCode: string; billingCycle: Cycle; issueInvoice?: boolean },
    expectedVersion: number,
    now = new Date(),
  ): Promise<{ effective: 'now' | 'period_end'; invoiceId: string | null }> {
    const result = await this.db.platformTransaction(async (db) => {
      const sub = await this.lock(db, tenantId, expectedVersion);
      if (sub.status === 'archived' || sub.status === 'cancelled')
        throw Errors.invalidTransition('Start a new subscription with the platform team.');
      const target = await this.catalog.publishedVersionOf(db, input.planCode);
      const price = await this.catalog.priceFor(db, { planVersionId: target.v.id }, input.billingCycle, now);
      const issueInvoice = input.issueInvoice !== false;
      if (issueInvoice && !price) {
        throw Errors.conflict(
          `No ${input.billingCycle} price is set for ${target.plan.name}. Ask the platform team.`,
        );
      }
      const amount = price?.amountMinor ?? 0;
      const taxRateBp = price?.taxRateBp ?? 0;

      // Conversion from trial or a trial-expired state: a new paid period starts now.
      if (sub.isTrial) {
        const end = addCycle(now, input.billingCycle);
        await this.update(db, sub, {
          planVersionId: target.v.id,
          isTrial: false,
          billingCycle: input.billingCycle,
          amountMinor: amount,
          taxRateBp,
          currentPeriodStart: now,
          currentPeriodEnd: end,
          ...this.clearPending(),
        });
        const invoice = issueInvoice
          ? await this.invoices.issue(
              db,
              { ...sub, currency: sub.currency },
              'subscription',
              [this.planLine(target.plan.name, input.billingCycle, now, end, amount, taxRateBp)],
              { now, periodStart: now, periodEnd: end },
            )
          : null;
        await this.record(db, sub, 'subscription.converted', {
          plan: input.planCode,
          cycle: input.billingCycle,
        });
        return { effective: 'now' as const, invoiceId: invoice?.id ?? null };
      }

      const oldAmount = sub.amountMinor ?? 0;
      const oldCycle = (sub.billingCycle as Cycle) ?? input.billingCycle;
      const isUpgrade =
        monthlyEquivalent(amount, input.billingCycle) >= monthlyEquivalent(oldAmount, oldCycle) &&
        target.v.id !== sub.planVersionId;
      const sameAsCurrent = target.v.id === sub.planVersionId && input.billingCycle === oldCycle;
      if (sameAsCurrent) throw Errors.conflict('This is already the current plan and billing cycle.');

      if (isUpgrade || !issueInvoice) {
        const charge = upgradeCharge({
          oldAmount,
          oldCycle,
          newAmount: amount,
          newCycle: input.billingCycle,
          periodStart: sub.currentPeriodStart ?? now,
          periodEnd: sub.currentPeriodEnd ?? addCycle(now, oldCycle),
          now,
        });
        const periodStart = charge.restartPeriod ? now : (sub.currentPeriodStart ?? now);
        const periodEnd = charge.restartPeriod
          ? addCycle(now, input.billingCycle)
          : (sub.currentPeriodEnd ?? addCycle(now, input.billingCycle));
        await this.update(db, sub, {
          planVersionId: target.v.id,
          billingCycle: input.billingCycle,
          amountMinor: amount,
          taxRateBp,
          currentPeriodStart: periodStart,
          currentPeriodEnd: periodEnd,
          ...this.clearPending(),
        });
        const invoice =
          issueInvoice && charge.amountMinor > 0
            ? await this.invoices.issue(
                db,
                sub,
                'upgrade',
                [
                  {
                    description: `Upgrade to ${target.plan.name} (${input.billingCycle}), ${now.toISOString().slice(0, 10)} – ${periodEnd.toISOString().slice(0, 10)}`,
                    quantity: 1,
                    unitAmountMinor: charge.amountMinor,
                    taxRateBp,
                  },
                ],
                { now, periodStart: now, periodEnd },
              )
            : null;
        await this.record(db, sub, 'subscription.upgraded', {
          plan: input.planCode,
          cycle: input.billingCycle,
          chargeMinor: charge.amountMinor,
        });
        return { effective: 'now' as const, invoiceId: invoice?.id ?? null };
      }

      // Downgrade: check that current usage fits the new limits, then schedule for the period end.
      const violations = await this.limitViolations(db, tenantId, sub, target.v.id, now);
      if (violations.length) {
        throw new AppError(
          'limit-exceeded',
          'Current usage is above the limits of the chosen plan. Reduce usage first.',
          undefined,
          { violations },
        );
      }
      await this.update(db, sub, {
        pendingPlanVersionId: target.v.id,
        pendingBillingCycle: input.billingCycle,
        pendingAmountMinor: amount,
        pendingTaxRateBp: taxRateBp,
        pendingHoldReason: null,
      });
      await this.record(db, sub, 'subscription.downgrade_scheduled', {
        plan: input.planCode,
        cycle: input.billingCycle,
        at: sub.currentPeriodEnd,
      });
      return { effective: 'period_end' as const, invoiceId: null };
    }, tenantId);
    await this.evaluate(tenantId, now);
    return result;
  }

  async cancel(
    tenantId: string,
    opts: { immediate: boolean; reason?: string },
    expectedVersion: number,
    now = new Date(),
  ): Promise<void> {
    await this.db.platformTransaction(async (db) => {
      const sub = await this.lock(db, tenantId, expectedVersion);
      if (sub.status === 'cancelled' || sub.status === 'archived')
        throw Errors.invalidTransition('The subscription is already cancelled.');
      if (opts.immediate || sub.isTrial) {
        await this.update(db, sub, {
          status: 'cancelled',
          cancelledAt: now,
          statusChangedAt: now,
          cancelAtPeriodEnd: false,
          ...this.clearPending(),
        });
        await this.record(db, sub, 'subscription.cancelled', { immediate: true }, opts.reason);
      } else {
        await this.update(db, sub, { cancelAtPeriodEnd: true });
        await this.record(
          db,
          sub,
          'subscription.cancellation_scheduled',
          { at: sub.currentPeriodEnd },
          opts.reason,
        );
      }
    }, tenantId);
    await this.statusCache.invalidate(tenantId);
  }

  async undoCancel(tenantId: string, expectedVersion: number): Promise<void> {
    await this.db.platformTransaction(async (db) => {
      const sub = await this.lock(db, tenantId, expectedVersion);
      if (!sub.cancelAtPeriodEnd) throw Errors.invalidTransition('No cancellation is scheduled.');
      await this.update(db, sub, { cancelAtPeriodEnd: false });
      await this.record(db, sub, 'subscription.cancellation_withdrawn', {});
    }, tenantId);
  }

  async buyAddon(
    tenantId: string,
    addonCode: string,
    quantity: number,
    now = new Date(),
  ): Promise<{ invoiceId: string | null }> {
    const out = await this.db.platformTransaction(async (db) => {
      const sub = await this.current(tenantId, db);
      if (
        sub.isTrial ||
        READ_ONLY_SUBSCRIPTION_STATES.includes(sub.status as SubscriptionStatus) ||
        sub.status === 'archived'
      ) {
        throw Errors.invalidTransition('Add-ons can be bought on an active paid subscription.');
      }
      const [addon] = await db
        .select()
        .from(addons)
        .where(and(eq(addons.code, addonCode), eq(addons.status, 'active')));
      if (!addon)
        throw Errors.validation([
          { field: 'addonCode', code: 'not_found', message: 'No active add-on with this code.' },
        ]);
      const cycle = addon.kind === 'consumable' ? 'one_time' : (sub.billingCycle ?? 'monthly');
      const price = await this.catalog.priceFor(db, { addonId: addon.id }, cycle, now);
      if (!price) throw Errors.conflict(`No ${cycle} price is set for ${addon.name}.`);
      const fraction =
        cycle === 'one_time' || !sub.currentPeriodStart || !sub.currentPeriodEnd
          ? 1
          : Math.max(
              0,
              (sub.currentPeriodEnd.getTime() - now.getTime()) /
                (sub.currentPeriodEnd.getTime() - sub.currentPeriodStart.getTime()),
            );
      await db.insert(subscriptionAddons).values({
        id: newId(),
        subscriptionId: sub.id,
        addonId: addon.id,
        quantity,
        amountMinor: price.amountMinor,
        taxRateBp: price.taxRateBp,
        billingCycle: cycle,
        startsAt: now,
      });
      const invoice = await this.invoices.issue(
        db,
        sub,
        'addon',
        [
          {
            description: `${addon.name}${cycle === 'one_time' ? '' : ' (until period end)'}`,
            quantity,
            unitAmountMinor: Math.round(price.amountMinor * fraction),
            taxRateBp: price.taxRateBp,
          },
        ],
        { now, periodStart: now, periodEnd: cycle === 'one_time' ? null : sub.currentPeriodEnd },
      );
      await this.record(db, sub, 'subscription.addon_added', { addon: addonCode, quantity });
      return { invoiceId: invoice.id };
    }, tenantId);
    await this.evaluate(tenantId, now);
    return out;
  }

  async extendTrial(tenantId: string, days: number, reason: string, now = new Date()): Promise<void> {
    await this.db.platformTransaction(async (db) => {
      const sub = await this.current(tenantId, db);
      if (!sub.isTrial) throw Errors.invalidTransition('Only trials can be extended.');
      const base = sub.trialEndsAt && sub.trialEndsAt > now ? sub.trialEndsAt : now;
      await this.update(db, sub, { trialEndsAt: new Date(base.getTime() + days * 86_400_000) });
      await this.record(db, sub, 'subscription.trial_extended', { days }, reason);
    }, tenantId);
    await this.evaluate(tenantId, now);
  }

  // ------------------------------------------------------------------------------------------ overrides

  async listOverrides(tenantId: string) {
    const rows = await this.db.platformTransaction((db) =>
      db
        .select()
        .from(entitlementOverrides)
        .where(and(eq(entitlementOverrides.tenantId, tenantId), isNull(entitlementOverrides.revokedAt)))
        .orderBy(desc(entitlementOverrides.createdAt)),
    );
    return rows.map((o) => ({
      id: o.id,
      key: o.key,
      value: o.value as EntitlementValue,
      reason: o.reason,
      expiresAt: o.expiresAt?.toISOString() ?? null,
      createdAt: o.createdAt.toISOString(),
    }));
  }

  async addOverride(
    tenantId: string,
    input: { key: string; value: EntitlementValue; reason: string; expiresAt?: string },
  ) {
    const id = newId();
    await this.db.platformTransaction(async (db) => {
      await db.insert(entitlementOverrides).values({
        id,
        tenantId,
        key: input.key,
        value: input.value,
        reason: input.reason,
        approvedBy: RequestContextStore.requireUserId(),
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      });
      await this.audit.record(db, {
        tenantId,
        action: 'entitlement_override.added',
        resourceType: 'entitlement_override',
        resourceId: id,
        reason: input.reason,
        changes: { key: input.key, value: input.value },
      });
    }, tenantId);
    return (await this.listOverrides(tenantId)).find((o) => o.id === id)!;
  }

  async revokeOverride(overrideId: string): Promise<void> {
    const [row] = await this.db.platformTransaction((db) =>
      db.select().from(entitlementOverrides).where(eq(entitlementOverrides.id, overrideId)),
    );
    if (!row || row.revokedAt) throw Errors.notFound('Override');
    await this.db.platformTransaction(async (db) => {
      await db
        .update(entitlementOverrides)
        .set({ revokedAt: new Date() })
        .where(eq(entitlementOverrides.id, overrideId));
      await this.audit.record(db, {
        tenantId: row.tenantId,
        action: 'entitlement_override.revoked',
        resourceType: 'entitlement_override',
        resourceId: overrideId,
      });
    }, row.tenantId);
  }

  // ------------------------------------------------------------------------------------------ status

  /** Re-evaluates and stores the status at `now` (after payments, changes and in the lifecycle job). */
  async evaluate(tenantId: string, now = new Date()): Promise<SubscriptionStatus> {
    const status = await this.db.platformTransaction(async (db) => {
      const sub = await this.current(tenantId, db);
      const inputs = await this.statusInputs(db, sub);
      const next = evaluateStatus(inputs, now);
      if (next.status !== sub.status) {
        await this.update(db, sub, { status: next.status, statusChangedAt: next.since });
        await this.record(db, sub, 'subscription.status_changed', { from: sub.status, to: next.status });
      }
      return next.status;
    }, tenantId);
    await this.statusCache.invalidate(tenantId);
    return status;
  }

  /**
   * Period roll-over (renewals, scheduled downgrades and cancellations) up to `now`; the lifecycle job calls it
   * before `evaluate`.
   */
  async rollOver(tenantId: string, now: Date): Promise<number> {
    return this.db.platformTransaction(async (db) => {
      let renewals = 0;
      for (let guard = 0; guard < 36; guard++) {
        const sub = await this.current(tenantId, db);
        if (
          sub.isTrial ||
          !sub.currentPeriodEnd ||
          !sub.billingCycle ||
          ['cancelled', 'archived'].includes(sub.status)
        )
          break;
        if (sub.currentPeriodEnd > now) break;
        if (sub.cancelAtPeriodEnd) {
          await this.update(db, sub, {
            status: 'cancelled',
            cancelledAt: sub.currentPeriodEnd,
            statusChangedAt: sub.currentPeriodEnd,
            cancelAtPeriodEnd: false,
          });
          await this.record(db, sub, 'subscription.cancelled', { atPeriodEnd: true });
          break;
        }
        let planVersionId = sub.planVersionId;
        let cycle = sub.billingCycle as Cycle;
        let amount = sub.amountMinor ?? 0;
        let taxRateBp = sub.taxRateBp ?? 0;
        let holdReason: string | null = null;
        if (sub.pendingPlanVersionId && sub.pendingBillingCycle) {
          const violations = await this.limitViolations(db, tenantId, sub, sub.pendingPlanVersionId, now);
          if (violations.length) {
            holdReason = `Usage above the new limits: ${violations.map((v) => `${v.key} ${v.used}/${v.limit}`).join(', ')}`;
          } else {
            planVersionId = sub.pendingPlanVersionId;
            cycle = sub.pendingBillingCycle as Cycle;
            amount = sub.pendingAmountMinor ?? 0;
            taxRateBp = sub.pendingTaxRateBp ?? 0;
          }
        }
        const start = sub.currentPeriodEnd;
        const end = addCycle(start, cycle);
        await this.update(db, sub, {
          planVersionId,
          billingCycle: cycle,
          amountMinor: amount,
          taxRateBp,
          currentPeriodStart: start,
          currentPeriodEnd: end,
          ...(holdReason ? { pendingHoldReason: holdReason } : this.clearPending()),
        });
        const [p] = await db
          .select({ name: plans.name })
          .from(planVersions)
          .innerJoin(plans, eq(plans.id, planVersions.planId))
          .where(eq(planVersions.id, planVersionId));
        await this.invoices.issue(
          db,
          sub,
          'renewal',
          [this.planLine(p!.name, cycle, start, end, amount, taxRateBp)],
          { now: start, periodStart: start, periodEnd: end },
        );
        await this.record(db, sub, 'subscription.renewed', {
          periodStart: start,
          periodEnd: end,
          ...(holdReason ? { downgradeHeld: holdReason } : {}),
        });
        renewals += 1;
      }
      return renewals;
    }, tenantId);
  }

  async tenantsToProcess(): Promise<string[]> {
    const rows = await this.db.platformTransaction((db) =>
      db
        .select({ t: subscriptions.tenantId })
        .from(subscriptions)
        .where(ne(subscriptions.status, 'archived')),
    );
    return rows.map((r) => r.t);
  }

  // ------------------------------------------------------------------------------------------ helpers

  private async statusInputs(db: Db, sub: SubscriptionRow): Promise<StatusInputs> {
    const [v] = await db.select().from(planVersions).where(eq(planVersions.id, sub.planVersionId));
    const open = await this.invoices.openInvoices(db, sub.id);
    const { days } = await this.settings.get('billing.exitReadOnlyDays', db);
    return {
      status: sub.status as SubscriptionStatus,
      isTrial: sub.isTrial,
      trialEndsAt: sub.trialEndsAt,
      statusChangedAt: sub.statusChangedAt,
      cancelledAt: sub.cancelledAt,
      oldestUnpaidDueAt: open[0]?.dueAt ?? null,
      graceDays: v!.graceDays,
      restrictedDays: v!.restrictedDays,
      exitReadOnlyDays: days,
    };
  }

  /** Limits the tenant would have on another plan version (plan + current add-ons + overrides) vs live usage. */
  private async limitViolations(
    db: Db,
    tenantId: string,
    sub: SubscriptionRow,
    planVersionId: string,
    now: Date,
  ) {
    const base = await this.catalog.entitlementsOf(db, planVersionId);
    const adds = await db
      .select({
        key: addonEntitlements.key,
        value: addonEntitlements.value,
        qty: subscriptionAddons.quantity,
      })
      .from(subscriptionAddons)
      .innerJoin(addonEntitlements, eq(addonEntitlements.addonId, subscriptionAddons.addonId))
      .where(
        and(
          eq(subscriptionAddons.subscriptionId, sub.id),
          or(isNull(subscriptionAddons.endsAt), gt(subscriptionAddons.endsAt, now)),
        ),
      );
    const overrides = await this.listOverrides(tenantId);
    const snapshot = await this.usage.snapshot(tenantId, now);
    const out: { key: string; limit: number; used: number }[] = [];
    for (const metric of GAUGE_LIMITS) {
      const key = `limit.${metric}`;
      const ov = overrides.find((o) => o.key === key && (!o.expiresAt || new Date(o.expiresAt) > now));
      let limit: number | null | undefined;
      if (ov && 'limit' in ov.value) limit = ov.value.limit;
      else {
        const b = base[key];
        if (!b || !('limit' in b)) continue;
        limit =
          b.limit === null
            ? null
            : b.limit +
              adds
                .filter((a) => a.key === key)
                .reduce((s, a) => s + Number((a.value as { add?: number }).add ?? 0) * a.qty, 0);
      }
      const used = snapshot[metric] ?? 0;
      if (limit !== null && limit !== undefined && used > limit) out.push({ key: metric, limit, used });
    }
    return out;
  }

  private planLine(name: string, cycle: Cycle, start: Date, end: Date, amount: number, taxRateBp: number) {
    return {
      description: `${name} plan (${cycle}), ${start.toISOString().slice(0, 10)} – ${end.toISOString().slice(0, 10)}`,
      quantity: 1,
      unitAmountMinor: amount,
      taxRateBp,
    };
  }

  private clearPending() {
    return {
      pendingPlanVersionId: null,
      pendingBillingCycle: null,
      pendingAmountMinor: null,
      pendingTaxRateBp: null,
      pendingHoldReason: null,
    };
  }

  private async lock(db: Db, tenantId: string, expectedVersion: number): Promise<SubscriptionRow> {
    const sub = await this.current(tenantId, db);
    const [row] = await db.select().from(subscriptions).where(eq(subscriptions.id, sub.id)).for('update');
    if (!row) throw Errors.notFound('Subscription');
    if (row.version !== expectedVersion) throw Errors.versionMismatch();
    return row;
  }

  private async update(db: Db, sub: SubscriptionRow, values: Partial<typeof subscriptions.$inferInsert>) {
    await db
      .update(subscriptions)
      .set({ ...values, updatedAt: new Date(), version: sql`${subscriptions.version} + 1` })
      .where(eq(subscriptions.id, sub.id));
  }

  private async record(
    db: Db,
    sub: SubscriptionRow,
    action: string,
    changes: Record<string, unknown>,
    reason?: string,
  ) {
    await this.audit.record(db, {
      tenantId: sub.tenantId,
      action,
      resourceType: 'subscription',
      resourceId: sub.id,
      reason,
      changes,
    });
    await this.outbox.add(db, {
      tenantId: sub.tenantId,
      type: action,
      aggregateType: 'subscription',
      aggregateId: sub.id,
      payload: { subscriptionId: sub.id, ...changes },
    });
  }
}
