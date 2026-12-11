import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, ifMatch, registerTenant, RegisteredTenant, TestApp } from '../helpers/app';

let t: TestApp;
let tenant: RegisteredTenant;
beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t);
});
afterAll(() => t.close());

const api = () => t.tenant(tenant.id);
const effective = async (scopeType: string, scopeId?: string) =>
  (
    await api()
      .get('/api/v1/settings')
      .query({ scopeType, ...(scopeId ? { scopeId } : {}) })
  ).body.data as {
    key: string;
    value: unknown;
    source: string;
    overrideVersion: number | null;
  }[];
const find = (list: Awaited<ReturnType<typeof effective>>, key: string) => list.find((s) => s.key === key)!;

describe('AC-03 settings inheritance (BR-12)', () => {
  it('returns defaults, then inherits organization → hospital → branch overrides', async () => {
    expect(find(await effective('branch', tenant.branchId), 'general.timeZone')).toMatchObject({
      value: 'Asia/Kolkata',
      source: 'default',
    });

    expect(
      (
        await api()
          .put('/api/v1/settings/general.timeZone')
          .send({ scopeType: 'organization', value: 'Asia/Dubai' })
      ).status,
    ).toBe(200);
    expect(find(await effective('branch', tenant.branchId), 'general.timeZone')).toMatchObject({
      value: 'Asia/Dubai',
      source: 'organization',
    });

    await api()
      .put('/api/v1/settings/general.timeZone')
      .send({ scopeType: 'hospital', scopeId: tenant.hospitalId, value: 'Asia/Kathmandu' });
    expect(find(await effective('branch', tenant.branchId), 'general.timeZone')).toMatchObject({
      value: 'Asia/Kathmandu',
      source: 'hospital',
    });

    const b = await api()
      .put('/api/v1/settings/general.timeZone')
      .send({ scopeType: 'branch', scopeId: tenant.branchId, value: 'Asia/Dhaka' });
    expect(b.body).toMatchObject({ value: 'Asia/Dhaka', source: 'branch', overrideVersion: 1 });
    // Organization view is unaffected by lower-level overrides.
    expect(find(await effective('organization'), 'general.timeZone').value).toBe('Asia/Dubai');
  });

  it('requires If-Match to change an existing override and supports reset', async () => {
    await api()
      .put('/api/v1/settings/general.dateFormat')
      .send({ scopeType: 'organization', value: 'YYYY-MM-DD' });
    expect(
      (
        await api()
          .put('/api/v1/settings/general.dateFormat')
          .send({ scopeType: 'organization', value: 'DD-MM-YYYY' })
      ).status,
    ).toBe(428);
    const ok = await api()
      .put('/api/v1/settings/general.dateFormat')
      .set(ifMatch(1))
      .send({ scopeType: 'organization', value: 'DD-MM-YYYY' });
    expect(ok.body.overrideVersion).toBe(2);
    expect(
      (
        await api()
          .delete('/api/v1/settings/general.dateFormat')
          .query({ scopeType: 'organization' })
          .set(ifMatch(1))
      ).status,
    ).toBe(412);
    expect(
      (
        await api()
          .delete('/api/v1/settings/general.dateFormat')
          .query({ scopeType: 'organization' })
          .set(ifMatch(2))
      ).status,
    ).toBe(204);
    expect(find(await effective('organization'), 'general.dateFormat').source).toBe('default');
  });

  it('refuses unknown keys, disallowed scopes, invalid values and foreign scopes', async () => {
    expect(
      (await api().put('/api/v1/settings/nope.key').send({ scopeType: 'organization', value: 1 })).status,
    ).toBe(404);
    const scope = await api()
      .put('/api/v1/settings/general.currency')
      .send({ scopeType: 'branch', scopeId: tenant.branchId, value: 'INR' });
    expect(scope.status).toBe(422);
    expect(scope.body.errors[0].code).toBe('scope_not_allowed');
    expect(
      (
        await api()
          .put('/api/v1/settings/finance.financialYearStartMonth')
          .send({ scopeType: 'organization', value: 13 })
      ).status,
    ).toBe(422);
    const other = await registerTenant(t);
    const foreign = await api()
      .put('/api/v1/settings/general.timeZone')
      .send({ scopeType: 'branch', scopeId: other.branchId, value: 'Asia/Dubai' });
    expect(foreign.status).toBe(404);
  });

  it('stores the patient history visibility policy at organization level only (ADR-0012)', async () => {
    expect(find(await effective('organization'), 'patients.historyVisibility').value).toBe('organization');
    expect(
      (
        await api()
          .put('/api/v1/settings/patients.historyVisibility')
          .send({ scopeType: 'organization', value: 'hospital' })
      ).status,
    ).toBe(200);
    expect(
      (
        await api()
          .put('/api/v1/settings/patients.historyVisibility')
          .send({ scopeType: 'hospital', scopeId: tenant.hospitalId, value: 'hospital' })
      ).status,
    ).toBe(422);
  });
});
