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

/** Phase 15A acceptance (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md, AC-1…AC-6). */

let t: TestApp;
let tenant: RegisteredTenant;
let other: RegisteredTenant;
const api = () => t.tenant(tenant.id);

const word = () =>
  Array.from({ length: 7 }, (_, i) =>
    String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26)),
  ).join('');
const CODE = () => word().toUpperCase().slice(0, 8);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
let billing: Agent;
let insurance: Agent;
let accountant: Agent;
const m: Json = {};

async function ok(res: { status: number; body: unknown }, status: number, what: string) {
  if (res.status !== status) throw new Error(`${what} ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as Json;
}
const create = async (as: Agent, path: string, body: Record<string, unknown> = {}, status = 201) =>
  ok(await as.post(path).send(body), status, path);
const master = (resource: string, body: Record<string, unknown>) =>
  create(api(), `/api/v1/masters/${resource}`, body);
const act = async (as: Agent, path: string, version: number, body: Json = {}, status = 200) =>
  ok(await as.post(path).set(ifMatch(version)).send(body), status, path);

const patient = () =>
  create(api(), '/api/v1/patients', {
    branchId: tenant.branchId,
    name: `${word()} ${word()}`,
    sex: 'male',
    ageYears: 52,
  });
const payer = (body: Json) =>
  create(api(), '/api/v1/payers', { code: CODE(), name: `${word()} ${body.kind}`, ...body });
/** A patient with a coverage linked to the payer, and an open direct visit. */
async function insured(payerId: string) {
  const p = await patient();
  const withCov = await create(api(), `/api/v1/patients/${p.id}/coverages`, {
    payerId,
    policyNumber: `POL${CODE()}`,
    memberId: `M${CODE()}`,
  });
  const coverage = withCov.coverages.at(-1) as Json;
  const visit = await create(api(), '/api/v1/visits/direct', { branchId: tenant.branchId, patientId: p.id });
  return { patient: p, coverage, visit };
}
const charge = (visitId: string, serviceId = m.room.id) =>
  create(api(), `/api/v1/visits/${visitId}/charges`, { serviceId });
const visitOf = async (id: string) => ok(await api().get(`/api/v1/visits/${id}`), 200, 'visit');
const insuranceOf = async (id: string, as: Agent = api()) =>
  ok(await as.get(`/api/v1/visits/${id}/insurance`), 200, 'insurance');
const setPayer = async (visitId: string, coverageId: string | null, as: Agent = api(), status = 200) => {
  const v = await visitOf(visitId);
  return ok(
    await as
      .put(`/api/v1/visits/${visitId}/payer`)
      .set(ifMatch(v.version))
      .send({ coverageId, reason: 'As per the admission desk' }),
    status,
    'payer',
  );
};
const issue = (visitId: string, body: Json = {}, as: Agent = billing) =>
  as.post(`/api/v1/visits/${visitId}/bills`).send(body);
const bill = async (id: string) => ok(await api().get(`/api/v1/bills/${id}`), 200, 'bill');
const preauth = (as: Agent, body: Json) =>
  create(as, '/api/v1/preauthorizations', {
    requestedMinor: 100000,
    diagnosis: 'Acute appendicitis',
    treatment: 'Laparoscopic appendicectomy',
    expectedDays: 3,
    ...body,
  });
const approved = async (visitId: string, coverageId: string, amount: number) => {
  let a = await preauth(insurance, { encounterId: visitId, coverageId, requestedMinor: amount });
  a = await act(insurance, `/api/v1/preauthorizations/${a.id}/submit`, a.version, {});
  return act(insurance, `/api/v1/preauthorizations/${a.id}/decision`, a.version, { approvedMinor: amount });
};

beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t, tenantInput());
  other = await registerTenant(t, tenantInput());
  const role = async (
    roleKey: string,
    scopeType: 'branch' | 'hospital' = 'branch',
    scopeId = tenant.branchId,
  ) => (await addUser(t, tenant.id, [{ roleKey, scopeType, scopeId }])).agent;
  billing = await role('billing_executive');
  insurance = await role('insurance_executive');
  accountant = await role('accountant', 'hospital', tenant.hospitalId);

  const cat = await master('service-categories', { code: `R${word()}`, name: 'Room' });
  m.room = await master('services', {
    code: `RM${CODE()}`,
    name: 'Room day',
    kind: 'procedure',
    categoryId: cat.id,
  });
  m.corporatePrices = await master('patient-categories', {
    code: `CORP${CODE()}`.slice(0, 20),
    name: 'Corporate',
  });
  await create(api(), '/api/v1/tariffs', {
    serviceId: m.room.id,
    scopeType: 'organization',
    amountMinor: 30000,
  });
  await create(api(), '/api/v1/tariffs', {
    serviceId: m.room.id,
    scopeType: 'organization',
    patientCategoryId: m.corporatePrices.id,
    amountMinor: 20000,
  });
  m.tpa = await payer({ kind: 'tpa', contactPerson: 'Claims desk', email: 'claims@tpa.example' });
  m.insurer = await payer({ kind: 'insurer', tpaId: m.tpa.id });
  m.corporate = await payer({ kind: 'corporate', priceCategoryId: m.corporatePrices.id, creditDays: 45 });
});
afterAll(async () => t.close());

describe('AC-1 payers and coverage', () => {
  it('keeps payers of each kind with a TPA and a price list', async () => {
    expect(m.insurer).toMatchObject({
      kind: 'insurer',
      tpa: { id: m.tpa.id, name: m.tpa.name },
      creditDays: 30,
    });
    expect(m.corporate).toMatchObject({
      priceCategory: { id: m.corporatePrices.id, name: 'Corporate' },
      creditDays: 45,
    });
    const scheme = await payer({ kind: 'government_scheme' });
    const dup = await api()
      .post('/api/v1/payers')
      .send({ code: scheme.code, name: 'Again', kind: 'insurer' });
    expect(dup.status).toBe(409);
    // Only an insurer or scheme has a TPA, and it must be a TPA.
    for (const body of [
      { kind: 'corporate', tpaId: m.tpa.id },
      { kind: 'insurer', tpaId: m.corporate.id },
    ])
      expect(
        (
          await api()
            .post('/api/v1/payers')
            .send({ code: CODE(), name: 'Bad', ...body })
        ).status,
      ).toBe(422);
    const list = await ok(await billing.get('/api/v1/payers').query({ kind: 'tpa' }), 200, 'list');
    expect(list.data.map((p: Json) => p.id)).toContain(m.tpa.id);
    expect(list.data.every((p: Json) => p.kind === 'tpa')).toBe(true);
    // Set-up is for the organization's administrators.
    expect(
      (await insurance.post('/api/v1/payers').send({ code: CODE(), name: 'X', kind: 'tpa' })).status,
    ).toBe(403);
    const off = await ok(
      await api().patch(`/api/v1/payers/${scheme.id}`).set(ifMatch(scheme.version)).send({ isActive: false }),
      200,
      'deactivate',
    );
    expect(off.isActive).toBe(false);
  });

  it('links a coverage to a payer, taking its name', async () => {
    const { patient: p, coverage } = await insured(m.insurer.id);
    expect(coverage).toMatchObject({
      payerName: m.insurer.name,
      payer: { id: m.insurer.id, name: m.insurer.name, kind: 'insurer' },
    });
    const free = await create(api(), `/api/v1/patients/${p.id}/coverages`, { payerName: 'Old employer' });
    expect(free.coverages.at(-1)).toMatchObject({ payerName: 'Old employer', payer: null });
    expect((await api().post(`/api/v1/patients/${p.id}/coverages`).send({})).status).toBe(422);
  });
});

describe('AC-2 payer on the visit', () => {
  it('prices new charges by the payer’s price list and keeps earlier charges', async () => {
    const { patient: p, coverage, visit } = await insured(m.corporate.id);
    const before = await charge(visit.id);
    expect(before.unitPriceMinor).toBe(30000);
    // A reason is needed, and the coverage must be the patient's.
    const v = await visitOf(visit.id);
    expect(
      (
        await api()
          .put(`/api/v1/visits/${visit.id}/payer`)
          .set(ifMatch(v.version))
          .send({ coverageId: coverage.id })
      ).status,
    ).toBe(422);
    const stranger = await insured(m.corporate.id);
    expect(
      (
        await api()
          .put(`/api/v1/visits/${visit.id}/payer`)
          .set(ifMatch(v.version))
          .send({ coverageId: stranger.coverage.id, reason: 'Wrong patient' })
      ).status,
    ).toBe(422);
    const set = await setPayer(visit.id, coverage.id, insurance);
    expect(set.payer).toMatchObject({ id: coverage.id, payer: { id: m.corporate.id } });
    expect((await visitOf(visit.id)).payer).toEqual({ coverageId: coverage.id, name: m.corporate.name });
    const after = await charge(visit.id);
    expect(after.unitPriceMinor).toBe(20000);
    const b = await ok(await issue(visit.id), 201, 'bill');
    expect(b.lines.map((l: Json) => l.unitPriceMinor).sort()).toEqual([20000, 30000]);
    // Cleared again by the billing desk: the patient's own prices. Accounts may not change it.
    const cleared0 = await visitOf(visit.id);
    expect(
      (
        await accountant
          .put(`/api/v1/visits/${visit.id}/payer`)
          .set(ifMatch(cleared0.version))
          .send({ coverageId: null, reason: 'Patient pays' })
      ).status,
    ).toBe(403);
    const cleared = await setPayer(visit.id, null, billing);
    expect(cleared.payer).toBeNull();
    expect((await charge(visit.id)).unitPriceMinor).toBe(30000);
    const audit = await ok(
      await api().get('/api/v1/audit-events').query({ resourceType: 'encounter', resourceId: visit.id }),
      200,
      'audit',
    );
    expect(audit.data.filter((e: Json) => e.action === 'encounter.payer_changed')).toHaveLength(2);
    expect(p.id).toBeTruthy();
  });
});

describe('AC-3 pre-authorization', () => {
  it('runs through query, partial approval, enhancement and decisions, with events', async () => {
    const { coverage, visit } = await insured(m.insurer.id);
    m.preVisit = visit;
    m.preCoverage = coverage;
    let a = await preauth(insurance, { encounterId: visit.id, coverageId: coverage.id });
    expect(a).toMatchObject({
      status: 'draft',
      payer: { id: m.insurer.id },
      tpa: { id: m.tpa.id },
      requestedMinor: 100000,
    });
    expect(a.number).toMatch(/\/PA\//);
    // The view is never cached: its ETag is the visit version, which a new pre-authorization does not change.
    const view = await api().get(`/api/v1/visits/${visit.id}/insurance`);
    expect(view.headers['cache-control']).toBe('no-store');
    expect(view.body.preauthorizations).toMatchObject([{ id: a.id, status: 'draft' }]);
    a = await ok(
      await insurance
        .patch(`/api/v1/preauthorizations/${a.id}`)
        .set(ifMatch(a.version))
        .send({ requestedMinor: 120000 }),
      200,
      'edit draft',
    );
    a = await act(insurance, `/api/v1/preauthorizations/${a.id}/submit`, a.version, {});
    expect(a.status).toBe('submitted');
    // A payer query needs its text; the answer resubmits.
    expect(
      (await insurance.post(`/api/v1/preauthorizations/${a.id}/query`).set(ifMatch(a.version)).send({}))
        .status,
    ).toBe(422);
    a = await act(insurance, `/api/v1/preauthorizations/${a.id}/query`, a.version, {
      note: 'Send the USG report',
    });
    expect(a.status).toBe('query');
    a = await act(insurance, `/api/v1/preauthorizations/${a.id}/submit`, a.version, { note: 'USG attached' });
    // Not more than the open request.
    expect(
      (
        await insurance
          .post(`/api/v1/preauthorizations/${a.id}/decision`)
          .set(ifMatch(a.version))
          .send({ approvedMinor: 130000 })
      ).status,
    ).toBe(422);
    a = await act(insurance, `/api/v1/preauthorizations/${a.id}/decision`, a.version, {
      approvedMinor: 80000,
      payerReference: 'AL-1001',
    });
    expect(a).toMatchObject({
      status: 'partially_approved',
      approvedMinor: 80000,
      payerReference: 'AL-1001',
    });
    // Edits are for drafts; a request with an approval is not cancelled.
    expect(
      (
        await insurance
          .patch(`/api/v1/preauthorizations/${a.id}`)
          .set(ifMatch(a.version))
          .send({ diagnosis: 'x' })
      ).status,
    ).toBe(409);
    expect(
      (
        await insurance
          .post(`/api/v1/preauthorizations/${a.id}/cancel`)
          .set(ifMatch(a.version))
          .send({ reason: 'Not needed' })
      ).status,
    ).toBe(409);
    a = await act(insurance, `/api/v1/preauthorizations/${a.id}/enhancements`, a.version, {
      amountMinor: 30000,
      note: 'Stay extended by a day',
    });
    expect(a).toMatchObject({ status: 'submitted', requestedMinor: 150000, enhancements: 1 });
    // An enhancement refused keeps the earlier approval.
    a = await act(insurance, `/api/v1/preauthorizations/${a.id}/decision`, a.version, { approvedMinor: 0 });
    expect(a).toMatchObject({ status: 'partially_approved', approvedMinor: 80000 });
    a = await act(insurance, `/api/v1/preauthorizations/${a.id}/enhancements`, a.version, {
      amountMinor: 20000,
      note: 'Medicines',
    });
    a = await act(insurance, `/api/v1/preauthorizations/${a.id}/decision`, a.version, {
      approvedMinor: 90000,
    });
    expect(a).toMatchObject({ status: 'approved', approvedMinor: 170000, requestedMinor: 170000 });
    expect(a.events.map((e: Json) => e.kind)).toEqual([
      'created',
      'updated',
      'submitted',
      'query',
      'query_answered',
      'decided',
      'enhancement',
      'decided',
      'enhancement',
      'decided',
    ]);
    expect(a.events[3]).toMatchObject({
      note: 'Send the USG report',
      recordedBy: { id: expect.any(String) },
    });
    m.preauth = a;
  });

  it('rejects for good, and cancels a request without approval', async () => {
    const { coverage, visit } = await insured(m.insurer.id);
    let a = await preauth(insurance, { encounterId: visit.id, coverageId: coverage.id });
    a = await act(insurance, `/api/v1/preauthorizations/${a.id}/submit`, a.version, {});
    a = await act(insurance, `/api/v1/preauthorizations/${a.id}/decision`, a.version, {
      approvedMinor: 0,
      note: 'Pre-existing disease',
    });
    expect(a.status).toBe('rejected');
    expect(
      (await insurance.post(`/api/v1/preauthorizations/${a.id}/submit`).set(ifMatch(a.version)).send({}))
        .status,
    ).toBe(409);
    const b = await preauth(insurance, { encounterId: visit.id, coverageId: coverage.id });
    const cancelled = await act(insurance, `/api/v1/preauthorizations/${b.id}/cancel`, b.version, {
      reason: 'Patient chose cash',
    });
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelReason: 'Patient chose cash' });
    // A coverage without a payer master cannot be pre-authorized.
    const p = await patient();
    const free = (await create(api(), `/api/v1/patients/${p.id}/coverages`, { payerName: 'Unknown Co' }))
      .coverages[0];
    const v = await create(api(), '/api/v1/visits/direct', { branchId: tenant.branchId, patientId: p.id });
    expect(
      (
        await insurance.post('/api/v1/preauthorizations').send({
          encounterId: v.id,
          coverageId: free.id,
          requestedMinor: 1000,
          diagnosis: 'x',
          treatment: 'y',
        })
      ).status,
    ).toBe(422);
  });

  it('caps the payer share at the approved amount unless overridden with a reason (R15-6)', async () => {
    const { coverage, visit } = await insured(m.insurer.id);
    await setPayer(visit.id, coverage.id);
    await approved(visit.id, coverage.id, 40000);
    await charge(visit.id);
    await charge(visit.id);
    const info = await insuranceOf(visit.id, billing);
    expect(info.cap).toEqual({
      coverageId: coverage.id,
      approvedMinor: 40000,
      billedMinor: 0,
      availableMinor: 40000,
    });
    const over = await issue(visit.id, { payer: { coverageId: coverage.id, amountMinor: 50000 } });
    expect(over.status).toBe(422);
    expect(over.body.errors[0]).toMatchObject({ code: 'over_approval' });
    // A billing executive cannot override; an insurance executive with claim:manage can, with a reason.
    const denied = await issue(visit.id, {
      payer: { coverageId: coverage.id, amountMinor: 50000, overrideReason: 'Payer agreed on call' },
    });
    expect(denied.status).toBe(403);
    const b = await ok(
      await issue(visit.id, { payer: { coverageId: coverage.id, amountMinor: 30000 } }),
      201,
      'within cap',
    );
    expect(b.payer).toMatchObject({ amountMinor: 30000, balanceMinor: 30000 });
    await charge(visit.id);
    expect((await insuranceOf(visit.id)).cap).toMatchObject({ billedMinor: 30000, availableMinor: 10000 });
    const overridden = await ok(
      await issue(
        visit.id,
        { payer: { coverageId: coverage.id, amountMinor: 30000, overrideReason: 'Payer agreed on call' } },
        api(),
      ),
      201,
      'override',
    );
    const audit = await ok(
      await api().get('/api/v1/audit-events').query({ resourceType: 'bill', resourceId: overridden.id }),
      200,
      'audit',
    );
    expect(audit.data.find((e: Json) => e.action === 'bill.payer_over_approval')).toMatchObject({
      reason: 'Payer agreed on call',
    });
  });
});

describe('AC-4 claims and settlement', () => {
  it('claims the payer share, settles with TDS and a deduction moved to the patient, and the patient pays', async () => {
    const { coverage, visit } = await insured(m.insurer.id);
    await setPayer(visit.id, coverage.id);
    await approved(visit.id, coverage.id, 60000);
    await charge(visit.id);
    await charge(visit.id);
    const b = await ok(
      await issue(visit.id, { payer: { coverageId: coverage.id, amountMinor: 50000 } }),
      201,
      'bill',
    );
    let c = await create(insurance, '/api/v1/claims', { encounterId: visit.id, coverageId: coverage.id });
    expect(c).toMatchObject({
      status: 'draft',
      claimedMinor: 50000,
      outstandingMinor: 50000,
      payer: { id: m.insurer.id },
      bills: [{ billId: b.id, amountMinor: 50000, payerBalanceMinor: 50000 }],
    });
    expect(c.number).toMatch(/\/CL\//);
    const dup = await insurance
      .post('/api/v1/claims')
      .send({ encounterId: visit.id, coverageId: coverage.id });
    expect(dup.status).toBe(409);
    c = await act(insurance, `/api/v1/claims/${c.id}/submit`, c.version, { payerReference: 'CLM-77' });
    expect(c).toMatchObject({ status: 'submitted', payerReference: 'CLM-77', daysOutstanding: 0 });
    c = await act(insurance, `/api/v1/claims/${c.id}/query`, c.version, {
      note: 'Discharge summary missing',
    });
    c = await act(insurance, `/api/v1/claims/${c.id}/submit`, c.version, { note: 'Sent' });
    // Settlement is for accounts (claim:settle); never more than outstanding.
    const entry = { settledOn: new Date().toISOString().slice(0, 10) };
    expect(
      (
        await insurance
          .post(`/api/v1/claims/${c.id}/settlements`)
          .set(ifMatch(c.version))
          .send({ ...entry, receivedMinor: 100, payerReference: 'UTR1' })
      ).status,
    ).toBe(403);
    expect(
      (
        await accountant
          .post(`/api/v1/claims/${c.id}/settlements`)
          .set(ifMatch(c.version))
          .send({ ...entry, receivedMinor: 60000, payerReference: 'UTR1' })
      ).status,
    ).toBe(422);
    expect(
      (
        await accountant
          .post(`/api/v1/claims/${c.id}/settlements`)
          .set(ifMatch(c.version))
          .send({ ...entry, disallowedMinor: 100 })
      ).status,
    ).toBe(422);
    c = await act(accountant, `/api/v1/claims/${c.id}/settlements`, c.version, {
      ...entry,
      receivedMinor: 30000,
      tdsMinor: 3000,
      disallowedMinor: 7000,
      disallowedAction: 'moved_to_patient',
      reason: 'Non-medical items',
      payerReference: 'UTR123456',
    });
    expect(c).toMatchObject({
      status: 'partially_settled',
      receivedMinor: 30000,
      tdsMinor: 3000,
      disallowedMinor: 7000,
      outstandingMinor: 10000,
      settledAt: null,
    });
    expect(await bill(b.id)).toMatchObject({
      payer: { paidMinor: 30000, tdsMinor: 3000, movedMinor: 7000, balanceMinor: 10000 },
      patientBalanceMinor: 17000,
      status: 'partially_paid',
    });
    const receipt = (await bill(b.id)).payments.find((p: Json) => p.payer);
    expect(receipt).toMatchObject({ amountMinor: 30000, mode: 'bank_transfer', reference: 'UTR123456' });
    c = await act(accountant, `/api/v1/claims/${c.id}/settlements`, c.version, {
      ...entry,
      receivedMinor: 6000,
      disallowedMinor: 4000,
      disallowedAction: 'written_off',
      reason: 'Tariff difference',
      payerReference: 'UTR123999',
    });
    expect(c).toMatchObject({
      status: 'partially_settled',
      outstandingMinor: 0,
      settledAt: expect.any(String),
    });
    expect(c.settlements).toHaveLength(2);
    expect(c.events.map((e: Json) => e.kind)).toEqual([
      'created',
      'submitted',
      'query',
      'query_answered',
      'settlement',
      'settlement',
    ]);
    expect(
      (
        await accountant
          .post(`/api/v1/claims/${c.id}/settlements`)
          .set(ifMatch(c.version))
          .send({ ...entry, receivedMinor: 1, payerReference: 'U' })
      ).status,
    ).toBe(409);
    let after = await bill(b.id);
    expect(after).toMatchObject({
      totalMinor: 60000,
      payer: { paidMinor: 36000, tdsMinor: 3000, movedMinor: 7000, writtenOffMinor: 4000, balanceMinor: 0 },
      patientBalanceMinor: 17000,
      balanceMinor: 17000,
    });
    // The finance outstanding report agrees with the bill: TDS, the write-off and the share moved to the patient
    // count (BUG_REGISTER F-1).
    const outstanding = await ok(
      await api()
        .get('/api/v1/finance-reports/outstanding')
        .query({
          branchId: tenant.branchId,
          from: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
          to: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
        }),
      200,
      'outstanding',
    );
    expect(outstanding.rows.find((r: Json) => r.number === after.number)).toMatchObject({
      patientDue: 17000,
      payerDue: 0,
    });
    await ok(
      await billing.post(`/api/v1/bills/${b.id}/payments`).send({ amountMinor: 17000, mode: 'cash' }),
      201,
      'patient pays',
    );
    after = await bill(b.id);
    expect(after).toMatchObject({ status: 'paid', balanceMinor: 0, patientBalanceMinor: 0 });
    m.claim = c;
  });

  it('marks a claim paid nothing as rejected, and refreshes or cancels drafts', async () => {
    const { coverage, visit } = await insured(m.insurer.id);
    await charge(visit.id);
    const b1 = await ok(
      await issue(visit.id, { payer: { coverageId: coverage.id, amountMinor: 20000 } }),
      201,
      'b1',
    );
    let c = await create(insurance, '/api/v1/claims', { encounterId: visit.id, coverageId: coverage.id });
    await charge(visit.id);
    await ok(await issue(visit.id, { payer: { coverageId: coverage.id, amountMinor: 10000 } }), 201, 'b2');
    c = await act(insurance, `/api/v1/claims/${c.id}/refresh`, c.version);
    expect(c).toMatchObject({ claimedMinor: 30000 });
    expect(c.bills).toHaveLength(2);
    c = await act(insurance, `/api/v1/claims/${c.id}/submit`, c.version, {});
    expect(
      (
        await insurance
          .post(`/api/v1/claims/${c.id}/cancel`)
          .set(ifMatch(c.version))
          .send({ reason: 'Not needed' })
      ).status,
    ).toBe(409);
    c = await act(accountant, `/api/v1/claims/${c.id}/settlements`, c.version, {
      settledOn: new Date().toISOString().slice(0, 10),
      disallowedMinor: 30000,
      disallowedAction: 'moved_to_patient',
      reason: 'Policy lapsed',
    });
    expect(c).toMatchObject({ status: 'rejected', outstandingMinor: 0 });
    expect(await bill(b1.id)).toMatchObject({
      payer: { movedMinor: 20000, balanceMinor: 0 },
      patientBalanceMinor: 30000,
    });

    const again = await insured(m.insurer.id);
    await charge(again.visit.id);
    await ok(
      await issue(again.visit.id, { payer: { coverageId: again.coverage.id, amountMinor: 5000 } }),
      201,
      'b',
    );
    const draft = await create(insurance, '/api/v1/claims', {
      encounterId: again.visit.id,
      coverageId: again.coverage.id,
    });
    const cancelled = await act(insurance, `/api/v1/claims/${draft.id}/cancel`, draft.version, {
      reason: 'Patient paid in cash',
    });
    expect(cancelled.status).toBe('cancelled');
    // A cancelled claim frees its bills for a new one.
    const fresh = await create(insurance, '/api/v1/claims', {
      encounterId: again.visit.id,
      coverageId: again.coverage.id,
    });
    expect(fresh.claimedMinor).toBe(5000);
    // No payer share, no claim.
    const plain = await insured(m.insurer.id);
    await charge(plain.visit.id);
    await ok(await issue(plain.visit.id), 201, 'plain');
    expect(
      (
        await insurance
          .post('/api/v1/claims')
          .send({ encounterId: plain.visit.id, coverageId: plain.coverage.id })
      ).status,
    ).toBe(409);
  });
});

describe('AC-5 reports', () => {
  it('reports pre-authorizations, claims, receivables ageing and settlements, also as CSV', async () => {
    // A day either side: the branch reports by its own time zone, which can be a day ahead of UTC.
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const q = { branchId: tenant.branchId, from: day(-1), to: day(1) };
    const run = async (kind: string) =>
      ok(await accountant.get(`/api/v1/insurance-reports/${kind}`).query(q), 200, kind);
    const pre = await run('preauthorizations');
    expect(pre.rows.find((r: Json) => r.number === m.preauth.number)).toMatchObject({
      status: 'approved',
      approved: 170000,
      enhancements: 2,
    });
    const claims = await run('claims');
    expect(claims.rows.find((r: Json) => r.number === m.claim.number)).toMatchObject({
      claimed: 50000,
      received: 36000,
      tds: 3000,
      disallowed: 11000,
      outstanding: 0,
    });
    const ageing = await run('receivables');
    const insurerRow = ageing.rows.find((r: Json) => r.payer === m.insurer.name);
    expect(insurerRow.d0_30).toBeGreaterThan(0);
    expect(insurerRow.total).toBe(insurerRow.d0_30);
    const settled = await run('settlements');
    expect(settled.rows.find((r: Json) => r.payer === m.insurer.name)).toMatchObject({
      received: 36000,
      tds: 3000,
      moved: 37000,
      written_off: 4000,
    });
    const csv = await accountant.get('/api/v1/insurance-reports/claims').query({ ...q, format: 'csv' });
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain(m.claim.number);
    expect((await accountant.get('/api/v1/insurance-reports/nothing').query(q)).status).toBe(404);
  });
});

describe('AC-6 permissions, isolation, entitlement, read-only and merge', () => {
  it('lets an insurance executive work the desk but not settle or set up payers', async () => {
    const list = await ok(
      await insurance.get('/api/v1/claims').query({ branchId: tenant.branchId }),
      200,
      'claims',
    );
    expect(list.data.length).toBeGreaterThan(0);
    expect((await billing.get(`/api/v1/claims/${m.claim.id}`)).status).toBe(200);
    expect(
      (
        await billing
          .post('/api/v1/claims')
          .send({ encounterId: m.preVisit.id, coverageId: m.preCoverage.id })
      ).status,
    ).toBe(403);
    expect(
      (
        await insurance
          .patch(`/api/v1/payers/${m.tpa.id}`)
          .set(ifMatch(m.tpa.version))
          .send({ creditDays: 10 })
      ).status,
    ).toBe(403);
  });

  it('keeps tenants apart', async () => {
    const o = t.tenant(other.id);
    expect((await o.get(`/api/v1/claims/${m.claim.id}`)).status).toBe(404);
    expect((await o.get(`/api/v1/preauthorizations/${m.preauth.id}`)).status).toBe(404);
    expect((await o.get(`/api/v1/payers/${m.insurer.id}`)).status).toBe(404);
    expect((await o.get('/api/v1/payers')).body.data).toEqual([]);
  });

  it('continues pre-authorizations in a read-only subscription but refuses payer set-up', async () => {
    const redis = t.app.get<Redis>(REDIS);
    const { coverage, visit } = await insured(m.insurer.id);
    await redis.set(`subscription-status:${tenant.id}`, 'expired', 'EX', 60);
    try {
      const a = await preauth(insurance, { encounterId: visit.id, coverageId: coverage.id });
      await act(insurance, `/api/v1/preauthorizations/${a.id}/submit`, a.version, {});
      expect(
        (await api().post('/api/v1/payers').send({ code: CODE(), name: 'Late', kind: 'tpa' })).status,
      ).toBe(403);
    } finally {
      await redis.del(`subscription-status:${tenant.id}`);
    }
  });

  it('turns the module off by entitlement', async () => {
    await withAdmin((c) =>
      c.query(
        `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by)
         VALUES (gen_random_uuid(), $1, 'feature.module.insurance', '{"enabled": false}', 'test', gen_random_uuid())`,
        [tenant.id],
      ),
    );
    try {
      const off = await insurance.get('/api/v1/claims').query({ branchId: tenant.branchId });
      expect(off.status).toBe(403);
      expect(off.body.type).toMatch(/entitlement-required/);
    } finally {
      await withAdmin((c) =>
        c.query(
          `UPDATE platform.entitlement_overrides SET revoked_at = now()
            WHERE tenant_id = $1 AND key = 'feature.module.insurance' AND revoked_at IS NULL`,
          [tenant.id],
        ),
      );
    }
  });

  it('moves pre-authorizations and claims with a merged patient', async () => {
    expect(t.app.get(PatientLinkRegistry).list()).toEqual(
      expect.arrayContaining(['preauthorizations', 'claims', 'insurance_documents']),
    );
    const survivor = await patient();
    await ok(
      await api()
        .post('/api/v1/patient-merges')
        .send({ survivorId: survivor.id, mergedId: m.claim.patient.id, reason: 'Duplicate registration' }),
      201,
      'merge',
    );
    expect((await ok(await api().get(`/api/v1/claims/${m.claim.id}`), 200, 'claim')).patient.id).toBe(
      survivor.id,
    );
  });
});
