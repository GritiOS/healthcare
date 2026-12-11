/* eslint-disable no-console */
/**
 * Spike S-01 (PHASE_02_VALIDATION.md §4): tenant context through a transaction-mode connection pooler.
 *
 * Seeds N tenants (as the migrator), then runs many interleaved transactions as `app_user` through the pooler.
 * Every transaction sets one tenant's context and must see exactly that tenant's row. Interleaved autocommit
 * queries without context must see nothing, proving no context leaks between pooled server connections.
 *
 * Usage: SPIKE_ADMIN_URL=... SPIKE_POOLER_URL=... node dist/test/spikes/s01-pooler.spike.js
 */
import { Client, Pool } from 'pg';
import { v7 } from 'uuid';

const TENANTS = Number(process.env.SPIKE_TENANTS ?? 50);
const TRANSACTIONS = Number(process.env.SPIKE_TRANSACTIONS ?? 10_000);
const CLIENTS = Number(process.env.SPIKE_CLIENTS ?? 60);

async function main(): Promise<void> {
  const adminUrl = process.env.SPIKE_ADMIN_URL;
  const poolerUrl = process.env.SPIKE_POOLER_URL;
  if (!adminUrl || !poolerUrl) throw new Error('SPIKE_ADMIN_URL and SPIKE_POOLER_URL are required');

  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  const ids = Array.from({ length: TENANTS }, () => v7());
  for (const [i, id] of ids.entries()) {
    await admin.query(
      `INSERT INTO platform.tenants (id, slug, display_name, customer_category, status) VALUES ($1, $2, 'Spike', 'hospital', 'active')`,
      [id, `spike-${Date.now().toString(36)}-${i}`],
    );
    await admin.query(
      `INSERT INTO app.organizations (id, tenant_id, legal_name, display_name, contact_email, contact_phone,
         address_line1, city, state, postal_code, country)
       VALUES ($1, $1, 'Spike', 'Spike', 'x@example.test', '+910000000000', 'x', 'x', 'x', '560001', 'IN')`,
      [id],
    );
  }

  const pool = new Pool({ connectionString: poolerUrl, max: CLIENTS });
  let txOk = 0;
  let leakChecks = 0;
  const failures: string[] = [];
  const started = Date.now();

  const one = async (n: number) => {
    const tenant = ids[n % TENANTS]!;
    if (n % 10 === 0) {
      // Autocommit query with no tenant context: must see no tenant rows at all.
      const r = await pool.query('SELECT count(*)::int AS n FROM app.organizations');
      if (r.rows[0].n !== 0) failures.push(`leak: ${r.rows[0].n} rows visible without context`);
      leakChecks += 1;
      return;
    }
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
      if (n % 7 === 0) await c.query('SELECT pg_sleep(0.002)');
      const r = await c.query<{ tenant_id: string }>('SELECT tenant_id FROM app.organizations');
      await c.query('COMMIT');
      if (r.rows.length !== 1 || r.rows[0]!.tenant_id !== tenant) {
        failures.push(`tx ${n}: expected ${tenant}, saw ${r.rows.map((x) => x.tenant_id).join(',')}`);
      } else txOk += 1;
    } finally {
      c.release();
    }
  };

  const order = Array.from({ length: TRANSACTIONS }, (_, i) => i).sort(() => Math.random() - 0.5);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: CLIENTS }, async () => {
      while (cursor < order.length) await one(order[cursor++]!);
    }),
  );
  const ms = Date.now() - started;
  await pool.end();

  await admin.query('DELETE FROM app.organizations WHERE id = ANY($1::uuid[])', [ids]);
  await admin.query('DELETE FROM platform.tenants WHERE id = ANY($1::uuid[])', [ids]);
  await admin.end();

  console.log(
    JSON.stringify(
      {
        tenants: TENANTS,
        operations: TRANSACTIONS,
        clients: CLIENTS,
        tenantTransactionsOk: txOk,
        leakChecks,
        crossTenantRowsOrLeaks: failures.length,
        durationMs: ms,
      },
      null,
      2,
    ),
  );
  if (failures.length) {
    console.error(failures.slice(0, 10).join('\n'));
    process.exit(1);
  }
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
