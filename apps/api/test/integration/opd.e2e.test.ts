import type Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OpdJobs } from '../../src/modules/opd';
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
 * Phase 09 acceptance (docs/phases/PHASE_09_OPD.md, AC-01…AC-08). As in the Phase 08 tests, the branch time zone
 * is chosen so that local time is about 06:00 when the run starts; the doctors work 08:00–12:00 every day.
 */

let t: TestApp;
let tenant: RegisteredTenant;
const api = () => t.tenant(tenant.id);

const offsetHours = (() => {
  let o = 6 - new Date().getUTCHours();
  if (o < -12) o += 24;
  return o;
})();
const TZ = offsetHours === 0 ? 'Etc/GMT' : `Etc/GMT${offsetHours > 0 ? '-' : '+'}${Math.abs(offsetHours)}`;
const OFFSET = `${offsetHours < 0 ? '-' : '+'}${String(Math.abs(offsetHours)).padStart(2, '0')}:00`;
const localDay = (days = 0) =>
  new Date(Date.now() + offsetHours * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const at = (days: number, time: string) => `${localDay(days)}T${time}:00${OFFSET}`;

const word = () =>
  Array.from({ length: 7 }, (_, i) =>
    String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26)),
  ).join('');
const uniqueName = () => `${word()} ${word()}`;

interface Doctor {
  membershipId: string;
  agent: Agent;
}
let doctor: Doctor;
let doctor2: Doctor;
let reception: Agent;
let nurse: Agent;
let billing: Agent;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const m: Record<string, any> = {};

async function create(as: Agent, path: string, body: Record<string, unknown>, status = 201) {
  const res = await as.post(path).send(body);
  if (res.status !== status) throw new Error(`${path} ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

async function patient(body: Record<string, unknown> = {}) {
  return (await create(api(), '/api/v1/patients', {
    branchId: tenant.branchId,
    name: uniqueName(),
    sex: 'male',
    ageYears: 52,
    ...body,
  })) as { id: string; name: string; uhid: string };
}

async function setting(key: string, value: unknown) {
  const current = await api()
    .get('/api/v1/settings')
    .query({ scopeType: 'branch', scopeId: tenant.branchId });
  const existing = current.body.data?.find(
    (s: { key: string; source: string }) => s.key === key && s.source === 'branch',
  );
  const req = api().put(`/api/v1/settings/${key}`);
  if (existing) req.set(ifMatch(existing.overrideVersion));
  const res = await req.send({ scopeType: 'branch', scopeId: tenant.branchId, value });
  if (res.status !== 200) throw new Error(`setting ${key} ${res.status} ${JSON.stringify(res.body)}`);
}

async function setupDoctor() {
  const d = await addUser(
    t,
    tenant.id,
    [{ roleKey: 'doctor', scopeType: 'branch', scopeId: tenant.branchId }],
    {
      isPrescriber: true,
    },
  );
  const profile = await api()
    .put(`/api/v1/doctors/${d.membershipId}/profile`)
    .send({ registrationCouncil: 'State Medical Council', registrationNumber: `R${word()}` });
  if (profile.status !== 200) throw new Error(`profile ${profile.status} ${JSON.stringify(profile.body)}`);
  const rows = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
    branchId: tenant.branchId,
    weekday,
    startsAt: '08:00',
    endsAt: '12:00',
    slotMinutes: 15,
    validFrom: localDay(-1),
  }));
  const av = await api().put(`/api/v1/doctors/${d.membershipId}/availability`).send({ rows });
  if (av.status !== 200) throw new Error(`availability ${av.status} ${JSON.stringify(av.body)}`);
  return { membershipId: d.membershipId, agent: d.agent };
}

/** Walk-in token and visit (scope 2). */
async function walkIn(
  patientId: string,
  extra: Record<string, unknown> = {},
  doctorId = doctor.membershipId,
) {
  const res = await reception.post('/api/v1/queue/walk-in').send({
    branchId: tenant.branchId,
    doctorId,
    patientId,
    visitTypeId: m.newVisit!.id,
    ...extra,
  });
  if (res.status !== 201) throw new Error(`walk-in ${res.status} ${JSON.stringify(res.body)}`);
  return visit(res.body.encounterId as string);
}

async function visit(id: string) {
  const res = await api().get(`/api/v1/visits/${id}`);
  if (res.status !== 200) throw new Error(`visit ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as {
    id: string;
    number: string;
    version: number;
    status: string;
    token: number;
    queueStatus: string;
    billingStatus: string;
    category: string;
    [k: string]: unknown;
  };
}

/** Acts on a visit with its current version. */
async function act(as: Agent, id: string, action: string, body?: Record<string, unknown>) {
  const v = await visit(id);
  return as
    .post(`/api/v1/visits/${id}/${action}`)
    .set(ifMatch(v.version))
    .send(body ?? {});
}

const billingOf = async (id: string) => (await api().get(`/api/v1/visits/${id}/billing`)).body;

/** Runs SQL with triggers off, to put rows on an earlier day (test set-up only). */
const backdate = (encounterId: string, days: number) =>
  withAdmin(async (c) => {
    await c.query('SET session_replication_role = replica');
    await c.query(`UPDATE app.encounters SET service_date = service_date - $2::int WHERE id = $1`, [
      encounterId,
      days,
    ]);
  });

beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t, tenantInput());
  const hours = await api()
    .put(`/api/v1/branches/${tenant.branchId}/hours`)
    .send({
      sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: '07:00', closesAt: '21:00' })),
    });
  if (hours.status !== 200) throw new Error(`hours ${hours.status}`);
  await setting('general.timeZone', TZ);
  doctor = await setupDoctor();
  doctor2 = await setupDoctor();
  const role = async (roleKey: string) =>
    (await addUser(t, tenant.id, [{ roleKey, scopeType: 'branch', scopeId: tenant.branchId }])).agent;
  reception = await role('receptionist');
  billing = await role('billing_executive');
  nurse = await role('nurse');

  const masters = (r: string, body: Record<string, unknown>) => create(api(), `/api/v1/masters/${r}`, body);
  const cat = await masters('service-categories', { code: 'CONS', name: 'Consultation' });
  const gst = await masters('tax-codes', { code: 'GST18', name: 'GST 18%', rateBp: 1800, sacHsn: '999311' });
  m.consult = await masters('services', {
    code: 'OPC',
    name: 'OPD consultation',
    kind: 'consultation',
    categoryId: cat.id,
  });
  m.dressing = await masters('services', {
    code: 'DRS',
    name: 'Dressing',
    kind: 'procedure',
    categoryId: cat.id,
    taxCodeId: gst.id,
  });
  m.unpriced = await masters('services', {
    code: 'UNP',
    name: 'Unpriced',
    kind: 'procedure',
    categoryId: cat.id,
  });
  m.senior = await masters('patient-categories', { code: 'SNR', name: 'Senior citizen' });
  m.newVisit = await masters('visit-types', {
    code: 'NEW',
    name: 'New consultation',
    category: 'new',
    defaultMinutes: 15,
    followUpDays: 7,
    serviceId: m.consult.id,
  });
  m.review = await masters('visit-types', {
    code: 'REV',
    name: 'Review',
    category: 'follow_up',
    defaultMinutes: 10,
  });
  await create(api(), '/api/v1/tariffs', {
    serviceId: m.consult.id,
    scopeType: 'organization',
    amountMinor: 50000,
  });
  await create(api(), '/api/v1/tariffs', {
    serviceId: m.consult.id,
    scopeType: 'organization',
    patientCategoryId: m.senior.id,
    amountMinor: 30000,
  });
  await create(api(), '/api/v1/tariffs', {
    serviceId: m.dressing.id,
    scopeType: 'organization',
    amountMinor: 20000,
  });
});
afterAll(async () => t.close());

describe('AC-01 visits from check-in and walk-in', () => {
  it('opens a numbered visit with the token and posts the consultation fee', async () => {
    const p = await patient();
    const v = await walkIn(p.id, { reason: 'Fever for three days' });
    expect(v).toMatchObject({
      status: 'arrived',
      source: 'walk_in',
      category: 'new',
      reason: 'Fever for three days',
      token: expect.any(Number),
      queueStatus: 'waiting',
      billingStatus: 'unbilled',
      doctor: { id: doctor.membershipId },
      patient: { id: p.id, uhid: p.uhid },
      visitType: { id: m.newVisit!.id },
      serviceDate: localDay(),
    });
    expect(v.number).toMatch(/OP/);
    const b = await billingOf(v.id);
    expect(b.charges).toEqual([
      expect.objectContaining({
        origin: 'consultation',
        amountMinor: 50000,
        taxMinor: 0,
        status: 'unbilled',
      }),
    ]);
    // OP-01: one open visit per patient, doctor and day.
    const again = await reception
      .post('/api/v1/queue/walk-in')
      .send({ branchId: tenant.branchId, doctorId: doctor.membershipId, patientId: p.id });
    expect(again.status).toBe(409);

    const list = await reception.get('/api/v1/visits').query({ branchId: tenant.branchId });
    expect(list.body.date).toBe(localDay());
    expect(list.body.data.map((x: { id: string }) => x.id)).toContain(v.id);
  });

  it('links a checked-in appointment and refuses a second open visit with the doctor', async () => {
    const p = await patient();
    const a = await create(api(), '/api/v1/appointments', {
      branchId: tenant.branchId,
      doctorId: doctor.membershipId,
      patientId: p.id,
      startsAt: at(0, '11:45'),
      visitTypeId: m.newVisit!.id,
    });
    const ci = await reception
      .post(`/api/v1/appointments/${a.id}/check-in`)
      .set(ifMatch(a.version))
      .send({ reason: 'Review of reports' });
    expect(ci.status).toBe(200);
    const q = await api().get('/api/v1/queue').query({ branchId: tenant.branchId });
    const entry = q.body.data.find((e: { appointmentId: string }) => e.appointmentId === a.id);
    const v = await visit(entry.encounterId);
    expect(v).toMatchObject({ source: 'appointment', appointmentId: a.id, appointmentNumber: a.number });

    const p2 = await patient();
    await walkIn(p2.id);
    const a2 = await create(api(), '/api/v1/appointments', {
      branchId: tenant.branchId,
      doctorId: doctor.membershipId,
      patientId: p2.id,
      startsAt: at(0, '11:30'),
    });
    const dup = await reception
      .post(`/api/v1/appointments/${a2.id}/check-in`)
      .set(ifMatch(a2.version))
      .send({});
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('open_visit_exists');
    // The check-in rolled back with the visit.
    expect((await api().get(`/api/v1/appointments/${a2.id}`)).body.status).toBe('booked');
  });

  it('counts visits towards the monthly visit usage (D-12, soft limit)', async () => {
    const usage = async () => {
      const s = (await api().get('/api/v1/subscription')).body as {
        usage: { key: string; used: number; limit: number | null }[];
      };
      return s.usage.find((u) => u.key === 'monthly_visits')!.used;
    };
    const before = await usage();
    const p = await patient();
    await walkIn(p.id);
    expect(await usage()).toBe(before + 1);
  });

  it('prices by patient category', async () => {
    const p = await patient({ categoryId: m.senior!.id });
    const v = await walkIn(p.id);
    expect((await billingOf(v.id)).charges[0].amountMinor).toBe(30000);
  });
});

describe('AC-02 consultation', () => {
  it('runs start, hold, resume and complete for the visit’s doctor only', async () => {
    const p = await patient();
    const a = await create(api(), '/api/v1/appointments', {
      branchId: tenant.branchId,
      doctorId: doctor.membershipId,
      patientId: p.id,
      startsAt: at(0, '11:15'),
      visitTypeId: m.newVisit!.id,
    });
    await reception.post(`/api/v1/appointments/${a.id}/check-in`).set(ifMatch(a.version)).send({});
    const v = (
      await doctor.agent.get('/api/v1/visits/worklist').query({ branchId: tenant.branchId })
    ).body.data.find((x: { appointmentId: string }) => x.appointmentId === a.id);
    expect(v).toMatchObject({ isMine: true, status: 'arrived' });

    expect((await act(doctor2.agent, v.id, 'start')).status).toBe(409);
    expect((await act(reception, v.id, 'start')).status).toBe(403);
    expect((await act(doctor.agent, v.id, 'complete', { followUp: { kind: 'none' } })).status).toBe(409);

    const started = await act(doctor.agent, v.id, 'start');
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({ status: 'in_progress', queueStatus: 'called' });
    expect((await act(doctor.agent, v.id, 'hold', { reason: 'Sent for blood test' })).body).toMatchObject({
      status: 'on_hold',
      holdReason: 'Sent for blood test',
    });
    expect((await act(doctor.agent, v.id, 'resume')).body.status).toBe('in_progress');

    const past = await act(doctor.agent, v.id, 'complete', { followUp: { kind: 'date', date: localDay() } });
    expect(past.status).toBe(422);
    const done = await act(doctor.agent, v.id, 'complete', {
      followUp: { kind: 'date', date: localDay(7), advice: 'Bring the blood report' },
    });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({
      status: 'finished',
      queueStatus: 'completed',
      followUp: 'date',
      followUpDate: localDay(7),
      followUpAdvice: 'Bring the blood report',
    });
    expect((await api().get(`/api/v1/appointments/${a.id}`)).body.status).toBe('fulfilled');

    // OP-04: finished visits are final, even for direct SQL.
    const sqlErr = await withAdmin((c) =>
      c.query(`UPDATE app.encounters SET reason = 'x' WHERE id = $1`, [v.id]).then(
        () => null,
        (e: Error) => e.message,
      ),
    );
    expect(sqlErr).toMatch(/finalized record cannot be modified/);
    expect((await act(doctor.agent, v.id, 'hold', { reason: 'Too late now' })).status).toBe(409);
  });
});

describe('AC-03 cancel, entered in error and reassign', () => {
  it('cancels before the consultation, cancels the fee and closes the token', async () => {
    const v = await walkIn((await patient()).id);
    expect((await act(nurse, v.id, 'cancel', { reason: 'Left without being seen' })).status).toBe(403);
    const res = await act(reception, v.id, 'cancel', { reason: 'Left without being seen' });
    expect(res.body).toMatchObject({
      status: 'cancelled',
      endReason: 'Left without being seen',
      queueStatus: 'left',
    });
    expect((await billingOf(v.id)).charges[0]).toMatchObject({ status: 'cancelled' });
    const q = await api().get('/api/v1/queue').query({ branchId: tenant.branchId });
    const entry = q.body.data.find((e: { encounterId: string }) => e.encounterId === v.id);
    expect((await reception.post(`/api/v1/queue/${entry.id}/return`)).status).toBe(409);

    const w = await walkIn((await patient()).id);
    const err = await act(reception, w.id, 'entered-in-error', { reason: 'Wrong patient chosen' });
    expect(err.body.status).toBe('entered_in_error');
  });

  it('reassigns to another doctor with a new token', async () => {
    const v = await walkIn((await patient()).id);
    const oldToken = v.token;
    const res = await act(reception, v.id, 'reassign', { doctorId: doctor2.membershipId });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ doctor: { id: doctor2.membershipId }, queueStatus: 'waiting' });
    const q = await api().get('/api/v1/queue').query({ branchId: tenant.branchId });
    const mine = q.body.data.filter((e: { encounterId: string }) => e.encounterId === v.id);
    expect(mine.map((e: { status: string }) => e.status).sort()).toEqual(['transferred', 'waiting']);
    expect(mine.find((e: { status: string }) => e.status === 'transferred').token).toBe(oldToken);
    expect((await act(doctor.agent, v.id, 'start')).status).toBe(409);
    expect((await act(doctor2.agent, v.id, 'start')).status).toBe(200);
    expect((await act(reception, v.id, 'reassign', { doctorId: doctor.membershipId })).status).toBe(409);
  });
});

describe('AC-04 referral', () => {
  it('creates a linked visit with its own token (D-07)', async () => {
    const v = await walkIn((await patient()).id);
    expect(
      (await act(doctor.agent, v.id, 'refer', { doctorId: doctor2.membershipId, note: 'Skin rash' })).status,
    ).toBe(409);
    await act(doctor.agent, v.id, 'start');
    const ref = await doctor.agent.post(`/api/v1/visits/${v.id}/refer`).send({
      doctorId: doctor2.membershipId,
      note: 'Please assess the skin rash',
      visitTypeId: m.newVisit!.id,
    });
    expect(ref.status).toBe(201);
    expect(ref.body).toMatchObject({
      source: 'referral',
      status: 'arrived',
      doctor: { id: doctor2.membershipId },
      referredFrom: { id: v.id, number: v.number, doctor: { id: doctor.membershipId } },
      referralNote: 'Please assess the skin rash',
      token: expect.any(Number),
      queueStatus: 'waiting',
      billingStatus: 'unbilled',
    });
    expect((await visit(v.id)).referrals).toEqual([
      expect.objectContaining({
        id: ref.body.id,
        doctor: expect.objectContaining({ id: doctor2.membershipId }),
      }),
    ]);
  });
});

describe('AC-05 charges and free follow-up', () => {
  it('marks a visit within the follow-up window free and posts no fee', async () => {
    const p = await patient();
    const first = await walkIn(p.id);
    await act(doctor.agent, first.id, 'start');
    await act(doctor.agent, first.id, 'complete', { followUp: { kind: 'none' } });
    await backdate(first.id, 3);
    const second = await walkIn(p.id);
    expect(second).toMatchObject({
      category: 'follow_up',
      freeFollowUpOf: { id: first.id },
      billingStatus: 'none',
    });
    expect((await billingOf(second.id)).charges).toEqual([]);
    // Another doctor is not a free follow-up with the default doctor scope.
    const other = await walkIn(p.id, {}, doctor2.membershipId);
    expect(other.category).toBe('new');
    // Outside the window (7 days) it is charged again.
    const q = await patient();
    const old = await walkIn(q.id);
    await act(doctor.agent, old.id, 'start');
    await act(doctor.agent, old.id, 'complete', { followUp: { kind: 'none' } });
    await backdate(old.id, 8);
    expect((await walkIn(q.id)).billingStatus).toBe('unbilled');
    // A follow-up visit type without a fee.
    const r = await walkIn((await patient()).id, { visitTypeId: m.review!.id });
    expect(r).toMatchObject({ category: 'follow_up', billingStatus: 'none' });
  });

  it('adds manual charges with tax and cancels unbilled ones', async () => {
    const v = await walkIn((await patient()).id);
    const add = await billing
      .post(`/api/v1/visits/${v.id}/charges`)
      .send({ serviceId: m.dressing!.id, quantity: 2 });
    expect(add.status).toBe(201);
    expect(add.body).toMatchObject({ amountMinor: 40000, taxRateBp: 1800, taxMinor: 7200, origin: 'manual' });
    const none = await billing.post(`/api/v1/visits/${v.id}/charges`).send({ serviceId: m.unpriced!.id });
    expect(none.status).toBe(422);
    expect(none.body.errors[0].code).toBe('no_tariff');
    expect(
      (await nurse.post(`/api/v1/visits/${v.id}/charges`).send({ serviceId: m.dressing!.id })).status,
    ).toBe(403);
    const cancel = await billing
      .post(`/api/v1/charges/${add.body.id}/cancel`)
      .send({ reason: 'Not done today' });
    expect(cancel.body).toMatchObject({ status: 'cancelled', cancelReason: 'Not done today' });
    expect(
      (await billing.post(`/api/v1/charges/${add.body.id}/cancel`).send({ reason: 'Again' })).status,
    ).toBe(409);
  });
});

describe('AC-06 bills, payments and receipts', () => {
  it('issues, collects, voids and cancels without editing issued records', async () => {
    const v = await walkIn((await patient()).id);
    await billing.post(`/api/v1/visits/${v.id}/charges`).send({ serviceId: m.dressing!.id });
    const issued = await billing.post(`/api/v1/visits/${v.id}/bills`);
    expect(issued.status).toBe(201);
    const bill = issued.body;
    expect(bill).toMatchObject({
      encounterId: v.id,
      encounterNumber: v.number,
      subtotalMinor: 70000,
      taxMinor: 3600,
      totalMinor: 73600,
      paidMinor: 0,
      balanceMinor: 73600,
      status: 'issued',
      issuer: expect.objectContaining({ branch: expect.any(String) }),
    });
    expect(bill.number).toMatch(/BL/);
    expect(bill.lines).toHaveLength(2);
    expect((await visit(v.id)).billingStatus).toBe('billed');
    expect((await billing.post(`/api/v1/visits/${v.id}/bills`)).status).toBe(409);

    const card = await billing
      .post(`/api/v1/bills/${bill.id}/payments`)
      .send({ amountMinor: 1000, mode: 'card' });
    expect(card.status).toBe(422);
    const over = await billing
      .post(`/api/v1/bills/${bill.id}/payments`)
      .send({ amountMinor: 80000, mode: 'cash' });
    expect(over.status).toBe(422);
    const part = await reception
      .post(`/api/v1/bills/${bill.id}/payments`)
      .send({ amountMinor: 30000, mode: 'cash' });
    expect(part.status).toBe(201);
    expect(part.body).toMatchObject({ status: 'partially_paid', paidMinor: 30000, balanceMinor: 43600 });
    expect((await visit(v.id)).billingStatus).toBe('partially_paid');
    const rest = await billing
      .post(`/api/v1/bills/${bill.id}/payments`)
      .send({ amountMinor: 43600, mode: 'upi', reference: 'UPI123456' });
    expect(rest.body).toMatchObject({ status: 'paid', balanceMinor: 0 });
    const receipts = rest.body.payments.map((p: { receiptNumber: string }) => p.receiptNumber);
    expect(new Set(receipts).size).toBe(2);
    expect(receipts[0]).toMatch(/RC/);
    expect((await visit(v.id)).billingStatus).toBe('paid');

    // A paid bill cannot be cancelled; voiding a payment reopens the balance.
    const paidCancel = await billing
      .post(`/api/v1/bills/${bill.id}/cancel`)
      .set(ifMatch(rest.body.version))
      .send({ reason: 'Wrong service' });
    expect(paidCancel.status).toBe(409);
    expect(
      (
        await reception
          .post(`/api/v1/payments/${rest.body.payments[1].id}/void`)
          .send({ reason: 'Wrong entry' })
      ).status,
    ).toBe(403);
    const voided = await billing
      .post(`/api/v1/payments/${rest.body.payments[1].id}/void`)
      .send({ reason: 'Entered on the wrong bill' });
    expect(voided.body).toMatchObject({ status: 'partially_paid', paidMinor: 30000 });
    expect(voided.body.payments[1]).toMatchObject({
      status: 'voided',
      voidReason: 'Entered on the wrong bill',
    });

    // OP-08: issued bills and lines are never edited.
    const sqlErr = await withAdmin((c) =>
      c
        .query(`UPDATE app.bills SET total_minor = 1, subtotal_minor = 1, tax_minor = 0 WHERE id = $1`, [
          bill.id,
        ])
        .then(
          () => null,
          (e: Error) => e.message,
        ),
    );
    expect(sqlErr).toMatch(/finalized record cannot be modified/);

    await billing.post(`/api/v1/payments/${rest.body.payments[0].id}/void`).send({ reason: 'Cash returned' });
    const fresh = (await billing.get(`/api/v1/bills/${bill.id}`)).body;
    const cancelled = await billing
      .post(`/api/v1/bills/${bill.id}/cancel`)
      .set(ifMatch(fresh.version))
      .send({ reason: 'Wrong service billed' });
    expect(cancelled.body).toMatchObject({ status: 'cancelled', balanceMinor: 0 });
    const after = await billingOf(v.id);
    expect(after.charges.every((c: { status: string }) => c.status === 'unbilled')).toBe(true);
    expect(after.status).toBe('unbilled');
    const reissued = await billing.post(`/api/v1/visits/${v.id}/bills`);
    expect(reissued.body.number).not.toBe(bill.number);

    const day = await billing.get('/api/v1/bills').query({ branchId: tenant.branchId });
    expect(day.body.data.map((b: { id: string }) => b.id)).toEqual(
      expect.arrayContaining([bill.id, reissued.body.id]),
    );
  });
});

describe('AC-07 pay before consult, day end and display board', () => {
  it('holds the consultation until the fee is paid when the branch asks for it', async () => {
    await setting('opd.payBeforeConsult', true);
    try {
      const v = await walkIn((await patient()).id);
      const refused = await act(doctor.agent, v.id, 'start');
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('payment_required');
      const bill = (await billing.post(`/api/v1/visits/${v.id}/bills`)).body;
      await billing
        .post(`/api/v1/bills/${bill.id}/payments`)
        .send({ amountMinor: bill.totalMinor, mode: 'cash' });
      expect((await act(doctor.agent, v.id, 'start')).status).toBe(200);
    } finally {
      await setting('opd.payBeforeConsult', false);
    }
  });

  it('cancels unseen visits of earlier days and lists open ones', async () => {
    const unseen = await walkIn((await patient()).id);
    const seen = await walkIn((await patient()).id);
    await act(doctor.agent, seen.id, 'start');
    await backdate(unseen.id, 1);
    await backdate(seen.id, 1);
    const open = await reception.get('/api/v1/visits/open').query({ branchId: tenant.branchId });
    expect(open.body.data.map((v: { id: string }) => v.id)).toEqual(
      expect.arrayContaining([unseen.id, seen.id]),
    );
    expect(await t.app.get(OpdJobs).closeUnseen()).toBeGreaterThanOrEqual(1);
    expect(await visit(unseen.id)).toMatchObject({
      status: 'cancelled',
      endReason: 'Not seen (closed at day end)',
    });
    expect((await visit(seen.id)).status).toBe('in_progress');
    const still = await reception.get('/api/v1/visits/open').query({ branchId: tenant.branchId });
    expect(still.body.data.map((v: { id: string }) => v.id)).toContain(seen.id);
  });

  it('shows tokens and doctor names only, behind the feature', async () => {
    const p = await patient();
    await walkIn(p.id, {}, doctor2.membershipId);
    const board = await nurse.get('/api/v1/queue-display').query({ branchId: tenant.branchId });
    expect(board.status).toBe(200);
    expect(board.body.doctors.length).toBeGreaterThan(0);
    expect(board.body.doctors[0]).toEqual({
      id: expect.any(String),
      name: expect.any(String),
      calling: expect.any(Array),
      next: expect.any(Array),
      waiting: expect.any(Number),
    });
    expect(JSON.stringify(board.body)).not.toContain(p.name);
    expect(JSON.stringify(board.body)).not.toContain(p.uhid);
    await withAdmin((c) =>
      c.query(
        `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by) VALUES (gen_random_uuid(), $1, 'feature.queue_display', '{"enabled": false}', 'test', gen_random_uuid())`,
        [tenant.id],
      ),
    );
    try {
      expect((await nurse.get('/api/v1/queue-display').query({ branchId: tenant.branchId })).status).toBe(
        403,
      );
    } finally {
      await withAdmin((c) =>
        c.query(
          `UPDATE platform.entitlement_overrides SET revoked_at = now() WHERE tenant_id = $1 AND key = 'feature.queue_display'`,
          [tenant.id],
        ),
      );
    }
  });
});

describe('AC-08 permissions, isolation, read-only subscription, merge', () => {
  it('keeps other organizations out', async () => {
    const v = await walkIn((await patient()).id);
    const other = await registerTenant(t, tenantInput());
    const foreign = t.tenant(other.id);
    expect((await foreign.get(`/api/v1/visits/${v.id}`)).status).toBe(404);
    expect((await foreign.get(`/api/v1/visits/${v.id}/billing`)).status).toBe(404);
    const bill = (await billing.post(`/api/v1/visits/${v.id}/bills`)).body;
    expect((await foreign.get(`/api/v1/bills/${bill.id}`)).status).toBe(404);
    expect(
      (await foreign.post(`/api/v1/bills/${bill.id}/payments`).send({ amountMinor: 100, mode: 'cash' }))
        .status,
    ).toBe(404);
    const mine = await foreign
      .get('/api/v1/visits')
      .query({ patientId: ((await visit(v.id)).patient as { id: string }).id });
    expect(mine.body.data).toEqual([]);
  });

  it('continues care and collection in read-only subscription states (OP-11)', async () => {
    const p = await patient();
    const redis = t.app.get<Redis>(REDIS);
    await redis.set(`subscription-status:${tenant.id}`, 'expired', 'EX', 60);
    try {
      const v = await walkIn(p.id);
      expect((await act(doctor.agent, v.id, 'start')).status).toBe(200);
      const bill = await billing.post(`/api/v1/visits/${v.id}/bills`);
      expect(bill.status).toBe(201);
      expect(
        (
          await billing
            .post(`/api/v1/bills/${bill.body.id}/payments`)
            .send({ amountMinor: 50000, mode: 'cash' })
        ).status,
      ).toBe(201);
      expect((await act(doctor.agent, v.id, 'complete', { followUp: { kind: 'none' } })).status).toBe(200);
    } finally {
      await redis.del(`subscription-status:${tenant.id}`);
    }
  });

  it('registers visits and billing with patient merge and the timeline', async () => {
    const tables = t.app.get(PatientLinkRegistry).list();
    expect(tables).toEqual(expect.arrayContaining(['encounters', 'charges', 'bills', 'payments']));
    const p = await patient();
    const v = await walkIn(p.id);
    const hist = await api().get('/api/v1/visits').query({ patientId: p.id });
    expect(hist.body.data.map((x: { id: string }) => x.id)).toEqual([v.id]);
    const timeline = await api().get(`/api/v1/patients/${p.id}/timeline`);
    expect(timeline.body.data.map((e: { action: string }) => e.action)).toEqual(
      expect.arrayContaining(['encounter.created', 'charge.posted']),
    );
  });
});
