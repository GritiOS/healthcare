import type { IncomingMessage } from 'node:http';
import { LoggerModule } from 'nestjs-pino';
import { v7 } from 'uuid';
import type { Env } from './config/env';
import { RequestContextStore } from './context/request-context';

const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Structured JSON logs. Bodies, query strings and credentials are never logged, because they may contain PHI
 * or secrets (DEVELOPMENT_STANDARDS.md §4).
 */
export function loggingModule(env: Env) {
  return LoggerModule.forRoot({
    pinoHttp: {
      level: env.LOG_LEVEL,
      genReqId: (req: IncomingMessage & { id?: string }) => {
        if (req.id) return req.id;
        const incoming = req.headers['x-request-id'];
        const id = typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : v7();
        req.id = id;
        return id;
      },
      redact: {
        paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
        remove: true,
      },
      serializers: {
        req: (req: { id: string; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          path: req.url.split('?')[0],
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      customProps: () => {
        const ctx = RequestContextStore.get();
        return ctx?.tenantId ? { tenantId: ctx.tenantId } : {};
      },
      autoLogging: { ignore: (req: IncomingMessage) => (req.url ?? '').startsWith('/health') },
      ...(env.APP_ENV === 'local'
        ? { transport: { target: 'pino-pretty', options: { singleLine: true } } }
        : {}),
    },
  });
}
