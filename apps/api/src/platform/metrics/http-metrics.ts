import { Injectable } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/** Latency buckets in seconds; the budgets are 0.5 s for reads and 1 s for writes (R16-60). */
export const DURATION_BUCKETS = [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] as const;

type Kind = 'read' | 'write';

/** Prometheus label value escaping (backslash, quote, newline). */
export const label = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

/**
 * Request counts by route template and status, and request durations by kind (R16-64). In memory per process; the
 * route is the matched template (`/api/v1/patients/:id`), never the concrete path, so ids never become labels.
 */
@Injectable()
export class HttpMetrics {
  private readonly requests = new Map<string, number>();
  private readonly buckets: Record<Kind, number[]> = {
    read: DURATION_BUCKETS.map(() => 0),
    write: DURATION_BUCKETS.map(() => 0),
  };
  private readonly sums: Record<Kind, number> = { read: 0, write: 0 };
  private readonly counts: Record<Kind, number> = { read: 0, write: 0 };

  record(method: string, route: string, status: number, seconds: number): void {
    const key = `${method}\u0000${route}\u0000${status}`;
    this.requests.set(key, (this.requests.get(key) ?? 0) + 1);
    const kind: Kind = method === 'GET' || method === 'HEAD' ? 'read' : 'write';
    DURATION_BUCKETS.forEach((b, i) => {
      if (seconds <= b) this.buckets[kind][i]! += 1;
    });
    this.sums[kind] += seconds;
    this.counts[kind] += 1;
  }

  /** Express middleware: times every request and records it when the response is finished. */
  middleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      const start = process.hrtime.bigint();
      res.on('finish', () => {
        const seconds = Number(process.hrtime.bigint() - start) / 1e9;
        const matched = (req as Request & { route?: { path?: unknown } }).route?.path;
        const route = typeof matched === 'string' ? `${req.baseUrl}${matched}` : 'unmatched';
        this.record(req.method, route, res.statusCode, seconds);
      });
      next();
    };
  }

  render(): string[] {
    const out = [
      '# HELP hms_http_requests_total HTTP requests by method, route template and status.',
      '# TYPE hms_http_requests_total counter',
    ];
    for (const [key, n] of [...this.requests].sort(([a], [b]) => a.localeCompare(b))) {
      const [method, route, status] = key.split('\u0000');
      out.push(
        `hms_http_requests_total{method="${label(method!)}",route="${label(route!)}",status="${status}"} ${n}`,
      );
    }
    out.push(
      '# HELP hms_http_request_duration_seconds HTTP request duration by kind (read: GET and HEAD; write: the rest).',
      '# TYPE hms_http_request_duration_seconds histogram',
    );
    for (const kind of ['read', 'write'] as const) {
      DURATION_BUCKETS.forEach((b, i) =>
        out.push(
          `hms_http_request_duration_seconds_bucket{kind="${kind}",le="${b}"} ${this.buckets[kind][i]}`,
        ),
      );
      out.push(`hms_http_request_duration_seconds_bucket{kind="${kind}",le="+Inf"} ${this.counts[kind]}`);
      out.push(`hms_http_request_duration_seconds_sum{kind="${kind}"} ${this.sums[kind]}`);
      out.push(`hms_http_request_duration_seconds_count{kind="${kind}"} ${this.counts[kind]}`);
    }
    return out;
  }
}
