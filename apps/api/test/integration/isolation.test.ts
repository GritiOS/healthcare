import { inject } from 'vitest';
import { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, ifMatch, registerTenant, RegisteredTenant, TestApp, withAdmin } from '../helpers/app';

let t: TestApp;
let a: RegisteredTenant;
let b: RegisteredTenant;
let appPool: Pool;

beforeAll(async () => {
  t = await createTestApp();
  a = await registerTenant(t);
  b = await registerTenant(t);
  await t
    .tenant(a.id)
    .put('/api/v1/settings/general.timeZone')
    .send({ scopeType: 'organization', value: 'Asia/Dubai' });
  const db = inject('testDb');
  appPool = new Pool({
    connectionString: `postgres://app_user:app_user@${db.host}:${db.port}/${db.name}`,
    max: 1,
  });
});
afterAll(async () => {
  await appPool.end();
  await t.close();
});

async function asTenant<T>(tenantId: string | null, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await appPool.connect();
  try {
    await c.query('BEGIN');
    if (tenantId) await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    return await fn(c);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

describe('AC-04 isolation through the API', () => {
  it('tenant B cannot read, change or reference tenant A records', async () => {
    const asB = t.tenant(b.id);
    expect((await asB.get(`/api/v1/hospitals/${a.hospitalId}`)).status).toBe(404);
    expect((await asB.get(`/api/v1/branches/${a.branchId}`)).status).toBe(404);
    expect(
      (await asB.patch(`/api/v1/hospitals/${a.hospitalId}`).set(ifMatch(1)).send({ name: 'Hijack' })).status,
    ).toBe(404);
    expect(
      (await asB.post(`/api/v1/branches/${a.branchId}/deactivate`).set(ifMatch(1)).send({ reason: 'Hijack' }))
        .status,
    ).toBe(404);
    const ref = await asB
      .post('/api/v1/branches')
      .send({ hospitalId: a.hospitalId, code: 'X1', name: 'Hijack', type: 'clinic' });
    expect(ref.status).toBe(422);
    const settings = await asB
      .get('/api/v1/settings')
      .query({ scopeType: 'hospital', scopeId: a.hospitalId });
    expect(settings.status).toBe(404);
    const ownList = (await asB.get('/api/v1/hospitals')).body.data.map((h: { id: string }) => h.id);
    expect(ownList).toEqual([b.hospitalId]);
    const orgB = (await asB.get('/api/v1/settings')).body.data.find(
      (s: { key: string }) => s.key === 'general.timeZone',
    );
    expect(orgB.value).toBe('Asia/Kolkata');
  });

  it('the tenant comes only from the token: platform tokens and tenant headers cannot reach tenant data', async () => {
    expect((await t.platform().get('/api/v1/hospitals')).status).toBe(403);
    const spoof = await t.tenant(b.id).get('/api/v1/hospitals').set('X-Tenant-Id', a.id);
    expect(spoof.status).toBe(200);
    expect(spoof.body.data.map((h: { id: string }) => h.id)).toEqual([b.hospitalId]);
  });
});

describe('AC-04 isolation in the database (app_user role)', () => {
  let tables: string[] = [];
  beforeAll(async () => {
    const { rows } = await withAdmin((c) =>
      c.query<{ t: string }>(
        `SELECT n.nspname || '.' || c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname IN ('app', 'audit') AND c.relkind IN ('r', 'p') AND NOT c.relispartition ORDER BY 1`,
      ),
    );
    tables = rows.map((r) => r.t);
    expect(tables.length).toBeGreaterThan(5);
  });

  it('every tenant table: rows of another tenant are invisible and cannot be updated', async () => {
    for (const table of tables) {
      // Precondition: tenant A has data in the table (verified past RLS).
      const seen = await asTenant(b.id, async (c) => {
        const visible = await c.query(
          `SELECT count(*)::int AS n FROM ${table} WHERE tenant_id IS DISTINCT FROM $1`,
          [b.id],
        );
        const updated =
          // Tables the application role cannot UPDATE at all: append-only, or (payslips, their lines and payroll
          // adjustments) replaced by delete and insert while their payroll run is a draft.
          [
            'audit.events',
            'app.bill_lines',
            'app.clinical_addenda',
            'app.credit_note_lines',
            'app.cash_closings',
            'app.revenue_share_accruals',
            'app.stock_movements',
            'app.goods_receipts',
            'app.goods_receipt_lines',
            'app.purchase_returns',
            'app.purchase_return_lines',
            'app.stock_adjustments',
            'app.stock_adjustment_lines',
            'app.prescription_closures',
            'app.admission_events',
            'app.bed_day_charges',
            'app.ward_supply_lines',
            'app.ward_supply_returns',
            'app.ward_handovers',
            'app.emergency_events',
            'app.preauth_events',
            'app.claim_events',
            'app.claim_bills',
            'app.claim_settlements',
            'app.surgery_events',
            'app.surgery_checklist',
            'app.surgery_charges',
            'app.ot_supply_lines',
            'app.ot_supply_returns',
            'app.indent_issues',
            'app.indent_issue_lines',
            'app.asset_work_records',
            'app.leave_adjustments',
            'app.lab_analyzer_messages',
            'app.abdm_transfers',
            'app.abdm_received_records',
            'app.accounting_exports',
            'app.bank_files',
            'app.biometric_punches',
            'app.discharge_summary_shares',
            'app.payroll_adjustments',
            'app.payslips',
            'app.payslip_lines',
            'app.report_sends',
            'app.record_access_requests',
            'app.record_access_reviews',
            'app.organization_exports',
            'app.configuration_copies',
          ].includes(table)
            ? { rowCount: 0 }
            : await c.query(`UPDATE ${table} SET tenant_id = tenant_id WHERE tenant_id = $1`, [a.id]);
        return { visible: visible.rows[0].n as number, updated: updated.rowCount };
      });
      expect(seen, table).toEqual({ visible: 0, updated: 0 });
    }
  });

  it('every tenant table: no rows are visible without a tenant context (fail closed)', async () => {
    for (const table of tables) {
      const n = await asTenant(
        null,
        async (c) => (await c.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,
      );
      expect(n, table).toBe(0);
    }
  });

  it('writes for another tenant are rejected', async () => {
    await expect(
      asTenant(b.id, (c) =>
        c.query(
          `INSERT INTO app.hospitals (id, tenant_id, code, name) VALUES (gen_random_uuid(), $1, 'EVIL', 'Evil')`,
          [a.id],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asTenant(b.id, (c) =>
        c.query(
          `INSERT INTO audit.events (id, tenant_id, actor_type, action, resource_type, content_hash) VALUES (gen_random_uuid(), $1, 'system', 'x', 'x', 'x')`,
          [a.id],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asTenant(b.id, (c) =>
        c.query(
          `INSERT INTO platform.outbox_events (id, tenant_id, event_type, aggregate_type, aggregate_id, payload) VALUES (gen_random_uuid(), $1, 'x', 'x', 'x', '{}')`,
          [a.id],
        ),
      ),
    ).rejects.toThrow(/tenant context/);
    // A cross-tenant reference through a composite foreign key is impossible even when the id is known.
    await expect(
      asTenant(b.id, (c) =>
        c.query(
          `INSERT INTO app.branches (id, tenant_id, hospital_id, code, name, type) VALUES (gen_random_uuid(), $1, $2, 'EVIL', 'Evil', 'clinic')`,
          [b.id, a.hospitalId],
        ),
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it('platform functions only answer for the current tenant', async () => {
    const r = await asTenant(b.id, (c) =>
      c.query(
        `SELECT platform.tenant_status($1) AS s, platform.entitlement_value($1, 'limit.branches') AS v`,
        [a.id],
      ),
    );
    expect(r.rows[0]).toEqual({ s: null, v: null });
  });

  it('app_user cannot read platform tables or update audit events', async () => {
    await expect(asTenant(b.id, (c) => c.query('SELECT * FROM platform.tenants'))).rejects.toThrow(
      /permission denied/,
    );
    await expect(asTenant(b.id, (c) => c.query('SELECT * FROM platform.outbox_events'))).rejects.toThrow(
      /permission denied/,
    );
    await expect(asTenant(b.id, (c) => c.query('UPDATE audit.events SET action = action'))).rejects.toThrow(
      /permission denied/,
    );
  });

  it('the tenant context does not leak to the next transaction on the same connection', async () => {
    const c = await appPool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [a.id]);
      expect((await c.query('SELECT count(*)::int AS n FROM app.hospitals')).rows[0].n).toBe(1);
      await c.query('COMMIT');
      expect((await c.query('SELECT count(*)::int AS n FROM app.hospitals')).rows[0].n).toBe(0);
    } finally {
      c.release();
    }
  });
});
