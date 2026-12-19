import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { RequestContextStore, SYSTEM_ACTOR } from '../context/request-context';
import type { Db } from '../database/database.service';
import { newId } from '../database/ids';
import { OutboxService } from '../events/outbox.service';
import { auditEvents } from './audit.schema';

export type FieldChanges = Record<string, { from: unknown; to: unknown }>;

export interface AuditEntry {
  /** Tenant the event belongs to; null only for platform-level events. Must match the transaction context. */
  tenantId: string | null;
  action: string;
  resourceType: string;
  resourceId?: string;
  branchId?: string;
  reason?: string;
  changes?: FieldChanges | Record<string, unknown>;
}

/**
 * Append-only audit writer (ADJ-03). Called inside the same transaction as the change it records, so an audit
 * event exists if and only if the change committed. Hash-chain sealing and the viewer arrive in Phase 04.
 */
/**
 * R16-32: audited actions that are also published as domain events for webhooks. The event carries the record's
 * identifiers only, never clinical text (IN-11).
 */
const PUBLISHED: Record<string, string> = {
  'patient.registered': 'patient.registered',
  'appointment.booked': 'appointment.booked',
  'appointment.cancelled': 'appointment.cancelled',
  'encounter.finished': 'visit.completed',
  'bill.issued': 'bill.issued',
  'payment.received': 'payment.received',
  'result.released': 'result.verified',
  'admission.discharged': 'patient.discharged',
};

@Injectable()
export class AuditService {
  constructor(private readonly outbox: OutboxService) {}

  async record(db: Db, entry: AuditEntry): Promise<void> {
    const ctx = RequestContextStore.get();
    const actor = ctx?.actor ?? SYSTEM_ACTOR;
    const row = {
      id: newId(),
      tenantId: entry.tenantId,
      occurredAt: new Date(),
      actorType: actor.type,
      actorId: actor.id,
      actorLabel: actor.label,
      action: entry.action,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId ?? null,
      branchId: entry.branchId ?? null,
      requestId: ctx?.requestId ?? null,
      ip: ctx?.ip ?? null,
      userAgent: ctx?.userAgent ?? null,
      reason: entry.reason ?? null,
      changes: entry.changes ?? null,
    };
    const contentHash = createHash('sha256').update(canonicalJson(row)).digest('hex');
    await db.insert(auditEvents).values({ ...row, contentHash });
    const published = PUBLISHED[entry.action];
    if (published && entry.tenantId && entry.resourceId)
      await this.outbox.add(db, {
        tenantId: entry.tenantId,
        type: published,
        aggregateType: entry.resourceType,
        aggregateId: entry.resourceId,
        payload: { [`${entry.resourceType}Id`]: entry.resourceId, branchId: entry.branchId ?? null },
      });
  }
}

/** Field-level diff of the given keys; values are compared as JSON. */
export function diffChanges<T extends object>(before: T, after: T, keys: (keyof T)[]): FieldChanges {
  const changes: FieldChanges = {};
  for (const key of keys) {
    const from = before[key] ?? null;
    const to = after[key] ?? null;
    if (canonicalJson(from) !== canonicalJson(to)) changes[String(key)] = { from, to };
  }
  return changes;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) => {
    if (v instanceof Date) return v.toISOString();
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
      );
    }
    return v;
  });
}
