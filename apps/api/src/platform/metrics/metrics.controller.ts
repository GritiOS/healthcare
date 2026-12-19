import { readFile } from 'node:fs/promises';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { Controller, Get, Inject, OnModuleDestroy, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Queue } from 'bullmq';
import type { Request, Response } from 'express';
import type { Redis } from 'ioredis';
import { ENV, Env } from '../config/env';
import { hashToken, safeEqual } from '../crypto/tokens';
import { DatabaseService } from '../database/database.service';
import { Public } from '../http/decorators';
import { REDIS } from '../redis/redis.module';
import { HttpMetrics, label } from './http-metrics';

const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();

/**
 * Prometheus metrics (R16-64): requests and latency, job queues, the outbox backlog, database connections, the age of
 * the last backup and the process. Served only when METRICS_TOKEN is set, and only to that bearer token.
 */
@ApiExcludeController()
@Public()
@Controller('metrics')
export class MetricsController implements OnModuleDestroy {
  private readonly queues = new Map<string, Queue>();

  constructor(
    private readonly http: HttpMetrics,
    private readonly db: DatabaseService,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get()
  async metrics(@Req() req: Request, @Res() res: Response): Promise<void> {
    if (!this.env.METRICS_TOKEN) {
      res.status(404).end();
      return;
    }
    const given = /^Bearer (.+)$/.exec(req.header('authorization') ?? '')?.[1] ?? '';
    if (!safeEqual(hashToken(given), hashToken(this.env.METRICS_TOKEN))) {
      res.status(401).end();
      return;
    }
    const lines = [...this.http.render(), ...(await this.queueLines()), ...(await this.dataLines())];
    lines.push(...this.processLines());
    res
      .status(200)
      .type('text/plain; version=0.0.4; charset=utf-8')
      .send(`${lines.join('\n')}\n`);
  }

  /** BullMQ queues found in Redis (job schedulers and outbox handlers alike). */
  private async queueLines(): Promise<string[]> {
    const names = new Set<string>();
    let cursor = '0';
    do {
      const [next, keys] = await this.redis.scan(cursor, 'MATCH', 'bull:*:meta', 'COUNT', 200);
      cursor = next;
      for (const k of keys) names.add(k.slice(5, -5));
    } while (cursor !== '0');
    const out = ['# HELP hms_queue_jobs Jobs per queue and state.', '# TYPE hms_queue_jobs gauge'];
    for (const name of [...names].sort()) {
      let queue = this.queues.get(name);
      if (!queue) {
        queue = new Queue(name, { connection: this.redis });
        this.queues.set(name, queue);
      }
      const c = await queue.getJobCounts('wait', 'prioritized', 'active', 'delayed', 'failed');
      const states = {
        waiting: (c['wait'] ?? 0) + (c['prioritized'] ?? 0),
        active: c['active'] ?? 0,
        delayed: c['delayed'] ?? 0,
        failed: c['failed'] ?? 0,
      };
      for (const [state, n] of Object.entries(states))
        out.push(`hms_queue_jobs{queue="${label(name)}",state="${state}"} ${n}`);
    }
    return out;
  }

  private async dataLines(): Promise<string[]> {
    const { rows } = await this.db.platformPool.query<{ pending: string; oldest: number | null }>(
      `SELECT count(*) AS pending, extract(epoch FROM now() - min(occurred_at)) AS oldest
         FROM platform.outbox_events WHERE published_at IS NULL`,
    );
    const out = [
      '# HELP hms_outbox_pending_events Events written but not yet published to their handlers.',
      '# TYPE hms_outbox_pending_events gauge',
      `hms_outbox_pending_events ${Number(rows[0]?.pending ?? 0)}`,
      '# HELP hms_outbox_oldest_pending_seconds Age of the oldest unpublished event.',
      '# TYPE hms_outbox_oldest_pending_seconds gauge',
      `hms_outbox_oldest_pending_seconds ${Number(rows[0]?.oldest ?? 0)}`,
      '# HELP hms_db_pool_connections Database pool connections by pool and state.',
      '# TYPE hms_db_pool_connections gauge',
    ];
    for (const [pool, p] of [
      ['app', this.db.appPool],
      ['platform', this.db.platformPool],
    ] as const) {
      out.push(`hms_db_pool_connections{pool="${pool}",state="total"} ${p.totalCount}`);
      out.push(`hms_db_pool_connections{pool="${pool}",state="idle"} ${p.idleCount}`);
      out.push(`hms_db_pool_connections{pool="${pool}",state="waiting"} ${p.waitingCount}`);
    }
    if (this.env.BACKUP_STATUS_FILE) {
      // The backup job writes the Unix time of its last success; a missing or unreadable file reports 0.
      const at = Number((await readFile(this.env.BACKUP_STATUS_FILE, 'utf8').catch(() => '0')).trim()) || 0;
      out.push(
        '# HELP hms_backup_last_success_timestamp_seconds Unix time of the last successful backup.',
        '# TYPE hms_backup_last_success_timestamp_seconds gauge',
        `hms_backup_last_success_timestamp_seconds ${at}`,
      );
    }
    return out;
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([...this.queues.values()].map((q) => q.close()));
  }

  private processLines(): string[] {
    const mem = process.memoryUsage();
    return [
      '# TYPE process_resident_memory_bytes gauge',
      `process_resident_memory_bytes ${mem.rss}`,
      '# TYPE nodejs_heap_used_bytes gauge',
      `nodejs_heap_used_bytes ${mem.heapUsed}`,
      '# TYPE process_uptime_seconds gauge',
      `process_uptime_seconds ${Math.round(process.uptime())}`,
      '# HELP nodejs_eventloop_delay_p99_seconds Event loop delay, 99th percentile since start.',
      '# TYPE nodejs_eventloop_delay_p99_seconds gauge',
      `nodejs_eventloop_delay_p99_seconds ${loopDelay.percentile(99) / 1e9}`,
    ];
  }
}
