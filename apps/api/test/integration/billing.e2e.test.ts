import type Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PatientLinkRegistry } from '../../src/modules/patients';
import { REDIS } from '../../src/platform/redis/redis.module';
import {
  addUser,
  Agent,
  createTestApp,
  ifMatch,
  registerTenant,
  RegisteredTenant,
  tenantInput,
  TestApp,
  withAdmin,
} from '../helpers/app';

/**
 * Phase 13A acceptance (docs/phases/PHASE_13_BILLING_PHARMACY.md, AC-A1…AC-A8). The branch time zone is chosen so
 * that local time is about noon when the run starts, so "today" and same-day rules hold for the whole run.
 */

let t: TestApp;
let tenant: RegisteredTenant;
const api = () => t.tenant(tenant.id);

const offsetHours = (() => {
  let o = 12 - new Date().getUTCHours();
  if (o < -12) o += 24;
  if (o > 14) o -= 24;
  return o;
})();
const TZ = offsetHours === 0 ? 'Etc/GMT' : `Etc/GMT${offsetHours > 0 ? '-' : '+'}${Math.abs(offsetHours)}`;
const localDay = (days = 0) =>
  new Date(Date.now() + offsetHours * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const word = () =>
  Array.from({ length: 7 }, (_, i) =>
    String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26)),
  ).join('');

interface Staff {
  membershipId: string;
  agent: Agent;
}
let doctor: Staff;
let doctor2: Staff;
let reception: Staff;
let billing: Staff;
let accountant: Staff;
let nurse: Staff;
let pathologist: Staff;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const m: Json = {};

async function ok(res: { status: number; body: unknown }, status: number, what: string) {
  if (res.status !== status) throw new Error(`${what} ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as Json;
}
const create = async (as: Agent, path: string, body: Record<string, unknown> = {}, status = 201) =>
  ok(await as.post(path).send(body), status, path);
const master = (resource: string, body: Record<string, unknown>) =>
  create(api(), `/api/v1/masters/${resource}`, body);

async function setting(key: string, value: unknown) {
  const res = await api()
    .put(`/api/v1/settings/${key}`)
    .send({ scopeType: 'branch', scopeId: tenant.branchId, value });
  await ok(res, 200, `setting ${key}`);
}

async function patient() {
  return create(api(), '/api/v1/patients', {
    branchId: tenant.branchId,
    name: `${word()} ${word()}`,
    sex: 'female',
    ageYears: 40,
  });
}

/** Walk-in visit with the consultation fee (₹500), plus extra charges. */
async function visitWith(extra: string[] = [], patientId?: string, doc = doctor) {
  const p = patientId ?? (await patient()).id;
  const w = await create(reception.agent, '/api/v1/queue/walk-in', {
    branchId: tenant.branchId,
    doctorId: doc.membershipId,
    patientId: p,
    visitTypeId: m.newVisit.id,
  });
  for (const serviceId of extra)
    await create(reception.agent, `/api/v1/visits/${w.encounterId}/charges`, { serviceId });
  return { id: w.encounterId as string, patientId: p as string };
}

const issue = (as: Agent, visitId: string, body: Record<string, unknown> = {}) =>
  as.post(`/api/v1/visits/${visitId}/bills`).send(body);
const bill = async (id: string) => ok(await api().get(`/api/v1/bills/${id}`), 200, 'bill');
const pay = (as: Agent, billId: string, body: Record<string, unknown>) =>
  as.post(`/api/v1/bills/${billId}/payments`).send(body);

beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t, tenantInput());
  await ok(
    await api()
      .put(`/api/v1/branches/${tenant.branchId}/hours`)
      .send({
        sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: '00:00', closesAt: '23:59' })),
      }),
    200,
    'hours',
  );
  await setting('general.timeZone', TZ);
  // Revenue-share statements use the organization's time zone: keep it in step with the branch's.
  await ok(
    await api()
      .put('/api/v1/settings/general.timeZone')
      .send({ scopeType: 'organization', scopeId: tenant.id, value: TZ }),
    200,
    'organization time zone',
  );
  const staff = async (roleKey: string, prescriber = false) => {
    const u = await addUser(t, tenant.id, [{ roleKey, scopeType: 'branch', scopeId: tenant.branchId }], {
      isPrescriber: prescriber,
    });
    return { membershipId: u.membershipId, agent: u.agent };
  };
  const setupDoctor = async () => {
    const d = await staff('doctor', true);
    await ok(
      await api()
        .put(`/api/v1/doctors/${d.membershipId}/profile`)
        .send({ registrationCouncil: 'State Medical Council', registrationNumber: `R${word()}` }),
      200,
      'profile',
    );
    await ok(
      await api()
        .put(`/api/v1/doctors/${d.membershipId}/availability`)
        .send({
          rows: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
            branchId: tenant.branchId,
            weekday,
            startsAt: '00:00',
            endsAt: '23:45',
            slotMinutes: 15,
            validFrom: localDay(-2),
          })),
        }),
      200,
      'availability',
    );
    return d;
  };
  doctor = await setupDoctor();
  doctor2 = await setupDoctor();
  reception = await staff('receptionist');
  billing = await staff('billing_executive');
  accountant = await (async () => {
    const u = await addUser(t, tenant.id, [
      { roleKey: 'accountant', scopeType: 'hospital', scopeId: tenant.hospitalId },
    ]);
    return { membershipId: u.membershipId, agent: u.agent };
  })();
  nurse = await staff('nurse');
  pathologist = await staff('pathologist');

  m.consCat = await master('service-categories', { code: `C${word()}`, name: 'Consultation' });
  m.procCat = await master('service-categories', { code: `P${word()}`, name: 'Procedures' });
  m.gst = await master('tax-codes', { code: `G${word()}`, name: 'GST 18%', rateBp: 1800, sacHsn: '999312' });
  m.consult = await master('services', {
    code: `OPC${word()}`,
    name: 'OPD consultation',
    kind: 'consultation',
    categoryId: m.consCat.id,
  });
  m.dressing = await master('services', {
    code: `DRS${word()}`,
    name: 'Dressing',
    kind: 'procedure',
    categoryId: m.procCat.id,
    taxCodeId: m.gst.id,
  });
  m.lab = await master('services', {
    code: `LAB${word()}`,
    name: 'Blood sugar',
    kind: 'lab',
    categoryId: m.procCat.id,
    sampleType: 'Blood',
  });
  m.newVisit = await master('visit-types', {
    code: `N${word()}`,
    name: 'New consultation',
    category: 'new',
    defaultMinutes: 15,
    serviceId: m.consult.id,
  });
  for (const [serviceId, amountMinor] of [
    [m.consult.id, 50000],
    [m.dressing.id, 20000],
    [m.lab.id, 30000],
  ])
    await create(api(), '/api/v1/tariffs', { serviceId, scopeType: 'organization', amountMinor });
});
afterAll(async () => t.close());

describe('AC-A1 discounts', () => {
  it('gives a discount within the limit, spread over lines with tax on the discounted value', async () => {
    const v = await visitWith([m.dressing.id]);
    const b = await ok(
      await issue(billing.agent, v.id, { discount: { kind: 'percent', value: 10, reason: 'Staff family' } }),
      201,
      'issue',
    );
    expect(b).toMatchObject({
      discountMinor: 7000,
      discountReason: 'Staff family',
      subtotalMinor: 63000,
      taxMinor: 3240,
      totalMinor: 66240,
      status: 'issued',
    });
    expect(b.lines.map((l: Json) => [l.amountMinor, l.discountMinor, l.taxMinor])).toEqual([
      [45000, 5000, 0],
      [18000, 2000, 3240],
    ]);
    const pdf = await api().get(`/api/v1/bills/${b.id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
  });

  it('refuses a discount above the limit; an approval allows it once', async () => {
    const v = await visitWith();
    const over = await issue(billing.agent, v.id, {
      discount: { kind: 'percent', value: 20, reason: 'Hardship case' },
    });
    expect(over.status).toBe(422);
    expect(over.body.errors?.[0]?.code ?? JSON.stringify(over.body)).toContain('over_limit');

    const req = await create(billing.agent, '/api/v1/discount-approvals', {
      branchId: tenant.branchId,
      patientId: v.patientId,
      encounterId: v.id,
      maxAmountMinor: 10000,
      reason: 'Hardship case',
    });
    expect(req).toMatchObject({ status: 'pending', expired: false, maxAmountMinor: 10000 });
    expect(
      (
        await billing.agent
          .post(`/api/v1/discount-approvals/${req.id}/decision`)
          .set(ifMatch(req.version))
          .send({ decision: 'approve' })
      ).status,
    ).toBe(403);
    const approved = await ok(
      await accountant.agent
        .post(`/api/v1/discount-approvals/${req.id}/decision`)
        .set(ifMatch(req.version))
        .send({ decision: 'approve', note: 'Approved by accounts' }),
      200,
      'approve',
    );
    expect(approved).toMatchObject({ status: 'approved', decidedBy: { id: accountant.membershipId } });

    const tooMuch = await issue(billing.agent, v.id, {
      discount: { kind: 'percent', value: 30, reason: 'Hardship case', approvalId: req.id },
    });
    expect(tooMuch.status).toBe(422);
    const b = await ok(
      await issue(billing.agent, v.id, {
        discount: { kind: 'amount', value: 10000, reason: 'Hardship case', approvalId: req.id },
      }),
      201,
      'issue with approval',
    );
    expect(b).toMatchObject({ discountMinor: 10000, totalMinor: 40000 });
    const used = (
      await api().get('/api/v1/discount-approvals').query({ branchId: tenant.branchId })
    ).body.data.find((a: Json) => a.id === req.id);
    expect(used).toMatchObject({ status: 'used', usedBill: { id: b.id } });

    const again = await visitWith([], v.patientId, doctor2);
    const reuse = await issue(billing.agent, again.id, {
      discount: { kind: 'amount', value: 10000, reason: 'Hardship case', approvalId: req.id },
    });
    expect(reuse.status).toBe(422);
  });

  it('lets an approver give a larger discount directly, and nobody approves their own request', async () => {
    const v = await visitWith();
    const b = await ok(
      await issue(api(), v.id, { discount: { kind: 'percent', value: 30, reason: 'Management decision' } }),
      201,
      'owner discount',
    );
    expect(b.discountMinor).toBe(15000);
    const own = await create(api(), '/api/v1/discount-approvals', {
      branchId: tenant.branchId,
      patientId: v.patientId,
      maxAmountMinor: 5000,
      reason: 'Testing own request',
    });
    const self = await api()
      .post(`/api/v1/discount-approvals/${own.id}/decision`)
      .set(ifMatch(own.version))
      .send({
        decision: 'approve',
      });
    expect(self.status).toBe(409);
  });
});

describe('AC-A2 credit notes', () => {
  it('credits part of a paid bill per line, reverses tax in proportion and refunds the difference', async () => {
    const v = await visitWith([m.dressing.id]);
    const b = await ok(await issue(billing.agent, v.id), 201, 'issue');
    expect(b.totalMinor).toBe(73600);
    await ok(await pay(billing.agent, b.id, { amountMinor: 73600, mode: 'cash' }), 201, 'pay');

    const overLine = await billing.agent
      .post(`/api/v1/bills/${b.id}/credit-notes`)
      .send({ reason: 'Dressing not done', lines: [{ lineNo: 2, amountMinor: 20001 }] });
    expect(overLine.status).toBe(422);
    expect(
      (await nurse.agent.post(`/api/v1/bills/${b.id}/credit-notes`).send({ reason: 'x', full: true })).status,
    ).toBe(403);

    const cn = await create(billing.agent, `/api/v1/bills/${b.id}/credit-notes`, {
      reason: 'Dressing done partly',
      lines: [{ lineNo: 2, amountMinor: 10000 }],
    });
    expect(cn).toMatchObject({ subtotalMinor: 10000, taxMinor: 1800, totalMinor: 11800, status: 'issued' });
    expect(cn.number).toMatch(/CN/);
    expect(await bill(b.id)).toMatchObject({
      creditedMinor: 11800,
      balanceMinor: 0,
      refundDueMinor: 11800,
      status: 'paid',
      lines: [
        expect.objectContaining({ creditedMinor: 0 }),
        expect.objectContaining({ creditedMinor: 10000, creditedTaxMinor: 1800 }),
      ],
    });
    const second = await create(billing.agent, `/api/v1/bills/${b.id}/credit-notes`, {
      reason: 'Rest of dressing',
      lines: [{ lineNo: 2, amountMinor: 10000 }],
    });
    expect(second.taxMinor).toBe(1800);
    expect(
      (
        await billing.agent
          .post(`/api/v1/bills/${b.id}/credit-notes`)
          .send({ reason: 'Too much', lines: [{ lineNo: 2, amountMinor: 1 }] })
      ).status,
    ).toBe(422);

    const tooBig = await billing.agent
      .post(`/api/v1/bills/${b.id}/refunds`)
      .send({ amountMinor: 23601, mode: 'cash', reason: 'Refund of credit' });
    expect(tooBig.status).toBe(422);
    const refund = await create(billing.agent, `/api/v1/bills/${b.id}/refunds`, {
      amountMinor: 23600,
      mode: 'cash',
      reason: 'Refund of credit',
    });
    expect(refund.number).toMatch(/RF/);
    expect(await bill(b.id)).toMatchObject({
      refundedMinor: 23600,
      refundDueMinor: 0,
      balanceMinor: 0,
      status: 'paid',
    });
    const cancelAfterRefund = await billing.agent
      .post(`/api/v1/credit-notes/${second.id}/cancel`)
      .set(ifMatch(second.version))
      .send({ reason: 'Entered by mistake' });
    expect(cancelAfterRefund.status).toBe(409);

    for (const path of [`/api/v1/credit-notes/${cn.id}/pdf`, `/api/v1/refunds/${refund.id}/pdf`]) {
      const pdf = await api().get(path);
      expect(pdf.status).toBe(200);
      expect(pdf.headers['content-type']).toContain('application/pdf');
    }
  });

  it('cancels a paid bill with a full credit note and refund; charges stay billed', async () => {
    const v = await visitWith([m.dressing.id]);
    const b = await ok(await issue(billing.agent, v.id), 201, 'issue');
    await ok(
      await pay(billing.agent, b.id, { amountMinor: 73600, mode: 'upi', reference: 'UPI123' }),
      201,
      'pay',
    );
    const cancel = await billing.agent
      .post(`/api/v1/bills/${b.id}/cancel`)
      .set(ifMatch((await bill(b.id)).version))
      .send({
        reason: 'Wrong patient',
      });
    expect(cancel.status).toBe(409);
    const full = await create(billing.agent, `/api/v1/bills/${b.id}/credit-notes`, {
      reason: 'Wrong patient',
      full: true,
    });
    expect(full.totalMinor).toBe(73600);
    expect(await bill(b.id)).toMatchObject({ status: 'credited', refundDueMinor: 73600 });
    await create(billing.agent, `/api/v1/bills/${b.id}/refunds`, {
      amountMinor: 73600,
      mode: 'upi',
      reference: 'UPI-REF-9',
      reason: 'Wrong patient',
    });
    expect(await bill(b.id)).toMatchObject({ status: 'credited', balanceMinor: 0, refundDueMinor: 0 });
    const vb = (await api().get(`/api/v1/visits/${v.id}/billing`)).body;
    expect(vb.charges.every((c: Json) => c.status === 'billed')).toBe(true);
  });

  it('cancels a credit note the same day when nothing was refunded', async () => {
    const v = await visitWith();
    const b = await ok(await issue(billing.agent, v.id), 201, 'issue');
    const cn = await create(billing.agent, `/api/v1/bills/${b.id}/credit-notes`, {
      reason: 'Consultation waived',
      lines: [{ lineNo: 1, amountMinor: 20000 }],
    });
    expect((await bill(b.id)).balanceMinor).toBe(30000);
    const cancelled = await ok(
      await billing.agent
        .post(`/api/v1/credit-notes/${cn.id}/cancel`)
        .set(ifMatch(cn.version))
        .send({ reason: 'Issued in error' }),
      200,
      'cancel',
    );
    expect(cancelled.status).toBe('cancelled');
    expect(await bill(b.id)).toMatchObject({ creditedMinor: 0, balanceMinor: 50000, status: 'issued' });
    // An unpaid bill with only cancelled credit notes can be cancelled; one with a live credit note cannot.
    await create(billing.agent, `/api/v1/bills/${b.id}/credit-notes`, {
      reason: 'Partly waived',
      lines: [{ lineNo: 1, amountMinor: 100 }],
    });
    const refused = await billing.agent
      .post(`/api/v1/bills/${b.id}/cancel`)
      .set(ifMatch((await bill(b.id)).version))
      .send({
        reason: 'Wrong visit',
      });
    expect(refused.status).toBe(409);
  });
});

describe('AC-A3 deposits and refunds', () => {
  it('receives a deposit, applies it to a bill, refunds the balance and voids the same day', async () => {
    const p = await patient();
    const dep = await create(billing.agent, '/api/v1/deposits', {
      branchId: tenant.branchId,
      patientId: p.id,
      amountMinor: 100000,
      mode: 'cash',
      note: 'Advance for procedures',
    });
    expect(dep.receiptNumber).toMatch(/DP/);
    expect((await api().get('/api/v1/deposits').query({ patientId: p.id })).body.balanceMinor).toBe(100000);
    const depPdf = await api().get(`/api/v1/deposits/${dep.id}/pdf`);
    expect(depPdf.status).toBe(200);

    const v = await visitWith([], p.id);
    const b = await ok(await issue(billing.agent, v.id), 201, 'issue');
    const over = await billing.agent
      .post(`/api/v1/bills/${b.id}/deposit-payments`)
      .send({ depositId: dep.id, amountMinor: 60000 });
    expect(over.status).toBe(422);
    const paid = await create(billing.agent, `/api/v1/bills/${b.id}/deposit-payments`, {
      depositId: dep.id,
      amountMinor: 50000,
    });
    expect(paid).toMatchObject({ status: 'paid', balanceMinor: 0 });
    expect(paid.payments[0]).toMatchObject({
      mode: 'deposit',
      depositId: dep.id,
      reference: dep.receiptNumber,
    });
    expect((await api().get(`/api/v1/deposits/${dep.id}`)).body).toMatchObject({
      appliedMinor: 50000,
      balanceMinor: 50000,
    });

    expect(
      (await billing.agent.post(`/api/v1/deposits/${dep.id}/void`).send({ reason: 'Entered twice' })).status,
    ).toBe(409);
    expect(
      (
        await billing.agent
          .post(`/api/v1/deposits/${dep.id}/refunds`)
          .send({ amountMinor: 50001, mode: 'cash', reason: 'Leaving' })
      ).status,
    ).toBe(422);
    const refund = await create(billing.agent, `/api/v1/deposits/${dep.id}/refunds`, {
      amountMinor: 50000,
      mode: 'cash',
      reason: 'Patient leaving',
    });
    expect((await api().get('/api/v1/deposits').query({ patientId: p.id })).body.balanceMinor).toBe(0);
    await ok(
      await billing.agent.post(`/api/v1/refunds/${refund.id}/void`).send({ reason: 'Entered by mistake' }),
      200,
      'void refund',
    );
    expect((await api().get(`/api/v1/deposits/${dep.id}`)).body.balanceMinor).toBe(50000);

    // Voiding the deposit payment returns the money to the deposit.
    await ok(
      await billing.agent
        .post(`/api/v1/payments/${paid.payments[0].id}/void`)
        .send({ reason: 'Applied by mistake' }),
      200,
      'void payment',
    );
    expect((await api().get(`/api/v1/deposits/${dep.id}`)).body).toMatchObject({
      appliedMinor: 0,
      balanceMinor: 100000,
    });
    expect((await bill(b.id)).status).toBe('issued');
  });
});

describe('AC-A4 payer share', () => {
  it('splits a bill between patient and payer, with balances, payments and credit notes', async () => {
    const p = await patient();
    const withCov = await create(api(), `/api/v1/patients/${p.id}/coverages`, {
      payerName: 'Acme Insurance',
      policyNumber: 'POL-1',
      validFrom: localDay(-30),
    });
    const coverageId = withCov.coverages[0].id as string;
    const other = await patient();
    const v = await visitWith([], p.id);
    const otherCov = await issue(billing.agent, (await visitWith([], other.id)).id, {
      payer: { coverageId, amountMinor: 1000 },
    });
    expect(otherCov.status).toBe(422);
    const b = await ok(
      await issue(billing.agent, v.id, { payer: { coverageId, amountMinor: 30000 } }),
      201,
      'issue',
    );
    expect(b).toMatchObject({
      payer: { name: 'Acme Insurance', amountMinor: 30000, balanceMinor: 30000 },
      patientBalanceMinor: 20000,
      balanceMinor: 50000,
    });
    expect((await pay(billing.agent, b.id, { amountMinor: 25000, mode: 'cash' })).status).toBe(422);
    await ok(await pay(billing.agent, b.id, { amountMinor: 20000, mode: 'cash' }), 201, 'patient pays');
    const done = await ok(
      await pay(billing.agent, b.id, {
        amountMinor: 30000,
        mode: 'bank_transfer',
        reference: 'NEFT-77',
        payer: true,
      }),
      201,
      'payer pays',
    );
    expect(done).toMatchObject({
      status: 'paid',
      payer: { paidMinor: 30000, balanceMinor: 0 },
      patientBalanceMinor: 0,
    });
    const cn = await create(billing.agent, `/api/v1/bills/${b.id}/credit-notes`, {
      reason: 'Partly not covered',
      lines: [{ lineNo: 1, amountMinor: 10000 }],
    });
    expect(cn.payerMinor).toBe(6000);
    expect(await bill(b.id)).toMatchObject({ refundDueMinor: 10000, payer: { creditedMinor: 6000 } });

    const plain = await ok(await issue(billing.agent, (await visitWith()).id), 201, 'plain');
    expect((await pay(billing.agent, plain.id, { amountMinor: 100, mode: 'cash', payer: true })).status).toBe(
      422,
    );
  });
});

describe('AC-A5 direct visits', () => {
  it('walk-in lab patient with a referring doctor: order, collection, result, bill', async () => {
    const p = await patient();
    const v = await create(reception.agent, '/api/v1/visits/direct', {
      branchId: tenant.branchId,
      patientId: p.id,
      referringDoctor: 'Dr. Outside Clinic',
    });
    expect(v).toMatchObject({
      type: 'direct',
      source: 'direct',
      doctor: null,
      token: null,
      referringDoctor: 'Dr. Outside Clinic',
    });
    const orders = (
      await create(reception.agent, `/api/v1/visits/${v.id}/orders`, { items: [{ serviceId: m.lab.id }] })
    ).data as Json[];
    expect(orders[0]).toMatchObject({
      advisedBy: { id: reception.membershipId },
      referringDoctor: 'Dr. Outside Clinic',
    });
    const vb = (await api().get(`/api/v1/visits/${v.id}/billing`)).body;
    expect(vb.charges[0]).toMatchObject({ origin: 'order', doctor: null, amountMinor: 30000 });

    const col = await create(nurse.agent, '/api/v1/lab/collect', { orderIds: [orders[0]!.id] });
    const sp = col.data[0];
    await ok(
      await pathologist.agent.post(`/api/v1/specimens/${sp.id}/receive`).set(ifMatch(sp.version)),
      200,
      'receive',
    );
    const r = await create(pathologist.agent, `/api/v1/lab/orders/${orders[0]!.id}/results`, {
      content: { kind: 'lab', values: [{ code: 'RESULT', value: '96 mg/dL' }] },
    });
    const s = await ok(
      await pathologist.agent.post(`/api/v1/lab/results/${r.id}/submit`).set(ifMatch(r.version)),
      200,
      'submit',
    );
    await ok(
      await pathologist.agent.post(`/api/v1/lab/results/${r.id}/verify`).set(ifMatch(s.version)),
      200,
      'verify',
    );

    const b = await ok(await issue(billing.agent, v.id), 201, 'bill');
    expect(b.totalMinor).toBe(30000);
    const visit = (await api().get(`/api/v1/visits/${v.id}`)).body;
    expect(
      (
        await reception.agent
          .post(`/api/v1/visits/${v.id}/reassign`)
          .set(ifMatch(visit.version))
          .send({ doctorId: doctor.membershipId })
      ).status,
    ).toBe(409);
    const closed = await ok(
      await reception.agent.post(`/api/v1/visits/${v.id}/close-direct`).set(ifMatch(visit.version)),
      200,
      'close',
    );
    expect(closed).toMatchObject({ status: 'finished', followUp: 'none' });
    const report = await api().get(`/api/v1/visits/${v.id}/lab-report`);
    expect(report.status).toBe(200);
    expect(report.headers['content-type']).toContain('application/pdf');
  });
});

describe('AC-A6 day-end closing and reports', () => {
  it('computes the cashier day, closes it and locks voids', async () => {
    const v = await visitWith();
    const b = await ok(await issue(reception.agent, v.id), 201, 'issue');
    const payment = (
      await ok(await pay(reception.agent, b.id, { amountMinor: 50000, mode: 'cash' }), 201, 'pay')
    ).payments[0];
    await create(reception.agent, '/api/v1/deposits', {
      branchId: tenant.branchId,
      patientId: v.patientId,
      amountMinor: 10000,
      mode: 'upi',
      reference: 'UPI-DEP-1',
    });
    const day = await ok(
      await reception.agent.get('/api/v1/cash-day').query({ branchId: tenant.branchId }),
      200,
      'day',
    );
    expect(day).toMatchObject({
      businessDate: localDay(),
      totals: { cash: { in: 50000, out: 0 }, upi: { in: 10000, out: 0 } },
      expectedCashMinor: 50000,
      closing: null,
    });
    const closing = await create(reception.agent, '/api/v1/cash-closings', {
      branchId: tenant.branchId,
      date: localDay(),
      countedCashMinor: 49900,
      note: 'One coin short',
    });
    expect(closing).toMatchObject({
      expectedCashMinor: 50000,
      differenceMinor: -100,
      cashier: { id: reception.membershipId },
    });
    expect(
      (
        await reception.agent
          .post('/api/v1/cash-closings')
          .send({ branchId: tenant.branchId, date: localDay(), countedCashMinor: 0 })
      ).status,
    ).toBe(409);
    expect(
      (
        await reception.agent
          .post('/api/v1/cash-closings')
          .send({ branchId: tenant.branchId, date: localDay(1), countedCashMinor: 0 })
      ).status,
    ).toBe(422);
    const lockedVoid = await billing.agent
      .post(`/api/v1/payments/${payment.id}/void`)
      .send({ reason: 'Late correction' });
    expect(lockedVoid.status).toBe(409);
    const v2 = await visitWith();
    const b2 = await ok(await issue(reception.agent, v2.id), 201, 'issue 2');
    expect((await pay(reception.agent, b2.id, { amountMinor: 100, mode: 'cash' })).status).toBe(409);

    const all = await ok(
      await accountant.agent
        .get('/api/v1/cash-closings')
        .query({ branchId: tenant.branchId, from: localDay(-1), to: localDay() }),
      200,
      'closings',
    );
    expect(all.data.map((c: Json) => c.cashier.id)).toContain(reception.membershipId);
    const own = await ok(
      await billing.agent
        .get('/api/v1/cash-closings')
        .query({ branchId: tenant.branchId, from: localDay(-1), to: localDay() }),
      200,
      'own closings',
    );
    expect(own.data).toEqual([]);
  });

  it('runs the finance reports on screen and as CSV', async () => {
    const q = { branchId: tenant.branchId, from: localDay(-1), to: localDay() };
    const report = async (kind: string) =>
      ok(await accountant.agent.get(`/api/v1/finance-reports/${kind}`).query(q), 200, kind);
    const collection = await report('collection');
    expect(collection.rows.some((r: Json) => r.mode === 'cash' && r.received > 0)).toBe(true);
    const bills = await report('bills');
    expect(bills.rows.some((r: Json) => r.discount === 7000)).toBe(true);
    expect(bills.totals.total).toBeGreaterThan(0);
    const notes = await report('credit_notes');
    expect(notes.rows.length).toBeGreaterThan(0);
    const refunds = await report('refunds');
    expect(refunds.rows.some((r: Json) => r.status === 'voided' && r.amount === 0)).toBe(true);
    const outstanding = await report('outstanding');
    expect(outstanding.rows.every((r: Json) => r.bucket === '0–30')).toBe(true);
    expect(outstanding.totals.patientDue).toBeGreaterThan(0);
    const gst = await report('gst');
    const at18 = gst.rows.find((r: Json) => r.rate === 18);
    expect(at18).toMatchObject({ sacHsn: '999312' });
    expect(at18.creditedTax).toBeGreaterThan(0);
    expect(at18.netTax).toBe(at18.billedTax - at18.creditedTax);
    const deposits = await report('deposits');
    expect(deposits.rows.length).toBeGreaterThan(0);

    const csv = await accountant.agent.get('/api/v1/finance-reports/bills').query({ ...q, format: 'csv' });
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    const text = csv.text ?? csv.body.toString();
    expect(text.split('\r\n')[0]).toContain('"Bill","Date","UHID"');
    expect(text).toMatch(/"Total"/);

    expect((await billing.agent.get('/api/v1/finance-reports/bills').query(q)).status).toBe(403);
    expect((await accountant.agent.get('/api/v1/finance-reports/nope').query(q)).status).toBe(404);
    expect(
      (await accountant.agent.get('/api/v1/finance-reports/bills').query({ ...q, from: localDay(-400) }))
        .status,
    ).toBe(422);
  });
});

describe('AC-A7 revenue share', () => {
  it('accrues at billing, reverses with credit notes and cancellation, pays out and shows the own statement', async () => {
    const rule = (body: Record<string, unknown>) =>
      create(accountant.agent, '/api/v1/revenue-share/rules', {
        doctorId: doctor2.membershipId,
        effectiveFrom: localDay(-1),
        ...body,
      });
    const all = await rule({ basis: 'percent', percentBp: 2000 });
    await rule({ serviceId: m.dressing.id, basis: 'fixed', amountMinor: 5000 });
    expect((await billing.agent.post('/api/v1/revenue-share/rules').send({})).status).toBe(403);

    const v = await visitWith([m.dressing.id], undefined, doctor2);
    const charges = (await api().get(`/api/v1/visits/${v.id}/billing`)).body.charges as Json[];
    expect(charges.every((c) => c.doctor?.id === doctor2.membershipId)).toBe(true);
    const b = await ok(await issue(billing.agent, v.id), 201, 'issue');
    const statement = async () =>
      ok(
        await accountant.agent
          .get('/api/v1/revenue-share/statement')
          .query({ doctorId: doctor2.membershipId, from: localDay(-1), to: localDay() }),
        200,
        'statement',
      );
    expect((await statement()).accruedMinor).toBe(15000);

    // Rule changes do not alter stored shares (BL-07).
    await ok(
      await accountant.agent
        .put(`/api/v1/revenue-share/rules/${all.id}`)
        .set(ifMatch(all.version))
        .send({
          doctorId: doctor2.membershipId,
          basis: 'percent',
          percentBp: 5000,
          effectiveFrom: localDay(-1),
        }),
      200,
      'update rule',
    );
    expect((await statement()).accruedMinor).toBe(15000);

    await create(billing.agent, `/api/v1/bills/${b.id}/credit-notes`, {
      reason: 'Consultation partly waived',
      lines: [{ lineNo: 1, amountMinor: 25000 }],
    });
    const s1 = await statement();
    expect(s1.accruedMinor).toBe(10000);
    expect(s1.lines.some((l: Json) => l.amountMinor === -5000 && l.creditNoteNumber)).toBe(true);

    // Cancelling an unpaid bill reverses what is left.
    const v2 = await visitWith([], undefined, doctor2);
    const b2 = await ok(await issue(billing.agent, v2.id), 201, 'issue 2');
    expect((await statement()).accruedMinor).toBe(35000);
    await ok(
      await billing.agent
        .post(`/api/v1/bills/${b2.id}/cancel`)
        .set(ifMatch(b2.version))
        .send({ reason: 'Wrong visit' }),
      200,
      'cancel',
    );
    expect((await statement()).accruedMinor).toBe(10000);

    const payout = await create(accountant.agent, '/api/v1/revenue-share/payouts', {
      doctorId: doctor2.membershipId,
      hospitalId: tenant.hospitalId,
      periodFrom: localDay(-1),
      periodTo: localDay(),
      amountMinor: 10000,
      mode: 'bank_transfer',
      reference: 'NEFT-PAY-1',
    });
    expect(payout.status).toBe('paid');
    expect(await statement()).toMatchObject({ paidMinor: 10000, balanceMinor: 0 });

    const mine = await ok(
      await doctor2.agent
        .get('/api/v1/revenue-share/my-statement')
        .query({ from: localDay(-1), to: localDay() }),
      200,
      'own',
    );
    expect(mine).toMatchObject({
      doctor: { id: doctor2.membershipId },
      accruedMinor: 10000,
      paidMinor: 10000,
    });
    expect(
      (
        await doctor2.agent
          .get('/api/v1/revenue-share/statement')
          .query({ doctorId: doctor.membershipId, from: localDay(-1), to: localDay() })
      ).status,
    ).toBe(403);
  });
});

describe('AC-A8 permissions, isolation, entitlements and read-only behaviour', () => {
  it('enforces permissions and tenant isolation', async () => {
    const v = await visitWith();
    const b = await ok(await issue(billing.agent, v.id), 201, 'issue');
    await ok(await pay(billing.agent, b.id, { amountMinor: 50000, mode: 'cash' }), 201, 'pay');
    const cn = await create(billing.agent, `/api/v1/bills/${b.id}/credit-notes`, {
      reason: 'Waived',
      full: true,
    });
    expect(
      (
        await nurse.agent
          .post(`/api/v1/bills/${b.id}/refunds`)
          .send({ amountMinor: 1, mode: 'cash', reason: 'Test' })
      ).status,
    ).toBe(403);
    expect(
      (
        await doctor.agent
          .post('/api/v1/deposits')
          .send({ branchId: tenant.branchId, patientId: v.patientId, amountMinor: 1, mode: 'cash' })
      ).status,
    ).toBe(403);
    expect((await nurse.agent.get('/api/v1/cash-day').query({ branchId: tenant.branchId })).status).toBe(403);

    const other = await registerTenant(t, tenantInput());
    const o = t.tenant(other.id);
    expect((await o.get(`/api/v1/credit-notes/${cn.id}`)).status).toBe(404);
    expect((await o.get(`/api/v1/bills/${b.id}`)).status).toBe(404);
    expect(
      (await o.post(`/api/v1/bills/${b.id}/refunds`).send({ amountMinor: 1, mode: 'cash', reason: 'Steal' }))
        .status,
    ).toBe(404);
  });

  it('turns deposits, payer share, direct visits and revenue share off by entitlement', async () => {
    const p = await patient();
    await withAdmin((c) =>
      c.query(
        `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by)
         VALUES (gen_random_uuid(), $1, 'feature.billing.advanced', '{"enabled": false}', 'test', gen_random_uuid()),
                (gen_random_uuid(), $1, 'feature.revenue_share', '{"enabled": false}', 'test', gen_random_uuid())`,
        [tenant.id],
      ),
    );
    try {
      const dep = await billing.agent
        .post('/api/v1/deposits')
        .send({ branchId: tenant.branchId, patientId: p.id, amountMinor: 100, mode: 'cash' });
      expect(dep.status).toBe(403);
      expect(dep.body.type ?? dep.body.code).toMatch(/entitlement/);
      expect(
        (
          await reception.agent
            .post('/api/v1/visits/direct')
            .send({ branchId: tenant.branchId, patientId: p.id })
        ).status,
      ).toBe(403);
      expect(
        (
          await accountant.agent.post('/api/v1/revenue-share/rules').send({
            doctorId: doctor2.membershipId,
            basis: 'percent',
            percentBp: 100,
            effectiveFrom: localDay(),
          })
        ).status,
      ).toBe(403);
      // Basic billing still works, and no share accrues.
      const v = await visitWith([], p.id, doctor2);
      await ok(await issue(billing.agent, v.id), 201, 'basic bill');
      const s = await ok(
        await accountant.agent
          .get('/api/v1/revenue-share/statement')
          .query({ doctorId: doctor2.membershipId, from: localDay(), to: localDay() }),
        200,
        'statement',
      );
      expect(s.accruedMinor).toBe(10000);
    } finally {
      await withAdmin((c) =>
        c.query(
          `UPDATE platform.entitlement_overrides SET revoked_at = now()
            WHERE tenant_id = $1 AND key IN ('feature.billing.advanced', 'feature.revenue_share')`,
          [tenant.id],
        ),
      );
    }
  });

  it('keeps money settling in read-only states and refuses new approvals, deposits and rules', async () => {
    const v = await visitWith();
    const b = await ok(await issue(billing.agent, v.id), 201, 'issue');
    const redis = t.app.get<Redis>(REDIS);
    await redis.set(`subscription-status:${tenant.id}`, 'expired', 'EX', 60);
    try {
      await ok(await pay(billing.agent, b.id, { amountMinor: 50000, mode: 'cash' }), 201, 'pay');
      await create(billing.agent, `/api/v1/bills/${b.id}/credit-notes`, {
        reason: 'Waived',
        lines: [{ lineNo: 1, amountMinor: 1000 }],
      });
      await create(billing.agent, `/api/v1/bills/${b.id}/refunds`, {
        amountMinor: 1000,
        mode: 'cash',
        reason: 'Waived part',
      });
      expect(
        (
          await billing.agent
            .post('/api/v1/deposits')
            .send({ branchId: tenant.branchId, patientId: v.patientId, amountMinor: 100, mode: 'cash' })
        ).status,
      ).toBe(403);
      expect(
        (
          await billing.agent.post('/api/v1/discount-approvals').send({
            branchId: tenant.branchId,
            patientId: v.patientId,
            maxAmountMinor: 100,
            reason: 'Read-only test',
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await accountant.agent.post('/api/v1/revenue-share/rules').send({
            doctorId: doctor2.membershipId,
            basis: 'percent',
            percentBp: 100,
            effectiveFrom: localDay(),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await accountant.agent
            .get('/api/v1/finance-reports/bills')
            .query({ branchId: tenant.branchId, from: localDay(), to: localDay() })
        ).status,
      ).toBe(200);
    } finally {
      await redis.del(`subscription-status:${tenant.id}`);
    }
    expect(t.app.get(PatientLinkRegistry).list()).toEqual(
      expect.arrayContaining(['credit_notes', 'deposits', 'refunds', 'discount_approvals']),
    );
  });
});
