import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Db } from '../database/database.service';
import { Errors } from '../http/app-error';

/** Source of entitlement values. Phase 03: configurable platform defaults. Phase 05: subscription engine. */
export interface EntitlementProvider {
  getValue(db: Db, tenantId: string, key: string): Promise<unknown>;
}

export const ENTITLEMENT_PROVIDER = Symbol('ENTITLEMENT_PROVIDER');

/**
 * Subscription engine (Phase 05): override → plan version + add-ons → platform default, resolved by the
 * tenant-checked security-definer function `platform.subscription_entitlement` (SR-02).
 */
@Injectable()
export class SubscriptionEntitlementProvider implements EntitlementProvider {
  async getValue(db: Db, tenantId: string, key: string): Promise<unknown> {
    const result = await db.execute<{ value: unknown }>(
      sql`SELECT platform.subscription_entitlement(${tenantId}::uuid, ${key}) AS value`,
    );
    return result.rows[0]?.value ?? undefined;
  }
}

/**
 * The only way modules ask what a tenant is entitled to (SUBSCRIPTION_MATRIX.md §1). Modules never check plan
 * names. Must be called inside the tenant's transaction.
 */
@Injectable()
export class EntitlementService {
  private readonly logger = new Logger(EntitlementService.name);

  constructor(@Inject(ENTITLEMENT_PROVIDER) private readonly provider: EntitlementProvider) {}

  /** Features fail closed: an unknown feature is disabled. */
  async isFeatureEnabled(db: Db, tenantId: string, feature: string): Promise<boolean> {
    const value = (await this.provider.getValue(db, tenantId, `feature.${feature}`)) as
      { enabled?: unknown } | undefined;
    return value?.enabled === true;
  }

  /** Returns the limit, or null for unlimited. An undefined metric is a configuration error. */
  async getLimit(db: Db, tenantId: string, metric: string): Promise<number | null> {
    const value = (await this.provider.getValue(db, tenantId, `limit.${metric}`)) as
      { limit?: unknown } | undefined;
    if (value === undefined || !('limit' in value)) {
      this.logger.error({ metric }, 'Entitlement limit is not configured');
      throw new Error(`Entitlement limit "${metric}" is not configured`);
    }
    if (value.limit === null) return null;
    if (typeof value.limit !== 'number' || !Number.isInteger(value.limit) || value.limit < 0) {
      throw new Error(`Entitlement limit "${metric}" has an invalid value`);
    }
    return value.limit;
  }

  /** Throws `limit-exceeded` if activating one more unit would exceed the limit. */
  async assertCanAdd(db: Db, tenantId: string, metric: string, currentActive: number): Promise<void> {
    const limit = await this.getLimit(db, tenantId, metric);
    if (limit !== null && currentActive >= limit) throw Errors.limitExceeded(metric, limit, currentActive);
  }

  async assertFeature(db: Db, tenantId: string, feature: string): Promise<void> {
    if (!(await this.isFeatureEnabled(db, tenantId, feature))) throw Errors.entitlementRequired(feature);
  }
}
