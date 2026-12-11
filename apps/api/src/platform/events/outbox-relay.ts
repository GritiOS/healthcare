import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { sql } from 'drizzle-orm';
import { ENV, Env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { EventHandlerRegistry, eventQueueName, PublishedEvent } from './event-handler.registry';

interface OutboxRow extends Record<string, unknown> {
  id: string;
  tenant_id: string | null;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  payload: Record<string, unknown>;
  occurred_at: Date;
}

/**
 * Moves committed outbox events to one BullMQ queue per subscribed handler. Runs in the worker process as
 * `platform_user`. Jobs use the event id as job id, so a retried relay never duplicates a job.
 */
@Injectable()
export class OutboxRelay implements OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly queues = new Map<string, Queue>();
  private readonly workers: Worker[] = [];
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly db: DatabaseService,
    private readonly registry: EventHandlerRegistry,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private connection() {
    return { url: this.env.REDIS_URL, maxRetriesPerRequest: null } as const;
  }

  private queueFor(handlerName: string): Queue {
    let queue = this.queues.get(handlerName);
    if (!queue) {
      queue = new Queue(eventQueueName(handlerName), {
        connection: this.connection(),
        defaultJobOptions: {
          attempts: 10,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: 1000,
        },
      });
      this.queues.set(handlerName, queue);
    }
    return queue;
  }

  /** Starts handler workers and the polling loop. */
  start(): void {
    for (const handler of this.registry.all()) {
      this.workers.push(
        new Worker<PublishedEvent>(eventQueueName(handler.name), (job) => handler.handle(job.data), {
          connection: this.connection(),
        }),
      );
    }
    const tick = async () => {
      if (this.running) return;
      this.running = true;
      try {
        while ((await this.relayOnce()) > 0) {
          /* drain */
        }
      } catch (err) {
        this.logger.error({ err }, 'Outbox relay failed');
      } finally {
        this.running = false;
      }
    };
    this.timer = setInterval(() => void tick(), this.env.OUTBOX_POLL_MS);
  }

  /** Relays one batch; returns the number of events processed. */
  async relayOnce(batchSize = 100): Promise<number> {
    return this.db.platformTransaction(async (db) => {
      const { rows } = await db.execute<OutboxRow>(sql`
        SELECT id, tenant_id, event_type, aggregate_type, aggregate_id, payload, occurred_at
        FROM platform.outbox_events
        WHERE published_at IS NULL
        ORDER BY occurred_at, id
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED`);
      for (const row of rows) {
        const event: PublishedEvent = {
          id: row.id,
          tenantId: row.tenant_id,
          type: row.event_type,
          aggregateType: row.aggregate_type,
          aggregateId: row.aggregate_id,
          payload: row.payload,
          occurredAt: new Date(row.occurred_at).toISOString(),
        };
        for (const handler of this.registry.handlersFor(event.type)) {
          await this.queueFor(handler.name).add(event.type, event, { jobId: event.id });
        }
      }
      if (rows.length > 0) {
        const ids = rows.map((r) => r.id);
        await db.$client.query(
          'UPDATE platform.outbox_events SET published_at = now(), attempts = attempts + 1 WHERE id = ANY($1::uuid[])',
          [ids],
        );
      }
      return rows.length;
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await Promise.all(this.workers.map((w) => w.close()));
    await Promise.all([...this.queues.values()].map((q) => q.close()));
  }
}
