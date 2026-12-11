import type { INestApplication } from '@nestjs/common';
import type { RegisterTenantInput } from '@hms/contracts';
import { Client } from 'pg';
import request from 'supertest';
import { v4 } from 'uuid';
import { createHttpApp } from '../../src/bootstrap';
import { BOOTSTRAP_TOKEN, adminUrl, testEnv } from './env';

export interface TestApp {
  app: INestApplication;
  /** Platform-realm request builder. */
  platform: () => ReturnType<typeof agent>;
  /** Tenant-realm request builder for the given tenant. */
  tenant: (tenantId: string) => ReturnType<typeof agent>;
  close: () => Promise<void>;
}

function agent(app: INestApplication, headers: Record<string, string>) {
  const server = app.getHttpServer();
  const wrap = (method: 'get' | 'post' | 'patch' | 'put' | 'delete') => (path: string) => {
    let req = request(server)[method](path);
    for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
    return req;
  };
  return {
    get: wrap('get'),
    post: wrap('post'),
    patch: wrap('patch'),
    put: wrap('put'),
    delete: wrap('delete'),
  };
}

export async function createTestApp(): Promise<TestApp> {
  const app = await createHttpApp(testEnv(), { logger: false });
  await app.init();
  const auth = { Authorization: `Bootstrap ${BOOTSTRAP_TOKEN}` };
  return {
    app,
    platform: () => agent(app, auth),
    tenant: (tenantId: string) => agent(app, { ...auth, 'X-Tenant-Id': tenantId }),
    close: () => app.close(),
  };
}

let counter = 0;

export function tenantInput(overrides: Partial<RegisterTenantInput> = {}): RegisterTenantInput {
  counter += 1;
  const unique = `${Date.now().toString(36)}${counter}`;
  return {
    slug: `t-${unique}`,
    customerCategory: 'small_clinic',
    organization: {
      legalName: `Test Health ${unique} Pvt Ltd`,
      displayName: `Test Clinic ${unique}`,
      contactEmail: 'owner@example.test',
      contactPhone: '+919800000000',
      address: {
        line1: '1 Test Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560001',
        country: 'IN',
      },
    },
    hospital: { code: 'MAIN', name: 'Main Hospital' },
    branch: { code: 'MAIN-1', name: 'Main Branch', type: 'clinic' },
    ...overrides,
  };
}

export interface RegisteredTenant {
  id: string;
  hospitalId: string;
  branchId: string;
  version: number;
}

export async function registerTenant(t: TestApp, input = tenantInput()): Promise<RegisteredTenant> {
  const res = await t.platform().post('/api/v1/platform/tenants').send(input);
  if (res.status !== 201) throw new Error(`register failed ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as RegisteredTenant;
}

/** Superuser connection for assertions that must look past RLS. */
export async function withAdmin<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: adminUrl() });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

export async function setLimit(metric: string, limit: number | null): Promise<void> {
  await withAdmin((c) =>
    c.query('UPDATE platform.entitlement_defaults SET value = $1 WHERE key = $2', [
      JSON.stringify({ limit }),
      `limit.${metric}`,
    ]),
  );
}

export const ifMatch = (version: number) => ({ 'If-Match': `"${version}"` });
export const newKey = () => v4();
