import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DatabaseService } from '../../src/platform/database';
import { EventHandlerRegistry, OutboxRelay, PublishedEvent } from '../../src/platform/events';
import { NumberingService } from '../../src/platform/numbering';
import { createTestApp, ifMatch, registerTenant, setLimit, TestApp, withAdmin } from '../helpers/app';
import { testEnv } from '../helpers/env';

let t: TestApp;
beforeAll(async () => (t = await createTestApp()));
afterAll(() => t.close());

describe('AC-08 audit and outbox', () => {
  it('every change writes an audit event and an outbox event in the same transaction (BR-13)', async () => {
    const tenant = await registerTenant(t);
    await t
      .tenant(tenant.id)
      .patch(`/api/v1/hospitals/${tenant.hospitalId}`)
      .set(ifMatch(1))
      .send({ name: 'Renamed Hospital' });
    const audit = await withAdmin((c) =>
      c.query(
        'SELECT action, actor_type, actor_label, changes, request_id, content_hash FROM audit.events WHERE tenant_id = $1 ORDER BY occurred_at',
        [tenant.id],
      ),
    );
    const actions = audit.rows.map((r) => r.action);
    expect(actions.slice(0, 5)).toEqual([
      'hospital.created',
      'branch.created',
      'user.invited',
      'subscription.trial_started',
      'tenant.registered',
    ]);
    expect(actions).toEqual(expect.arrayContaining(['user.invitation_accepted', 'auth.workplace_entered']));
    expect(actions[actions.length - 1]).toBe('hospital.updated');
    const update = audit.rows[audit.rows.length - 1];
    expect(update).toMatchObject({ actor_type: 'user', actor_label: 'Owner Person' });
    expect(update.changes).toEqual({ name: { from: 'Main Hospital', to: 'Renamed Hospital' } });
    expect(update.request_id).toBeTruthy();
    expect(update.content_hash).toMatch(/^[0-9a-f]{64}$/);

    const outbox = await withAdmin((c) =>
      c.query('SELECT event_type FROM platform.outbox_events WHERE tenant_id = $1 ORDER BY occurred_at', [
        tenant.id,
      ]),
    );
    const events = outbox.rows.map((r) => r.event_type);
    expect(events.slice(0, 5)).toEqual([
      'hospital.created',
      'branch.created',
      'user.invited',
      'subscription.trial_started',
      'tenant.registered',
    ]);
    expect(events).toContain('user.activated');
    expect(events[events.length - 1]).toBe('hospital.updated');
  });

  it('failed requests leave no audit or outbox trace', async () => {
    const tenant = await registerTenant(t);
    const count = () =>
      withAdmin(
        async (c) =>
          (await c.query('SELECT count(*)::int AS n FROM audit.events WHERE tenant_id = $1', [tenant.id]))
            .rows[0].n as number,
      );
    const before = await count();
    await t
      .tenant(tenant.id)
      .post(`/api/v1/hospitals/${tenant.hospitalId}/deactivate`)
      .set(ifMatch(1))
      .send({ reason: 'Not allowed' });
    expect(await count()).toBe(before);
  });

  it('audit events are append-only, even for the table owner', async () => {
    await expect(withAdmin((c) => c.query('UPDATE audit.events SET action = action'))).rejects.toThrow(
      /append-only/,
    );
    await expect(withAdmin((c) => c.query('DELETE FROM audit.events'))).rejects.toThrow(/append-only/);
  });

  it('monthly audit partitions exist ahead of time', async () => {
    const { rows } = await withAdmin((c) =>
      c.query(
        `SELECT count(*)::int AS n FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'audit.events'::regclass AND c.relname LIKE 'events_y%'`,
      ),
    );
    expect(rows[0].n).toBeGreaterThanOrEqual(4);
  });

  it('the relay publishes committed events to subscribed handler queues exactly once', async () => {
    const env = testEnv();
    const db = t.app.get(DatabaseService);
    const registry = new EventHandlerRegistry();
    const name = `test-${Date.now()}`;
    registry.register({
      name,
      eventTypes: ['branch.created'],
      handle: async (_e: PublishedEvent) => undefined,
    });
    const relay = new OutboxRelay(db, registry, env);
    const tenant = await registerTenant(t);
    let processed = 0;
    for (let i = 0; i < 20; i++) {
      const n = await relay.relayOnce(500);
      processed += n;
      if (n === 0) break;
    }
    expect(processed).toBeGreaterThan(0);
    const queue = new Queue(`events-${name}`, { connection: { url: env.REDIS_URL } });
    const jobs = await queue.getJobs(['waiting']);
    const forTenant = jobs.filter((j) => (j.data as PublishedEvent).tenantId === tenant.id);
    expect(forTenant).toHaveLength(1);
    expect(forTenant[0]!.data).toMatchObject({ type: 'branch.created', aggregateId: tenant.branchId });
    const unpublished = await withAdmin((c) =>
      c.query('SELECT count(*)::int AS n FROM platform.outbox_events WHERE published_at IS NULL'),
    );
    expect(unpublished.rows[0].n).toBe(0);
    await queue.obliterate({ force: true });
    await queue.close();
    await relay.onModuleDestroy();
  });
});

describe('AC-09 configurable, race-safe limits (BR-07)', () => {
  it('enforces the configured branch limit and reports the metric', async () => {
    const tenant = await registerTenant(t);
    await setLimit(tenant.id, 'branches', 2);
    try {
      const api = t.tenant(tenant.id);
      expect(
        (
          await api
            .post('/api/v1/branches')
            .send({ hospitalId: tenant.hospitalId, code: 'B2', name: 'Second', type: 'clinic' })
        ).status,
      ).toBe(201);
      const third = await api
        .post('/api/v1/branches')
        .send({ hospitalId: tenant.hospitalId, code: 'B3', name: 'Third', type: 'clinic' });
      expect(third.status).toBe(409);
      expect(third.body).toMatchObject({
        type: '/problems/limit-exceeded',
        metric: 'branches',
        limit: 2,
        current: 2,
      });
    } finally {
      await setLimit(tenant.id, 'branches', null);
    }
  });

  it('concurrent creations never exceed the limit', async () => {
    const tenant = await registerTenant(t);
    await setLimit(tenant.id, 'hospitals', 3);
    try {
      const api = t.tenant(tenant.id);
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          api.post('/api/v1/hospitals').send({ code: `C${i}`, name: `Concurrent ${i}` }),
        ),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(2);
      expect(results.filter((r) => r.status === 409)).toHaveLength(6);
    } finally {
      await setLimit(tenant.id, 'hospitals', null);
    }
  });

  it('reactivation also counts against the limit', async () => {
    const tenant = await registerTenant(t);
    const api = t.tenant(tenant.id);
    const h2 = (await api.post('/api/v1/hospitals').send({ code: 'H2', name: 'Second' })).body;
    await api.post(`/api/v1/hospitals/${h2.id}/deactivate`).set(ifMatch(1)).send({ reason: 'Closing' });
    await setLimit(tenant.id, 'hospitals', 1);
    try {
      const res = await api.post(`/api/v1/hospitals/${h2.id}/activate`).set(ifMatch(2)).send({});
      expect(res.status).toBe(409);
    } finally {
      await setLimit(tenant.id, 'hospitals', null);
    }
  });
});

describe('numbering service', () => {
  it('issues gap-free numbers under concurrency and does not consume numbers on rollback', async () => {
    const tenant = await registerTenant(t);
    const db = t.app.get(DatabaseService);
    const numbering = new NumberingService();
    const key = {
      tenantId: tenant.id,
      scopeType: 'branch' as const,
      scopeId: tenant.branchId,
      documentType: 'test',
      period: '2026-27',
    };
    const values = await Promise.all(
      Array.from({ length: 25 }, () => db.tenantTransaction(tenant.id, (tx) => numbering.next(tx, key))),
    );
    expect([...values].sort((x, y) => x - y)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    await expect(
      db.tenantTransaction(tenant.id, async (tx) => {
        await numbering.next(tx, key);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await db.tenantTransaction(tenant.id, (tx) => numbering.next(tx, key))).toBe(26);
  });
});

describe('finalized-record immutability template (ADR-0014)', () => {
  it('blocks updates and deletes of finalized rows except whitelisted columns', async () => {
    await withAdmin(async (c) => {
      await c.query('BEGIN');
      try {
        await c.query(
          `CREATE TABLE app.immut_test (id int PRIMARY KEY, status text, body text, current_version int, updated_at timestamptz, version int DEFAULT 1)`,
        );
        await c.query(
          `CREATE TRIGGER trg BEFORE UPDATE OR DELETE ON app.immut_test FOR EACH ROW EXECUTE FUNCTION app.prevent_finalized_mutation('final,amended', 'current_version')`,
        );
        await c.query(
          `INSERT INTO app.immut_test VALUES (1, 'draft', 'a', 1, now(), 1), (2, 'final', 'b', 1, now(), 1)`,
        );
        await c.query(`UPDATE app.immut_test SET body = 'changed' WHERE id = 1`);
        await c.query(`UPDATE app.immut_test SET current_version = 2, version = version + 1 WHERE id = 2`);
        await c.query('SAVEPOINT s1');
        await expect(c.query(`UPDATE app.immut_test SET body = 'tampered' WHERE id = 2`)).rejects.toThrow(
          /cannot be modified/,
        );
        await c.query('ROLLBACK TO SAVEPOINT s1');
        await expect(c.query(`DELETE FROM app.immut_test WHERE id = 2`)).rejects.toThrow(/cannot be deleted/);
      } finally {
        await c.query('ROLLBACK');
      }
    });
  });
});
