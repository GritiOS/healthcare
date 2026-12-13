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
 * Phase 14B acceptance (docs/phases/PHASE_14_IPD_NURSING.md, AC-B1…AC-B7). The branch time zone is chosen so that
 * local time is about noon when the run starts: a 09:00 dose is overdue and a 21:00 dose is still to come.
 */

let t: TestApp;
let tenant: RegisteredTenant;
let other: RegisteredTenant;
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
let doctor: { membershipId: string; agent: Agent };
let nurse: Agent;
let nurseOther: Agent;
let supervisor: Agent;
let pharmacist: Agent;
let reception: Agent;
let billing: Agent;
let manager: Agent;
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
const codes = (r: { body: Json }) => r.body.errors?.map((x: Json) => x.code) ?? [r.body.code];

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

async function admit(bedId: string) {
  const p = await create(api(), '/api/v1/patients', {
    branchId: tenant.branchId,
    name: `${word()} ${word()}`,
    sex: 'male',
    ageYears: 60,
  });
  return create(reception, '/api/v1/admissions', {
    branchId: tenant.branchId,
    patientId: p.id,
    doctorId: doctor.membershipId,
    departmentId: m.medicine.id,
    bedId,
    admittedAt: localAt(localDay(), '08:00'),
    consentObtained: true,
  });
}
const admission = async (id: string) =>
  ok(await reception.get(`/api/v1/admissions/${id}`), 200, 'admission') as Promise<Json>;
const mar = async (id: string) => ok(await nurse.get(`/api/v1/admissions/${id}/mar`), 200, 'mar');
const stockOf = async (medicineId: string) =>
  (
    await ok(
      await manager.get('/api/v1/stock').query({ storeId: m.store.id, medicineId, all: true }),
      200,
      'stock',
    )
  ).data[0].batches as Json[];

beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t, tenantInput());
  other = await registerTenant(t, tenantInput());
  await setting('general.timeZone', TZ);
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
  const d = await addUser(
    t,
    tenant.id,
    [{ roleKey: 'doctor', scopeType: 'branch', scopeId: tenant.branchId }],
    {
      isPrescriber: true,
    },
  );
  doctor = { membershipId: d.membershipId, agent: d.agent };
  await ok(
    await api()
      .put(`/api/v1/doctors/${doctor.membershipId}/profile`)
      .send({
        registrationCouncil: 'State Medical Council',
        registrationNumber: `R${word()}`,
        departmentIds: [m.medicine.id],
      }),
    200,
    'profile',
  );
  const role = async (roleKey: string, scopeType = 'branch', scopeId = tenant.branchId) =>
    (await addUser(t, tenant.id, [{ roleKey, scopeType: scopeType as 'branch', scopeId }])).agent;
  nurse = await role('nurse', 'department', m.medicine.id);
  nurseOther = await role('nurse', 'department', m.surgery.id);
  supervisor = await role('nursing_supervisor', 'department', m.medicine.id);
  pharmacist = await role('pharmacist');
  reception = await role('receptionist');
  billing = await role('billing_executive');
  manager = await role('inventory_manager', 'hospital', tenant.hospitalId);

  // Beds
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
  m.ward = await create(api(), '/api/v1/wards', {
    branchId: tenant.branchId,
    departmentId: m.medicine.id,
    code: 'GW',
    name: 'General ward',
  });
  m.beds = [];
  for (const code of ['1', '2', '3', '4'])
    m.beds.push(await create(api(), '/api/v1/beds', { wardId: m.ward.id, code, categoryId: cat.id }));

  // Medicines and stock: two batches, the earlier expiry holds only four units (FEFO).
  const gst = await master('tax-codes', {
    code: `M${word()}`,
    name: 'GST 12%',
    rateBp: 1200,
    sacHsn: '3004',
  });
  m.para = await master('medicines', {
    genericName: `Paracetamol ${word()}`,
    dosageForm: 'tablet',
    strength: '500 mg',
    route: 'oral',
    schedule: 'none',
    taxCodeId: gst.id,
  });
  m.store = await create(manager, '/api/v1/stores', {
    branchId: tenant.branchId,
    code: 'IP-PH',
    name: 'IP pharmacy',
  });
  const vendor = await create(manager, '/api/v1/vendors', {
    code: `V${word()}`.toUpperCase().slice(0, 10),
    name: 'Distributor',
  });
  const line = (batchNo: string, quantity: number, days: number) => ({
    medicineId: m.para.id,
    batchNo,
    expiryDate: localDay(days),
    quantity,
    rateMinor: 700,
    taxRateBp: 1200,
    mrpMinor: 1120,
  });
  await create(manager, '/api/v1/goods-receipts', {
    storeId: m.store.id,
    vendorId: vendor.id,
    vendorInvoiceNo: `INV-${word()}`,
    vendorInvoiceDate: localDay(),
    lines: [line('EARLY', 4, 200), line('LATE', 50, 600)],
  });
});
afterAll(async () => t.close());

describe('AC-B1 frequencies and medication orders', () => {
  it('keeps the frequency master to master editors', async () => {
    expect(
      (
        await nurse
          .post('/api/v1/medication-frequencies')
          .send({ code: 'BD', name: 'Twice', times: ['09:00'] })
      ).status,
    ).toBe(403);
    m.bd = await create(api(), '/api/v1/medication-frequencies', {
      code: 'BD',
      name: 'Twice a day',
      times: ['21:00', '09:00', '09:00'],
    });
    expect(m.bd.times).toEqual(['09:00', '21:00']);
    m.od = await create(api(), '/api/v1/medication-frequencies', {
      code: 'HS',
      name: 'At night',
      times: ['22:00'],
    });
    const dup = await api()
      .post('/api/v1/medication-frequencies')
      .send({ code: 'bd', name: 'Dup', times: ['10:00'] });
    expect(dup.status).toBe(409);
    expect((await nurse.get('/api/v1/medication-frequencies')).body.data).toHaveLength(2);
  });

  it('lets doctors order scheduled and as-needed medicines, and change them by stop and replace', async () => {
    m.a = await admit(m.beds[0].id);
    const path = `/api/v1/admissions/${m.a.id}/medication-orders`;
    const scheduled = {
      medicineId: m.para.id,
      dose: '500 mg',
      route: 'oral',
      frequencyId: m.bd.id,
      startAt: localAt(localDay(), '08:30'),
      durationDays: 5,
    };
    expect((await nurse.post(path).send({ orders: [scheduled] })).status).toBe(403);
    const noIndication = await doctor.agent
      .post(path)
      .send({ orders: [{ medicineName: 'Ondansetron 4 mg', dose: '4 mg', route: 'iv', prn: true }] });
    expect(noIndication.status).toBe(422);
    const early = await doctor.agent
      .post(path)
      .send({ orders: [{ ...scheduled, startAt: localAt(localDay(-1), '08:00') }] });
    expect(codes(early)).toContain('before_admission');
    const set = await create(doctor.agent, path, {
      orders: [
        scheduled,
        { medicineName: 'Ondansetron 4 mg', dose: '4 mg', route: 'iv', prn: true, prnIndication: 'Vomiting' },
        { medicineId: m.para.id, dose: '1 g', route: 'oral', frequencyId: m.od.id },
      ],
    });
    [m.para1, m.prn, m.night] = set.data;
    expect(m.para1).toMatchObject({ status: 'active', medicineId: m.para.id, frequency: { code: 'BD' } });
    expect(m.para1.medicineName).toContain('Paracetamol');
    expect(Date.parse(m.para1.endAt) - Date.parse(m.para1.startAt)).toBe(5 * 86_400_000);
    expect(m.prn).toMatchObject({ prn: true, medicineId: null, prnIndication: 'Vomiting' });

    const changed = await create(
      doctor.agent,
      `/api/v1/medication-orders/${m.night.id}/change`,
      { medicineId: m.para.id, dose: '650 mg', route: 'oral', frequencyId: m.od.id, reason: 'Dose adjusted' },
      200,
    );
    expect(changed.stopped).toMatchObject({ status: 'stopped', stopReason: 'Dose adjusted' });
    expect(changed.order).toMatchObject({ status: 'active', dose: '650 mg', replacesOrderId: m.night.id });
    const again = await doctor.agent
      .post(`/api/v1/medication-orders/${m.night.id}/stop`)
      .send({ reason: 'Again' });
    expect(again.status).toBe(409);
    m.night2 = changed.order;

    // A frequency in use keeps its times: the schedule of existing orders never moves.
    const od = m.od;
    const retime = await api()
      .patch(`/api/v1/medication-frequencies/${od.id}`)
      .set(ifMatch(od.version))
      .send({ times: ['09:00'] });
    expect(retime.status).toBe(409);
    const rename = await api()
      .patch(`/api/v1/medication-frequencies/${od.id}`)
      .set(ifMatch(od.version))
      .send({ name: 'Once a day', times: od.times });
    expect(rename.status).toBe(200);
    const list = await ok(await nurse.get(path), 200, 'orders');
    expect(list.data).toHaveLength(4);
  });

  it('never edits or deletes an order in the database (NU-03)', async () => {
    await expect(
      withAdmin((c) => c.query(`UPDATE app.medication_orders SET dose = '2 g' WHERE id = $1`, [m.para1.id])),
    ).rejects.toThrow(/only change once/);
    await expect(
      withAdmin((c) => c.query(`DELETE FROM app.medication_orders WHERE id = $1`, [m.para1.id])),
    ).rejects.toThrow(/never deleted/);
  });
});

describe('AC-B2 MAR', () => {
  it('shows the schedule with overdue and upcoming doses', async () => {
    const r = await mar(m.a.id);
    const para = r.orders.find((o: Json) => o.order.id === m.para1.id);
    expect(para.doses.map((d: Json) => [d.scheduledAt, d.state])).toEqual([
      [localAt(localDay(), '09:00'), 'overdue'],
      [localAt(localDay(), '21:00'), 'upcoming'],
    ]);
    const stopped = r.orders.find((o: Json) => o.order.id === m.night.id);
    expect(stopped.doses).toEqual([]);
    expect(r.orders.find((o: Json) => o.order.id === m.prn.id).doses).toEqual([]);
  });

  it('records outcomes with reasons, flags late entries and corrects by marking in error', async () => {
    const path = `/api/v1/admissions/${m.a.id}/administrations`;
    const nine = localAt(localDay(), '09:00');
    expect(
      (
        await doctor.agent
          .post(path)
          .send({ orderId: m.para1.id, scheduledAt: nine, outcome: 'given', dose: '500 mg' })
      ).status,
    ).toBe(403);
    expect(
      (
        await nurseOther
          .post(path)
          .send({ orderId: m.para1.id, scheduledAt: nine, outcome: 'given', dose: '500 mg' })
      ).status,
    ).toBe(404);
    const noReason = await nurse
      .post(path)
      .send({ orderId: m.para1.id, scheduledAt: nine, outcome: 'omitted' });
    expect(noReason.status).toBe(422);
    const offSchedule = await nurse.post(path).send({
      orderId: m.para1.id,
      scheduledAt: localAt(localDay(), '10:00'),
      outcome: 'given',
      dose: '500 mg',
    });
    expect(codes(offSchedule)).toContain('not_scheduled');
    const noDose = await nurse.post(path).send({ orderId: m.para1.id, outcome: 'given', dose: '500 mg' });
    expect(codes(noDose)).toContain('required');
    const given = await create(nurse, path, {
      orderId: m.para1.id,
      scheduledAt: nine,
      outcome: 'given',
      dose: '500 mg',
      actualAt: localAt(localDay(), '09:05'),
    });
    expect(given.lateMinutes).toBeGreaterThan(60);
    expect(given.recordedBy.name).toBeTruthy();
    const dup = await nurse
      .post(path)
      .send({ orderId: m.para1.id, scheduledAt: nine, outcome: 'held', reason: 'NPO' });
    expect(dup.status).toBe(409);
    const err = await create(
      nurse,
      `/api/v1/administrations/${given.id}/error`,
      { reason: 'Wrong patient chart' },
      200,
    );
    expect(err.errorReason).toBe('Wrong patient chart');
    expect(
      (await nurse.post(`/api/v1/administrations/${given.id}/error`).send({ reason: 'Again' })).status,
    ).toBe(409);
    const held = await create(supervisor, path, {
      orderId: m.para1.id,
      scheduledAt: nine,
      outcome: 'held',
      reason: 'Nil by mouth',
    });
    expect(held.lateMinutes).toBeNull();
    const r = await mar(m.a.id);
    const para = r.orders.find((o: Json) => o.order.id === m.para1.id);
    expect(para.doses[0]).toMatchObject({ state: 'held', administrationId: held.id });
    expect(para.administrations).toHaveLength(2);
  });

  it('records as-needed doses only as given and while the order runs', async () => {
    const path = `/api/v1/admissions/${m.a.id}/administrations`;
    expect(
      (await nurse.post(path).send({ orderId: m.prn.id, outcome: 'refused', reason: 'Declined' })).status,
    ).toBe(422);
    const sched = await nurse
      .post(path)
      .send({ orderId: m.prn.id, scheduledAt: localAt(localDay(), '09:00'), outcome: 'given', dose: '4 mg' });
    expect(codes(sched)).toContain('prn');
    const prn = await create(nurse, path, { orderId: m.prn.id, outcome: 'given', dose: '4 mg' });
    expect(prn).toMatchObject({ scheduledAt: null, outcome: 'given', lateMinutes: null });
    const future = await nurse
      .post(path)
      .send({ orderId: m.prn.id, outcome: 'given', dose: '4 mg', actualAt: localAt(localDay(1), '09:00') });
    expect(codes(future)).toContain('future');
  });
});

describe('AC-B3 ward supply, charges and returns', () => {
  it('lists the pharmacy work and issues first expiry first out, charged at MRP', async () => {
    const queue = await ok(
      await pharmacist.get('/api/v1/ward-supply/queue').query({ branchId: tenant.branchId }),
      200,
      'queue',
    );
    const mine = queue.data.filter((x: Json) => x.admission.id === m.a.id).map((x: Json) => x.order.id);
    expect(mine).toEqual(expect.arrayContaining([m.para1.id, m.night2.id]));
    expect(mine).not.toContain(m.prn.id);
    expect(queue.data.find((x: Json) => x.admission.id === m.a.id).admission.bed.code).toBe('1');

    const path = `/api/v1/admissions/${m.a.id}/ward-supplies`;
    const lines = [{ orderId: m.para1.id, quantity: 6 }];
    expect((await nurse.post(path).send({ storeId: m.store.id, lines })).status).toBe(403);
    const byName = await pharmacist
      .post(path)
      .send({ storeId: m.store.id, lines: [{ orderId: m.prn.id, quantity: 1 }] });
    expect(codes(byName)).toContain('no_medicine');
    const tooMany = await pharmacist
      .post(path)
      .send({ storeId: m.store.id, lines: [{ orderId: m.para1.id, quantity: 500 }] });
    expect(codes(tooMany)).toContain('stock');
    m.supply = await create(pharmacist, path, { storeId: m.store.id, lines });
    expect(m.supply.number).toMatch(/\/WS\//);
    expect(m.supply.lines.map((l: Json) => [l.batch.batchNumber, l.quantity, l.chargeStatus])).toEqual([
      ['EARLY', 4, 'unbilled'],
      ['LATE', 2, 'unbilled'],
    ]);
    const stock = await stockOf(m.para.id);
    expect(stock.map((b: Json) => [b.batchNo, b.quantity]).sort()).toEqual([
      ['EARLY', 0],
      ['LATE', 48],
    ]);
    const enc = (await admission(m.a.id)).admission.encounter.id;
    const bill = await ok(await billing.get(`/api/v1/visits/${enc}/billing`), 200, 'billing');
    const meds = bill.charges.filter((c: Json) => c.origin === 'medicine' && c.status === 'unbilled');
    expect(meds).toHaveLength(2);
    for (const c of meds) {
      expect(c.service).toBeNull();
      expect(c.medicineId).toBe(m.para.id);
      expect(c.amountMinor + c.taxMinor).toBe(1120 * c.quantity);
      expect(c.unitPriceMinor).toBe(1120);
    }
    const orders = await ok(await nurse.get(`/api/v1/admissions/${m.a.id}/medication-orders`), 200, 'orders');
    expect(orders.data.find((o: Json) => o.id === m.para1.id).suppliedQuantity).toBe(6);
  });

  it('records the batch given from ward stock', async () => {
    const path = `/api/v1/admissions/${m.a.id}/administrations`;
    const other = await nurse
      .post(path)
      .send({ orderId: m.night2.id, outcome: 'given', dose: '650 mg', batchId: m.supply.lines[0].batch.id });
    expect(codes(other)).toContain('required');
    const wrong = await nurse
      .post(path)
      .send({ orderId: m.prn.id, outcome: 'given', dose: '4 mg', batchId: m.supply.lines[0].batch.id });
    expect(codes(wrong)).toContain('not_supplied');
  });

  it('returns unused units while unbilled, replacing the charge', async () => {
    const lineId = m.supply.lines[1].id;
    const over = await pharmacist
      .post(`/api/v1/ward-supply-lines/${lineId}/return`)
      .send({ quantity: 3, reason: 'Unused' });
    expect(codes(over)).toContain('too_many');
    const r = await create(
      pharmacist,
      `/api/v1/ward-supply-lines/${lineId}/return`,
      { quantity: 1, reason: 'Unused' },
      200,
    );
    const l = r.lines[1];
    expect(l).toMatchObject({ quantity: 2, returnedQuantity: 1, chargeStatus: 'unbilled' });
    expect(l.chargeId).not.toBe(m.supply.lines[1].chargeId);
    const all = await create(
      pharmacist,
      `/api/v1/ward-supply-lines/${lineId}/return`,
      { quantity: 1, reason: 'Unused' },
      200,
    );
    expect(all.lines[1]).toMatchObject({ returnedQuantity: 2, chargeId: null, chargeStatus: null });
    expect((await stockOf(m.para.id)).find((b: Json) => b.batchNo === 'LATE')?.quantity).toBe(50);
    const enc = (await admission(m.a.id)).admission.encounter.id;
    const bill = await ok(await billing.get(`/api/v1/visits/${enc}/billing`), 200, 'billing');
    expect(bill.charges.filter((c: Json) => c.origin === 'medicine' && c.status === 'unbilled')).toHaveLength(
      1,
    );
  });
});

describe('AC-B4 nursing charting and handover', () => {
  it('records intake and output with the 24-hour balance', async () => {
    const path = `/api/v1/admissions/${m.a.id}/intake-output`;
    expect(
      (await doctor.agent.post(path).send({ kind: 'intake', route: 'oral', volumeMl: 100 })).status,
    ).toBe(403);
    expect((await nurse.post(path).send({ kind: 'intake', route: 'urine', volumeMl: 100 })).status).toBe(422);
    await create(nurse, path, {
      kind: 'intake',
      route: 'oral',
      volumeMl: 500,
      actualAt: localAt(localDay(), '09:30'),
    });
    await create(nurse, path, { kind: 'intake', route: 'iv', volumeMl: 1000 });
    await create(nurse, path, { kind: 'output', route: 'urine', volumeMl: 800 });
    const wrong = await create(nurse, path, { kind: 'output', route: 'drain', volumeMl: 9000 });
    await create(nurse, `/api/v1/intake-output/${wrong.id}/error`, { reason: 'Wrong volume' }, 200);
    const io = await ok(await reception.get(path), 200, 'io');
    expect(io.data).toHaveLength(4);
    expect(io.balances[0]).toEqual({ date: localDay(), intakeMl: 1500, outputMl: 800, balanceMl: 700 });
    expect(io.data.find((e: Json) => e.volumeMl === 500).lateMinutes).toBeGreaterThan(60);
  });

  it('keeps nursing assessment, care plan and notes, never edited', async () => {
    const path = `/api/v1/admissions/${m.a.id}/nursing-notes`;
    expect((await doctor.agent.post(path).send({ kind: 'note', text: 'x' })).status).toBe(403);
    await create(nurse, path, { kind: 'assessment', text: 'Alert, oriented. Skin intact.' });
    await create(nurse, path, { kind: 'care_plan', text: 'Monitor temperature four-hourly.' });
    const n = await create(nurse, path, { kind: 'note', text: 'Slept well.' });
    const e = await create(nurse, `/api/v1/nursing-notes/${n.id}/error`, { reason: 'Wrong patient' }, 200);
    expect(e.errorBy.name).toBeTruthy();
    const list = await ok(await doctor.agent.get(path), 200, 'notes');
    expect(list.data.map((x: Json) => x.kind).sort()).toEqual(['assessment', 'care_plan', 'note']);
    await expect(
      withAdmin((c) => c.query(`UPDATE app.nursing_notes SET text = 'changed' WHERE id = $1`, [n.id])),
    ).rejects.toThrow(/only change once/);
  });

  it('writes shift handovers per ward', async () => {
    const path = `/api/v1/wards/${m.ward.id}/handovers`;
    expect(
      (await reception.post(path).send({ shiftDate: localDay(), shift: 'morning', note: 'x' })).status,
    ).toBe(403);
    expect(
      (await nurseOther.post(path).send({ shiftDate: localDay(), shift: 'morning', note: 'x' })).status,
    ).toBe(404);
    m.handover = await create(nurse, path, {
      shiftDate: localDay(),
      shift: 'morning',
      note: 'Bed 1 on IV fluids.',
    });
    expect(m.handover).toMatchObject({ shift: 'morning', wardId: m.ward.id });
    const list = await ok(await supervisor.get(path).query({ from: localDay() }), 200, 'handovers');
    expect(list.data).toHaveLength(1);
  });
});

describe('AC-B5 station board', () => {
  it('lists due doses and pending specimen collections per patient', async () => {
    const enc = (await admission(m.a.id)).admission.encounter.id;
    await create(doctor.agent, `/api/v1/visits/${enc}/orders`, { items: [{ serviceId: m.lab.id }] });
    m.b = await admit(m.beds[1].id);
    await create(doctor.agent, `/api/v1/admissions/${m.b.id}/medication-orders`, {
      orders: [
        {
          medicineId: m.para.id,
          dose: '500 mg',
          route: 'oral',
          frequencyId: m.bd.id,
          startAt: localAt(localDay(), '08:30'),
        },
      ],
    });
    const board = await ok(
      await nurse.get(`/api/v1/wards/${m.ward.id}/station`).query({ hoursAhead: 12 }),
      200,
      'station',
    );
    const a = board.patients.find((p: Json) => p.admission.id === m.a.id);
    const b = board.patients.find((p: Json) => p.admission.id === m.b.id);
    expect(a.bed.code).toBe('1');
    // The 09:00 dose is recorded; 21:00 (BD) and 22:00 (the changed night order) are to come.
    expect(a.tasks.map((x: Json) => [x.kind, x.kind === 'dose' ? x.at : null])).toEqual([
      ['collection', null],
      ['dose', localAt(localDay(), '21:00')],
      ['dose', localAt(localDay(), '22:00')],
    ]);
    expect(b.tasks.map((x: Json) => [x.at, x.overdue])).toEqual([
      [localAt(localDay(), '09:00'), true],
      [localAt(localDay(), '21:00'), false],
    ]);
    expect(board.handoversToday).toHaveLength(1);
    expect((await nurseOther.get(`/api/v1/wards/${m.ward.id}/station`)).status).toBe(404);
  });
});

describe('AC-B6 nursing and pharmacy clearances', () => {
  it('needs recorded doses, a handover and pharmacy reconciliation before discharge', async () => {
    // B has the 09:00 dose unrecorded.
    let d = await admission(m.b.id);
    await act(doctor.agent, `/api/v1/admissions/${m.b.id}/discharge/initiate`, d.admission.version, {
      type: 'normal',
    });
    d = await admission(m.b.id);
    expect(d.clearances.map((c: Json) => c.key)).toEqual(['summary', 'billing', 'nursing', 'pharmacy']);
    const nursing = d.clearances.find((c: Json) => c.key === 'nursing');
    expect(nursing.met).toBe(false);
    expect(nursing.detail).toContain('1 due dose is not recorded');
    expect(d.clearances.find((c: Json) => c.key === 'pharmacy')).toMatchObject({ met: true });
    // Cancelling is refused once medication was ordered (R14-12).
    const cancel = await reception
      .post(`/api/v1/admissions/${m.b.id}/cancel`)
      .set(ifMatch(d.admission.version))
      .send({ reason: 'Wrong patient' });
    expect(cancel.status).toBe(409);

    // A: doses recorded, handover written; the pharmacy must reconcile.
    d = await admission(m.a.id);
    await act(doctor.agent, `/api/v1/admissions/${m.a.id}/discharge/initiate`, d.admission.version, {
      type: 'normal',
    });
    d = await admission(m.a.id);
    expect(d.clearances.find((c: Json) => c.key === 'nursing')).toMatchObject({ met: true });
    expect(d.clearances.find((c: Json) => c.key === 'pharmacy')).toMatchObject({ met: false });
    expect((await nurse.post(`/api/v1/admissions/${m.a.id}/pharmacy-clearance`)).status).toBe(403);
    await create(pharmacist, `/api/v1/admissions/${m.a.id}/pharmacy-clearance`, {}, 200);
    expect((await pharmacist.post(`/api/v1/admissions/${m.a.id}/pharmacy-clearance`)).status).toBe(409);
    d = await admission(m.a.id);
    expect(d.clearances.find((c: Json) => c.key === 'pharmacy')).toMatchObject({ met: true });
    expect(d.events.map((e: Json) => e.kind)).toContain('pharmacy_cleared');
    // A new issue needs a new reconciliation.
    const more = await create(pharmacist, `/api/v1/admissions/${m.a.id}/ward-supplies`, {
      storeId: m.store.id,
      lines: [{ orderId: m.para1.id, quantity: 2 }],
    });
    d = await admission(m.a.id);
    expect(d.clearances.find((c: Json) => c.key === 'pharmacy')).toMatchObject({ met: false });
    await create(pharmacist, `/api/v1/admissions/${m.a.id}/pharmacy-clearance`, {}, 200);
    m.more = more;
  });

  it('bills medicines on the IPD bill, refuses returns once billed and stops orders at discharge', async () => {
    const enc = (await admission(m.a.id)).admission.encounter.id;
    const summary = await create(doctor.agent, `/api/v1/visits/${enc}/documents`, {
      kind: 'discharge_summary',
      content: { diagnosis: 'As recorded by the doctor', course: 'Uneventful' },
    });
    await act(doctor.agent, `/api/v1/clinical-documents/${summary.id}/sign`, summary.version);
    const bill = await create(billing, `/api/v1/admissions/${m.a.id}/bills`, {});
    const medLines = bill.lines.filter((l: Json) => l.description.includes('Paracetamol'));
    expect(medLines.length).toBeGreaterThan(0);
    for (const l of medLines) expect(l.amountMinor + l.taxMinor).toBe(1120 * l.quantity);
    const late = await pharmacist
      .post(`/api/v1/ward-supply-lines/${m.more.lines[0].id}/return`)
      .send({ quantity: 1, reason: 'Unused' });
    expect(late.status).toBe(409);
    await create(billing, `/api/v1/bills/${bill.id}/payments`, {
      amountMinor: bill.totalMinor,
      mode: 'cash',
    });
    let d = await admission(m.a.id);
    expect(d.clearances.every((c: Json) => c.met)).toBe(true);
    const done = await act(reception, `/api/v1/admissions/${m.a.id}/discharge/complete`, d.admission.version);
    expect(done.status).toBe('discharged');
    const orders = await ok(await nurse.get(`/api/v1/admissions/${m.a.id}/medication-orders`), 200, 'orders');
    const active = orders.data.filter((o: Json) => !o.stoppedAt);
    expect(active).toEqual([]);
    expect(orders.data.find((o: Json) => o.id === m.para1.id).stopReason).toBe('Patient discharged');
    const after = await nurse
      .post(`/api/v1/admissions/${m.a.id}/intake-output`)
      .send({ kind: 'intake', route: 'oral', volumeMl: 100 });
    expect(after.status).toBe(409);
    d = await admission(m.a.id);
    expect(d.admission.status).toBe('discharged');
  });
});

describe('AC-B7 permissions, isolation, entitlement and read-only', () => {
  it('keeps another tenant out', async () => {
    const o = t.tenant(other.id);
    expect((await o.get(`/api/v1/admissions/${m.b.id}/mar`)).status).toBe(404);
    expect((await o.get(`/api/v1/wards/${m.ward.id}/station`)).status).toBe(404);
    expect((await o.get('/api/v1/medication-frequencies')).body.data).toEqual([]);
  });

  it('needs the pharmacy module for ward supply', async () => {
    await withAdmin((c) =>
      c.query(
        `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by)
         VALUES (gen_random_uuid(), $1, 'feature.module.pharmacy', '{"enabled": false}', 'test', gen_random_uuid())`,
        [tenant.id],
      ),
    );
    try {
      const off = await pharmacist.get('/api/v1/ward-supply/queue').query({ branchId: tenant.branchId });
      expect(off.status).toBe(403);
      expect(off.body.type).toMatch(/entitlement-required/);
      // Nursing does not depend on pharmacy.
      expect((await nurse.get(`/api/v1/admissions/${m.b.id}/mar`)).status).toBe(200);
    } finally {
      await withAdmin((c) =>
        c.query(
          `UPDATE platform.entitlement_overrides SET revoked_at = now()
            WHERE tenant_id = $1 AND key = 'feature.module.pharmacy' AND revoked_at IS NULL`,
          [tenant.id],
        ),
      );
    }
  });

  it('keeps care going in read-only states', async () => {
    const redis = t.app.get<Redis>(REDIS);
    await redis.set(`subscription-status:${tenant.id}`, 'expired', 'EX', 60);
    try {
      await create(nurse, `/api/v1/admissions/${m.b.id}/administrations`, {
        orderId: (await ok(await nurse.get(`/api/v1/admissions/${m.b.id}/medication-orders`), 200, 'o'))
          .data[0].id,
        scheduledAt: localAt(localDay(), '09:00'),
        outcome: 'given',
        dose: '500 mg',
      });
      await create(nurse, `/api/v1/admissions/${m.b.id}/intake-output`, {
        kind: 'intake',
        route: 'oral',
        volumeMl: 200,
      });
      await create(nurse, `/api/v1/wards/${m.ward.id}/handovers`, {
        shiftDate: localDay(),
        shift: 'evening',
        note: 'Stable.',
      });
      const freq = await api()
        .post('/api/v1/medication-frequencies')
        .send({ code: 'TDS', name: 'Thrice', times: ['08:00'] });
      expect(freq.status).toBe(403);
    } finally {
      await redis.del(`subscription-status:${tenant.id}`);
    }
    const d = await admission(m.b.id);
    expect(d.clearances.find((c: Json) => c.key === 'nursing')).toMatchObject({ met: true });
  });

  it('registers medication orders and ward supplies for patient merge', () => {
    expect(t.app.get(PatientLinkRegistry).list()).toEqual(
      expect.arrayContaining(['medication_orders', 'ward_supplies']),
    );
  });
});
