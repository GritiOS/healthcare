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
  setLimit,
  tenantInput,
  TestApp,
  withAdmin,
} from '../helpers/app';

/** Phase 14C acceptance (docs/phases/PHASE_14_IPD_NURSING.md, AC-C1…AC-C6). */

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
let doctor: { membershipId: string; agent: Agent };
let doctor2: { membershipId: string; agent: Agent };
let nurse: Agent;
let reception: Agent;
let mro: Agent;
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

async function setting(key: string, value: unknown) {
  const s = { scopeType: 'branch', scopeId: tenant.branchId };
  const current = await api().get('/api/v1/settings').query(s);
  const existing = current.body.data?.find(
    (x: { key: string; source: string }) => x.key === key && x.source === s.scopeType,
  );
  const req = api().put(`/api/v1/settings/${key}`);
  if (existing) req.set(ifMatch(existing.overrideVersion));
  await ok(await req.send({ ...s, value }), 200, `setting ${key}`);
}

const patient = () =>
  create(api(), '/api/v1/patients', {
    branchId: tenant.branchId,
    name: `${word()} ${word()}`,
    sex: 'female',
    ageYears: 34,
  });
const register = (as: Agent, body: Json, status = 201) =>
  create(
    as,
    '/api/v1/emergency/cases',
    { branchId: tenant.branchId, arrivalMode: 'walk_in', ...body },
    status,
  );
const known = async (body: Json = {}) =>
  register(reception, { patientId: (await patient()).id, complaint: 'Chest pain', ...body });
const caseOf = async (id: string, as: Agent = reception) =>
  ok(await as.get(`/api/v1/emergency/cases/${id}`), 200, 'case');
const board = async () =>
  ok(await nurse.get('/api/v1/emergency/board').query({ branchId: tenant.branchId }), 200, 'board');
const bed = async (id: string) =>
  (
    await ok(
      await reception.get('/api/v1/beds').query({ branchId: tenant.branchId, wardId: m.er.id }),
      200,
      'beds',
    )
  ).data.find((b: Json) => b.id === id);
const usage = async () =>
  ((await api().get('/api/v1/subscription')).body.usage as Json[]).find((u) => u.key === 'monthly_visits')!
    .used;

beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t, tenantInput());
  other = await registerTenant(t, tenantInput());
  await setting('ipd.dischargeClearances', []);
  m.medicine = await create(api(), '/api/v1/departments', {
    branchId: tenant.branchId,
    code: `MED${CODE()}`.slice(0, 12),
    name: 'General medicine',
  });
  const doc = async () => {
    const d = await addUser(
      t,
      tenant.id,
      [{ roleKey: 'doctor', scopeType: 'branch', scopeId: tenant.branchId }],
      { isPrescriber: true },
    );
    await ok(
      await api()
        .put(`/api/v1/doctors/${d.membershipId}/profile`)
        .send({
          registrationCouncil: 'State Medical Council',
          registrationNumber: `R${word()}`,
          departmentIds: [m.medicine.id],
        }),
      200,
      'profile',
    );
    return { membershipId: d.membershipId, agent: d.agent };
  };
  doctor = await doc();
  doctor2 = await doc();
  const role = async (roleKey: string) =>
    (await addUser(t, tenant.id, [{ roleKey, scopeType: 'branch', scopeId: tenant.branchId }])).agent;
  nurse = await role('nurse');
  reception = await role('receptionist');
  mro = await role('medical_records_officer');

  const bedCat = await master('service-categories', { code: `B${word()}`, name: 'Room charges' });
  const bedSvc = await master('services', {
    code: `GW${CODE()}`,
    name: 'General ward bed',
    kind: 'bed',
    categoryId: bedCat.id,
  });
  const labCat = await master('service-categories', { code: `L${word()}`, name: 'Laboratory' });
  m.lab = await master('services', {
    code: `LB${CODE()}`,
    name: 'Blood count',
    kind: 'lab',
    categoryId: labCat.id,
    sampleType: 'Blood',
  });
  for (const [serviceId, amountMinor] of [
    [bedSvc.id, 150000],
    [m.lab.id, 40000],
  ])
    await create(api(), '/api/v1/tariffs', { serviceId, scopeType: 'organization', amountMinor });
  const cat = await create(api(), '/api/v1/bed-categories', {
    code: 'GEN',
    name: 'General',
    serviceId: bedSvc.id,
  });
  m.gw = await create(api(), '/api/v1/wards', {
    branchId: tenant.branchId,
    departmentId: m.medicine.id,
    code: 'GW',
    name: 'General ward',
  });
  m.er = await create(api(), '/api/v1/wards', {
    branchId: tenant.branchId,
    code: 'ER',
    name: 'Emergency',
    kind: 'emergency',
  });
  expect(m.er.kind).toBe('emergency');
  m.gwBeds = [];
  for (const code of ['1', '2'])
    m.gwBeds.push(await create(api(), '/api/v1/beds', { wardId: m.gw.id, code, categoryId: cat.id }));
  m.bays = [];
  for (const code of ['E1', 'E2', 'E3'])
    m.bays.push(await create(api(), '/api/v1/beds', { wardId: m.er.id, code, categoryId: cat.id }));

  // The hospital's own triage scale (none is shipped).
  m.red = await create(api(), '/api/v1/triage-categories', {
    code: 'RED',
    name: 'Immediate',
    colour: '#D32F2F',
    sortOrder: 0,
    targetMinutes: 0,
  });
  m.yellow = await create(api(), '/api/v1/triage-categories', {
    code: 'YELLOW',
    name: 'Urgent',
    colour: '#FBC02D',
    sortOrder: 1,
    targetMinutes: 30,
  });
  m.green = await create(api(), '/api/v1/triage-categories', {
    code: 'GREEN',
    name: 'Minor',
    colour: '#388E3C',
    sortOrder: 2,
    targetMinutes: 120,
  });
});
afterAll(async () => t.close());

describe('AC-C1 registration', () => {
  it('registers a known patient once at a time, outside the monthly visit gauge', async () => {
    const before = await usage();
    const p = await patient();
    const c = await register(reception, {
      patientId: p.id,
      arrivalMode: 'ambulance',
      broughtBy: 'Ambulance crew',
      complaint: 'Breathlessness',
    });
    expect(c).toMatchObject({
      status: 'waiting',
      arrivalMode: 'ambulance',
      triage: null,
      bay: null,
      doctor: null,
      isMlc: false,
      patient: { id: p.id, isUnknown: false },
    });
    expect(c.number).toBeTruthy();
    const v = await ok(await api().get(`/api/v1/visits/${c.encounterId}`), 200, 'visit');
    expect(v).toMatchObject({ type: 'emergency', status: 'in_progress', doctor: null });
    expect(await usage()).toBe(before);
    const dup = await reception
      .post('/api/v1/emergency/cases')
      .send({ branchId: tenant.branchId, patientId: p.id, arrivalMode: 'walk_in', complaint: 'Again' });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('emergency_open');
    const neither = await reception
      .post('/api/v1/emergency/cases')
      .send({ branchId: tenant.branchId, arrivalMode: 'walk_in', complaint: 'x' });
    expect(neither.status).toBe(422);
    const future = await reception.post('/api/v1/emergency/cases').send({
      branchId: tenant.branchId,
      unknown: { sex: 'male' },
      arrivalMode: 'walk_in',
      complaint: 'x',
      arrivedAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(future.status).toBe(422);
    m.known = c;
  });

  it('registers an unknown patient with a temporary identity and optional triage', async () => {
    const c = await register(nurse, {
      unknown: { sex: 'male', approximateAge: 40, description: 'red shirt' },
      arrivalMode: 'police',
      complaint: 'Road traffic accident, unconscious',
      arrivedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      triageCategoryId: m.red.id,
    });
    expect(c.patient).toMatchObject({ name: 'Unknown male ~40 y (red shirt)', isUnknown: true });
    expect(c.patient.uhid).toBeTruthy();
    expect(c).toMatchObject({ status: 'triaged', triage: { category: { code: 'RED' } } });
    m.unknown = c;
  });

  it('is never refused for plan limits or a read-only subscription (ER-01)', async () => {
    const redis = t.app.get<Redis>(REDIS);
    await setLimit(tenant.id, 'monthly_visits', 0);
    await redis.set(`subscription-status:${tenant.id}`, 'expired', 'EX', 60);
    try {
      const c = await register(reception, { unknown: { sex: 'female' }, complaint: 'Fall at home' });
      expect(c.patient.name).toBe('Unknown female');
      await act(nurse, `/api/v1/emergency/cases/${c.id}/triage`, c.version, { categoryId: m.green.id });
      m.readOnly = c;
      // Ordinary set-up is still refused.
      expect(
        (
          await api().post('/api/v1/triage-categories').send({
            code: 'BLUE',
            name: 'x',
            colour: '#000000',
            sortOrder: 9,
            targetMinutes: 0,
          })
        ).status,
      ).toBe(403);
    } finally {
      await redis.del(`subscription-status:${tenant.id}`);
      await setLimit(tenant.id, 'monthly_visits', null);
    }
  });
});

describe('AC-C2 triage, bays and the board', () => {
  it('keeps the triage scale as an organization master', async () => {
    const dup = await api()
      .post('/api/v1/triage-categories')
      .send({ code: 'RED', name: 'x', colour: '#000000', sortOrder: 5, targetMinutes: 0 });
    expect(dup.status).toBe(409);
    expect(
      (
        await nurse
          .post('/api/v1/triage-categories')
          .send({ code: 'X', name: 'x', colour: '#000000', sortOrder: 5, targetMinutes: 0 })
      ).status,
    ).toBe(403);
    const bad = await api()
      .post('/api/v1/triage-categories')
      .send({ code: 'X', name: 'x', colour: 'red', sortOrder: 5, targetMinutes: 0 });
    expect(bad.status).toBe(422);
    const list = await ok(await nurse.get('/api/v1/triage-categories'), 200, 'categories');
    expect(list.data.map((c: Json) => c.code)).toEqual(['RED', 'YELLOW', 'GREEN']);
    const off = await create(api(), '/api/v1/triage-categories', {
      code: 'OLD',
      name: 'Retired',
      colour: '#999999',
      sortOrder: 9,
      targetMinutes: 0,
    });
    await ok(
      await api()
        .patch(`/api/v1/triage-categories/${off.id}`)
        .set(ifMatch(off.version))
        .send({ isActive: false }),
      200,
      'retire',
    );
    const c = (await caseOf(m.known.id)).case;
    const inactive = await nurse
      .post(`/api/v1/emergency/cases/${c.id}/triage`)
      .set(ifMatch(c.version))
      .send({ categoryId: off.id });
    expect(inactive.status).toBe(422);
  });

  it('triages and re-triages with history, and orders the board by triage', async () => {
    let c = (await caseOf(m.known.id)).case;
    expect(
      (
        await reception
          .post(`/api/v1/emergency/cases/${c.id}/triage`)
          .set(ifMatch(c.version))
          .send({ categoryId: m.green.id })
      ).status,
    ).toBe(403);
    c = await act(nurse, `/api/v1/emergency/cases/${c.id}/triage`, c.version, { categoryId: m.green.id });
    expect(c.status).toBe('triaged');
    c = await act(nurse, `/api/v1/emergency/cases/${c.id}/triage`, c.version, {
      categoryId: m.yellow.id,
      note: 'Pain worse',
    });
    const stale = await nurse
      .post(`/api/v1/emergency/cases/${c.id}/triage`)
      .set(ifMatch(c.version - 1))
      .send({ categoryId: m.red.id });
    expect(stale.status).toBe(412);
    const d = await caseOf(c.id);
    expect(d.events.map((e: Json) => e.kind)).toEqual(['registered', 'triaged', 'triaged']);
    expect(d.events[2].summary).toBe('Triaged Urgent – Pain worse');
    const waiting = await known({ complaint: 'Fever' });
    const b = await board();
    const order = b.cases.map((x: Json) => x.id);
    // Untriaged first, then by triage order: red, yellow, green.
    expect(order.indexOf(waiting.id)).toBeLessThan(order.indexOf(m.unknown.id));
    expect(order.indexOf(m.unknown.id)).toBeLessThan(order.indexOf(c.id));
    expect(order.indexOf(c.id)).toBeLessThan(order.indexOf(m.readOnly.id));
    expect(b.counts.waiting).toBeGreaterThanOrEqual(1);
    // RED has a zero-minute target and arrived five minutes ago without a doctor: over target.
    expect(b.cases.find((x: Json) => x.id === m.unknown.id).overTarget).toBe(true);
    expect(b.bays.map((x: Json) => x.code)).toEqual(['E1', 'E2', 'E3']);
    m.waiting = waiting;
  });

  it('puts patients in emergency bays only and keeps bays out of admissions', async () => {
    let c = (await caseOf(m.unknown.id)).case;
    const ward = await reception
      .post(`/api/v1/emergency/cases/${c.id}/bay`)
      .set(ifMatch(c.version))
      .send({ bayId: m.gwBeds[0].id });
    expect(ward.status).toBe(422);
    c = await act(reception, `/api/v1/emergency/cases/${c.id}/bay`, c.version, { bayId: m.bays[0].id });
    expect(c.bay).toMatchObject({ code: 'E1', ward: 'Emergency' });
    expect((await bed(m.bays[0].id)).status).toBe('occupied');
    const w = (await caseOf(m.waiting.id)).case;
    const taken = await reception
      .post(`/api/v1/emergency/cases/${w.id}/bay`)
      .set(ifMatch(w.version))
      .send({ bayId: m.bays[0].id });
    expect(taken.status).toBe(409);
    // Moving to another bay sends the old one to cleaning.
    c = await act(reception, `/api/v1/emergency/cases/${c.id}/bay`, c.version, { bayId: m.bays[1].id });
    expect((await bed(m.bays[0].id)).status).toBe('cleaning');
    expect((await board()).bays.find((x: Json) => x.id === m.bays[1].id).caseId).toBe(c.id);
    // An admission cannot take an emergency bay.
    const p = await patient();
    const adm = await reception.post('/api/v1/admissions').send({
      branchId: tenant.branchId,
      patientId: p.id,
      doctorId: doctor.membershipId,
      departmentId: m.medicine.id,
      bedId: m.bays[2].id,
      consentObtained: true,
    });
    expect(adm.status).toBe(422);
    // The IPD board shows inpatient wards only.
    const ipd = await ok(
      await reception.get('/api/v1/beds/board').query({ branchId: tenant.branchId }),
      200,
      'ipd',
    );
    expect(JSON.stringify(ipd)).not.toContain(m.bays[0].id);
  });

  it('assigns the doctor, who then treats and orders on the emergency visit', async () => {
    let c = (await caseOf(m.unknown.id)).case;
    c = await act(reception, `/api/v1/emergency/cases/${c.id}/doctor`, c.version, {
      doctorId: doctor.membershipId,
    });
    expect(c).toMatchObject({ status: 'under_treatment', doctor: { id: doctor.membershipId } });
    expect(c.overTarget).toBe(false);
    const note = await create(doctor2.agent, `/api/v1/visits/${c.encounterId}/documents`, {
      kind: 'consultation_note',
      content: { complaints: [{ text: 'Unconscious after a road accident' }], assessment: 'Head injury' },
    });
    await act(doctor2.agent, `/api/v1/clinical-documents/${note.id}/sign`, note.version);
    await create(doctor.agent, `/api/v1/visits/${c.encounterId}/orders`, {
      items: [{ serviceId: m.lab.id }],
    });
    const charges = await ok(await api().get(`/api/v1/visits/${c.encounterId}/billing`), 200, 'billing');
    expect(charges.charges.some((x: Json) => x.origin === 'order')).toBe(true);
    c = await act(nurse, `/api/v1/emergency/cases/${c.id}/status`, c.version, {
      status: 'awaiting_disposition',
    });
    expect(c.status).toBe('awaiting_disposition');
    // Care was recorded: the case can no longer be cancelled.
    const cancel = await doctor.agent
      .post(`/api/v1/emergency/cases/${c.id}/cancel`)
      .set(ifMatch(c.version))
      .send({ reason: 'Registered twice' });
    expect(cancel.status).toBe(409);
  });
});

describe('AC-C3 disposition', () => {
  it('admits into IPD from the emergency visit and frees the bay', async () => {
    const c = (await caseOf(m.unknown.id)).case;
    expect(
      (
        await nurse
          .post(`/api/v1/emergency/cases/${c.id}/dispose`)
          .set(ifMatch(c.version))
          .send({ disposition: 'discharged' })
      ).status,
    ).toBe(403);
    const done = await act(doctor.agent, `/api/v1/emergency/cases/${c.id}/dispose`, c.version, {
      disposition: 'admitted',
      doctorId: doctor.membershipId,
      departmentId: m.medicine.id,
      bedId: m.gwBeds[0].id,
      consentObtained: true,
      note: 'For observation',
    });
    expect(done).toMatchObject({ status: 'disposed', bay: null, disposition: { kind: 'admitted' } });
    expect(done.disposition.admission.number).toBeTruthy();
    expect((await bed(m.bays[1].id)).status).toBe('cleaning');
    const a = await ok(
      await reception.get(`/api/v1/admissions/${done.disposition.admission.id}`),
      200,
      'admission',
    );
    expect(a.admission).toMatchObject({ source: 'emergency', bed: { code: '1' }, status: 'admitted' });
    const v = await ok(await api().get(`/api/v1/visits/${c.encounterId}`), 200, 'visit');
    expect(v.status).toBe('finished');
    const again = await doctor.agent
      .post(`/api/v1/emergency/cases/${c.id}/dispose`)
      .set(ifMatch(done.version))
      .send({ disposition: 'discharged' });
    expect(again.status).toBe(409);
    m.admissionId = done.disposition.admission.id;
  });

  it('refers, discharges, records death and LAMA', async () => {
    const refer = await known();
    const r = await act(doctor.agent, `/api/v1/emergency/cases/${refer.id}/dispose`, refer.version, {
      disposition: 'referred',
      referredTo: 'District hospital, burns unit',
    });
    expect(r.disposition).toMatchObject({ kind: 'referred', referredTo: 'District hospital, burns unit' });
    const home = await known();
    const h = await act(doctor.agent, `/api/v1/emergency/cases/${home.id}/dispose`, home.version, {
      disposition: 'discharged',
      note: 'Advised review',
    });
    expect(h.disposition.kind).toBe('discharged');
    const arrived = new Date(Date.now() - 30 * 60_000);
    const dead = await known({ arrivedAt: arrived.toISOString() });
    const early = await doctor.agent
      .post(`/api/v1/emergency/cases/${dead.id}/dispose`)
      .set(ifMatch(dead.version))
      .send({ disposition: 'death', deathAt: new Date(arrived.getTime() - 60_000).toISOString() });
    expect(early.status).toBe(422);
    const d = await act(doctor.agent, `/api/v1/emergency/cases/${dead.id}/dispose`, dead.version, {
      disposition: 'death',
      deathAt: new Date(arrived.getTime() + 10 * 60_000).toISOString(),
    });
    expect(d.disposition.deathAt).toBeTruthy();
    const lama = await known();
    const noAck = await doctor.agent
      .post(`/api/v1/emergency/cases/${lama.id}/dispose`)
      .set(ifMatch(lama.version))
      .send({ disposition: 'lama' });
    expect(noAck.status).toBe(422);
    const l = await act(doctor.agent, `/api/v1/emergency/cases/${lama.id}/dispose`, lama.version, {
      disposition: 'lama',
      lamaAcknowledged: true,
    });
    expect(l.disposition.kind).toBe('lama');
    const closed = await ok(
      await nurse.get('/api/v1/emergency/cases').query({ branchId: tenant.branchId, status: 'disposed' }),
      200,
      'list',
    );
    expect(closed.data.map((x: Json) => x.id)).toEqual(expect.arrayContaining([r.id, h.id, d.id, l.id]));
    const open = await ok(
      await nurse.get('/api/v1/emergency/cases').query({ branchId: tenant.branchId }),
      200,
      'list',
    );
    expect(open.data.map((x: Json) => x.id)).not.toContain(r.id);
  });

  it('cancels a case registered in error and its visit', async () => {
    const c = await known();
    const x = await act(doctor.agent, `/api/v1/emergency/cases/${c.id}/cancel`, c.version, {
      reason: 'Registered twice',
    });
    expect(x).toMatchObject({ status: 'cancelled', cancelReason: 'Registered twice' });
    const v = await ok(await api().get(`/api/v1/visits/${c.encounterId}`), 200, 'visit');
    expect(v.status).toBe('entered_in_error');
  });
});

describe('AC-C4 medico-legal cases', () => {
  it('lets only doctors mark MLC and shows the details only to mlc:access holders, audited', async () => {
    let c = (await caseOf(m.waiting.id)).case;
    expect(
      (await reception.post(`/api/v1/emergency/cases/${c.id}/mlc`).set(ifMatch(c.version)).send({})).status,
    ).toBe(403);
    c = await act(doctor.agent, `/api/v1/emergency/cases/${c.id}/mlc`, c.version, {
      mlcNumber: 'MLC-1',
      policeStation: 'Central police station',
      policeIntimatedAt: new Date().toISOString(),
    });
    expect(c.isMlc).toBe(true);
    const twice = await doctor.agent
      .post(`/api/v1/emergency/cases/${c.id}/mlc`)
      .set(ifMatch(c.version))
      .send({});
    expect(twice.status).toBe(409);
    const noReason = await doctor.agent
      .patch(`/api/v1/emergency/cases/${c.id}/mlc`)
      .set(ifMatch(c.version))
      .send({ mlcNumber: 'MLC-2' });
    expect(noReason.status).toBe(422);
    c = await ok(
      await doctor.agent
        .patch(`/api/v1/emergency/cases/${c.id}/mlc`)
        .set(ifMatch(c.version))
        .send({ mlcNumber: 'MLC-2', reason: 'Typing error' }),
      200,
      'amend',
    );
    expect(c.mlc.mlcNumber).toBe('MLC-2');

    const hidden = await caseOf(c.id, reception);
    expect(hidden.case).toMatchObject({ isMlc: true, mlc: null });
    expect(hidden.events.find((e: Json) => e.kind === 'mlc_marked').summary).toBe('Marked medico-legal');
    expect(hidden.events.find((e: Json) => e.kind === 'mlc_amended')).toMatchObject({
      summary: 'Medico-legal details amended',
      reason: null,
    });
    const onBoard = (await board()).cases.find((x: Json) => x.id === c.id);
    expect(onBoard).toMatchObject({ isMlc: true, mlc: null });

    const seen = await caseOf(c.id, doctor.agent);
    expect(seen.case.mlc).toMatchObject({ mlcNumber: 'MLC-2', policeStation: 'Central police station' });
    expect(seen.events.find((e: Json) => e.kind === 'mlc_amended').summary).toBe(
      'Medico-legal details amended: mlcNumber',
    );
    const audit = await ok(
      await api().get('/api/v1/audit-events').query({ resourceType: 'emergency_case', resourceId: c.id }),
      200,
      'audit',
    );
    const actions = audit.data.map((e: Json) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining(['emergency.mlc_marked', 'emergency.mlc_amended', 'emergency.mlc_viewed']),
    );
    // Only views by holders of mlc:access are recorded as MLC views: one by the doctor.
    expect(actions.filter((a: string) => a === 'emergency.mlc_viewed')).toHaveLength(1);
  });
});

describe('AC-C5 medical records', () => {
  it('reviews a discharged file against the checklist, deficiencies and the signed summary', async () => {
    const enc = (await ok(await reception.get(`/api/v1/admissions/${m.admissionId}`), 200, 'a')).admission
      .encounter.id;
    const summary = await create(doctor.agent, `/api/v1/visits/${enc}/documents`, {
      kind: 'discharge_summary',
      content: { diagnosis: 'As recorded by the doctor', course: 'Uneventful' },
    });
    let d = await ok(await reception.get(`/api/v1/admissions/${m.admissionId}`), 200, 'a');
    await act(doctor.agent, `/api/v1/admissions/${m.admissionId}/discharge/initiate`, d.admission.version, {
      type: 'normal',
    });
    d = await ok(await reception.get(`/api/v1/admissions/${m.admissionId}`), 200, 'a');
    await act(reception, `/api/v1/admissions/${m.admissionId}/discharge/complete`, d.admission.version);

    expect(
      (
        await doctor.agent
          .post('/api/v1/medical-records/checklist')
          .send({ branchId: tenant.branchId, label: 'x' })
      ).status,
    ).toBe(403);
    const consent = await create(mro, '/api/v1/medical-records/checklist', {
      branchId: tenant.branchId,
      label: 'Consent forms filed',
      sortOrder: 1,
    });
    const charts = await create(mro, '/api/v1/medical-records/checklist', {
      branchId: tenant.branchId,
      label: 'Nursing charts filed',
      sortOrder: 2,
    });
    const files = await ok(
      await mro.get('/api/v1/medical-records/files').query({ branchId: tenant.branchId }),
      200,
      'files',
    );
    expect(files.data.find((f: Json) => f.admission.id === m.admissionId)).toMatchObject({
      status: 'pending',
      version: null,
    });
    expect(
      (await doctor.agent.get('/api/v1/medical-records/files').query({ branchId: tenant.branchId })).status,
    ).toBe(403);
    const path = `/api/v1/medical-records/files/${m.admissionId}`;
    let f = await ok(
      await mro.post(`${path}/check`).send({ itemId: consent.id, checked: true }),
      200,
      'check',
    );
    expect(f).toMatchObject({ status: 'incomplete', facts: { dischargeSummarySigned: false } });
    const stale = await mro.post(`${path}/check`).send({ itemId: charts.id, checked: true });
    expect(stale.status).toBe(412);
    const checked = await act(mro, `${path}/check`, f.version, { itemId: charts.id, checked: true });
    expect(checked.items.every((i: Json) => i.checked)).toBe(true);
    const def = await create(mro, `${path}/deficiencies`, {
      doctorId: doctor.membershipId,
      description: 'Operation notes not signed',
    });
    expect(def).toMatchObject({ doctor: { id: doctor.membershipId }, resolvedAt: null, ageDays: 0 });
    f = await ok(await mro.get(path), 200, 'file');
    let refused = await mro.post(`${path}/complete`).set(ifMatch(f.version));
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('file_incomplete');

    const mine = await ok(
      await doctor.agent.get('/api/v1/medical-records/my-deficiencies').query({ branchId: tenant.branchId }),
      200,
      'mine',
    );
    expect(mine.data.map((x: Json) => x.id)).toEqual([def.id]);
    expect(
      (
        await doctor2.agent
          .post(`/api/v1/medical-records/deficiencies/${def.id}/resolve`)
          .send({ note: 'Done' })
      ).status,
    ).toBe(404);
    const resolved = await create(
      doctor.agent,
      `/api/v1/medical-records/deficiencies/${def.id}/resolve`,
      { note: 'Signed the notes' },
      200,
    );
    expect(resolved.resolvedAt).toBeTruthy();
    expect(
      (
        await doctor.agent
          .post(`/api/v1/medical-records/deficiencies/${def.id}/resolve`)
          .send({ note: 'Again' })
      ).status,
    ).toBe(409);

    // Still refused: the discharge summary is unsigned.
    f = await ok(await mro.get(path), 200, 'file');
    refused = await mro.post(`${path}/complete`).set(ifMatch(f.version));
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toMatch(/discharge summary/i);
    await act(doctor.agent, `/api/v1/clinical-documents/${summary.id}/sign`, summary.version);
    f = await act(mro, `${path}/complete`, f.version);
    expect(f).toMatchObject({
      status: 'complete',
      facts: { dischargeSummarySigned: true },
      openDeficiencies: 0,
    });
    expect(f.completedAt).toBeTruthy();
    expect(
      (await mro.post(`${path}/deficiencies`).send({ doctorId: doctor.membershipId, description: 'x' }))
        .status,
    ).toBe(409);
    expect((await mro.post(`${path}/reopen`).set(ifMatch(f.version)).send({})).status).toBe(422);
    f = await act(mro, `${path}/reopen`, f.version, { reason: 'Lab report filed late' });
    expect(f.status).toBe('incomplete');
  });

  it('logs record requests and decides each once (MR-01)', async () => {
    const p = await patient();
    expect(
      (
        await doctor.agent.post('/api/v1/medical-records/requests').send({
          branchId: tenant.branchId,
          patientId: p.id,
          requesterName: 'x',
          requesterKind: 'patient',
          purpose: 'Insurance claim',
          itemsRequested: 'Discharge summary',
        })
      ).status,
    ).toBe(403);
    const r = await create(mro, '/api/v1/medical-records/requests', {
      branchId: tenant.branchId,
      patientId: p.id,
      requesterName: 'Insurer TPA desk',
      requesterKind: 'insurer',
      purpose: 'Insurance claim',
      itemsRequested: 'Discharge summary and final bill',
    });
    expect(r.decision).toBeNull();
    const refuseNoNote = await mro
      .post(`/api/v1/medical-records/requests/${r.id}/decide`)
      .send({ decision: 'refused' });
    expect(refuseNoNote.status).toBe(422);
    const released = await create(
      mro,
      `/api/v1/medical-records/requests/${r.id}/decide`,
      { decision: 'released', itemsReleased: 'Discharge summary (copy)' },
      200,
    );
    expect(released).toMatchObject({ decision: 'released', itemsReleased: 'Discharge summary (copy)' });
    const twice = await mro
      .post(`/api/v1/medical-records/requests/${r.id}/decide`)
      .send({ decision: 'refused', note: 'Changed mind' });
    expect(twice.status).toBe(409);
    const log = await ok(
      await mro.get('/api/v1/medical-records/requests').query({ branchId: tenant.branchId, patientId: p.id }),
      200,
      'log',
    );
    expect(log.data).toHaveLength(1);
    // The decision cannot be changed in the database either.
    const blocked = await withAdmin((c) =>
      c
        .query(`UPDATE app.record_requests SET decision = 'refused' WHERE id = $1`, [r.id])
        .then(() => 'updated')
        .catch(() => 'blocked'),
    );
    expect(blocked).toBe('blocked');
  });

  it('places a legal hold that blocks merging until released', async () => {
    const a = await patient();
    const b = await patient();
    expect(
      (await reception.post(`/api/v1/patients/${a.id}/legal-hold`).send({ reason: 'Court order' })).status,
    ).toBe(403);
    const held = await create(
      mro,
      `/api/v1/patients/${a.id}/legal-hold`,
      { reason: 'Court order 12/2026' },
      200,
    );
    expect(held.legalHold).toMatchObject({ reason: 'Court order 12/2026' });
    const merge = await api()
      .post('/api/v1/patient-merges')
      .send({ survivorId: b.id, mergedId: a.id, reason: 'Same person' });
    expect(merge.status).toBe(409);
    const released = await create(
      mro,
      `/api/v1/patients/${a.id}/legal-hold/release`,
      { reason: 'Case closed' },
      200,
    );
    expect(released.legalHold).toBeNull();
    expect(
      (
        await api()
          .post('/api/v1/patient-merges')
          .send({ survivorId: b.id, mergedId: a.id, reason: 'Same person' })
      ).status,
    ).toBe(201);
  });
});

describe('AC-C6 permissions, isolation, entitlement and merge', () => {
  it('moves emergency cases with a merged unknown patient', async () => {
    expect(t.app.get(PatientLinkRegistry).list()).toEqual(
      expect.arrayContaining(['emergency_cases', 'record_files', 'record_deficiencies', 'record_requests']),
    );
    const real = await patient();
    await ok(
      await api()
        .post('/api/v1/patient-merges')
        .send({ survivorId: real.id, mergedId: m.unknown.patient.id, reason: 'Identified by family' }),
      201,
      'merge',
    );
    const cases = await ok(
      await nurse
        .get('/api/v1/emergency/cases')
        .query({ branchId: tenant.branchId, status: 'all', patientId: real.id }),
      200,
      'cases',
    );
    expect(cases.data.map((x: Json) => x.id)).toEqual([m.unknown.id]);
    expect(cases.data[0].patient).toMatchObject({ id: real.id, isUnknown: false });
  });

  it('keeps cases inside the tenant', async () => {
    const outsider = t.tenant(other.id);
    expect((await outsider.get(`/api/v1/emergency/cases/${m.known.id}`)).status).toBe(404);
    expect((await outsider.get('/api/v1/emergency/board').query({ branchId: tenant.branchId })).status).toBe(
      404,
    );
    expect((await outsider.get(`/api/v1/medical-records/files/${m.admissionId}`)).status).toBe(404);
  });

  it('refuses the emergency module when the plan does not include it', async () => {
    await withAdmin((c) =>
      c.query(
        `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by)
         VALUES (gen_random_uuid(), $1, 'feature.module.emergency', '{"enabled": false}', 'test', gen_random_uuid())`,
        [tenant.id],
      ),
    );
    try {
      const off = await nurse.get('/api/v1/emergency/board').query({ branchId: tenant.branchId });
      expect(off.status).toBe(403);
      expect(off.body.type).toMatch(/entitlement-required/);
    } finally {
      await withAdmin((c) =>
        c.query(
          `UPDATE platform.entitlement_overrides SET revoked_at = now()
            WHERE tenant_id = $1 AND key = 'feature.module.emergency' AND revoked_at IS NULL`,
          [tenant.id],
        ),
      );
    }
    expect((await nurse.get('/api/v1/emergency/board').query({ branchId: tenant.branchId })).status).toBe(
      200,
    );
  });
});
