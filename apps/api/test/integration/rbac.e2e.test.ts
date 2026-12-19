import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addUser,
  createTestApp,
  ifMatch,
  registerTenant,
  RegisteredTenant,
  setLimit,
  TestApp,
  uniqueEmail,
} from '../helpers/app';

let t: TestApp;
let tenant: RegisteredTenant;
let h2: { id: string };
let b2: { id: string };
let d1: { id: string };
let roleIds: Record<string, string>;

beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t);
  const owner = t.tenant(tenant.id);
  h2 = (await owner.post('/api/v1/hospitals').send({ code: 'H2', name: 'Second Hospital' })).body;
  b2 = (
    await owner
      .post('/api/v1/branches')
      .send({ hospitalId: h2.id, code: 'H2-B1', name: 'Second Branch', type: 'hospital' })
  ).body;
  d1 = (
    await owner
      .post('/api/v1/departments')
      .send({ branchId: tenant.branchId, code: 'GEN', name: 'General Medicine' })
  ).body;
  roleIds = Object.fromEntries(
    ((await owner.get('/api/v1/roles')).body.data as { id: string; key: string }[]).map((r) => [r.key, r.id]),
  );
});
afterAll(() => t.close());

describe('system roles (AC-05, AR-09)', () => {
  it('every tenant gets the system roles, which cannot be changed or deleted', async () => {
    const roles = (await t.tenant(tenant.id).get('/api/v1/roles')).body.data as {
      id: string;
      isSystem: boolean;
      version: number;
    }[];
    expect(roles.filter((r) => r.isSystem)).toHaveLength(25);
    const sys = roles.find((r) => r.isSystem)!;
    expect(
      (
        await t
          .tenant(tenant.id)
          .patch(`/api/v1/roles/${sys.id}`)
          .set(ifMatch(sys.version))
          .send({ name: 'Hacked' })
      ).status,
    ).toBe(409);
    expect(
      (await t.tenant(tenant.id).delete(`/api/v1/roles/${sys.id}`).set(ifMatch(sys.version))).status,
    ).toBe(409);
  });
});

describe('branch-scoped access (AC-05)', () => {
  it('a branch admin sees and manages only their branch; ancestors are readable for context', async () => {
    const { agent: admin } = await addUser(t, tenant.id, [
      { roleKey: 'branch_admin', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    const branches = (await admin.get('/api/v1/branches')).body.data.map((b: { id: string }) => b.id);
    expect(branches).toEqual([tenant.branchId]);
    const hospitals = (await admin.get('/api/v1/hospitals')).body.data.map((h: { id: string }) => h.id);
    expect(hospitals).toEqual([tenant.hospitalId]);
    expect((await admin.get(`/api/v1/branches/${b2.id}`)).status).toBe(404);
    expect(
      (await admin.patch(`/api/v1/branches/${b2.id}`).set(ifMatch(1)).send({ name: 'Nope' })).status,
    ).toBe(404);
    expect(
      (
        await admin
          .patch(`/api/v1/branches/${tenant.branchId}`)
          .set(ifMatch(1))
          .send({ name: 'Main Branch (renamed)' })
      ).status,
    ).toBe(200);
    // Can view its hospital but not edit it.
    expect((await admin.get(`/api/v1/hospitals/${tenant.hospitalId}`)).status).toBe(200);
    expect(
      (await admin.patch(`/api/v1/hospitals/${tenant.hospitalId}`).set(ifMatch(1)).send({ name: 'Nope' }))
        .status,
    ).toBe(403);
    // Departments only in own branch.
    expect(
      (
        await admin
          .post('/api/v1/departments')
          .send({ branchId: tenant.branchId, code: 'PED', name: 'Paediatrics' })
      ).status,
    ).toBe(201);
    expect(
      (await admin.post('/api/v1/departments').send({ branchId: b2.id, code: 'PED', name: 'Paediatrics' }))
        .status,
    ).toBe(404);
    // Organization-level actions are refused.
    expect((await admin.post('/api/v1/hospitals').send({ code: 'H9', name: 'Nope Hospital' })).status).toBe(
      403,
    );
    expect(
      (await admin.patch('/api/v1/organization').set(ifMatch(1)).send({ displayName: 'Nope' })).status,
    ).toBe(403);
    // Settings: own branch yes, organization no.
    expect(
      (
        await admin
          .put('/api/v1/settings/general.timeZone')
          .send({ scopeType: 'branch', scopeId: tenant.branchId, value: 'Asia/Kolkata' })
      ).status,
    ).toBe(200);
    expect(
      (
        await admin
          .put('/api/v1/settings/general.timeZone')
          .send({ scopeType: 'organization', value: 'Asia/Dubai' })
      ).status,
    ).toBe(403);
    expect((await admin.get('/api/v1/settings').query({ scopeType: 'branch', scopeId: b2.id })).status).toBe(
      404,
    );
  });

  it('a department-scoped nurse sees only their department and cannot change anything', async () => {
    const { agent: nurse } = await addUser(t, tenant.id, [
      { roleKey: 'nurse', scopeType: 'department', scopeId: d1.id },
    ]);
    const depts = (await nurse.get('/api/v1/departments')).body.data.map((d: { id: string }) => d.id);
    expect(depts).toEqual([d1.id]);
    expect((await nurse.get('/api/v1/branches')).body.data.map((b: { id: string }) => b.id)).toEqual([
      tenant.branchId,
    ]);
    expect(
      (await nurse.patch(`/api/v1/departments/${d1.id}`).set(ifMatch(1)).send({ name: 'X' })).status,
    ).toBe(403);
    expect((await nurse.get('/api/v1/users')).status).toBe(403);
    expect((await nurse.get('/api/v1/audit-events')).status).toBe(403);
  });

  it('frontend permission data matches backend scope (/auth/me)', async () => {
    const { agent: admin } = await addUser(t, tenant.id, [
      { roleKey: 'branch_admin', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    const me = (await admin.get('/api/v1/auth/me')).body;
    expect(me.permissions['branch:edit']).toEqual([{ type: 'branch', id: tenant.branchId }]);
    expect(me.permissions['hospital:create']).toBeUndefined();
  });
});

describe('user management and escalation prevention (AC-03, AC-06)', () => {
  it('a branch admin can grant branch roles they hold, but not higher roles or other branches', async () => {
    const { agent: admin } = await addUser(t, tenant.id, [
      { roleKey: 'branch_admin', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    const invite = (roleKey: string, scopeType: string, scopeId?: string) =>
      admin.post('/api/v1/users/invitations').send({
        email: uniqueEmail('x'),
        name: 'New Person',
        roles: [{ roleId: roleIds[roleKey], scopeType, scopeId }],
      });
    expect((await invite('receptionist', 'branch', tenant.branchId)).status).toBe(201);
    expect((await invite('receptionist', 'branch', b2.id)).status).toBe(403);
    const escalate = await invite('hospital_admin', 'branch', tenant.branchId);
    expect(escalate.status).toBe(422);
    expect(escalate.body.errors[0].code).toBe('escalation');
    expect((await invite('receptionist', 'organization')).status).toBe(403);
  });

  it('users are listed within the caller’s scope', async () => {
    await addUser(t, tenant.id, [{ roleKey: 'receptionist', scopeType: 'branch', scopeId: b2.id }], {
      email: uniqueEmail('far'),
    });
    const { agent: admin } = await addUser(t, tenant.id, [
      { roleKey: 'branch_admin', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    const emails = (await admin.get('/api/v1/users').query({ limit: 200 })).body.data.map(
      (u: { email: string }) => u.email,
    );
    expect(emails.some((e: string) => e.startsWith('far.'))).toBe(false);
    const all = (await t.tenant(tenant.id).get('/api/v1/users').query({ limit: 200 })).body.data.map(
      (u: { email: string }) => u.email,
    );
    expect(all.some((e: string) => e.startsWith('far.'))).toBe(true);
  });

  it('only owners grant the owner role, and the last owner cannot be removed or suspended', async () => {
    // A hospital admin who also holds every owner permission (via a custom role) is still not an owner.
    const extra = await t
      .tenant(tenant.id)
      .post('/api/v1/roles')
      .send({ name: 'Billing Manager', permissions: ['subscription:manage', 'organization:export'] });
    const { membershipId: adminId, agent: hospitalAdmin } = await addUser(t, tenant.id, [
      { roleKey: 'hospital_admin', scopeType: 'organization' },
    ]);
    await t
      .tenant(tenant.id)
      .post(`/api/v1/users/${adminId}/role-assignments`)
      .send({ roleId: extra.body.id, scopeType: 'organization' });
    const r = await hospitalAdmin.post('/api/v1/users/invitations').send({
      email: uniqueEmail('o'),
      name: 'Wannabe Owner',
      roles: [{ roleId: roleIds.hospital_owner, scopeType: 'organization' }],
    });
    expect(r.status).toBe(422);
    expect(r.body.errors[0].code).toBe('owner_only');
    const owner = (await t.tenant(tenant.id).get(`/api/v1/users/${tenant.ownerMembershipId}`)).body;
    const ownerAssignment = owner.assignments.find(
      (a: { roleKey: string }) => a.roleKey === 'hospital_owner',
    );
    // The owner also gets a second role so the "at least one role" rule is not what blocks the removal.
    await t
      .tenant(tenant.id)
      .post(`/api/v1/users/${tenant.ownerMembershipId}/role-assignments`)
      .send({ roleId: roleIds.hospital_admin, scopeType: 'organization' });
    const removal = await t
      .tenant(tenant.id)
      .delete(`/api/v1/users/${tenant.ownerMembershipId}/role-assignments/${ownerAssignment.id}`);
    expect(removal.status).toBe(409);
    expect(removal.body.detail).toMatch(/owner/);
    const self = await t
      .tenant(tenant.id)
      .post(`/api/v1/users/${tenant.ownerMembershipId}/suspend`)
      .set(ifMatch(owner.version))
      .send({ reason: 'Testing self' });
    expect(self.status).toBe(409);
  });

  it('assignments can be added and removed; duplicates are refused', async () => {
    const { membershipId } = await addUser(t, tenant.id, [
      { roleKey: 'receptionist', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    const owner = t.tenant(tenant.id);
    const add = await owner
      .post(`/api/v1/users/${membershipId}/role-assignments`)
      .send({ roleId: roleIds.billing_executive, scopeType: 'branch', scopeId: tenant.branchId });
    expect(add.status).toBe(201);
    expect(add.body.assignments).toHaveLength(2);
    expect(
      (
        await owner
          .post(`/api/v1/users/${membershipId}/role-assignments`)
          .send({ roleId: roleIds.billing_executive, scopeType: 'branch', scopeId: tenant.branchId })
      ).status,
    ).toBe(409);
    const billing = add.body.assignments.find((a: { roleKey: string }) => a.roleKey === 'billing_executive');
    expect(
      (await owner.delete(`/api/v1/users/${membershipId}/role-assignments/${billing.id}`)).body.assignments,
    ).toHaveLength(1);
  });

  it('enforces doctor limits when an invitation is accepted (AR-08)', async () => {
    const other = await registerTenant(t);
    await setLimit(other.id, 'doctors', 0);
    try {
      await expect(
        addUser(t, other.id, [{ roleKey: 'doctor', scopeType: 'organization' }], { isPrescriber: true }),
      ).rejects.toThrow(/limit-exceeded/);
    } finally {
      await setLimit(other.id, 'doctors', null);
    }
  });

  it('pending invitations can be re-sent; suspended invitees cannot accept', async () => {
    const owner = t.tenant(tenant.id);
    const email = uniqueEmail('pending');
    const inv = await owner.post('/api/v1/users/invitations').send({
      email,
      name: 'Pending Person',
      roles: [{ roleId: roleIds.receptionist, scopeType: 'branch', scopeId: tenant.branchId }],
    });
    expect((await owner.post(`/api/v1/users/${inv.body.id}/invitations`)).status).toBe(200);
    expect(
      (
        await owner
          .post(`/api/v1/users/${inv.body.id}/suspend`)
          .set(ifMatch(1))
          .send({ reason: 'Not joining' })
      ).status,
    ).toBe(200);
    await expect(
      addUser(t, tenant.id, [{ roleKey: 'receptionist', scopeType: 'branch', scopeId: tenant.branchId }], {
        email,
      }),
    ).rejects.toThrow();
  });
});

describe('custom roles (AC-06)', () => {
  it('custom roles contain only permissions the creator holds organization-wide', async () => {
    const owner = t.tenant(tenant.id);
    const created = await owner
      .post('/api/v1/roles')
      .send({ name: 'Front Office Lead', permissions: ['branch:view', 'user:view', 'organization:view'] });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      isSystem: false,
      permissions: ['branch:view', 'organization:view', 'user:view'],
    });
    expect(
      (await owner.post('/api/v1/roles').send({ name: 'Bad', permissions: ['platform.tenant:view'] })).status,
    ).toBe(422);

    const { agent: hr } = await addUser(t, tenant.id, [{ roleKey: 'hr_manager', scopeType: 'organization' }]);
    expect((await hr.post('/api/v1/roles').send({ name: 'Nope', permissions: ['user:view'] })).status).toBe(
      403,
    );

    const updated = await owner
      .patch(`/api/v1/roles/${created.body.id}`)
      .set(ifMatch(1))
      .send({ permissions: ['branch:view'] });
    expect(updated.body.permissions).toEqual(['branch:view']);
    expect((await owner.delete(`/api/v1/roles/${created.body.id}`).set(ifMatch(2))).status).toBe(204);
  });

  it('a role in use cannot be deleted, and permission changes apply immediately', async () => {
    const owner = t.tenant(tenant.id);
    const role = (
      await owner
        .post('/api/v1/roles')
        .send({ name: 'Viewer', permissions: ['hospital:view', 'branch:view'] })
    ).body;
    const { membershipId, agent: viewer } = await addUser(t, tenant.id, [
      { roleKey: 'receptionist', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    await owner
      .post(`/api/v1/users/${membershipId}/role-assignments`)
      .send({ roleId: role.id, scopeType: 'organization' });
    expect((await viewer.get(`/api/v1/hospitals/${h2.id}`)).status).toBe(200);
    expect((await owner.delete(`/api/v1/roles/${role.id}`).set(ifMatch(1))).status).toBe(409);
    await owner
      .patch(`/api/v1/roles/${role.id}`)
      .set(ifMatch(1))
      .send({ permissions: ['branch:view'] });
    expect((await viewer.get(`/api/v1/hospitals/${h2.id}`)).status).toBe(404);
  });
});
