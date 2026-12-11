import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditSealer } from '../../src/platform/audit';
import {
  addUser,
  agent,
  createTestApp,
  ifMatch,
  login,
  PASSWORD,
  registerTenant,
  RegisteredTenant,
  selectWorkplace,
  TestApp,
  tokenFromMail,
  uniqueEmail,
  withAdmin,
} from '../helpers/app';

let t: TestApp;
let tenant: RegisteredTenant;
beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t);
});
afterAll(() => t.close());

async function supportAdmin() {
  const email = uniqueEmail('support');
  const invited = await t
    .platform()
    .post('/api/v1/platform/users')
    .send({ email, name: 'Support Person', role: 'support_admin' });
  expect(invited.status).toBe(201);
  const token = tokenFromMail(t.mail, email, '/set-password');
  expect(
    (await t.anonymous().post('/api/v1/auth/password/reset').send({ token, password: PASSWORD })).status,
  ).toBe(204);
  const s = await login(t.app, email);
  return {
    email,
    userId: invited.body.userId as string,
    session: s,
    platform: await selectWorkplace(t.app, s, 'platform'),
  };
}

describe('AC-07 support access (AR-10)', () => {
  it('support staff cannot reach tenant data until the tenant approves; access is read-only and revocable', async () => {
    const sa = await supportAdmin();
    const platform = agent(t.app, sa.platform.accessToken);
    // Support admins cannot register tenants.
    expect((await platform.post('/api/v1/platform/tenants').send({})).status).toBe(403);
    expect((await platform.get('/api/v1/platform/tenants')).status).toBe(200);
    const workplacesBefore = (await agent(t.app, sa.session.accessToken).get('/api/v1/auth/workplaces')).body
      .data;
    expect(workplacesBefore.some((w: { kind: string }) => w.kind === 'support')).toBe(false);

    const req = await platform
      .post(`/api/v1/platform/tenants/${tenant.id}/support-access`)
      .send({ reason: 'Customer ticket 1234', durationMinutes: 60 });
    expect(req.status).toBe(201);
    expect((await platform.get('/api/v1/platform/support-access')).body.data[0]).toMatchObject({
      status: 'requested',
      tenantId: tenant.id,
    });

    const owner = t.tenant(tenant.id);
    const pending = (await owner.get('/api/v1/support-access')).body.data[0];
    expect(pending).toMatchObject({ status: 'requested', platformUserName: 'Support Person' });
    const approved = await owner
      .post(`/api/v1/support-access/${pending.id}/approve`)
      .set(ifMatch(1))
      .send({});
    expect(approved.body).toMatchObject({ status: 'approved', active: true });

    const support = await selectWorkplace(t.app, sa.session, 'support', tenant.id);
    const s = agent(t.app, support.accessToken);
    expect((await s.get('/api/v1/hospitals')).status).toBe(200);
    expect((await s.get('/api/v1/users')).status).toBe(200);
    expect((await s.post('/api/v1/hospitals').send({ code: 'NO', name: 'No Hospital' })).status).toBe(403);
    expect((await s.patch('/api/v1/organization').set(ifMatch(1)).send({ displayName: 'x' })).status).toBe(
      403,
    );
    expect((await s.get('/api/v1/auth/me')).body.readOnly).toBe(true);

    const audit = await withAdmin((c) =>
      c.query(
        "SELECT actor_type, actor_label FROM audit.events WHERE tenant_id = $1 AND action = 'support_access.session_started'",
        [tenant.id],
      ),
    );
    expect(audit.rows[0]).toMatchObject({
      actor_type: 'platform_user',
      actor_label: 'Support Person (support access)',
    });

    expect(
      (
        await owner
          .post(`/api/v1/support-access/${pending.id}/revoke`)
          .set(ifMatch(2))
          .send({ reason: 'Done' })
      ).status,
    ).toBe(200);
    expect((await s.get('/api/v1/hospitals')).status).toBe(401);
  });

  it('requests can be rejected, and staff without approval rights cannot decide', async () => {
    const sa = await supportAdmin();
    const req = await agent(t.app, sa.platform.accessToken)
      .post(`/api/v1/platform/tenants/${tenant.id}/support-access`)
      .send({ reason: 'Ticket 99', durationMinutes: 30 });
    const { agent: admin } = await addUser(t, tenant.id, [
      { roleKey: 'branch_admin', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    expect(
      (await admin.post(`/api/v1/support-access/${req.body.id}/approve`).set(ifMatch(1)).send({})).status,
    ).toBe(403);
    const rejected = await t
      .tenant(tenant.id)
      .post(`/api/v1/support-access/${req.body.id}/reject`)
      .set(ifMatch(1))
      .send({ reason: 'Not needed' });
    expect(rejected.body.status).toBe('rejected');
    expect(
      (
        await t
          .tenant(tenant.id)
          .post(`/api/v1/support-access/${req.body.id}/approve`)
          .set(ifMatch(2))
          .send({})
      ).status,
    ).toBe(409);
  });
});

describe('platform staff management', () => {
  it('protects the last Super Admin and the caller’s own access', async () => {
    const list = (await t.platform().get('/api/v1/platform/users')).body.data as {
      userId: string;
      email: string;
      version: number;
    }[];
    const me = list.find((u) => u.email === t.admin.email)!;
    expect(
      (
        await t
          .platform()
          .patch(`/api/v1/platform/users/${me.userId}`)
          .set(ifMatch(me.version))
          .send({ status: 'suspended' })
      ).status,
    ).toBe(409);
    const sa = await supportAdmin();
    const row = (await t.platform().get('/api/v1/platform/users')).body.data.find(
      (u: { userId: string }) => u.userId === sa.userId,
    );
    const suspended = await t
      .platform()
      .patch(`/api/v1/platform/users/${sa.userId}`)
      .set(ifMatch(row.version))
      .send({ status: 'suspended' });
    expect(suspended.body.status).toBe('suspended');
    expect((await agent(t.app, sa.platform.accessToken).get('/api/v1/platform/tenants')).status).toBe(401);
  });
});

describe('AC-08 audit viewer and integrity (AR-11)', () => {
  it('lists the organization audit log newest first with filters and pagination', async () => {
    const owner = t.tenant(tenant.id);
    await owner
      .patch(`/api/v1/hospitals/${tenant.hospitalId}`)
      .set(ifMatch(1))
      .send({ name: 'Audited Hospital' });
    const all = await owner.get('/api/v1/audit-events').query({ limit: 2 });
    expect(all.status).toBe(200);
    expect(all.body.data).toHaveLength(2);
    expect(all.body.data[0].action).toBe('hospital.updated');
    const next = await owner
      .get('/api/v1/audit-events')
      .query({ limit: 2, cursor: all.body.page.nextCursor });
    expect(next.body.data[0].id).not.toBe(all.body.data[1].id);
    const filtered = await owner
      .get('/api/v1/audit-events')
      .query({ resourceType: 'hospital', resourceId: tenant.hospitalId });
    expect(filtered.body.data.every((e: { resourceType: string }) => e.resourceType === 'hospital')).toBe(
      true,
    );
  });

  it('branch-scoped auditors see only their branch events', async () => {
    const { agent: admin } = await addUser(t, tenant.id, [
      { roleKey: 'branch_admin', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    const events = (await admin.get('/api/v1/audit-events').query({ limit: 200 })).body.data as {
      branchId: string | null;
    }[];
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.branchId === tenant.branchId)).toBe(true);
  });

  it('seals the chain, verifies it, and detects tampering', async () => {
    const sealer = t.app.get(AuditSealer);
    await sealer.sealAll(0);
    const ok = await t.platform().get('/api/v1/platform/audit/integrity').query({ tenantId: tenant.id });
    expect(ok.body).toMatchObject({ valid: true, firstBrokenSeal: null });
    expect(ok.body.eventsVerified).toBeGreaterThan(5);

    await withAdmin(async (c) => {
      await c.query('SET session_replication_role = replica');
      await c.query(
        "UPDATE audit.events SET reason = 'tampered' WHERE tenant_id = $1 AND action = 'hospital.created'",
        [tenant.id],
      );
      await c.query('SET session_replication_role = origin');
    });
    const bad = await t.platform().get('/api/v1/platform/audit/integrity').query({ tenantId: tenant.id });
    expect(bad.body.valid).toBe(false);
    expect(bad.body.detail).toMatch(/modified/);
  });

  it('platform staff can read the platform audit log; tenants cannot', async () => {
    const res = await t
      .platform()
      .get('/api/v1/platform/audit/events')
      .query({ tenantId: tenant.id, limit: 5 });
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThan(0);
    expect((await t.tenant(tenant.id).get('/api/v1/platform/audit/events')).status).toBe(403);
  });
});
