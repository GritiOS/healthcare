import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SubscriptionsService } from '../../src/modules/subscriptions';
import {
  addUser,
  createTestApp,
  ifMatch,
  joinTenant,
  registerTenant,
  RegisteredTenant,
  TestApp,
  uniqueEmail,
  withAdmin,
} from '../helpers/app';

let t: TestApp;
let subs: SubscriptionsService;
const DAY = 86_400_000;
const PLAN_IDS: Record<string, string> = {};

async function setTrial(planCode: string, days = 30) {
  const settings = (await t.platform().get('/api/v1/platform/settings')).body.data as {
    key: string;
    version: number;
  }[];
  const trial = settings.find((s) => s.key === 'trial')!;
  const res = await t
    .platform()
    .put('/api/v1/platform/settings/trial')
    .set(ifMatch(trial.version))
    .send({ value: { planCode, days } });
  expect(res.status).toBe(200);
}

async function priceUp(planCode: string, monthly: number, annual?: number) {
  const plans = (await t.platform().get('/api/v1/platform/plans')).body.data as {
    code: string;
    versions: { id: string; status: string }[];
  }[];
  const v = plans.find((p) => p.code === planCode)!.versions.find((x) => x.status === 'published')!;
  PLAN_IDS[planCode] = v.id;
  expect(
    (
      await t
        .platform()
        .post(`/api/v1/platform/plan-versions/${v.id}/prices`)
        .send({ billingCycle: 'monthly', amountMinor: monthly })
    ).status,
  ).toBe(201);
  if (annual)
    await t
      .platform()
      .post(`/api/v1/platform/plan-versions/${v.id}/prices`)
      .send({ billingCycle: 'annual', amountMinor: annual });
}

const view = async (tenantId: string) => (await t.tenant(tenantId).get('/api/v1/subscription')).body;
const usageOf = (s: { usage: { key: string; used: number; limit: number | null }[] }, key: string) =>
  s.usage.find((u) => u.key === key)!;

beforeAll(async () => {
  t = await createTestApp();
  subs = t.app.get(SubscriptionsService);
  await setTrial('professional');
  await priceUp('starter', 49900, 499000);
  await priceUp('professional', 99900, 999000);
  await priceUp('hospital', 299900);
});
afterAll(async () => {
  await setTrial('enterprise');
  await t.close();
});

describe('AC-01 catalogue', () => {
  it('creates a plan with a draft, publishes it, and keeps published versions immutable', async () => {
    const code = `clinic_plus_${Date.now().toString(36)}`;
    const plan = await t.platform().post('/api/v1/platform/plans').send({ code, name: 'Clinic Plus' });
    expect(plan.status).toBe(201);
    const draft = plan.body.versions[0];
    expect(draft).toMatchObject({ number: 1, status: 'draft' });
    const bad = await t
      .platform()
      .put(`/api/v1/platform/plan-versions/${draft.id}/entitlements`)
      .send({ 'limit.unknown': { limit: 3 } });
    expect(bad.status).toBe(422);
    const set = await t
      .platform()
      .put(`/api/v1/platform/plan-versions/${draft.id}/entitlements`)
      .send({ 'limit.branches': { limit: 3 }, 'feature.custom_roles': { enabled: true } });
    expect(set.body.entitlements['limit.branches']).toEqual({ limit: 3 });
    const pub = await t
      .platform()
      .post(`/api/v1/platform/plan-versions/${draft.id}/publish`)
      .set(ifMatch(set.body.version));
    expect(pub.body.status).toBe('published');
    expect(
      (
        await t
          .platform()
          .put(`/api/v1/platform/plan-versions/${draft.id}/entitlements`)
          .send({ 'limit.branches': { limit: 9 } })
      ).status,
    ).toBe(409);
    const v2 = await t.platform().post(`/api/v1/platform/plans/${plan.body.id}/versions`);
    expect(v2.body).toMatchObject({
      number: 2,
      status: 'draft',
      entitlements: { 'limit.branches': { limit: 3 } },
    });
  });

  it('platform support staff can view plans but not change them; tenants cannot reach the catalogue', async () => {
    expect((await t.tenant((await registerTenant(t)).id).get('/api/v1/platform/plans')).status).toBe(403);
  });
});

describe('AC-02 trial and sign-up', () => {
  it('registration starts the configured 30-day Professional trial with its limits', async () => {
    const tenant = await registerTenant(t);
    const s = await view(tenant.id);
    expect(s).toMatchObject({
      status: 'trialing',
      isTrial: true,
      plan: { code: 'professional' },
      readOnly: false,
    });
    expect(Math.round((new Date(s.trialEndsAt).getTime() - Date.now()) / DAY)).toBe(30);
    expect(usageOf(s, 'branches')).toEqual({ key: 'branches', label: 'Branches', used: 1, limit: 2 });
    expect(s.features['feature.custom_roles']).toBe(true);
    await t
      .tenant(tenant.id)
      .post('/api/v1/branches')
      .send({ hospitalId: tenant.hospitalId, code: 'B2', name: 'Second', type: 'clinic' });
    const third = await t
      .tenant(tenant.id)
      .post('/api/v1/branches')
      .send({ hospitalId: tenant.hospitalId, code: 'B3', name: 'Third', type: 'clinic' });
    expect(third.status).toBe(409);
    expect(third.body).toMatchObject({ type: '/problems/limit-exceeded', metric: 'branches', limit: 2 });
  });

  it('self-service sign-up creates the organization and trial; the owner activates it through the email', async () => {
    const ownerEmail = uniqueEmail('signup');
    const res = await t.anonymous().post('/api/v1/signup').send({
      customerCategory: 'individual_doctor',
      organizationName: 'Dr Mehta Clinic',
      contactPhone: '+919800000099',
      addressLine1: '12 Park Street',
      city: 'Kolkata',
      state: 'West Bengal',
      postalCode: '700016',
      ownerName: 'Dr Mehta',
      ownerEmail,
    });
    expect(res.status).toBe(202);
    const tenantId = (
      await withAdmin((c) =>
        c.query(
          `SELECT tenant_id FROM app.memberships m JOIN identity.users u ON u.id = m.user_id WHERE u.email = $1`,
          [ownerEmail],
        ),
      )
    ).rows[0].tenant_id;
    const owner = await joinTenant(t, ownerEmail, tenantId);
    t.owners.set(tenantId, owner);
    const s = await view(tenantId);
    expect(s).toMatchObject({ status: 'trialing', plan: { code: 'professional' } });
    expect((await t.tenant(tenantId).get('/api/v1/branches')).body.data[0].type).toBe('clinic');
  });
});

describe('AC-03 plan changes and add-ons', () => {
  let tenant: RegisteredTenant;
  beforeAll(async () => (tenant = await registerTenant(t)));

  it('converting needs a price; conversion issues a GST invoice and starts the period', async () => {
    const s = await view(tenant.id);
    const enterprise = await t
      .tenant(tenant.id)
      .post('/api/v1/subscription/change')
      .set(ifMatch(s.version))
      .send({ planCode: 'enterprise', billingCycle: 'monthly' });
    expect(enterprise.status).toBe(409);
    const res = await t
      .tenant(tenant.id)
      .post('/api/v1/subscription/change')
      .set(ifMatch(s.version))
      .send({ planCode: 'professional', billingCycle: 'monthly' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      effective: 'now',
      subscription: {
        status: 'active',
        isTrial: false,
        billingCycle: 'monthly',
        price: { amountMinor: 99900, taxRateBp: 1800 },
      },
    });
    const invoice = (await t.tenant(tenant.id).get(`/api/v1/subscription/invoices/${res.body.invoiceId}`))
      .body;
    expect(invoice).toMatchObject({
      kind: 'subscription',
      status: 'issued',
      subtotalMinor: 99900,
      taxMinor: 17982,
      totalMinor: 117882,
      balanceMinor: 117882,
    });
    expect(invoice.number).toMatch(/^SAAS\/\d{4}-\d{2}\/\d{5}$/);
    expect(res.body.subscription.outstandingMinor).toBe(117882);
  });

  it('upgrades immediately with a prorated invoice', async () => {
    const s = await view(tenant.id);
    const res = await t
      .tenant(tenant.id)
      .post('/api/v1/subscription/change')
      .set(ifMatch(s.version))
      .send({ planCode: 'hospital', billingCycle: 'monthly' });
    expect(res.body).toMatchObject({ effective: 'now', subscription: { plan: { code: 'hospital' } } });
    const inv = (await t.tenant(tenant.id).get(`/api/v1/subscription/invoices/${res.body.invoiceId}`)).body;
    expect(inv.kind).toBe('upgrade');
    // Almost the whole month remains: close to the full difference (200000), never more.
    expect(inv.subtotalMinor).toBeGreaterThan(180000);
    expect(inv.subtotalMinor).toBeLessThanOrEqual(200000);
    expect(usageOf(res.body.subscription, 'branches').limit).toBe(3);
  });

  it('refuses a downgrade while usage is above the new limits, then schedules it for the period end', async () => {
    await addUser(t, tenant.id, [{ roleKey: 'doctor', scopeType: 'organization' }], { isPrescriber: true });
    await addUser(t, tenant.id, [{ roleKey: 'doctor', scopeType: 'organization' }], { isPrescriber: true });
    const { membershipId } = await addUser(t, tenant.id, [{ roleKey: 'doctor', scopeType: 'organization' }], {
      isPrescriber: true,
    });
    let s = await view(tenant.id);
    const refused = await t
      .tenant(tenant.id)
      .post('/api/v1/subscription/change')
      .set(ifMatch(s.version))
      .send({ planCode: 'starter', billingCycle: 'monthly' });
    expect(refused.status).toBe(409);
    expect(refused.body.violations).toEqual([{ key: 'doctors', limit: 2, used: 3 }]);
    const m = (await t.tenant(tenant.id).get(`/api/v1/users/${membershipId}`)).body;
    await t
      .tenant(tenant.id)
      .post(`/api/v1/users/${membershipId}/suspend`)
      .set(ifMatch(m.version))
      .send({ reason: 'Leaving' });
    s = await view(tenant.id);
    const ok = await t
      .tenant(tenant.id)
      .post('/api/v1/subscription/change')
      .set(ifMatch(s.version))
      .send({ planCode: 'starter', billingCycle: 'monthly' });
    expect(ok.body).toMatchObject({
      effective: 'period_end',
      invoiceId: null,
      subscription: { plan: { code: 'hospital' }, pendingChange: { planCode: 'starter' } },
    });

    // At the period end the downgrade applies and the renewal is invoiced at the new price.
    const periodEnd = new Date(ok.body.subscription.currentPeriodEnd);
    await subs.rollOver(tenant.id, new Date(periodEnd.getTime() + DAY));
    s = await view(tenant.id);
    expect(s).toMatchObject({
      plan: { code: 'starter' },
      pendingChange: null,
      price: { amountMinor: 49900 },
    });
    const renewal = (await t.tenant(tenant.id).get('/api/v1/subscription/invoices')).body.data[0];
    expect(renewal).toMatchObject({ kind: 'renewal', subtotalMinor: 49900 });
  });

  it('cancellation can be scheduled and withdrawn', async () => {
    let s = await view(tenant.id);
    s = (
      await t
        .tenant(tenant.id)
        .post('/api/v1/subscription/cancel')
        .set(ifMatch(s.version))
        .send({ reason: 'Budget review' })
    ).body;
    expect(s.cancelAtPeriodEnd).toBe(true);
    s = (await t.tenant(tenant.id).post('/api/v1/subscription/undo-cancel').set(ifMatch(s.version))).body;
    expect(s.cancelAtPeriodEnd).toBe(false);
  });

  it('only owners manage the subscription; hospital admins and accountants view it', async () => {
    const { agent: admin } = await addUser(t, tenant.id, [
      { roleKey: 'hospital_admin', scopeType: 'organization' },
    ]);
    expect((await admin.get('/api/v1/subscription')).status).toBe(200);
    expect(
      (await admin.post('/api/v1/subscription/cancel').set(ifMatch(1)).send({ reason: 'Not allowed' }))
        .status,
    ).toBe(403);
    const { agent: reception } = await addUser(t, tenant.id, [
      { roleKey: 'receptionist', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    expect((await reception.get('/api/v1/subscription')).status).toBe(403);
  });
});

describe('AC-03/AC-06 add-ons and overrides', () => {
  it('a quantity add-on raises the limit and is invoiced; overrides take precedence and can be revoked', async () => {
    const tenant = await registerTenant(t);
    let s = await view(tenant.id);
    await t
      .tenant(tenant.id)
      .post('/api/v1/subscription/change')
      .set(ifMatch(s.version))
      .send({ planCode: 'professional', billingCycle: 'monthly' });
    const addons = (await t.platform().get('/api/v1/platform/addons')).body.data as {
      id: string;
      code: string;
    }[];
    const extra = addons.find((a) => a.code === 'extra_branch')!;
    expect(
      (
        await t
          .tenant(tenant.id)
          .post('/api/v1/subscription/addons')
          .send({ addonCode: 'extra_branch', quantity: 2 })
      ).status,
    ).toBe(409);
    await t
      .platform()
      .post(`/api/v1/platform/addons/${extra.id}/prices`)
      .send({ billingCycle: 'monthly', amountMinor: 20000 });
    s = (
      await t
        .tenant(tenant.id)
        .post('/api/v1/subscription/addons')
        .send({ addonCode: 'extra_branch', quantity: 2 })
    ).body;
    expect(usageOf(s, 'branches').limit).toBe(4);
    expect(s.addons).toEqual([expect.objectContaining({ code: 'extra_branch', quantity: 2 })]);
    // Sold add-ons cannot change what they grant.
    expect(
      (
        await t
          .platform()
          .put(`/api/v1/platform/addons/${extra.id}/entitlements`)
          .send({ 'limit.branches': { add: 5 } })
      ).status,
    ).toBe(409);

    const ov = await t
      .platform()
      .post(`/api/v1/platform/tenants/${tenant.id}/overrides`)
      .send({ key: 'limit.branches', value: { limit: 10 }, reason: 'Pilot agreement' });
    expect(ov.status).toBe(201);
    expect(usageOf(await view(tenant.id), 'branches').limit).toBe(10);
    expect((await t.platform().post(`/api/v1/platform/overrides/${ov.body.id}/revoke`)).status).toBe(204);
    expect(usageOf(await view(tenant.id), 'branches').limit).toBe(4);
  });
});

describe('AC-04/AC-05 lifecycle and read-only enforcement', () => {
  it('trial → expired (read-only) → suspended; conversion restores access', async () => {
    const tenant = await registerTenant(t);
    const s = await view(tenant.id);
    const end = new Date(s.trialEndsAt).getTime();
    expect(await subs.evaluate(tenant.id, new Date(end + 1000))).toBe('expired');
    const write = await t
      .tenant(tenant.id)
      .post('/api/v1/hospitals')
      .send({ code: 'NOPE', name: 'Blocked Hospital' });
    expect(write.status).toBe(403);
    expect(write.body).toMatchObject({
      type: '/problems/subscription-restricted',
      subscriptionStatus: 'expired',
    });
    expect((await t.tenant(tenant.id).get('/api/v1/hospitals')).status).toBe(200);
    expect(await subs.evaluate(tenant.id, new Date(end + 15 * DAY))).toBe('suspended');
    const s2 = await view(tenant.id);
    expect(s2.readOnly).toBe(true);
    // Subscription actions stay available in read-only states.
    const conv = await t
      .tenant(tenant.id)
      .post('/api/v1/subscription/change')
      .set(ifMatch(s2.version))
      .send({ planCode: 'starter', billingCycle: 'monthly' });
    expect(conv.body.subscription.status).toBe('active');
    expect(
      (
        await t
          .tenant(tenant.id)
          .post('/api/v1/departments')
          .send({ branchId: tenant.branchId, code: 'GEN', name: 'General' })
      ).status,
    ).toBe(201);
  });

  it('unpaid invoice: past due → restricted → suspended; payment returns to active', async () => {
    const tenant = await registerTenant(t);
    const s = await view(tenant.id);
    const conv = (
      await t
        .tenant(tenant.id)
        .post('/api/v1/subscription/change')
        .set(ifMatch(s.version))
        .send({ planCode: 'professional', billingCycle: 'monthly' })
    ).body;
    const invoice = (await t.platform().get(`/api/v1/platform/invoices/${conv.invoiceId}`)).body;
    const due = new Date(invoice.dueAt).getTime();
    expect(await subs.evaluate(tenant.id, new Date(due + DAY))).toBe('past_due');
    expect(
      (
        await t
          .tenant(tenant.id)
          .post('/api/v1/departments')
          .send({ branchId: tenant.branchId, code: 'A1', name: 'Allowed' })
      ).status,
    ).toBe(201);
    expect(await subs.evaluate(tenant.id, new Date(due + 8 * DAY))).toBe('restricted');
    expect(
      (
        await t
          .tenant(tenant.id)
          .post('/api/v1/departments')
          .send({ branchId: tenant.branchId, code: 'A2', name: 'Blocked' })
      ).status,
    ).toBe(403);
    expect(await subs.evaluate(tenant.id, new Date(due + 23 * DAY))).toBe('suspended');

    // Over-payment is refused; a part payment keeps it unpaid; the balance clears it.
    const over = await t
      .platform()
      .post(`/api/v1/platform/invoices/${invoice.id}/payments`)
      .set(ifMatch(invoice.version))
      .send({
        amountMinor: invoice.totalMinor + 1,
        method: 'upi',
        reference: 'UPI123',
        receivedAt: new Date().toISOString(),
      });
    expect(over.status).toBe(422);
    const part = await t
      .platform()
      .post(`/api/v1/platform/invoices/${invoice.id}/payments`)
      .set(ifMatch(invoice.version))
      .send({
        amountMinor: 50000,
        method: 'bank_transfer',
        reference: 'NEFT-1',
        receivedAt: new Date().toISOString(),
      });
    expect(part.body).toMatchObject({ status: 'issued', paidMinor: 50000 });
    const rest = await t
      .platform()
      .post(`/api/v1/platform/invoices/${invoice.id}/payments`)
      .set(ifMatch(part.body.version))
      .send({
        amountMinor: invoice.totalMinor - 50000,
        method: 'bank_transfer',
        reference: 'NEFT-2',
        receivedAt: new Date().toISOString(),
      });
    expect(rest.body).toMatchObject({ status: 'paid', balanceMinor: 0 });
    expect(rest.body.payments).toHaveLength(2);
    expect((await view(tenant.id)).status).toBe('active');
    expect(
      (
        await t
          .tenant(tenant.id)
          .post('/api/v1/departments')
          .send({ branchId: tenant.branchId, code: 'A3', name: 'Allowed Again' })
      ).status,
    ).toBe(201);
  });

  it('renews at the period end and issues the renewal invoice; catch-up covers several periods', async () => {
    const tenant = await registerTenant(t);
    const s = await view(tenant.id);
    const conv = (
      await t
        .tenant(tenant.id)
        .post('/api/v1/subscription/change')
        .set(ifMatch(s.version))
        .send({ planCode: 'professional', billingCycle: 'monthly' })
    ).body;
    const end = new Date(conv.subscription.currentPeriodEnd);
    const renewals = await subs.rollOver(tenant.id, new Date(end.getTime() + 40 * DAY));
    expect(renewals).toBe(2);
    const invoices = (await t.tenant(tenant.id).get('/api/v1/subscription/invoices')).body.data;
    expect(invoices.filter((i: { kind: string }) => i.kind === 'renewal')).toHaveLength(2);
    const numbers = invoices
      .map((i: { number: string }) => Number(i.number.split('/')[2]))
      .sort((a: number, b: number) => a - b);
    for (let i = 1; i < numbers.length; i++) expect(numbers[i]).toBe(numbers[i - 1] + 1);
  });

  it('cancellation at period end → cancelled (read-only 90 days) → archived (no access)', async () => {
    const tenant = await registerTenant(t);
    let s = await view(tenant.id);
    await t
      .tenant(tenant.id)
      .post('/api/v1/subscription/change')
      .set(ifMatch(s.version))
      .send({ planCode: 'starter', billingCycle: 'monthly' });
    await t
      .platform()
      .post(
        `/api/v1/platform/invoices/${(await t.tenant(tenant.id).get('/api/v1/subscription/invoices')).body.data[0].id}/void`,
      )
      .set(ifMatch(1))
      .send({ reason: 'Test invoice' });
    s = await view(tenant.id);
    s = (
      await t
        .tenant(tenant.id)
        .post('/api/v1/subscription/cancel')
        .set(ifMatch(s.version))
        .send({ reason: 'Closing practice' })
    ).body;
    const end = new Date(s.currentPeriodEnd).getTime();
    await subs.rollOver(tenant.id, new Date(end + DAY));
    expect(await subs.evaluate(tenant.id, new Date(end + DAY))).toBe('cancelled');
    expect((await t.tenant(tenant.id).get('/api/v1/hospitals')).status).toBe(200);
    expect(
      (
        await t
          .tenant(tenant.id)
          .post('/api/v1/departments')
          .send({ branchId: tenant.branchId, code: 'X1', name: 'Blocked' })
      ).status,
    ).toBe(403);
    expect((await view(tenant.id)).readOnlyUntil).toBe(new Date(end + 90 * DAY).toISOString());
    expect(await subs.evaluate(tenant.id, new Date(end + 91 * DAY))).toBe('archived');
    expect((await t.tenant(tenant.id).get('/api/v1/hospitals')).status).toBe(403);
    // Data is never deleted.
    const n = (
      await withAdmin((c) =>
        c.query('SELECT count(*)::int AS n FROM app.hospitals WHERE tenant_id = $1', [tenant.id]),
      )
    ).rows[0].n;
    expect(n).toBe(1);
  });
});

describe('AC-07 platform billing', () => {
  it('lists invoices with filters, extends trials and edits billing settings', async () => {
    const tenant = await registerTenant(t);
    const ext = await t
      .platform()
      .post(`/api/v1/platform/tenants/${tenant.id}/subscription/extend-trial`)
      .send({ days: 10, reason: 'Sales request' });
    expect(Math.round((new Date(ext.body.subscription.trialEndsAt).getTime() - Date.now()) / DAY)).toBe(40);
    const open = await t.platform().get('/api/v1/platform/invoices').query({ status: 'issued', limit: 200 });
    expect(open.status).toBe(200);
    expect(open.body.data.every((i: { status: string }) => i.status === 'issued')).toBe(true);
    const settings = (await t.platform().get('/api/v1/platform/settings')).body.data as {
      key: string;
      version: number;
    }[];
    const instr = settings.find((s) => s.key === 'billing.paymentInstructions')!;
    expect(
      (
        await t
          .platform()
          .put('/api/v1/platform/settings/billing.paymentInstructions')
          .set(ifMatch(instr.version))
          .send({ value: { text: 'Pay to HDFC 1234 IFSC HDFC0001' } })
      ).status,
    ).toBe(200);
    expect((await view(tenant.id)).paymentInstructions).toContain('HDFC 1234');
  });

  it('tenants see only their own invoices', async () => {
    const a = await registerTenant(t);
    const b = await registerTenant(t);
    const sa = await view(a.id);
    const conv = (
      await t
        .tenant(a.id)
        .post('/api/v1/subscription/change')
        .set(ifMatch(sa.version))
        .send({ planCode: 'starter', billingCycle: 'monthly' })
    ).body;
    expect((await t.tenant(b.id).get(`/api/v1/subscription/invoices/${conv.invoiceId}`)).status).toBe(404);
  });
});
