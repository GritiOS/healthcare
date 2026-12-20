import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rateLimitGroup } from '../../src/platform/http/request-rate-limit.guard';
import { REDIS } from '../../src/platform/redis/redis.module';
import { agent as bare, createTestApp, TestApp, withAdmin } from '../helpers/app';

/**
 * Phase 16F acceptance (docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md §10): hardening checks that run in CI
 * (AC-F2: request budgets per endpoint group, security headers, least-privilege database roles) and monitoring
 * (AC-F5: the metrics endpoint). Load tests, the restore drill and the release checklist are in load/, infra/deploy and
 * docs/RELEASE_CHECKLIST.md.
 */

const METRICS_TOKEN = 'metrics-token-0123456789abcdef';
// Test files share one Redis: this file's small budgets get their own namespace.
const NAMESPACE = `prod${Date.now().toString(36)}`;
const backupDir = mkdtempSync(join(tmpdir(), 'hms-backup-'));
const backupFile = join(backupDir, 'last-success');
let t: TestApp;

beforeAll(async () => {
  writeFileSync(backupFile, '1766140000\n');
  t = await createTestApp({
    RATE_LIMIT_NAMESPACE: NAMESPACE,
    RATE_LIMIT_USER_PER_MINUTE: '5',
    RATE_LIMIT_PUBLIC_PER_MINUTE: '20',
    METRICS_TOKEN,
    BACKUP_STATUS_FILE: backupFile,
  });
});
afterAll(async () => t.close());

/** Clears the general request budgets, so a test starts from zero whatever set-up spent. */
async function resetBudgets(): Promise<void> {
  const redis = t.app.get<Redis>(REDIS);
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', `rl:req:${NAMESPACE}:*`, 'COUNT', 500);
    cursor = next;
    if (keys.length) await redis.del(...keys);
  } while (cursor !== '0');
}

describe('AC-F2 request budgets per endpoint group', () => {
  it('assigns each path to its group', () => {
    expect(rateLimitGroup('/health/ready', false)).toBe('none');
    expect(rateLimitGroup('/metrics', false)).toBe('none');
    expect(rateLimitGroup('/api/ext/v1/patients', false)).toBe('none');
    expect(rateLimitGroup('/api/device/v1/punches', false)).toBe('none');
    expect(rateLimitGroup('/api/v1/patients', true)).toBe('user');
    expect(rateLimitGroup('/api/v1/abdm-bridge/t/x/api/v3/hip/consent', false)).toBe('provider');
    expect(rateLimitGroup('/api/v1/integration-callbacks/razorpay/t', false)).toBe('provider');
    expect(rateLimitGroup('/api/v1/public/booking/slots', false)).toBe('public');
    expect(rateLimitGroup('/api/v1/auth/login', false)).toBe('public');
  });

  it('limits a signed-in user per minute and says when to retry', async () => {
    await resetBudgets();
    const admin = t.platform();
    for (let i = 0; i < 5; i++) expect((await admin.get('/api/v1/auth/me')).status).toBe(200);
    const over = await admin.get('/api/v1/auth/me');
    expect(over.status).toBe(429);
    expect(over.body.type).toBe('/problems/rate-limited');
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    // Health checks are never limited.
    for (let i = 0; i < 10; i++) expect((await bare(t.app).get('/health/live')).status).toBe(200);
    await resetBudgets();
  });

  it('limits public requests per address before any work is done', async () => {
    await resetBudgets();
    for (let i = 0; i < 20; i++)
      expect((await bare(t.app).post('/api/v1/auth/login').send({})).status).toBe(422);
    const over = await bare(t.app).post('/api/v1/auth/login').send({});
    expect(over.status).toBe(429);
    await resetBudgets();
  });
});

describe('AC-F2 security headers', () => {
  it('sends the hardening headers and never lets API responses be cached', async () => {
    const res = await bare(t.app).get('/api/v1/auth/me');
    expect(res.status).toBe(401);
    expect(res.headers['strict-transport-security']).toMatch(/max-age=\d+/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'self'");
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-request-id']).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('AC-F2 least-privilege database roles', () => {
  it('gives the application roles no administrative power', async () => {
    const roles = await withAdmin((c) =>
      c.query(
        `SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication
           FROM pg_roles WHERE rolname IN ('app_user', 'platform_user') ORDER BY rolname`,
      ),
    );
    expect(roles.rows).toEqual([
      {
        rolname: 'app_user',
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolreplication: false,
      },
      {
        rolname: 'platform_user',
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolreplication: false,
      },
    ]);
    const power = await withAdmin((c) =>
      c.query(
        `SELECT r.rolname, n.nspname
           FROM pg_roles r CROSS JOIN pg_namespace n
          WHERE r.rolname IN ('app_user', 'platform_user')
            AND n.nspname IN ('public', 'app', 'audit', 'platform', 'identity', 'migrations')
            AND has_schema_privilege(r.rolname, n.nspname, 'CREATE')`,
      ),
    );
    expect(power.rows).toEqual([]);
    const owned = await withAdmin((c) =>
      c.query(`SELECT tablename FROM pg_tables WHERE tableowner IN ('app_user', 'platform_user')`),
    );
    expect(owned.rows).toEqual([]);
    const truncate = await withAdmin((c) =>
      c.query(
        `SELECT table_schema, table_name FROM information_schema.role_table_grants
          WHERE grantee IN ('app_user', 'platform_user') AND privilege_type IN ('TRUNCATE', 'TRIGGER', 'REFERENCES')`,
      ),
    );
    expect(truncate.rows).toEqual([]);
  });

  it('allows deletes only where a record is meant to be replaced, and never on the audit trail', async () => {
    const deletes = await withAdmin((c) =>
      c.query<{ grantee: string; t: string }>(
        `SELECT grantee, table_schema || '.' || table_name AS t FROM information_schema.role_table_grants
          WHERE grantee IN ('app_user', 'platform_user') AND privilege_type = 'DELETE' ORDER BY 1, 2`,
      ),
    );
    // Configuration rows that are replaced as a set, drafts and received ABDM records (erased when consent ends).
    const replaceable = [
      'app.abdm_received_records',
      'app.branch_hours',
      'app.clinical_template_versions',
      'app.doctor_availability',
      'app.doctor_departments',
      'app.doctor_specialties',
      'app.holidays',
      'app.payroll_adjustments',
      'app.payslip_lines',
      'app.payslips',
      'app.privacy_notices',
      'app.role_assignments',
      'app.role_permissions',
      'app.roles',
      'app.roster_entries',
      'app.settings',
    ];
    expect(deletes.rows.filter((r) => r.grantee === 'app_user').map((r) => r.t)).toEqual(replaceable);
    expect(deletes.rows.filter((r) => r.grantee === 'platform_user').map((r) => r.t)).toEqual(
      [
        ...replaceable,
        'identity.mfa_totp',
        'platform.addon_entitlements',
        'platform.code_system_versions',
        'platform.codes',
        'platform.entitlement_defaults',
        'platform.plan_entitlements',
      ].sort(),
    );
    const audit = await withAdmin((c) =>
      c.query(
        `SELECT privilege_type FROM information_schema.role_table_grants
          WHERE grantee IN ('app_user', 'platform_user') AND table_schema = 'audit'
            AND privilege_type NOT IN ('SELECT', 'INSERT')`,
      ),
    );
    expect(audit.rows).toEqual([]);
  });

  it('keeps every tenant table under forced row-level security', async () => {
    const open = await withAdmin((c) =>
      c.query(
        `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'app' AND c.relkind IN ('r', 'p') AND NOT (c.relrowsecurity AND c.relforcerowsecurity)`,
      ),
    );
    expect(open.rows).toEqual([]);
  });
});

describe('AC-F5 metrics', () => {
  it('serves metrics only to the metrics token', async () => {
    expect((await bare(t.app).get('/metrics')).status).toBe(401);
    expect((await bare(t.app, 'wrong-token').get('/metrics')).status).toBe(401);
    await bare(t.app).get('/health/live');
    const res = await bare(t.app, METRICS_TOKEN).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain; version=0.0.4');
    const text = res.text;
    expect(text).toMatch(/hms_http_requests_total\{method="GET",route="\/health\/live",status="200"\} \d+/);
    expect(text).toMatch(/hms_http_request_duration_seconds_bucket\{kind="read",le="0.5"\} \d+/);
    expect(text).toMatch(/hms_http_request_duration_seconds_count\{kind="write"\} \d+/);
    expect(text).toMatch(/hms_outbox_pending_events \d+/);
    expect(text).toMatch(/hms_db_pool_connections\{pool="app",state="total"\} \d+/);
    expect(text).toContain('hms_backup_last_success_timestamp_seconds 1766140000');
    expect(text).toMatch(/process_resident_memory_bytes \d+/);
    // Route templates, never concrete ids, become labels.
    expect(text).not.toMatch(/route="[^"]*[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it('is not served at all without a metrics token', async () => {
    const plain = await createTestApp();
    try {
      expect((await bare(plain.app, METRICS_TOKEN).get('/metrics')).status).toBe(404);
    } finally {
      await plain.close();
    }
  });
});
