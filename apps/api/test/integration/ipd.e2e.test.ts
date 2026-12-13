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

/**
 * Phase 14A acceptance (docs/phases/PHASE_14_IPD_NURSING.md, AC-A1…AC-A8). The branch time zone is chosen so that
 * local time is about noon when the run starts, so "today" holds for the whole run.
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
/** The instant of a local wall-clock time in the branch's zone. */
const localAt = (day: string, time: string) =>
  new Date(Date.parse(`${day}T${time}:00Z`) - offsetHours * 3_600_000).toISOString();
const word = () =>
  Array.from({ length: 7 }, (_, i) =>
    String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26)),
  ).join('');
const CODE = () => word().toUpperCase().slice(0, 8);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
interface Staff {
  membershipId: string;
  agent: Agent;
}
let doctor: Staff;
let doctor2: Staff;
let reception: Agent;
let billing: Agent;
let accountant: Agent;
let branchAdmin: Agent;
let nurseOther: Agent;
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

async function patient() {
  return create(api(), '/api/v1/patients', {
    branchId: tenant.branchId,
    name: `${word()} ${word()}`,
    sex: 'female',
    ageYears: 42,
  });
}

/** A started OPD visit with the first doctor. */
async function visit() {
  const p = await patient();
  const w = await create(reception, '/api/v1/queue/walk-in', {
    branchId: tenant.branchId,
    doctorId: doctor.membershipId,
    patientId: p.id,
  });
  const v = await ok(await api().get(`/api/v1/visits/${w.encounterId}`), 200, 'visit');
  await act(doctor.agent, `/api/v1/visits/${v.id}/start`, v.version);
  return { patientId: p.id as string, encounterId: v.id as string };
}

const admission = async (id: string) =>
  ok(await reception.get(`/api/v1/admissions/${id}`), 200, 'admission') as Promise<Json>;
const bed = async (code: string) =>
  (await ok(await reception.get('/api/v1/beds').query({ branchId: tenant.branchId }), 200, 'beds')).data.find(
    (b: Json) => b.code === code,
  ) as Json;

async function admit(body: Json = {}) {
  const p = body.patientId ? { id: body.patientId } : await patient();
  return create(reception, '/api/v1/admissions', {
    branchId: tenant.branchId,
    patientId: p.id,
    doctorId: doctor.membershipId,
    departmentId: m.medicine.id,
    consentObtained: true,
    ...body,
  });
}

async function profile(s: Staff, departmentIds: string[]) {
  const cur = await api().get(`/api/v1/doctors/${s.membershipId}`);
  const req = api().put(`/api/v1/doctors/${s.membershipId}/profile`);
  if (cur.body.profile) req.set(ifMatch(cur.body.profile.version));
  await ok(
    await req.send({
      registrationCouncil: 'State Medical Council',
      registrationNumber: `R${word()}`,
      departmentIds,
    }),
    200,
    'profile',
  );
}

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
  // Phase 14A scope: the nursing and pharmacy clearances (14B) are covered in nursing.e2e.test.ts.
  await setting('ipd.dischargeClearances', ['summary', 'billing']);
  m.medicine = await create(api(), '/api/v1/departments', {
    branchId: tenant.branchId,
    code: `MED${CODE()}`.slice(0, 12),
    name: 'General medicine',
  });
  m.surgery = await create(api(), '/api/v1/departments', {
    branchId: tenant.branchId,
    code: `SUR${CODE()}`.slice(0, 12),
    name: 'Surgery',
  });
  const prescriber = async () => {
    const d = await addUser(
      t,
      tenant.id,
      [{ roleKey: 'doctor', scopeType: 'branch', scopeId: tenant.branchId }],
      {
        isPrescriber: true,
      },
    );
    return { membershipId: d.membershipId, agent: d.agent };
  };
  doctor = await prescriber();
  doctor2 = await prescriber();
  await profile(doctor, [m.medicine.id]);
  await profile(doctor2, [m.surgery.id]);
  await ok(
    await api()
      .put(`/api/v1/doctors/${doctor.membershipId}/availability`)
      .send({
        rows: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
          branchId: tenant.branchId,
          weekday,
          startsAt: '00:00',
          endsAt: '23:45',
          slotMinutes: 15,
          validFrom: localDay(-1),
        })),
      }),
    200,
    'availability',
  );
  const role = async (roleKey: string, scopeType = 'branch', scopeId = tenant.branchId) =>
    (await addUser(t, tenant.id, [{ roleKey, scopeType: scopeType as 'branch', scopeId }])).agent;
  reception = await role('receptionist');
  billing = await role('billing_executive');
  accountant = await role('accountant', 'hospital', tenant.hospitalId);
  branchAdmin = await role('branch_admin');
  nurseOther = await role('nurse', 'department', m.surgery.id);

  m.bedCat = await master('service-categories', { code: `B${word()}`, name: 'Room charges' });
  m.labCat = await master('service-categories', { code: `L${word()}`, name: 'Laboratory' });
  m.generalSvc = await master('services', {
    code: `GW${CODE()}`,
    name: 'General ward bed',
    kind: 'bed',
    categoryId: m.bedCat.id,
  });
  m.privateSvc = await master('services', {
    code: `PR${CODE()}`,
    name: 'Private room',
    kind: 'bed',
    categoryId: m.bedCat.id,
  });
  m.lab = await master('services', {
    code: `LB${CODE()}`,
    name: 'Blood count',
    kind: 'lab',
    categoryId: m.labCat.id,
    sampleType: 'Blood',
  });
  for (const [serviceId, amountMinor] of [
    [m.generalSvc.id, 150000],
    [m.privateSvc.id, 300000],
    [m.lab.id, 40000],
  ])
    await create(api(), '/api/v1/tariffs', { serviceId, scopeType: 'organization', amountMinor });
});
afterAll(async () => t.close());

describe('AC-A1 bed categories, wards and beds', () => {
  it('prices categories by bed services and keeps set-up to its holders', async () => {
    const wrong = await api()
      .post('/api/v1/bed-categories')
      .send({ code: 'LABX', name: 'Wrong', serviceId: m.lab.id });
    expect(wrong.status).toBe(422);
    m.general = await create(api(), '/api/v1/bed-categories', {
      code: 'GEN',
      name: 'General ward',
      serviceId: m.generalSvc.id,
    });
    m.private = await create(api(), '/api/v1/bed-categories', {
      code: 'PVT',
      name: 'Private room',
      serviceId: m.privateSvc.id,
    });
    expect(m.general.service.name).toBe('General ward bed');
    expect(
      (await reception.post('/api/v1/wards').send({ branchId: tenant.branchId, code: 'GW', name: 'X' }))
        .status,
    ).toBe(403);
    m.ward = await create(branchAdmin, '/api/v1/wards', {
      branchId: tenant.branchId,
      departmentId: m.medicine.id,
      code: 'GW',
      name: 'General ward',
    });
    m.privWard = await create(branchAdmin, '/api/v1/wards', {
      branchId: tenant.branchId,
      code: 'PW',
      name: 'Private wing',
    });
    expect(
      (await branchAdmin.post('/api/v1/wards').send({ branchId: tenant.branchId, code: 'gw', name: 'Y' }))
        .status,
    ).toBe(409);
  });

  it('counts active beds against limit.beds at activation', async () => {
    // The trial plan has no beds (P14-4).
    await setLimit(tenant.id, 'beds', 0);
    const none = await branchAdmin
      .post('/api/v1/beds')
      .send({ wardId: m.ward.id, code: 'G1', categoryId: m.general.id });
    expect(none.status).toBe(409);
    expect(none.body.type).toMatch(/limit-exceeded/);
    await setLimit(tenant.id, 'beds', 5);
    for (const code of ['G1', 'G2', 'G3'])
      await create(branchAdmin, '/api/v1/beds', { wardId: m.ward.id, code, categoryId: m.general.id });
    for (const code of ['P1', 'P2'])
      await create(branchAdmin, '/api/v1/beds', {
        wardId: m.privWard.id,
        code,
        room: '201',
        categoryId: m.private.id,
      });
    const sixth = await branchAdmin
      .post('/api/v1/beds')
      .send({ wardId: m.ward.id, code: 'G4', categoryId: m.general.id });
    expect(sixth.status).toBe(409);
    const usage = await api().get('/api/v1/subscription/usage');
    if (usage.status === 200) expect(JSON.stringify(usage.body)).toContain('beds');
  });

  it('blocks and unblocks a free bed with a reason and shows the board', async () => {
    const g3 = await bed('G3');
    const blocked = await act(reception, `/api/v1/beds/${g3.id}/block`, g3.version, {
      reason: 'Broken rail',
    });
    expect(blocked).toMatchObject({ status: 'blocked', blockReason: 'Broken rail' });
    expect(
      (
        await reception
          .post(`/api/v1/beds/${g3.id}/block`)
          .set(ifMatch(blocked.version))
          .send({ reason: 'Again' })
      ).status,
    ).toBe(409);
    const board = await ok(
      await reception.get('/api/v1/beds/board').query({ branchId: tenant.branchId }),
      200,
      'board',
    );
    expect(board.counts).toMatchObject({ available: 4, blocked: 1 });
    expect(board.wards.map((w: Json) => w.code)).toEqual(['GW', 'PW']);
    await act(reception, `/api/v1/beds/${g3.id}/unblock`, blocked.version);
  });
});

describe('AC-A2 admission request and admission', () => {
  it('admits from a request with a bed, one open admission per patient, prints and deposit', async () => {
    const v = await visit();
    m.patientA = v.patientId;
    const req = await create(doctor.agent, '/api/v1/admission-requests', {
      encounterId: v.encounterId,
      bedCategoryId: m.general.id,
      expectedDate: localDay(),
      reason: 'Observation and IV fluids',
      estimateNote: 'About three days',
    });
    expect(req).toMatchObject({ status: 'requested', department: { id: m.medicine.id } });
    const again = await doctor.agent.post('/api/v1/admission-requests').send({
      encounterId: v.encounterId,
      expectedDate: localDay(),
      reason: 'Again',
    });
    expect(again.status).toBe(409);
    const pending = await ok(
      await reception.get('/api/v1/admission-requests').query({ branchId: tenant.branchId }),
      200,
      'requests',
    );
    expect(pending.data.map((r: Json) => r.id)).toContain(req.id);
    const g1 = await bed('G1');
    const a = await admit({
      patientId: v.patientId,
      requestId: req.id,
      bedId: g1.id,
      attendant: { name: 'Ravi', relation: 'Son', phone: '9800000000' },
      expectedDischargeDate: localDay(3),
    });
    m.a = a;
    expect(a.number).toMatch(/IP/);
    expect(a).toMatchObject({
      status: 'admitted',
      source: 'request',
      sourceEncounter: { id: v.encounterId },
      bed: { code: 'G1', category: { name: 'General ward' } },
      doctor: { id: doctor.membershipId },
    });
    expect((await bed('G1')).status).toBe('reserved');
    const twice = await reception.post('/api/v1/admissions').send({
      branchId: tenant.branchId,
      patientId: v.patientId,
      doctorId: doctor.membershipId,
      departmentId: m.medicine.id,
      consentObtained: true,
    });
    expect(twice.status).toBe(409);
    expect(twice.body.code).toBe('admission_open');
    const detail = await admission(a.id);
    const received = await act(reception, `/api/v1/admissions/${a.id}/receive`, detail.admission.version);
    expect(received.status).toBe('admitted');
    expect((await bed('G1')).status).toBe('occupied');
    for (const p of ['wristband', 'admission-form']) {
      const pdf = await reception.get(`/api/v1/admissions/${a.id}/${p}`);
      expect(pdf.status).toBe(200);
      expect(pdf.headers['content-type']).toContain('application/pdf');
    }
    const dep = await create(billing, '/api/v1/deposits', {
      branchId: tenant.branchId,
      patientId: v.patientId,
      amountMinor: 200000,
      mode: 'cash',
    });
    m.deposit = dep;
    expect((await admission(a.id)).billing.depositMinor).toBe(200000);
    const reqs = await ok(
      await reception
        .get('/api/v1/admission-requests')
        .query({ branchId: tenant.branchId, status: 'admitted' }),
      200,
      'requests',
    );
    expect(reqs.data.find((r: Json) => r.id === req.id).admission.number).toBe(a.number);
  });

  it('keeps admissions off the OPD lists and OPD actions off admissions', async () => {
    const visits = await ok(
      await reception.get('/api/v1/visits').query({ branchId: tenant.branchId }),
      200,
      'visits',
    );
    expect(visits.data.every((x: Json) => x.type !== 'ipd')).toBe(true);
    const enc = (await admission(m.a.id)).admission.encounter;
    const v = await ok(await api().get(`/api/v1/visits/${enc.id}`), 200, 'ipd visit');
    expect(v).toMatchObject({ type: 'ipd', status: 'in_progress', source: 'admission' });
    expect(
      (
        await doctor.agent
          .post(`/api/v1/visits/${enc.id}/hold`)
          .set(ifMatch(v.version))
          .send({ reason: 'x y z' })
      ).status,
    ).toBe(409);
  });
});

describe('AC-A3 transfers', () => {
  it('moves bed, doctor and department with history and bed states', async () => {
    let d = await admission(m.a.id);
    const p1 = await bed('P1');
    const moved = await act(reception, `/api/v1/admissions/${m.a.id}/transfer-bed`, d.admission.version, {
      bedId: p1.id,
      reason: 'Family asked for a private room',
    });
    expect(moved.bed.code).toBe('P1');
    expect((await bed('G1')).status).toBe('cleaning');
    expect((await bed('P1')).status).toBe('reserved');
    const g1 = await bed('G1');
    await act(reception, `/api/v1/beds/${g1.id}/clean`, g1.version);
    expect((await bed('G1')).status).toBe('available');
    const dt = await act(reception, `/api/v1/admissions/${m.a.id}/transfer-doctor`, moved.version, {
      doctorId: doctor2.membershipId,
      reason: 'Surgical opinion needed',
    });
    expect(dt.doctor.id).toBe(doctor2.membershipId);
    const dept = await act(reception, `/api/v1/admissions/${m.a.id}/transfer-department`, dt.version, {
      departmentId: m.surgery.id,
      reason: 'Planned surgery',
    });
    expect(dept.department.id).toBe(m.surgery.id);
    // Back to the first doctor and medicine for the rest of the run.
    const back = await act(reception, `/api/v1/admissions/${m.a.id}/transfer-doctor`, dept.version, {
      doctorId: doctor.membershipId,
      reason: 'Surgery deferred',
    });
    await act(reception, `/api/v1/admissions/${m.a.id}/transfer-department`, back.version, {
      departmentId: m.medicine.id,
      reason: 'Surgery deferred',
    });
    d = await admission(m.a.id);
    expect(d.stays).toHaveLength(2);
    expect(d.stays[0].toAt).not.toBeNull();
    expect(d.events.map((e: Json) => e.kind)).toEqual([
      'admitted',
      'bed_assigned',
      'bed_transfer',
      'doctor_transfer',
      'department_transfer',
      'doctor_transfer',
      'department_transfer',
    ]);
    expect(d.events[2]).toMatchObject({ summary: 'Bed G1 → P1', reason: 'Family asked for a private room' });
  });
});

describe('AC-A4 bed-day charges', () => {
  it('charges the admission day and complete days at the category held at midnight, once', async () => {
    const g2 = await bed('G2');
    const a = await admit({ bedId: g2.id, admittedAt: localAt(localDay(-2), '08:00') });
    m.b = a;
    const first = await ok(await billing.post(`/api/v1/admissions/${a.id}/bed-charges`), 200, 'post');
    expect(first.posted).toBe(2);
    expect(
      (await ok(await billing.post(`/api/v1/admissions/${a.id}/bed-charges`), 200, 'again')).posted,
    ).toBe(0);
    const charges = await ok(await api().get(`/api/v1/visits/${a.encounter.id}/billing`), 200, 'billing');
    const bedLines = charges.charges.filter((c: Json) => c.origin === 'bed');
    expect(bedLines.map((c: Json) => c.description)).toEqual([
      `General ward – ${localDay(-2)}`,
      `General ward – ${localDay(-1)}`,
    ]);
    expect(bedLines.every((c: Json) => c.amountMinor === 150000)).toBe(true);
    const bill = await create(billing, `/api/v1/admissions/${a.id}/bills`, {});
    expect(bill.totalMinor).toBe(300000);
    expect((await admission(a.id)).billing).toMatchObject({
      bedDays: 2,
      unbilledMinor: 0,
      billedMinor: 300000,
    });
  });

  it('does not charge days without a bed', async () => {
    const a = await admit({ admittedAt: localAt(localDay(-1), '09:00') });
    expect((await ok(await billing.post(`/api/v1/admissions/${a.id}/bed-charges`), 200, 'post')).posted).toBe(
      0,
    );
    m.noBed = a;
  });

  it('charges the discharge day only after the check-out time', async () => {
    const d = await admission(m.b.id);
    await act(doctor.agent, `/api/v1/admissions/${m.b.id}/discharge/initiate`, d.admission.version, {
      type: 'normal',
    });
    await setting('ipd.checkoutTime', '23:59');
    expect(
      (await ok(await billing.post(`/api/v1/admissions/${m.b.id}/bed-charges`), 200, 'post')).posted,
    ).toBe(0);
    await setting('ipd.checkoutTime', '00:00');
    expect(
      (await ok(await billing.post(`/api/v1/admissions/${m.b.id}/bed-charges`), 200, 'post')).posted,
    ).toBe(1);
    await setting('ipd.checkoutTime', '12:00');
  });
});

describe('AC-A5 clinical record on the admission', () => {
  it('takes progress notes from any doctor, orders, and a versioned discharge summary', async () => {
    const enc = (await admission(m.a.id)).admission.encounter.id;
    const note = await create(doctor2.agent, `/api/v1/visits/${enc}/documents`, {
      kind: 'progress_note',
      content: { note: 'Seen on rounds. Comfortable.' },
    });
    const signed = await act(doctor2.agent, `/api/v1/clinical-documents/${note.id}/sign`, note.version);
    expect(signed).toMatchObject({ kind: 'progress_note', status: 'final', title: 'Progress note' });
    const opd = await visit();
    const wrong = await doctor.agent
      .post(`/api/v1/visits/${opd.encounterId}/documents`)
      .send({ kind: 'progress_note', content: { note: 'x' } });
    expect(wrong.status).toBe(409);
    await create(doctor.agent, `/api/v1/visits/${enc}/orders`, {
      items: [{ serviceId: m.lab.id }],
    });
    const charges = await ok(await api().get(`/api/v1/visits/${enc}/billing`), 200, 'billing');
    expect(charges.charges.find((c: Json) => c.origin === 'order').doctor.id).toBe(doctor.membershipId);
    const summary = await create(doctor.agent, `/api/v1/visits/${enc}/documents`, {
      kind: 'discharge_summary',
      content: { diagnosis: 'As recorded by the doctor', course: 'Uneventful' },
    });
    const dup = await doctor.agent
      .post(`/api/v1/visits/${enc}/documents`)
      .send({ kind: 'discharge_summary', content: {} });
    expect(dup.status).toBe(409);
    m.summary = summary;
  });
});

describe('AC-A6 discharge and cancellation', () => {
  it('needs the type details, checks clearances and completes with the final bill', async () => {
    let d = await admission(m.a.id);
    const dama = await doctor.agent
      .post(`/api/v1/admissions/${m.a.id}/discharge/initiate`)
      .set(ifMatch(d.admission.version))
      .send({ type: 'dama' });
    expect(dama.status).toBe(422);
    const init = await act(
      doctor.agent,
      `/api/v1/admissions/${m.a.id}/discharge/initiate`,
      d.admission.version,
      {
        type: 'normal',
        note: 'Stable',
      },
    );
    expect(init.status).toBe('discharge_initiated');
    d = await admission(m.a.id);
    expect(d.clearances.map((c: Json) => [c.key, c.met])).toEqual([
      ['summary', false],
      ['billing', false],
    ]);
    const early = await reception
      .post(`/api/v1/admissions/${m.a.id}/discharge/complete`)
      .set(ifMatch(d.admission.version));
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('clearances_pending');
    // The summary is signed, amended with a reason (IP-05) and printed.
    const s = await act(doctor.agent, `/api/v1/clinical-documents/${m.summary.id}/sign`, m.summary.version);
    const amended = await act(
      doctor.agent,
      `/api/v1/clinical-documents/${s.id}/amend`,
      s.version,
      {
        reason: 'Added advice',
        content: {
          diagnosis: 'As recorded by the doctor',
          course: 'Uneventful',
          followUp: 'OPD in one week',
        },
      },
      201,
    );
    expect(amended.versionNo).toBe(2);
    const pdf = await reception.get(`/api/v1/admissions/${m.a.id}/discharge-summary`);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    // Final bill, part paid from the deposit; the rest is allowed as due.
    const bill = await create(billing, `/api/v1/admissions/${m.a.id}/bills`, {});
    expect(bill.totalMinor).toBeGreaterThan(0);
    await create(billing, `/api/v1/bills/${bill.id}/deposit-payments`, {
      depositId: m.deposit.id,
      amountMinor: Math.min(200000, bill.totalMinor),
    });
    d = await admission(m.a.id);
    const due = d.billing.balanceMinor;
    if (due > 0) {
      expect(d.clearances.find((c: Json) => c.key === 'billing').met).toBe(false);
      expect(
        (
          await reception
            .post(`/api/v1/admissions/${m.a.id}/discharge/allow-due`)
            .set(ifMatch(d.admission.version))
            .send({ amountMinor: due, reason: 'Pays next week' })
        ).status,
      ).toBe(403);
      await act(accountant, `/api/v1/admissions/${m.a.id}/discharge/allow-due`, d.admission.version, {
        amountMinor: due,
        reason: 'Pays next week',
      });
      d = await admission(m.a.id);
    }
    expect(d.clearances.every((c: Json) => c.met)).toBe(true);
    const done = await act(reception, `/api/v1/admissions/${m.a.id}/discharge/complete`, d.admission.version);
    expect(done).toMatchObject({ status: 'discharged', bed: null });
    expect(done.dischargedAt).toBeTruthy();
    expect((await bed('P1')).status).toBe('cleaning');
    const v = await ok(await api().get(`/api/v1/visits/${done.encounter.id}`), 200, 'visit');
    expect(v.status).toBe('finished');
    const after = await reception
      .post(`/api/v1/admissions/${m.a.id}/transfer-doctor`)
      .set(ifMatch(done.version))
      .send({ doctorId: doctor2.membershipId, reason: 'Too late now' });
    expect(after.status).toBe(409);
    d = await admission(m.a.id);
    expect(d.events.at(-1).kind).toBe('discharged');
  });

  it('cancels only an admission without care or bills and frees its bed', async () => {
    const withBill = await admission(m.b.id);
    const refused = await reception
      .post(`/api/v1/admissions/${m.b.id}/cancel`)
      .set(ifMatch(withBill.admission.version))
      .send({ reason: 'Wrong patient' });
    expect(refused.status).toBe(409);
    const g3 = await bed('G3');
    const a = await admit({ bedId: g3.id });
    expect((await bed('G3')).status).toBe('reserved');
    const c = await act(reception, `/api/v1/admissions/${a.id}/cancel`, a.version, {
      reason: 'Registered twice',
    });
    expect(c).toMatchObject({ status: 'cancelled', cancelReason: 'Registered twice' });
    expect((await bed('G3')).status).toBe('available');
    const v = await ok(await api().get(`/api/v1/visits/${a.encounter.id}`), 200, 'visit');
    expect(v.status).toBe('cancelled');
  });
});

describe('AC-A7 reports', () => {
  it('lists the census, movement, occupancy and length of stay, also as CSV', async () => {
    const census = await ok(
      await reception.get('/api/v1/admissions/reports/census').query({ branchId: tenant.branchId }),
      200,
      'census',
    );
    const numbers = census.rows.map((r: Json) => r.number);
    expect(numbers).toContain(m.b.number);
    expect(numbers).not.toContain(m.a.number);
    const movement = await ok(
      await reception.get('/api/v1/admissions/reports/movement').query({ branchId: tenant.branchId }),
      200,
      'movement',
    );
    expect(movement.totals.discharged).toBe(1);
    expect(movement.rows.find((r: Json) => r.number === m.a.number).type).toBe('Normal');
    const occupancy = await ok(
      await reception.get('/api/v1/admissions/reports/occupancy').query({ branchId: tenant.branchId }),
      200,
      'occupancy',
    );
    expect(occupancy.rows.map((r: Json) => r.ward)).toEqual(['General ward', 'Private wing']);
    expect(occupancy.totals.occupied).toBeGreaterThan(0);
    const los = await ok(
      await reception.get('/api/v1/admissions/reports/length_of_stay').query({ branchId: tenant.branchId }),
      200,
      'los',
    );
    expect(los.totals.discharges).toBe(1);
    const csv = await reception
      .get('/api/v1/admissions/reports/census')
      .query({ branchId: tenant.branchId, format: 'csv' });
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('IP number');
    expect(
      (await reception.get('/api/v1/admissions/reports/unknown').query({ branchId: tenant.branchId })).status,
    ).toBe(404);
  });
});

describe('AC-A8 permissions, scope and entitlement', () => {
  it('limits department staff to their department and refuses without the module', async () => {
    // A nurse of surgery does not see a medicine admission.
    expect((await nurseOther.get(`/api/v1/admissions/${m.b.id}`)).status).toBe(404);
    const board = await ok(
      await nurseOther.get('/api/v1/beds/board').query({ branchId: tenant.branchId }),
      200,
      'board',
    );
    expect(board.wards.map((w: Json) => w.code)).toEqual(['PW']);
    expect((await doctor.agent.post('/api/v1/admissions').send({})).status).toBe(403);
    await withAdmin((c) =>
      c.query(
        `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by)
         VALUES (gen_random_uuid(), $1, 'feature.module.ipd', '{"enabled": false}', 'test', gen_random_uuid())`,
        [tenant.id],
      ),
    );
    const off = await reception.get('/api/v1/beds/board').query({ branchId: tenant.branchId });
    expect(off.status).toBe(403);
    expect(off.body.type).toMatch(/entitlement-required/);
    await withAdmin((c) =>
      c.query(
        `UPDATE platform.entitlement_overrides SET revoked_at = now()
          WHERE tenant_id = $1 AND key = 'feature.module.ipd' AND revoked_at IS NULL`,
        [tenant.id],
      ),
    );
    expect((await reception.get('/api/v1/beds/board').query({ branchId: tenant.branchId })).status).toBe(200);
  });

  it('keeps treating admitted patients in read-only states but refuses admissions and set-up', async () => {
    const a = await admit();
    const p = await patient();
    const redis = t.app.get<Redis>(REDIS);
    await redis.set(`subscription-status:${tenant.id}`, 'expired', 'EX', 60);
    try {
      const refused = await reception.post('/api/v1/admissions').send({
        branchId: tenant.branchId,
        patientId: p.id,
        doctorId: doctor.membershipId,
        departmentId: m.medicine.id,
        consentObtained: true,
      });
      expect(refused.status).toBe(403);
      expect(
        (
          await branchAdmin
            .post('/api/v1/wards')
            .send({ branchId: tenant.branchId, code: 'RO', name: 'Read only' })
        ).status,
      ).toBe(403);
      const updated = await reception
        .patch(`/api/v1/admissions/${a.id}`)
        .set(ifMatch(a.version))
        .send({ expectedDischargeDate: localDay(3) });
      expect(updated.status).toBe(200);
    } finally {
      await redis.del(`subscription-status:${tenant.id}`);
    }
  });

  it('registers admissions for patient merge and the timeline', async () => {
    expect(t.app.get(PatientLinkRegistry).list()).toEqual(
      expect.arrayContaining(['admission_requests', 'admissions']),
    );
    const v = await visit();
    await create(doctor.agent, '/api/v1/admission-requests', {
      encounterId: v.encounterId,
      expectedDate: localDay(0),
      reason: 'Observation',
    });
    await admit({ patientId: v.patientId });
    const timeline = await api().get(`/api/v1/patients/${v.patientId}/timeline`);
    expect(timeline.body.data.map((e: { action: string }) => e.action)).toEqual(
      expect.arrayContaining(['admission_request.created', 'admission.admitted']),
    );
  });
});
