import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agent,
  createTestApp,
  ifMatch,
  joinTenant,
  registerTenant,
  setDefaultLimit,
  tenantInput,
  TestApp,
  withAdmin,
} from '../helpers/app';

let t: TestApp;
beforeAll(async () => (t = await createTestApp()));
afterAll(() => t.close());

describe('AC-01 tenant management (platform API)', () => {
  it('registers organization, default hospital, default branch and the invited owner atomically (BR-01)', async () => {
    const input = tenantInput({ customerCategory: 'individual_doctor' });
    const res = await t.platform().post('/api/v1/platform/tenants').send(input);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      slug: input.slug,
      status: 'active',
      customerCategory: 'individual_doctor',
      version: 1,
    });
    // The owner receives an invitation; accepting it gives access to the new organization.
    const owner = await joinTenant(t, input.owner.email, res.body.id);
    const api = agent(t.app, owner.accessToken);
    const org = await api.get('/api/v1/organization');
    expect(org.status).toBe(200);
    expect(org.body.legalName).toBe(input.organization.legalName);
    const hospitals = await api.get('/api/v1/hospitals');
    expect(hospitals.body.data).toHaveLength(1);
    expect(hospitals.body.data[0]).toMatchObject({
      id: res.body.hospitalId,
      isDefault: true,
      isActive: true,
    });
    const branches = await api.get('/api/v1/branches');
    expect(branches.body.data[0]).toMatchObject({ id: res.body.branchId, type: 'clinic', isDefault: true });
    const users = await api.get('/api/v1/users');
    expect(users.body.data).toHaveLength(1);
    expect(users.body.data[0]).toMatchObject({ email: input.owner.email, status: 'active' });
    expect(users.body.data[0].assignments[0]).toMatchObject({
      roleKey: 'hospital_owner',
      scopeType: 'organization',
    });
  });

  it('rolls back the registry entry if provisioning fails part-way (BR-01)', async () => {
    const input = tenantInput();
    await setDefaultLimit('branches', 0); // no subscription exists yet during provisioning, so defaults apply
    try {
      const res = await t.platform().post('/api/v1/platform/tenants').send(input);
      expect(res.status).toBe(409);
      expect(res.body.type).toBe('/problems/limit-exceeded');
    } finally {
      await setDefaultLimit('branches', null);
    }
    const rows = await withAdmin((c) =>
      c.query('SELECT count(*)::int AS n FROM platform.tenants WHERE slug = $1', [input.slug]),
    );
    expect(rows.rows[0].n).toBe(0);
    const orphans = await withAdmin((c) =>
      c.query(
        'SELECT count(*)::int AS n FROM app.organizations o LEFT JOIN platform.tenants t ON t.id = o.id WHERE t.id IS NULL',
      ),
    );
    expect(orphans.rows[0].n).toBe(0);
  });

  it('refuses a duplicate slug', async () => {
    const a = tenantInput();
    await registerTenant(t, a);
    const dup = await t
      .platform()
      .post('/api/v1/platform/tenants')
      .send({ ...tenantInput(), slug: a.slug });
    expect(dup.status).toBe(409);
  });

  it('validates input with field-level problem details', async () => {
    const res = await t
      .platform()
      .post('/api/v1/platform/tenants')
      .send({ ...tenantInput(), slug: 'A!', customerCategory: 'zoo' });
    expect(res.status).toBe(422);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body.type).toBe('/problems/validation-failed');
    expect(res.body.errors.map((e: { field: string }) => e.field)).toEqual(
      expect.arrayContaining(['slug', 'customerCategory']),
    );
  });

  it('lists with search, status filter and cursor pagination', async () => {
    const a = await registerTenant(t, tenantInput({ slug: `zeta-${Date.now()}` }));
    const res = await t.platform().get('/api/v1/platform/tenants').query({ search: 'zeta-', limit: 1 });
    expect(res.status).toBe(200);
    expect(res.body.data.map((x: { id: string }) => x.id)).toContain(a.id);
    const all: string[] = [];
    let cursor: string | undefined;
    do {
      const p = await t
        .platform()
        .get('/api/v1/platform/tenants')
        .query({ limit: 2, ...(cursor ? { cursor } : {}) });
      all.push(...p.body.data.map((x: { id: string }) => x.id));
      cursor = p.body.page.nextCursor ?? undefined;
    } while (cursor);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toContain(a.id);
  });

  it('edits tenant details with optimistic locking', async () => {
    const a = await registerTenant(t);
    const noMatch = await t
      .platform()
      .patch(`/api/v1/platform/tenants/${a.id}`)
      .send({ displayName: 'Renamed' });
    expect(noMatch.status).toBe(428);
    const stale = await t
      .platform()
      .patch(`/api/v1/platform/tenants/${a.id}`)
      .set(ifMatch(9))
      .send({ displayName: 'Renamed' });
    expect(stale.status).toBe(412);
    const ok = await t
      .platform()
      .patch(`/api/v1/platform/tenants/${a.id}`)
      .set(ifMatch(1))
      .send({ displayName: 'Renamed' });
    expect(ok.status).toBe(200);
    expect(ok.headers.etag).toBe('"2"');
    expect(ok.body).toMatchObject({ displayName: 'Renamed', version: 2 });
  });

  it('suspends, reactivates and deactivates; tenant APIs refused while inactive (BR-03, BR-04)', async () => {
    const a = await registerTenant(t);
    const base = `/api/v1/platform/tenants/${a.id}`;
    const noReason = await t.platform().post(`${base}/suspend`).set(ifMatch(1)).send({});
    expect(noReason.status).toBe(422);

    const s = await t.platform().post(`${base}/suspend`).set(ifMatch(1)).send({ reason: 'Payment overdue' });
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ status: 'suspended', statusReason: 'Payment overdue' });
    const blocked = await t.tenant(a.id).get('/api/v1/organization');
    expect(blocked.status).toBe(403);
    expect(blocked.body.type).toBe('/problems/tenant-inactive');

    const again = await t.platform().post(`${base}/suspend`).set(ifMatch(2)).send({ reason: 'Again' });
    expect(again.status).toBe(409);
    expect(again.body.type).toBe('/problems/invalid-state-transition');

    const r = await t.platform().post(`${base}/reactivate`).set(ifMatch(2)).send({ reason: 'Paid' });
    expect(r.body.status).toBe('active');
    expect((await t.tenant(a.id).get('/api/v1/organization')).status).toBe(200);

    const d = await t.platform().post(`${base}/deactivate`).set(ifMatch(3)).send({ reason: 'Customer left' });
    expect(d.body.status).toBe('deactivated');
    expect((await t.tenant(a.id).get('/api/v1/hospitals')).status).toBe(403);
    // Data is retained.
    const rows = await withAdmin((c) =>
      c.query('SELECT count(*)::int AS n FROM app.hospitals WHERE tenant_id = $1', [a.id]),
    );
    expect(rows.rows[0].n).toBe(1);
  });

  it('returns 404 for unknown and malformed tenant ids', async () => {
    expect(
      (await t.platform().get('/api/v1/platform/tenants/01a2650a-0000-7000-8000-000000000000')).status,
    ).toBe(404);
    expect((await t.platform().get('/api/v1/platform/tenants/not-a-uuid')).status).toBe(404);
  });

  it('requires authentication', async () => {
    const res = await request(t.app.getHttpServer()).get('/api/v1/platform/tenants');
    expect(res.status).toBe(401);
  });

  it('replays responses for a repeated Idempotency-Key and rejects reuse with a different body', async () => {
    const key = crypto.randomUUID();
    const input = tenantInput();
    const first = await t.platform().post('/api/v1/platform/tenants').set('Idempotency-Key', key).send(input);
    const second = await t
      .platform()
      .post('/api/v1/platform/tenants')
      .set('Idempotency-Key', key)
      .send(input);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.id).toBe(first.body.id);
    const other = await t
      .platform()
      .post('/api/v1/platform/tenants')
      .set('Idempotency-Key', key)
      .send(tenantInput());
    expect(other.status).toBe(409);
  });
});
