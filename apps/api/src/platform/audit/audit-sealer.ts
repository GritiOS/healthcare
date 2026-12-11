import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { DatabaseService, Db } from '../database/database.service';
import { newId } from '../database/ids';
import { canonicalJson } from './audit.service';

/** Events newer than this are not sealed yet, so slow transactions cannot commit into a sealed range. */
const SAFETY_MARGIN_MINUTES = 10;
const BATCH = 5000;
const GENESIS = '0'.repeat(64);

interface EventRow extends Record<string, unknown> {
  id: string;
  tenant_id: string | null;
  occurred_at: Date;
  actor_type: string;
  actor_id: string | null;
  actor_label: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  branch_id: string | null;
  request_id: string | null;
  ip: string | null;
  user_agent: string | null;
  reason: string | null;
  changes: unknown;
  content_hash: string;
}

interface SealRow extends Record<string, unknown> {
  sequence: number;
  from_occurred: Date;
  to_occurred: Date;
  last_event_id: string;
  event_count: number;
  prev_chain_hash: string;
  chain_hash: string;
}

export interface VerificationResult {
  tenantKey: string;
  seals: number;
  eventsVerified: number;
  valid: boolean;
  firstBrokenSeal: number | null;
  detail: string | null;
}

/** Recomputes an event's content hash exactly as AuditService wrote it. */
export function contentHashOf(r: EventRow): string {
  return createHash('sha256')
    .update(
      canonicalJson({
        id: r.id,
        tenantId: r.tenant_id,
        occurredAt: new Date(r.occurred_at),
        actorType: r.actor_type,
        actorId: r.actor_id,
        actorLabel: r.actor_label,
        action: r.action,
        resourceType: r.resource_type,
        resourceId: r.resource_id,
        branchId: r.branch_id,
        requestId: r.request_id,
        ip: r.ip,
        userAgent: r.user_agent,
        reason: r.reason,
        changes: r.changes ?? null,
      }),
    )
    .digest('hex');
}

const chain = (prev: string, events: EventRow[]) =>
  events.reduce((h, e) => createHash('sha256').update(`${h}:${e.id}:${e.content_hash}`).digest('hex'), prev);

/**
 * Tamper evidence for the audit log (AR-11): events of each tenant (and platform-level events) are chained in
 * (occurred_at, id) order into sealed checkpoints. Verification recomputes content hashes and the chain.
 */
@Injectable()
export class AuditSealer {
  private readonly logger = new Logger(AuditSealer.name);

  constructor(private readonly db: DatabaseService) {}

  /** Seals all pending events; returns the number of seals written. */
  async sealAll(marginMinutes = SAFETY_MARGIN_MINUTES): Promise<number> {
    const keys = await this.db.platformTransaction(async (db) =>
      (
        await db.execute<{ k: string }>(
          sql`SELECT DISTINCT coalesce(tenant_id::text, 'platform') AS k FROM audit.events`,
        )
      ).rows.map((r) => r.k),
    );
    let written = 0;
    for (const key of keys) {
      while (await this.sealOne(key, marginMinutes)) written += 1;
    }
    return written;
  }

  private async sealOne(tenantKey: string, marginMinutes: number): Promise<boolean> {
    return this.db.platformTransaction(async (db) => {
      await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`audit-seal:${tenantKey}`}))`);
      const last = (
        await db.execute<SealRow>(
          sql`SELECT * FROM platform.audit_seals WHERE tenant_key = ${tenantKey} ORDER BY sequence DESC LIMIT 1`,
        )
      ).rows[0];
      const events = await this.events(
        db,
        tenantKey,
        last,
        sql`occurred_at < now() - make_interval(mins => ${marginMinutes})`,
        BATCH,
      );
      if (!events.length) return false;
      const prev = last?.chain_hash ?? GENESIS;
      await db.execute(sql`
        INSERT INTO platform.audit_seals
          (id, tenant_key, sequence, from_occurred, to_occurred, last_event_id, event_count, prev_chain_hash, chain_hash)
        VALUES (${newId()}, ${tenantKey}, ${(last?.sequence ?? 0) + 1}, ${events[0]!.occurred_at}, ${events[events.length - 1]!.occurred_at},
                ${events[events.length - 1]!.id}, ${events.length}, ${prev}, ${chain(prev, events)})`);
      return true;
    });
  }

  async verify(tenantKey: string): Promise<VerificationResult> {
    return this.db.platformTransaction(async (db) => {
      const seals = (
        await db.execute<SealRow>(
          sql`SELECT * FROM platform.audit_seals WHERE tenant_key = ${tenantKey} ORDER BY sequence`,
        )
      ).rows;
      let prev = GENESIS;
      let previousSeal: SealRow | undefined;
      let verified = 0;
      for (const s of seals) {
        const events = await this.events(
          db,
          tenantKey,
          previousSeal,
          sql`(occurred_at, id) <= (${s.to_occurred}::timestamptz, ${s.last_event_id}::uuid)`,
        );
        const broken = (detail: string): VerificationResult => ({
          tenantKey,
          seals: seals.length,
          eventsVerified: verified,
          valid: false,
          firstBrokenSeal: s.sequence,
          detail,
        });
        if (s.prev_chain_hash !== prev) return broken('Seal sequence does not continue the previous seal.');
        if (events.length !== s.event_count)
          return broken(
            `Expected ${s.event_count} events, found ${events.length} (events inserted or removed).`,
          );
        const modified = events.find((e) => contentHashOf(e) !== e.content_hash);
        if (modified) return broken(`Event ${modified.id} was modified.`);
        if (chain(prev, events) !== s.chain_hash) return broken('Chain hash mismatch.');
        verified += events.length;
        prev = s.chain_hash;
        previousSeal = s;
      }
      return {
        tenantKey,
        seals: seals.length,
        eventsVerified: verified,
        valid: true,
        firstBrokenSeal: null,
        detail: null,
      };
    });
  }

  private async events(
    db: Db,
    tenantKey: string,
    after: SealRow | undefined,
    until: ReturnType<typeof sql>,
    limit?: number,
  ) {
    const tenantFilter =
      tenantKey === 'platform' ? sql`tenant_id IS NULL` : sql`tenant_id = ${tenantKey}::uuid`;
    const afterFilter = after
      ? sql`(occurred_at, id) > (${after.to_occurred}::timestamptz, ${after.last_event_id}::uuid)`
      : sql`true`;
    return (
      await db.execute<EventRow>(sql`
        SELECT * FROM audit.events WHERE ${tenantFilter} AND ${afterFilter} AND ${until}
        ORDER BY occurred_at, id ${limit ? sql`LIMIT ${limit}` : sql``}`)
    ).rows;
  }

  logResult(r: VerificationResult): void {
    if (!r.valid) this.logger.error(r, 'Audit chain verification failed');
  }
}
