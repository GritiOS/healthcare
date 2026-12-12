import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';
import { ENV, Env } from '../config/env';
import { DatabaseService, Db } from '../database/database.service';
import { newId } from '../database/ids';
import { EntitlementService } from '../entitlements/entitlement.service';
import { MailAttachment, MailService } from '../mail/mail.service';
import { UsageService } from '../usage/usage.service';
import { NotificationChannel, NotificationRow, notifications } from './schema';

/** A rendered message. Modules render from their own records when the message is sent (no PHI stored here). */
export interface RenderedMessage {
  subject: string;
  text: string;
  attachments?: MailAttachment[];
}

/**
 * Renders one template. Returns null when the message no longer applies (for example the appointment was
 * cancelled), and the notification is cancelled instead of sent.
 */
export type TemplateRenderer = (db: Db, n: NotificationRow) => Promise<RenderedMessage | null>;

export interface EnqueueInput {
  channel: NotificationChannel;
  template: string;
  recipient: string;
  resourceType: string;
  resourceId: string;
  branchId?: string | null;
  /** Essential messages (verification codes, confirmations, cancellations) are sent even when the quota is used up (R8-6). */
  essential?: boolean;
  scheduledFor?: Date;
  /** One message per key: enqueuing the same key twice keeps the first. */
  dedupeKey: string;
}

/** Channels with a connected provider. SMS and WhatsApp wait for decision D-15 (P8-1). */
const CONNECTED: ReadonlySet<NotificationChannel> = new Set(['email']);
const MAX_ATTEMPTS = 5;

/** Message templates registered by the modules that own the data. */
@Injectable()
export class NotificationTemplates {
  private readonly renderers = new Map<string, TemplateRenderer>();

  register(template: string, renderer: TemplateRenderer): void {
    if (this.renderers.has(template)) throw new Error(`Duplicate notification template ${template}`);
    this.renderers.set(template, renderer);
  }

  get(template: string): TemplateRenderer | undefined {
    return this.renderers.get(template);
  }
}

/**
 * Notification service (Phase 08, ADJ-06): modules queue messages in their own transaction; the worker sends them
 * through the channel adapters. Only email is connected (P8-1).
 */
@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly templates: NotificationTemplates,
    private readonly mail: MailService,
    private readonly usage: UsageService,
    private readonly entitlements: EntitlementService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async enqueue(db: Db, tenantId: string, input: EnqueueInput): Promise<void> {
    await db
      .insert(notifications)
      .values({
        id: newId(),
        tenantId,
        branchId: input.branchId ?? null,
        channel: input.channel,
        template: input.template,
        recipient: input.recipient,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        essential: input.essential ?? false,
        dedupeKey: input.dedupeKey,
        scheduledFor: input.scheduledFor ?? new Date(),
      })
      .onConflictDoNothing();
  }

  /** Cancels pending messages about a record (for example reminders of a cancelled appointment). */
  async cancelPending(db: Db, resourceType: string, resourceId: string, templates?: string[]): Promise<void> {
    await db
      .update(notifications)
      .set({ status: 'cancelled', skipReason: 'no_longer_applies', updatedAt: new Date() })
      .where(
        and(
          eq(notifications.resourceType, resourceType),
          eq(notifications.resourceId, resourceId),
          eq(notifications.status, 'pending'),
          templates ? inArray(notifications.template, templates) : undefined,
        ),
      );
  }

  /** Sends due messages of every active tenant. Run every minute by the worker; safe to run concurrently. */
  async dispatchDue(now = new Date()): Promise<{ sent: number; skipped: number; failed: number }> {
    const tenants = await this.db.platformTransaction((db) =>
      db.execute<{ id: string }>(sql`SELECT id FROM platform.tenants WHERE status = 'active'`),
    );
    const totals = { sent: 0, skipped: 0, failed: 0 };
    for (const { id } of tenants.rows) {
      const r = await this.dispatchTenant(id, now);
      totals.sent += r.sent;
      totals.skipped += r.skipped;
      totals.failed += r.failed;
    }
    return totals;
  }

  async dispatchTenant(tenantId: string, now = new Date()) {
    const totals = { sent: 0, skipped: 0, failed: 0 };
    await this.db.tenantTransaction(tenantId, async (db) => {
      const due = await db
        .select()
        .from(notifications)
        .where(and(eq(notifications.status, 'pending'), lte(notifications.scheduledFor, now)))
        .orderBy(asc(notifications.scheduledFor))
        .limit(50)
        .for('update', { skipLocked: true });
      for (const n of due) {
        const outcome = await this.deliver(db, n);
        totals[outcome] += 1;
      }
    });
    return totals;
  }

  private async deliver(db: Db, n: NotificationRow): Promise<'sent' | 'skipped' | 'failed'> {
    const mark = (values: Partial<NotificationRow>) =>
      db
        .update(notifications)
        .set({ ...values, updatedAt: new Date() })
        .where(eq(notifications.id, n.id));
    if (!CONNECTED.has(n.channel)) {
      await mark({ status: 'skipped', skipReason: 'channel_not_configured' });
      return 'skipped';
    }
    const metric = `${n.channel}_monthly`;
    if (!n.essential) {
      const limit = await this.entitlements.getLimit(db, n.tenantId, metric);
      const used = await this.usage.counter(n.tenantId, metric, new Date().toISOString().slice(0, 7));
      if (limit !== null && used >= limit) {
        await mark({ status: 'skipped', skipReason: 'quota_exhausted' });
        return 'skipped';
      }
    }
    const renderer = this.templates.get(n.template);
    if (!renderer) {
      await mark({ status: 'failed', lastError: 'Unknown template', attempts: n.attempts + 1 });
      return 'failed';
    }
    const message = await renderer(db, n);
    if (!message) {
      await mark({ status: 'cancelled', skipReason: 'no_longer_applies' });
      return 'skipped';
    }
    try {
      await this.mail.send({
        to: n.recipient,
        subject: message.subject,
        text: message.text,
        attachments: message.attachments,
      });
    } catch (err) {
      const attempts = n.attempts + 1;
      const final = attempts >= MAX_ATTEMPTS;
      // The provider's error text may echo the address; keep only its first line, never the message body.
      const error = (err as Error).message.split('\n')[0]!.slice(0, 300);
      this.logger.warn({ notificationId: n.id, attempts }, 'Notification delivery failed');
      await mark({
        attempts,
        lastError: error,
        status: final ? 'failed' : 'pending',
        scheduledFor: new Date(Date.now() + 2 ** attempts * 60000),
      });
      return 'failed';
    }
    await mark({ status: 'sent', sentAt: new Date(), attempts: n.attempts + 1 });
    await this.usage.increment(n.tenantId, metric);
    return 'sent';
  }
}
