import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { installFriendlyErrors } from '@hms/contracts';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { HttpMetrics } from './platform/metrics/http-metrics';
import type { Env } from './platform/config';

export async function createHttpApp(env: Env, opts: { logger?: boolean } = {}): Promise<INestApplication> {
  installFriendlyErrors();
  const app = await NestFactory.create(AppModule.forRoot(env), {
    // Raw request bodies for signed provider callbacks (R16-33, R16-34).
    rawBody: true,
    bufferLogs: opts.logger !== false,
    logger: opts.logger === false ? false : undefined,
  });
  if (opts.logger !== false) app.useLogger(app.get(Logger));
  // ABDM pushes encrypted health records and analyzers send HL7 batches, both larger than the default 100 kB.
  (app as unknown as { useBodyParser(type: string, options: { limit: string }): void }).useBodyParser(
    'json',
    {
      limit: '10mb',
    },
  );
  app.enableShutdownHooks();
  const express = app.getHttpAdapter().getInstance() as {
    disable(name: string): void;
    set(k: string, v: unknown): void;
  };
  express.disable('x-powered-by');
  express.set('trust proxy', 1);
  // Request counts and latency for /metrics (R16-64).
  app.use(app.get(HttpMetrics).middleware());
  app.use(helmet());
  // API responses carry patient data and are never cached by browsers or proxies. This also stops a browser from
  // revalidating a composite view with the `ETag` of its parent version (304 with a stale body).
  app.use('/api', (_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // Browser apps call the API with a bearer token; the refresh cookie needs credentials and an allowed origin.
  app.enableCors({
    origin: env.CORS_ORIGINS,
    credentials: true,
    allowedHeaders: [
      'Authorization',
      'Content-Type',
      'If-Match',
      'Idempotency-Key',
      'X-Request-Id',
      'X-HMS-CSRF',
    ],
    exposedHeaders: ['ETag', 'X-Request-Id', 'Idempotent-Replayed'],
    maxAge: 600,
  });
  if (env.APP_ENV !== 'production') {
    SwaggerModule.setup('api/docs', app, () => buildOpenApi(app));
  }
  return app;
}

export function buildOpenApi(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Hospital Management Platform API')
    .setDescription('Application and platform APIs. Conventions: docs/API_DOCUMENTATION.md')
    .setVersion('v1')
    .setOpenAPIVersion('3.1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'bearer')
    .addSecurityRequirements('bearer')
    .build();
  return SwaggerModule.createDocument(app, config);
}
