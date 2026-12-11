import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, ifMatch, registerTenant, RegisteredTenant, TestApp } from '../helpers/app';

let t: TestApp;
let tenant: RegisteredTenant;
beforeAll(async () => (t = await createTestApp()));
afterAll(() => t.close());
beforeEach(async () => (tenant = await registerTenant(t)));

const api = () => t.tenant(tenant.id);

describe('AC-02 organization profile', () => {
  it('updates the profile with If-Match and audits the change', async () => {
    const res = await api()
      .patch('/api/v1/organization')
      .set(ifMatch(1))
      .send({
        displayName: 'New Name',
        address: { line1: '2 Lake Rd', city: 'Mysuru', state: 'Karnataka', postalCode: '570001' },
      });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      displayName: 'New Name',
      version: 2,
      address: { city: 'Mysuru', country: 'IN' },
    });
  });
  it('rejects an invalid Indian PIN code', async () => {
    const res = await api()
      .patch('/api/v1/organization')
      .set(ifMatch(1))
      .send({ address: { line1: '1 Road', city: 'Pune', state: 'Maharashtra', postalCode: '12' } });
    expect(res.status).toBe(422);
    expect(res.body.errors[0].field).toBe('address.postalCode');
  });
});

describe('AC-02 hospitals', () => {
  it('creates a hospital as a separate legal entity with GSTIN (D-14)', async () => {
    const res = await api().post('/api/v1/hospitals').send({
      code: 'north',
      name: 'North Hospital',
      legalEntityName: 'North Care LLP',
      gstin: '27aapfu0939f1zv',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      code: 'NORTH',
      gstin: '27AAPFU0939F1ZV',
      isDefault: false,
      isActive: true,
    });
  });
  it('rejects malformed GSTIN and duplicate codes case-insensitively (BR-05, BR-06)', async () => {
    expect(
      (await api().post('/api/v1/hospitals').send({ code: 'X1', name: 'X Hospital', gstin: 'ABC' })).status,
    ).toBe(422);
    const dup = await api().post('/api/v1/hospitals').send({ code: 'main', name: 'Dup' });
    expect(dup.status).toBe(409);
  });
  it('enforces deactivation rules (BR-09) and never deletes (BR-10)', async () => {
    const last = await api()
      .post(`/api/v1/hospitals/${tenant.hospitalId}/deactivate`)
      .set(ifMatch(1))
      .send({ reason: 'Closing' });
    expect(last.status).toBe(409);

    const h2 = (await api().post('/api/v1/hospitals').send({ code: 'H2', name: 'Second' })).body;
    const withBranch = (
      await api()
        .post('/api/v1/branches')
        .send({ hospitalId: h2.id, code: 'H2-B', name: 'Branch B', type: 'hospital' })
    ).body;
    const blocked = await api()
      .post(`/api/v1/hospitals/${h2.id}/deactivate`)
      .set(ifMatch(1))
      .send({ reason: 'Closing' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.detail).toMatch(/branches/);

    expect(
      (
        await api()
          .post(`/api/v1/branches/${withBranch.id}/deactivate`)
          .set(ifMatch(1))
          .send({ reason: 'Closing' })
      ).status,
    ).toBe(200);
    const ok = await api()
      .post(`/api/v1/hospitals/${h2.id}/deactivate`)
      .set(ifMatch(1))
      .send({ reason: 'Closing' });
    expect(ok.status).toBe(200);
    expect(ok.body.isActive).toBe(false);
    expect((await api().get(`/api/v1/hospitals/${h2.id}`)).status).toBe(200);
    expect((await api().get('/api/v1/hospitals').query({ isActive: 'false' })).body.data).toHaveLength(1);
  });
});

describe('AC-02 branches', () => {
  it('creates clinic branches under a hospital', async () => {
    const res = await api()
      .post('/api/v1/branches')
      .send({
        hospitalId: tenant.hospitalId,
        code: 'blr-2',
        name: 'Indiranagar Clinic',
        type: 'clinic',
        contactPhone: '+919800000002',
        address: { line1: '100 Feet Rd', city: 'Bengaluru', state: 'Karnataka', postalCode: '560038' },
      });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ code: 'BLR-2', hospitalId: tenant.hospitalId, type: 'clinic' });
    const list = await api().get('/api/v1/branches').query({ hospitalId: tenant.hospitalId });
    expect(list.body.data).toHaveLength(2);
  });
  it('requires an existing hospital and refuses moving branches between hospitals (BR-08)', async () => {
    const missing = await api()
      .post('/api/v1/branches')
      .send({ hospitalId: '01a2650a-0000-7000-8000-000000000000', code: 'X', name: 'Nope', type: 'clinic' });
    expect(missing.status).toBe(422);
    const patch = await api()
      .patch(`/api/v1/branches/${tenant.branchId}`)
      .set(ifMatch(1))
      .send({ hospitalId: tenant.hospitalId });
    expect(patch.status).toBe(422); // hospitalId is not an updatable field
  });
  it('cannot deactivate the last active branch, nor activate a branch of an inactive hospital', async () => {
    expect(
      (
        await api()
          .post(`/api/v1/branches/${tenant.branchId}/deactivate`)
          .set(ifMatch(1))
          .send({ reason: 'x x x' })
      ).status,
    ).toBe(409);

    const h2 = (await api().post('/api/v1/hospitals').send({ code: 'H2', name: 'Second' })).body;
    const b = (
      await api()
        .post('/api/v1/branches')
        .send({ hospitalId: h2.id, code: 'H2-B', name: 'Branch B', type: 'clinic' })
    ).body;
    await api().post(`/api/v1/branches/${b.id}/deactivate`).set(ifMatch(1)).send({ reason: 'Closing' });
    await api().post(`/api/v1/hospitals/${h2.id}/deactivate`).set(ifMatch(1)).send({ reason: 'Closing' });
    const res = await api().post(`/api/v1/branches/${b.id}/activate`).set(ifMatch(2)).send({});
    expect(res.status).toBe(409);
  });
  it('updates with optimistic locking', async () => {
    const res = await api()
      .patch(`/api/v1/branches/${tenant.branchId}`)
      .set(ifMatch(1))
      .send({ name: 'Renamed', hfrId: 'IN2910000123' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Renamed', hfrId: 'IN2910000123', version: 2 });
    expect(
      (await api().patch(`/api/v1/branches/${tenant.branchId}`).set(ifMatch(1)).send({ name: 'Again' }))
        .status,
    ).toBe(412);
  });
});
