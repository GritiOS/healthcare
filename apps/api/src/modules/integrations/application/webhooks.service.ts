import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Webhook, WebhookDelivery, WebhookEvent } from '@hms/contracts';
import { WEBHOOK_EVENTS } from '@hms/contracts';
import { Queue, Worker } from 'bullmq';
import { and, asc, desc, eq, lte, sql } from 'drizzle-orm';
import { createHmac, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { ENV, Env } from '../../../platform/config';
import { RequestContextStore } from '../../../platform/context';
import { FieldCipher } from '../../../platform/crypto';
import { DatabaseService, Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { EventHandlerRegistry, PublishedEvent } from '../../../platform/events';
import { AppError, Errors } from '../../../platform/http';
import { DeliveryRow, WebhookRow, webhookDeliveries, webhookSubscriptions } from '../infrastructure/schema';

const QUEUE = 'webhook-deliveries';
const GIVE_UP_MS = 24 * 3_600_000;
const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
/** 1, 2, 4 … minutes between attempts, at most an hour (R16-32). */
export const backoffMs = (attempts: number) => Math.min(2 ** Math.max(0, attempts - 1), 60) * 60_000;

/** Signature header: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>" with the subscription's secret>`. */
export function signWebhook(secret: string, body: string, at = Math.floor(Date.now() / 1000)) {
  return `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')}`;
}

/** Private, loopback and link-local addresses (SSRF guard). */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
    return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
  }
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

/**
 * R16-32 webhooks: subscriptions to domain events, signed deliveries from the outbox with retries for 24 hours, a
 * delivery log and manual redelivery. IN-11: payloads carry identifiers only.
 */
@Injectable()
export class WebhooksService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WebhooksService.name);
  private readonly cipher: FieldCipher;
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly entitlements: EntitlementService,
    private readonly registry: EventHandlerRegistry,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.cipher = new FieldCipher(Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64'));
  }

  onModuleInit(): void {
    this.registry.register({
      name: 'webhooks',
      eventTypes: [...WEBHOOK_EVENTS],
      handle: (event) => this.fanOut(event),
    });
  }

  // ------------------------------------------------------------------------------------------------ subscriptions
  private describe(r: WebhookRow): Webhook {
    return {
      id: r.id,
      url: r.url,
      events: r.events as WebhookEvent[],
      description: r.description,
      isActive: r.isActive,
      createdAt: r.createdAt.toISOString(),
      version: r.version,
    };
  }

  private describeDelivery(d: DeliveryRow): WebhookDelivery {
    return {
      id: d.id,
      subscriptionId: d.subscriptionId,
      eventId: d.eventId,
      eventType: d.eventType,
      status: d.status,
      attempts: d.attempts,
      lastStatusCode: d.lastStatusCode,
      lastError: d.lastError,
      nextAttemptAt: d.status === 'pending' ? (d.nextAttemptAt?.toISOString() ?? null) : null,
      deliveredAt: d.deliveredAt?.toISOString() ?? null,
      createdAt: d.createdAt.toISOString(),
    };
  }

  /** Https to a public address, unless the environment allows otherwise (local, test, dev). */
  async assertUrl(url: string): Promise<void> {
    const u = new URL(url);
    if (this.env.WEBHOOKS_ALLOW_PRIVATE) return;
    const refuse = (message: string) => Errors.validation([{ field: 'url', code: 'not_allowed', message }]);
    if (u.protocol !== 'https:') throw refuse('Webhooks need an https address.');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const addresses = isIP(host)
      ? [host]
      : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
    if (!addresses.length) throw refuse('The address does not resolve.');
    if (addresses.some(isPrivateAddress)) throw refuse('Webhooks cannot go to private or local addresses.');
  }

  async list(db: Db) {
    this.access.assertOrganization('integration:manage');
    const rows = await db.select().from(webhookSubscriptions).orderBy(asc(webhookSubscriptions.createdAt));
    return { data: rows.map((r) => this.describe(r)) };
  }

  async create(
    db: Db,
    tenantId: string,
    input: { url: string; events: WebhookEvent[]; description?: string },
  ) {
    this.access.assertOrganization('integration:manage');
    await this.assertUrl(input.url);
    const secret = `whsec_${randomBytes(24).toString('base64url')}`;
    const [row] = await db
      .insert(webhookSubscriptions)
      .values({
        id: newId(),
        tenantId,
        url: input.url,
        events: [...new Set(input.events)],
        secretEnc: this.cipher.encrypt(secret),
        description: input.description || null,
        createdBy: actorId(),
        updatedBy: actorId(),
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'webhook.created',
      resourceType: 'webhook',
      resourceId: row!.id,
      changes: { url: input.url, events: row!.events },
    });
    return { ...this.describe(row!), secret };
  }

  async update(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: { url?: string; events?: WebhookEvent[]; description?: string; isActive?: boolean },
  ) {
    this.access.assertOrganization('integration:manage');
    const [before] = await db
      .select()
      .from(webhookSubscriptions)
      .where(eq(webhookSubscriptions.id, id))
      .for('update');
    if (!before) throw Errors.notFound('Webhook');
    if (before.version !== version) throw Errors.versionMismatch();
    if (input.url) await this.assertUrl(input.url);
    const [after] = await db
      .update(webhookSubscriptions)
      .set({
        ...input,
        ...(input.events && { events: [...new Set(input.events)] }),
        updatedAt: new Date(),
        updatedBy: actorId(),
        version: before.version + 1,
      })
      .where(eq(webhookSubscriptions.id, id))
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'webhook.updated',
      resourceType: 'webhook',
      resourceId: id,
      changes: { fields: Object.keys(input) },
    });
    return this.describe(after!);
  }

  async deliveries(db: Db, id: string) {
    this.access.assertOrganization('integration:manage');
    const [sub] = await db.select().from(webhookSubscriptions).where(eq(webhookSubscriptions.id, id));
    if (!sub) throw Errors.notFound('Webhook');
    const rows = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.subscriptionId, id))
      .orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
      .limit(100);
    return { data: rows.map((d) => this.describeDelivery(d)) };
  }

  /** A new delivery of the same event, attempted now (R16-32 manual redelivery). */
  async redeliver(db: Db, tenantId: string, deliveryId: string) {
    this.access.assertOrganization('integration:manage');
    const [d] = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, deliveryId));
    if (!d) throw Errors.notFound('Delivery');
    const [copy] = await db
      .insert(webhookDeliveries)
      .values({
        id: newId(),
        tenantId,
        subscriptionId: d.subscriptionId,
        eventId: d.eventId,
        eventType: d.eventType,
        payload: d.payload,
        nextAttemptAt: new Date(),
        redeliveryOf: d.redeliveryOf ?? d.id,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'webhook.redelivered',
      resourceType: 'webhook',
      resourceId: d.subscriptionId,
      changes: { deliveryId: copy!.id, of: d.id },
    });
    return this.describeDelivery(await this.attempt(db, copy!));
  }

  /** Sends a `webhook.test` event to one subscription now. */
  async sendTest(db: Db, tenantId: string, id: string) {
    this.access.assertOrganization('integration:manage');
    const [sub] = await db.select().from(webhookSubscriptions).where(eq(webhookSubscriptions.id, id));
    if (!sub) throw Errors.notFound('Webhook');
    const eventId = newId();
    const [d] = await db
      .insert(webhookDeliveries)
      .values({
        id: newId(),
        tenantId,
        subscriptionId: id,
        eventId,
        eventType: 'webhook.test',
        payload: { id: eventId, type: 'webhook.test', occurredAt: new Date().toISOString(), data: {} },
        nextAttemptAt: new Date(),
      })
      .returning();
    return this.describeDelivery(await this.attempt(db, d!));
  }

  // ------------------------------------------------------------------------------------------------ delivery
  /** The outbox handler: one pending delivery per active subscription to the event (idempotent by event id). */
  async fanOut(event: PublishedEvent): Promise<void> {
    if (!event.tenantId) return;
    const tenantId = event.tenantId;
    await this.db.tenantTransaction(tenantId, async (db) => {
      if (!(await this.entitlements.isFeatureEnabled(db, tenantId, 'module.api'))) return;
      const subs = await db
        .select()
        .from(webhookSubscriptions)
        .where(
          and(
            eq(webhookSubscriptions.isActive, true),
            sql`${event.type} = ANY(${webhookSubscriptions.events})`,
          ),
        );
      for (const s of subs)
        await db
          .insert(webhookDeliveries)
          .values({
            id: newId(),
            tenantId,
            subscriptionId: s.id,
            eventId: event.id,
            eventType: event.type,
            payload: { id: event.id, type: event.type, occurredAt: event.occurredAt, data: event.payload },
            nextAttemptAt: new Date(),
          })
          .onConflictDoNothing();
    });
  }

  /** One attempt; schedules the next with backoff, and gives up 24 hours after the event. */
  async attempt(db: Db, d: DeliveryRow): Promise<DeliveryRow> {
    const [sub] = await db
      .select()
      .from(webhookSubscriptions)
      .where(eq(webhookSubscriptions.id, d.subscriptionId));
    const body = JSON.stringify(d.payload);
    let status: number | null = null;
    let error: string | null = null;
    try {
      if (!sub || !sub.isActive) throw new Error('The webhook is switched off.');
      await this.assertUrl(sub.url);
      const res = await fetch(sub.url, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'HospitalPlatform-Webhooks/1',
          'x-hms-event': d.eventType,
          'x-hms-delivery': d.id,
          'x-hms-signature': signWebhook(this.cipher.decrypt(sub.secretEnc), body),
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      status = res.status;
      if (res.status < 200 || res.status >= 300) error = `The endpoint answered ${res.status}.`;
    } catch (e) {
      error = e instanceof AppError ? 'The address is not allowed.' : (e as Error).message.slice(0, 200);
    }
    const attempts = d.attempts + 1;
    const giveUp = Date.now() - d.createdAt.getTime() + backoffMs(attempts) > GIVE_UP_MS;
    const [after] = await db
      .update(webhookDeliveries)
      .set(
        error
          ? {
              attempts,
              lastStatusCode: status,
              lastError: error,
              status: giveUp ? 'failed' : 'pending',
              nextAttemptAt: giveUp ? null : new Date(Date.now() + backoffMs(attempts)),
            }
          : {
              attempts,
              lastStatusCode: status,
              lastError: null,
              status: 'delivered',
              deliveredAt: new Date(),
              nextAttemptAt: null,
            },
      )
      .where(eq(webhookDeliveries.id, d.id))
      .returning();
    return after!;
  }

  /** Attempts one tenant's due deliveries; returns how many were attempted. */
  async deliverDue(db: Db, now = new Date()): Promise<number> {
    const due = await db
      .select()
      .from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.status, 'pending'), lte(webhookDeliveries.nextAttemptAt, now)))
      .orderBy(asc(webhookDeliveries.nextAttemptAt))
      .limit(100)
      .for('update', { skipLocked: true });
    for (const d of due) await this.attempt(db, d);
    return due.length;
  }

  async deliverAll(): Promise<number> {
    const tenants = await this.db.platformTransaction((db) =>
      db.execute<{ id: string }>(sql`SELECT id FROM platform.tenants WHERE status = 'active'`),
    );
    let total = 0;
    for (const { id } of tenants.rows)
      total += await this.db.tenantTransaction(id, (db) => this.deliverDue(db));
    return total;
  }

  async start(): Promise<void> {
    const connection = { url: this.env.REDIS_URL, maxRetriesPerRequest: null } as const;
    this.queue = new Queue(QUEUE, { connection });
    await this.queue.upsertJobScheduler(
      'webhook-deliveries',
      { every: 30_000 },
      { name: 'webhook-deliveries' },
    );
    this.worker = new Worker(
      QUEUE,
      async () => {
        const n = await this.deliverAll();
        if (n) this.logger.log({ attempted: n }, 'Webhook deliveries attempted');
      },
      { connection, concurrency: 1 },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
