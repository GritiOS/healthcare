import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService, Db } from '../database/database.service';

/** Live count of something a module owns (for example active branches), measured in the tenant's transaction. */
export type GaugeFn = (db: Db, tenantId: string) => Promise<number>;

/**
 * Usage sources registered by the modules that own the data (dependency inversion: the subscription engine does not
 * read other modules' tables). Keys match the `limit.*` entitlement they are measured against.
 */
@Injectable()
export class UsageRegistry {
  private readonly gauges = new Map<string, GaugeFn>();

  registerGauge(metric: string, fn: GaugeFn): void {
    this.gauges.set(metric, fn);
  }

  gauge(metric: string): GaugeFn | undefined {
    return this.gauges.get(metric);
  }

  metrics(): string[] {
    return [...this.gauges.keys()];
  }
}

const monthPeriod = (d: Date) => d.toISOString().slice(0, 7);

/** Usage measurement: live gauges plus period counters (patient visits, storage, messages, API calls). */
@Injectable()
export class UsageService {
  constructor(
    private readonly db: DatabaseService,
    private readonly registry: UsageRegistry,
  ) {}

  /** Increments a monthly counter (or a running total when `monthly` is false). Called by later modules. */
  async increment(
    tenantId: string,
    metric: string,
    amount = 1,
    opts: { monthly?: boolean; at?: Date } = {},
  ): Promise<void> {
    const period = opts.monthly === false ? '' : monthPeriod(opts.at ?? new Date());
    await this.db.platformTransaction((db) =>
      db.execute(sql`INSERT INTO platform.usage_counters (tenant_id, metric, period, value) VALUES (${tenantId}, ${metric}, ${period}, ${amount})
                     ON CONFLICT (tenant_id, metric, period) DO UPDATE SET value = platform.usage_counters.value + ${amount}, updated_at = now()`),
    );
  }

  async counter(tenantId: string, metric: string, period: string): Promise<number> {
    const rows = await this.db.platformTransaction((db) =>
      db.execute<{ value: string }>(
        sql`SELECT value FROM platform.usage_counters WHERE tenant_id = ${tenantId} AND metric = ${metric} AND period = ${period}`,
      ),
    );
    return Number(rows.rows[0]?.value ?? 0);
  }

  /** All gauges and the current month's counters for a tenant. */
  async snapshot(tenantId: string, now = new Date()): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    await this.db.tenantTransaction(tenantId, async (db) => {
      for (const metric of this.registry.metrics())
        out[metric] = await this.registry.gauge(metric)!(db, tenantId);
    });
    const period = monthPeriod(now);
    const rows = await this.db.platformTransaction((db) =>
      db.execute<{ metric: string; value: string; period: string }>(
        sql`SELECT metric, value, period FROM platform.usage_counters WHERE tenant_id = ${tenantId} AND period IN (${period}, '')`,
      ),
    );
    for (const r of rows.rows) {
      const key =
        r.metric === 'patient_visits'
          ? 'monthly_visits'
          : r.metric === 'storage_bytes'
            ? 'storage_gb'
            : r.metric;
      out[key] =
        r.metric === 'storage_bytes'
          ? Math.round((Number(r.value) / 1024 ** 3) * 100) / 100
          : Number(r.value);
    }
    return out;
  }
}
