import { expect, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Totp } from '../apps/api/src/platform/crypto/totp';
import { MAILPIT } from './env';

export const PASSWORD = 'correct horse battery staple';
export const state = () =>
  JSON.parse(readFileSync(join(__dirname, '.state.json'), 'utf8')) as {
    adminEmail: string;
    adminSetupLink: string;
  };

const usedSteps = new Map<string, number>();
export async function totp(secret: string): Promise<string> {
  let step = Totp.currentStep();
  if ((usedSteps.get(secret) ?? 0) >= step) {
    // Wait for the next 30-second window rather than replaying a used code.
    await new Promise((r) => setTimeout(r, (30 - (Math.floor(Date.now() / 1000) % 30) + 1) * 1000));
    step = Totp.currentStep();
  }
  usedSteps.set(secret, step);
  return Totp.codeAt(secret, step);
}

/** Latest email to `to` containing `path`; returns the link. */
export async function linkFromMail(to: string, path: string): Promise<string> {
  for (let i = 0; i < 30; i++) {
    const search = (await (
      await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)
    ).json()) as { messages: { ID: string }[] };
    for (const m of search.messages ?? []) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()) as { Text: string };
      const match = new RegExp(`(http\\S+${path}\\?token=[A-Za-z0-9_-]+)`).exec(msg.Text);
      if (match) return match[1]!;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`No ${path} email for ${to}`);
}

export async function signIn(
  page: Page,
  baseUrl: string,
  email: string,
  totpSecret?: string,
): Promise<string | undefined> {
  await page.goto(`${baseUrl}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const enrol = page.getByRole('heading', { name: 'Set up your authenticator app' });
  const verify = page.getByRole('heading', { name: 'Enter your authenticator code' });
  const done = page.getByRole('heading', { name: /Choose a workplace|Tenants|Welcome/ });
  await expect(enrol.or(verify).or(done)).toBeVisible();
  let secret = totpSecret;
  if (await enrol.isVisible()) {
    secret = (await page.locator('code').first().textContent())!.trim();
    await page.getByLabel('6-digit code').fill(await totp(secret));
    await page.getByRole('button', { name: 'Confirm and sign in' }).click();
  } else if (await verify.isVisible()) {
    await page.getByLabel('6-digit code').fill(await totp(secret!));
    await page.getByRole('button', { name: 'Verify' }).click();
  }
  return secret;
}

/** First email to `to` whose subject or text matches `pattern`; returns the first capture group. */
export async function fromMail(to: string, pattern: RegExp, timeoutMs = 15_000): Promise<string> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const search = (await (
      await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)
    ).json()) as { messages: { ID: string }[] };
    for (const m of search.messages ?? []) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()) as {
        Subject: string;
        Text: string;
      };
      const match = pattern.exec(`${msg.Subject}\n${msg.Text}`);
      if (match) return match[1]!;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`No email to ${to} matching ${pattern}`);
}

const API = 'http://localhost:3000';

/** API session for test set-up that has no screen yet or would only slow the browser test down. */
export async function apiSession(email: string, totpSecret?: string) {
  const call = async <T>(method: string, path: string, body?: unknown, token?: string, version?: number) => {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(version === undefined ? {} : { 'If-Match': `"${version}"` }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as T;
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
    return json;
  };
  const step = await call<{ status: string; mfaToken?: string; accessToken?: string }>(
    'POST',
    '/api/v1/auth/login',
    { email, password: PASSWORD },
  );
  const session =
    step.status === 'mfa_required'
      ? await call<{ accessToken: string }>('POST', '/api/v1/auth/mfa/verify', {
          mfaToken: step.mfaToken,
          code: await totp(totpSecret!),
        })
      : { accessToken: step.accessToken! };
  const places = await call<{ data: { kind: string; tenantId: string; membershipId: string }[] }>(
    'GET',
    '/api/v1/auth/workplaces',
    undefined,
    session.accessToken,
  );
  const place = places.data.find((w) => w.kind === 'tenant')!;
  const { accessToken } = await call<{ accessToken: string }>(
    'POST',
    '/api/v1/auth/workplace',
    { kind: 'tenant', tenantId: place.tenantId },
    session.accessToken,
  );
  return {
    tenantId: place.tenantId,
    membershipId: place.membershipId,
    get: <T>(path: string) => call<T>('GET', path, undefined, accessToken),
    send: <T>(method: string, path: string, body: unknown, version?: number) =>
      call<T>(method, path, body, accessToken, version),
  };
}

/**
 * Grants a tenant an entitlement override directly in the local database: stands in for the platform admin's
 * override screen (tested in Phase 05), e.g. a bed limit for a trial tenant.
 */
export async function grantOverride(tenantId: string, key: string, value: unknown): Promise<void> {
  const { createRequire } = await import('node:module');
  const { randomUUID } = await import('node:crypto');
  const { API_ENV } = await import('./env');
  const pg = createRequire(join(__dirname, '..', 'apps', 'api', 'package.json'))('pg') as {
    Client: new (o: { connectionString: string }) => {
      connect(): Promise<void>;
      query(sql: string, params: unknown[]): Promise<unknown>;
      end(): Promise<void>;
    };
  };
  const client = new pg.Client({ connectionString: API_ENV.MIGRATION_DATABASE_URL! });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by)
       VALUES ($1, $2, $3, $4, 'E2E set-up', $5)`,
      [randomUUID(), tenantId, key, JSON.stringify(value), randomUUID()],
    );
  } finally {
    await client.end();
  }
}

/**
 * Runs a statement in the local database: stands in for time passing (for example a record that is years old) where
 * no screen or API may change it.
 */
export async function dbExec(statement: string, params: unknown[] = []): Promise<void> {
  const { createRequire } = await import('node:module');
  const { API_ENV } = await import('./env');
  const pg = createRequire(join(__dirname, '..', 'apps', 'api', 'package.json'))('pg') as {
    Client: new (o: { connectionString: string }) => {
      connect(): Promise<void>;
      query(sql: string, params: unknown[]): Promise<unknown>;
      end(): Promise<void>;
    };
  };
  const client = new pg.Client({ connectionString: API_ENV.MIGRATION_DATABASE_URL! });
  await client.connect();
  try {
    await client.query(statement, params);
  } finally {
    await client.end();
  }
}
