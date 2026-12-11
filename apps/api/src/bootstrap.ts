import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import type { Env } from './platform/config';

export async function createHttpApp(env: Env, opts: { logger?: boolean } = {}): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.forRoot(env), {
    bufferLogs: opts.logger !== false,
    logger: opts.logger === false ? false : undefined,
  });
  if (opts.logger !== false) app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  const express = app.getHttpAdapter().getInstance() as {
    disable(name: string): void;
    set(k: string, v: unknown): void;
  };
  express.disable('x-powered-by');
  express.set('trust proxy', 1);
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
    .addApiKey(
      {
        type: 'apiKey',
        in: 'header',
        name: 'Authorization',
        description: 'Bootstrap <token> (local/dev only, Phase 03)',
      },
      'bootstrap',
    )
    .addSecurityRequirements('bootstrap')
    .build();
  return SwaggerModule.createDocument(app, config);
}
