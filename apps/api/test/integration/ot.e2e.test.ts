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
 * Phase 15B acceptance (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md, AC-B1…AC-B7). Surgeries are booked for
 * tomorrow in the branch's own time zone; times are recorded in the past.
 */

let t: TestApp;
let tenant: RegisteredTenant;
let other: RegisteredTenant;
const api = () => t.tenant(tenant.id);
const TZ = 'Asia/Kolkata';
const OFFSET = 330 * 60_000;
const localDay = (days = 0) => new Date(Date.now() + OFFSET + days * 86_400_000).toISOString().slice(0, 10);
const localAt = (day: string, time: string) =>
  new Date(Date.parse(`${day}T${time}:00Z`) - OFFSET).toISOString();
const TOMORROW = localDay(1);
const at = (time: string) => localAt(TOMORROW, time);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const word = () =>
  Array.from({ length: 7 }, (_, i) =>
    String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26)),
  ).join('');
const CODE = () => word().toUpperCase().slice(0, 8);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
type Doctor = { membershipId: string; agent: Agent };
let surgeon: Doctor;
let surgeon2: Doctor;
let anaesthetist: Doctor;
let nurse: Agent;
let nurseOther: Agent;
let coordinator: Agent;
let pharmacist: Agent;
let reception: Agent;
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
const tariff = (serviceId: string, amountMinor: number) =>
  create(api(), '/api/v1/tariffs', { serviceId, scopeType: 'organization', amountMinor });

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
async function doctorUser(): Promise<Doctor> {
  const d = await addUser(
    t,
    tenant.id,
    [{ roleKey: 'doctor', scopeType: 'branch', scopeId: tenant.branchId }],
    {
      isPrescriber: true,
    },
  );
  return { membershipId: d.membershipId, agent: d.agent };
}
async function visit() {
  const p = await create(api(), '/api/v1/patients', {
    branchId: tenant.branchId,
    name: `${word()} ${word()}`,
    sex: 'female',
    ageYears: 45,
  });
  return create(api(), '/api/v1/visits/direct', {
    branchId: tenant.branchId,
    patientId: p.id,
    departmentId: m.surgeryDept.id,
  });
}
const surgery = async (id: string, as: Agent = api()) =>
  ok(await as.get(`/api/v1/surgeries/${id}`), 200, 'surgery');
const request = (as: Agent, body: Json) =>
  as.post('/api/v1/surgeries').send({ side: 'right', urgency: 'elective', plannedMinutes: 90, ...body });
const schedule = async (id: string, body: Json, as: Agent = coordinator) => {
  const s = (await surgery(id)).surgery;
  return as.post(`/api/v1/surgeries/${id}/schedule`).set(ifMatch(s.version)).send(body);
};
const stockOf = async (medicineId: string) =>
  (
    await ok(
      await manager.get('/api/v1/stock').query({ storeId: m.store.id, medicineId, all: true }),
      200,
      'stock',
    )
  ).data[0].batches as Json[];
const chargesOf = async (visitId: string) =>
  (await ok(await api().get(`/api/v1/visits/${visitId}/billing`), 200, 'billing')).charges as Json[];

beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t, tenantInput());
  other = await registerTenant(t, tenantInput());
  await setting('general.timeZone', TZ);
  m.surgeryDept = await create(api(), '/api/v1/departments', {
    branchId: tenant.branchId,
    code: `SUR${CODE()}`.slice(0, 12),
    name: 'General surgery',
  });
  m.medicineDept = await create(api(), '/api/v1/departments', {
    branchId: tenant.branchId,
    code: `MED${CODE()}`.slice(0, 12),
    name: 'General medicine',
  });
  surgeon = await doctorUser();
  surgeon2 = await doctorUser();
  anaesthetist = await doctorUser();
  const role = async (roleKey: string, scopeType = 'branch', scopeId = tenant.branchId) =>
    (await addUser(t, tenant.id, [{ roleKey, scopeType: scopeType as 'branch', scopeId }])).agent;
  const nurseUser = await addUser(t, tenant.id, [
    { roleKey: 'nurse', scopeType: 'department', scopeId: m.surgeryDept.id },
  ]);
  nurse = nurseUser.agent;
  m.nurseId = nurseUser.membershipId;
  nurseOther = await role('nurse', 'department', m.medicineDept.id);
  coordinator = await role('ot_coordinator');
  pharmacist = await role('pharmacist');
  reception = await role('receptionist');
  manager = await role('inventory_manager', 'hospital', tenant.hospitalId);

  const cat = await master('service-categories', { code: `OT${word()}`, name: 'Operation theatre' });
  const service = (name: string, kind: string) =>
    master('services', { code: `S${CODE()}`, name, kind, categoryId: cat.id });
  m.procedure = await service('Laparoscopic cholecystectomy', 'procedure');
  m.theatreFee = await service('Major theatre charge', 'other');
  m.anaesthesiaFee = await service('General anaesthesia charge', 'other');
  m.package = await service('Cholecystectomy package', 'package');
  await tariff(m.procedure.id, 2_000_000);
  await tariff(m.theatreFee.id, 500_000);
  await tariff(m.anaesthesiaFee.id, 300_000);
  await tariff(m.package.id, 4_000_000);

  // Consumables from the item master and an OT store.
  const gst = await master('tax-codes', {
    code: `G${word()}`,
    name: 'GST 12%',
    rateBp: 1200,
    sacHsn: '9018',
  });
  const item = (name: string) =>
    master('medicines', {
      genericName: `${name} ${word()}`,
      dosageForm: 'other',
      schedule: 'none',
      taxCodeId: gst.id,
    });
  m.suture = await item('Suture');
  m.plate = await item('Bone plate');
  m.store = await create(manager, '/api/v1/stores', {
    branchId: tenant.branchId,
    code: 'OT-ST',
    name: 'OT store',
  });
  const vendor = await create(manager, '/api/v1/vendors', {
    code: `V${word()}`.toUpperCase().slice(0, 10),
    name: 'Surgical supplier',
  });
  const line = (medicineId: string, batchNo: string, quantity: number, days: number, mrpMinor: number) => ({
    medicineId,
    batchNo,
    expiryDate: localDay(days),
    quantity,
    rateMinor: Math.round(mrpMinor / 2),
    taxRateBp: 1200,
    mrpMinor,
  });
  await create(manager, '/api/v1/goods-receipts', {
    storeId: m.store.id,
    vendorId: vendor.id,
    vendorInvoiceNo: `INV-${word()}`,
    vendorInvoiceDate: localDay(),
    lines: [
      line(m.suture.id, 'S-EARLY', 2, 200, 11_200),
      line(m.suture.id, 'S-LATE', 20, 600, 11_200),
      line(m.plate.id, 'P-1', 3, 700, 1_120_000),
    ],
  });
});
afterAll(async () => t.close());

describe('AC-B1 theatres and checklist set-up', () => {
  it('lets set-up users add theatres per branch, refusing others and duplicate codes', async () => {
    expect(
      (await nurse.post('/api/v1/theatres').send({ branchId: tenant.branchId, code: 'OT1', name: 'X' }))
        .status,
    ).toBe(403);
    m.ot1 = await create(api(), '/api/v1/theatres', {
      branchId: tenant.branchId,
      code: 'OT1',
      name: 'Theatre 1',
      serviceId: m.theatreFee.id,
    });
    m.ot2 = await create(api(), '/api/v1/theatres', {
      branchId: tenant.branchId,
      code: 'OT2',
      name: 'Theatre 2',
    });
    expect(m.ot1.service).toMatchObject({ id: m.theatreFee.id, name: 'Major theatre charge' });
    const dup = await api()
      .post('/api/v1/theatres')
      .send({ branchId: tenant.branchId, code: 'ot1', name: 'Y' });
    expect(dup.status).toBe(409);
    const list = await ok(
      await nurse.get('/api/v1/theatres').query({ branchId: tenant.branchId }),
      200,
      'theatres',
    );
    expect(list.data.map((x: Json) => x.code)).toEqual(['OT1', 'OT2']);
  });

  it('keeps anaesthesia types and the checklist to the hospital, mandatory or optional', async () => {
    expect(
      (await coordinator.post('/api/v1/anaesthesia-types').send({ code: 'GA', name: 'General' })).status,
    ).toBe(403);
    m.ga = await create(api(), '/api/v1/anaesthesia-types', {
      code: 'GA',
      name: 'General anaesthesia',
      serviceId: m.anaesthesiaFee.id,
    });
    expect((await coordinator.post('/api/v1/ot-checklist-items').send({ label: 'X' })).status).toBe(403);
    m.site = await create(api(), '/api/v1/ot-checklist-items', { label: 'Site marked', sortOrder: 1 });
    m.fasting = await create(api(), '/api/v1/ot-checklist-items', {
      label: 'Fasting confirmed',
      sortOrder: 2,
    });
    m.blood = await create(api(), '/api/v1/ot-checklist-items', {
      label: 'Blood arranged',
      sortOrder: 3,
      isMandatory: false,
    });
    m.old = await create(api(), '/api/v1/ot-checklist-items', { label: 'Old item', sortOrder: 4 });
    const off = await ok(
      await api().patch(`/api/v1/ot-checklist-items/${m.old.id}`).set(ifMatch(m.old.version)).send({
        isActive: false,
      }),
      200,
      'deactivate',
    );
    expect(off.isActive).toBe(false);
    const list = await ok(await nurse.get('/api/v1/ot-checklist-items'), 200, 'items');
    expect(list.data.map((x: Json) => [x.label, x.isMandatory, x.isActive])).toEqual([
      ['Site marked', true, true],
      ['Fasting confirmed', true, true],
      ['Blood arranged', false, true],
      ['Old item', true, false],
    ]);
  });

  it('sets package rules on a service of kind package only', async () => {
    const path = `/api/v1/packages/${m.package.id}`;
    expect((await api().put(`/api/v1/packages/${m.procedure.id}`).send({ items: [] })).status).toBe(422);
    const self = await api()
      .put(path)
      .send({ items: [{ serviceId: m.package.id, quantity: 1 }] });
    expect(codes(self)).toContain('package');
    const set = await ok(
      await api()
        .put(path)
        .send({
          items: [
            { serviceId: m.procedure.id, quantity: 1 },
            { serviceId: m.anaesthesiaFee.id, quantity: null },
            { serviceId: m.theatreFee.id, quantity: 1 },
          ],
        }),
      200,
      'package',
    );
    expect(set.items).toHaveLength(3);
    // Replacing the list deactivates what is left out.
    const again = await ok(
      await api()
        .put(path)
        .send({
          items: [
            { serviceId: m.procedure.id, quantity: 1 },
            { serviceId: m.anaesthesiaFee.id, quantity: null },
          ],
        }),
      200,
      'package',
    );
    expect(again.items.map((i: Json) => [i.service.id, i.quantity]).sort()).toEqual(
      [
        [m.procedure.id, 1],
        [m.anaesthesiaFee.id, null],
      ].sort(),
    );
    expect((await coordinator.put(path).send({ items: [] })).status).toBe(403);
  });
});

describe('AC-B2 request, booking, conflicts, reschedule and cancel', () => {
  it('lets a surgeon request a surgery on an open visit', async () => {
    m.va = await visit();
    const base = {
      encounterId: m.va.id,
      procedureServiceId: m.procedure.id,
      surgeonId: surgeon.membershipId,
      anaesthetistId: anaesthetist.membershipId,
      anaesthesiaTypeId: m.ga.id,
    };
    expect((await request(reception, base)).status).toBe(403);
    expect((await request(nurse, base)).status).toBe(403);
    expect(codes(await request(surgeon.agent, { ...base, surgeonId: m.nurseId }))).toContain('not_found');
    expect(codes(await request(surgeon.agent, { ...base, procedureServiceId: m.package.id }))).toContain(
      'not_found',
    );
    expect((await request(surgeon.agent, { ...base, procedureServiceId: undefined })).status).toBe(422);
    const a = await ok(
      await request(surgeon.agent, { ...base, packageServiceId: m.package.id, notes: 'Gall stones' }),
      201,
      'request',
    );
    m.a = a.surgery;
    expect(m.a).toMatchObject({
      status: 'requested',
      procedureName: 'Laparoscopic cholecystectomy',
      surgeon: { id: surgeon.membershipId },
      anaesthesiaType: { id: m.ga.id },
      package: { id: m.package.id },
      checklist: { done: 0, total: 3, mandatoryOpen: 2 },
      theatre: null,
    });
    expect(m.a.number).toContain('/OT/');
    expect(a.events.map((e: Json) => e.kind)).toEqual(['requested']);

    m.vb = await visit();
    m.b = (
      await ok(
        await request(surgeon2.agent, {
          encounterId: m.vb.id,
          procedureName: 'Excision of lipoma',
          side: 'left',
          plannedMinutes: 60,
          surgeonId: surgeon2.membershipId,
          anaesthetistId: anaesthetist.membershipId,
        }),
        201,
        'request b',
      )
    ).surgery;
    expect(m.b.procedureService).toBeNull();
  });

  it('books theatres and refuses theatre, surgeon and anaesthetist overlaps (OT-02)', async () => {
    const booked = await ok(
      await schedule(m.a.id, { theatreId: m.ot1.id, start: at('09:00') }),
      200,
      'book a',
    );
    expect(booked.surgery).toMatchObject({ status: 'scheduled', theatre: { code: 'OT1' } });
    expect(Date.parse(booked.surgery.scheduledEnd) - Date.parse(booked.surgery.scheduledStart)).toBe(
      90 * 60_000,
    );
    // Same anaesthetist in another theatre.
    const anaes = await schedule(m.b.id, { theatreId: m.ot2.id, start: at('10:00') });
    expect(anaes.status).toBe(409);
    expect(anaes.body).toMatchObject({ code: 'slot_taken' });
    expect(anaes.body.detail).toContain('anaesthetist');
    // Same theatre.
    const room = await schedule(m.b.id, { theatreId: m.ot1.id, start: at('10:00') });
    expect(room.status).toBe(409);
    expect(room.body.detail).toContain('theatre');
    expect((await schedule(m.b.id, { theatreId: m.ot1.id, start: at('09:00') }, nurse)).status).toBe(403);
    // Back to back is fine.
    const b = await ok(await schedule(m.b.id, { theatreId: m.ot2.id, start: at('10:30') }), 200, 'book b');
    expect(b.surgery.status).toBe('scheduled');
    // The surgeon of A, in a third surgery overlapping A.
    m.vc = await visit();
    m.c = (
      await ok(
        await request(surgeon.agent, {
          encounterId: m.vc.id,
          procedureName: 'Hernia repair',
          surgeonId: surgeon.membershipId,
        }),
        201,
        'request c',
      )
    ).surgery;
    const busy = await schedule(m.c.id, { theatreId: m.ot2.id, start: at('09:30') });
    expect(busy.status).toBe(409);
    expect(busy.body.detail).toContain('surgeon');
  });

  it('refuses a doctor on leave', async () => {
    await withAdmin((c) =>
      c.query(
        `INSERT INTO app.doctor_leaves (id, tenant_id, membership_id, branch_id, kind, starts_at, ends_at, reason)
         VALUES (gen_random_uuid(), $1, $2, NULL, 'leave', $3, $4, 'Conference')`,
        [tenant.id, surgeon.membershipId, at('14:00'), at('18:00')],
      ),
    );
    const leave = await schedule(m.c.id, { theatreId: m.ot2.id, start: at('15:00') });
    expect(leave.status).toBe(409);
    expect(leave.body).toMatchObject({ code: 'on_leave' });
  });

  it('moves a booking only with a reason and keeps the slot only if a change still fits', async () => {
    const noReason = await schedule(m.a.id, { theatreId: m.ot1.id, start: at('08:00') });
    expect(codes(noReason)).toContain('required');
    const moved = await ok(
      await schedule(m.a.id, { theatreId: m.ot1.id, start: at('08:00'), reason: 'Earlier list start' }),
      200,
      'move',
    );
    expect(moved.events.at(-1)).toMatchObject({ kind: 'rescheduled', reason: 'Earlier list start' });
    // 08:00 + 200 minutes runs into B (10:30) with the same anaesthetist.
    const longer = await surgeon.agent
      .patch(`/api/v1/surgeries/${m.a.id}`)
      .set(ifMatch(moved.surgery.version))
      .send({ plannedMinutes: 200 });
    expect(longer.status).toBe(409);
    const fine = await ok(
      await surgeon.agent
        .patch(`/api/v1/surgeries/${m.a.id}`)
        .set(ifMatch(moved.surgery.version))
        .send({ plannedMinutes: 120 }),
      200,
      'update',
    );
    expect(Date.parse(fine.surgery.scheduledEnd) - Date.parse(fine.surgery.scheduledStart)).toBe(
      120 * 60_000,
    );
  });

  it('lists the OT day and cancels with a reason', async () => {
    const day = await ok(
      await nurse.get('/api/v1/surgeries').query({ branchId: tenant.branchId, date: TOMORROW }),
      200,
      'ot list',
    );
    expect(day.data.map((s: Json) => s.id)).toEqual([m.a.id, m.b.id]);
    const ot2 = await ok(
      await nurse
        .get('/api/v1/surgeries')
        .query({ branchId: tenant.branchId, date: TOMORROW, theatreId: m.ot2.id }),
      200,
      'ot list',
    );
    expect(ot2.data.map((s: Json) => s.id)).toEqual([m.b.id]);
    const today = await ok(
      await nurse.get('/api/v1/surgeries').query({ branchId: tenant.branchId, date: localDay() }),
      200,
      'ot list',
    );
    expect(today.data).toEqual([]);
    const c = (await surgery(m.c.id)).surgery;
    expect(
      (await coordinator.post(`/api/v1/surgeries/${m.c.id}/cancel`).set(ifMatch(c.version)).send({})).status,
    ).toBe(422);
    const cancelled = await act(coordinator, `/api/v1/surgeries/${m.c.id}/cancel`, c.version, {
      reason: 'Patient unfit for surgery',
    });
    expect(cancelled.surgery).toMatchObject({
      status: 'cancelled',
      cancelReason: 'Patient unfit for surgery',
    });
    expect((await schedule(m.c.id, { theatreId: m.ot2.id, start: at('16:00') })).status).toBe(409);
  });
});

describe('AC-B3 checklist and consent gate (OT-01)', () => {
  it('records checklist items once each, by OT staff of the visit', async () => {
    const path = `/api/v1/surgeries/${m.a.id}/checklist`;
    expect((await nurseOther.post(path).send({ itemId: m.site.id })).status).toBe(404);
    expect((await reception.post(path).send({ itemId: m.site.id })).status).toBe(403);
    expect(codes(await nurse.post(path).send({ itemId: m.old.id }))).toContain('not_found');
    const d = await create(nurse, path, { itemId: m.site.id, note: 'Right side marked' }, 200);
    expect(d.surgery.checklist).toEqual({ done: 1, total: 3, mandatoryOpen: 1 });
    expect(d.checklist.find((c: Json) => c.item.id === m.site.id).done).toMatchObject({
      note: 'Right side marked',
    });
    expect((await nurse.post(path).send({ itemId: m.site.id })).status).toBe(409);
  });

  it('refuses to start without consent and every mandatory item', async () => {
    const start = async () => {
      const s = (await surgery(m.a.id)).surgery;
      return nurse.post(`/api/v1/surgeries/${m.a.id}/start`).set(ifMatch(s.version)).send({});
    };
    const blocked = await start();
    expect(blocked.status).toBe(409);
    expect(blocked.body.detail).toContain('consent');
    expect(blocked.body.detail).toContain('Fasting confirmed');
    expect(
      codes(
        await nurse
          .post(`/api/v1/surgeries/${m.a.id}/consent`)
          .send({ documentId: '01900000-0000-7000-8000-000000000000' }),
      ),
    ).toContain('not_found');
    const consent = await create(
      nurse,
      `/api/v1/surgeries/${m.a.id}/consent`,
      { note: 'Signed form on file' },
      200,
    );
    expect(consent.surgery.consent).toMatchObject({ documentId: null });
    expect((await nurse.post(`/api/v1/surgeries/${m.a.id}/consent`).send({})).status).toBe(409);
    expect((await start()).body.detail).toContain('Fasting confirmed');
    await create(nurse, `/api/v1/surgeries/${m.a.id}/checklist`, { itemId: m.fasting.id }, 200);
    // The optional item is not needed.
    const started = await ok(await start(), 200, 'start');
    expect(started.surgery).toMatchObject({ status: 'in_progress', checklist: { mandatoryOpen: 0 } });
    expect(started.surgery.times.inTheatreAt).not.toBeNull();
    expect(
      (await nurse.post(`/api/v1/surgeries/${m.a.id}/checklist`).send({ itemId: m.blood.id })).status,
    ).toBe(409);
  });
});

describe('AC-B4 times, operation notes and anaesthesia records', () => {
  it('records times in order and not in the future', async () => {
    const s = (await surgery(m.a.id)).surgery;
    const path = `/api/v1/surgeries/${m.a.id}/times`;
    const wrong = await nurse
      .post(path)
      .set(ifMatch(s.version))
      .send({ inTheatreAt: ago(120), anaesthesiaStartAt: ago(100), incisionAt: ago(110) });
    expect(codes(wrong)).toContain('order');
    const future = await nurse
      .post(path)
      .set(ifMatch(s.version))
      .send({ inTheatreAt: ago(120), closureAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(codes(future)).toContain('future');
    const d = await act(nurse, path, s.version, {
      inTheatreAt: ago(120),
      anaesthesiaStartAt: ago(110),
      incisionAt: ago(100),
      closureAt: ago(40),
    });
    expect(d.surgery.times.closureAt).not.toBeNull();
    expect(d.events.at(-1).kind).toBe('times');
  });

  it('needs the out-of-theatre time and a signed operation note to complete', async () => {
    const s = (await surgery(m.a.id)).surgery;
    const early = await nurse.post(`/api/v1/surgeries/${m.a.id}/complete`).set(ifMatch(s.version)).send({});
    expect(early.status).toBe(409);
    expect(early.body.detail).toContain('out-of-theatre');
    expect(early.body.detail).toContain('operation note');
  });

  it('keeps one versioned operation note and anaesthesia record per surgery (OT-03)', async () => {
    const write = (as: Agent, kind: string, content: Json, visitId = m.va.id) =>
      as.post(`/api/v1/visits/${visitId}/documents`).send({ kind, content });
    expect((await write(nurse, 'operation_note', { surgeryId: m.a.id })).status).toBe(403);
    expect(codes(await write(surgeon.agent, 'operation_note', { surgeryId: m.a.id }, m.vb.id))).toContain(
      'not_found',
    );
    expect((await write(surgeon.agent, 'operation_note', { surgeryId: m.c.id }, m.vc.id)).status).toBe(409);
    const draft = await ok(await write(surgeon.agent, 'operation_note', { surgeryId: m.a.id }), 201, 'note');
    expect(draft.title).toContain(m.a.number);
    const twice = await write(surgeon2.agent, 'operation_note', { surgeryId: m.a.id });
    expect(twice.status).toBe(409);
    expect(twice.body).toMatchObject({ code: 'operation_note_exists' });
    const empty = await surgeon.agent
      .post(`/api/v1/clinical-documents/${draft.id}/sign`)
      .set(ifMatch(draft.version));
    expect(codes(empty)).toContain('empty');
    const filled = await ok(
      await surgeon.agent
        .patch(`/api/v1/clinical-documents/${draft.id}`)
        .set(ifMatch(draft.version))
        .send({
          content: {
            surgeryId: m.a.id,
            procedure: 'Laparoscopic cholecystectomy',
            findings: 'Distended gall bladder with stones',
          },
        }),
      200,
      'edit',
    );
    const signed = await ok(
      await surgeon.agent.post(`/api/v1/clinical-documents/${filled.id}/sign`).set(ifMatch(filled.version)),
      200,
      'sign',
    );
    const amended = await ok(
      await surgeon.agent
        .post(`/api/v1/clinical-documents/${signed.id}/amend`)
        .set(ifMatch(signed.version))
        .send({ reason: 'Specimen omitted', content: { ...signed.content, specimens: 'Gall bladder sent' } }),
      201,
      'amend',
    );
    expect(amended).toMatchObject({ versionNo: 2, documentId: signed.documentId, status: 'final' });
    const record = await ok(
      await write(anaesthetist.agent, 'anaesthesia_record', { surgeryId: m.a.id, technique: 'GA with ETT' }),
      201,
      'record',
    );
    const d = await surgery(m.a.id);
    expect(d.documents.map((x: Json) => [x.kind, x.status, x.versionNo])).toEqual([
      ['operation_note', 'final', 2],
      ['anaesthesia_record', 'draft', 1],
    ]);
    expect(d.documents[1].id).toBe(record.id);
  });
});

describe('AC-B5 consumables and implants', () => {
  it('issues first-expiry-first-out or a chosen batch, implants with serials, charged to the visit', async () => {
    const path = `/api/v1/surgeries/${m.a.id}/supplies`;
    const lines = [
      { medicineId: m.suture.id, quantity: 3 },
      { medicineId: m.plate.id, quantity: 1, isImplant: true, serialNumber: 'PL-0001' },
    ];
    expect((await nurse.post(path).send({ storeId: m.store.id, lines })).status).toBe(403);
    const noSerial = await pharmacist
      .post(path)
      .send({ storeId: m.store.id, lines: [{ medicineId: m.plate.id, quantity: 1, isImplant: true }] });
    expect(noSerial.status).toBe(422);
    const tooMany = await pharmacist
      .post(path)
      .send({ storeId: m.store.id, lines: [{ medicineId: m.suture.id, quantity: 500 }] });
    expect(codes(tooMany)).toContain('stock');
    const s = await create(pharmacist, path, { storeId: m.store.id, lines });
    m.supply = s;
    expect(s.number).toContain('/OTS/');
    expect(s.lines.map((l: Json) => [l.batch.batchNumber, l.quantity, l.isImplant, l.serialNumber])).toEqual([
      ['S-EARLY', 2, false, null],
      ['S-LATE', 1, false, null],
      ['P-1', 1, true, 'PL-0001'],
    ]);
    expect(s.lines.every((l: Json) => l.chargeStatus === 'unbilled')).toBe(true);
    const sutures = await stockOf(m.suture.id);
    expect(sutures.map((b: Json) => [b.batchNo, b.quantity])).toEqual(
      expect.arrayContaining([
        ['S-EARLY', 0],
        ['S-LATE', 19],
      ]),
    );
    const charges = await chargesOf(m.va.id);
    expect(charges.find((c: Json) => c.description.includes('serial PL-0001'))).toMatchObject({
      quantity: 1,
      status: 'unbilled',
    });
    // A chosen batch from the coordinator.
    const late = sutures.find((b: Json) => b.batchNo === 'S-LATE')!;
    const chosen = await create(coordinator, path, {
      storeId: m.store.id,
      lines: [{ medicineId: m.suture.id, quantity: 2, batchId: late.id }],
    });
    expect(chosen.lines[0].batch.batchNumber).toBe('S-LATE');
    const detail = await surgery(m.a.id);
    expect(detail.supplies).toHaveLength(2);
  });

  it('returns unused units while unbilled', async () => {
    const line = m.supply.lines[1];
    const tooMany = await pharmacist.post(`/api/v1/ot-supply-lines/${line.id}/return`).send({
      quantity: 2,
      reason: 'Not used',
    });
    expect(codes(tooMany)).toContain('too_many');
    const back = await create(
      pharmacist,
      `/api/v1/ot-supply-lines/${m.supply.lines[0].id}/return`,
      { quantity: 1, reason: 'Pack unopened' },
      200,
    );
    const l = back.lines[0];
    expect(l).toMatchObject({ returnedQuantity: 1, chargeStatus: 'unbilled' });
    expect(l.chargeId).not.toBe(m.supply.lines[0].chargeId);
    const early = (await stockOf(m.suture.id)).find((b: Json) => b.batchNo === 'S-EARLY')!;
    expect(early.quantity).toBe(1);
  });

  it('refuses to cancel a surgery holding consumables', async () => {
    const issued = await create(pharmacist, `/api/v1/surgeries/${m.b.id}/supplies`, {
      storeId: m.store.id,
      lines: [{ medicineId: m.suture.id, quantity: 1 }],
    });
    const b = (await surgery(m.b.id)).surgery;
    const refused = await coordinator
      .post(`/api/v1/surgeries/${m.b.id}/cancel`)
      .set(ifMatch(b.version))
      .send({ reason: 'Postponed' });
    expect(refused.status).toBe(409);
    await create(
      pharmacist,
      `/api/v1/ot-supply-lines/${issued.lines[0].id}/return`,
      { quantity: 1, reason: 'Surgery postponed' },
      200,
    );
    // B stays booked for AC-B6.
  });
});

describe('AC-B6 OT and package charges', () => {
  it('posts the package once, included services at zero and the excess at tariff', async () => {
    let s = (await surgery(m.a.id)).surgery;
    s = (await act(nurse, `/api/v1/surgeries/${m.a.id}/times`, s.version, { outOfTheatreAt: ago(30) }))
      .surgery;
    const done = await act(nurse, `/api/v1/surgeries/${m.a.id}/complete`, s.version, {
      charges: [
        { serviceId: m.theatreFee.id, role: 'theatre' },
        { serviceId: m.procedure.id, role: 'procedure', quantity: 2, doctorId: surgeon.membershipId },
        { serviceId: m.anaesthesiaFee.id, role: 'anaesthesia', doctorId: anaesthetist.membershipId },
      ],
    });
    expect(done.surgery.status).toBe('completed');
    const rows = done.charges.map((c: Json) => [c.role, c.inPackage, c.quantity, c.amountMinor]);
    expect(rows).toEqual([
      ['package', false, 1, 4_000_000],
      ['theatre', false, 1, 500_000],
      ['procedure', true, 1, 0],
      ['procedure', false, 1, 2_000_000],
      ['anaesthesia', true, 1, 0],
    ]);
    expect(done.charges[2].description).toContain('in package Cholecystectomy package');
    const visitCharges = await chargesOf(m.va.id);
    const anaesthesia = visitCharges.find((c: Json) => c.id === done.charges[4].chargeId);
    expect(anaesthesia).toMatchObject({ amountMinor: 0 });
  });

  it('keeps a completed surgery final', async () => {
    const s = (await surgery(m.a.id)).surgery;
    expect(
      (await surgeon.agent.patch(`/api/v1/surgeries/${m.a.id}`).set(ifMatch(s.version)).send({ notes: 'x' }))
        .status,
    ).toBe(409);
    expect(
      (
        await nurse
          .post(`/api/v1/surgeries/${m.a.id}/times`)
          .set(ifMatch(s.version))
          .send({ closureAt: ago(50) })
      ).status,
    ).toBe(409);
    await expect(
      withAdmin((c) => c.query(`UPDATE app.surgeries SET notes = 'x' WHERE id = $1`, [m.a.id])),
    ).rejects.toThrow();
  });

  it('charges at tariff without a package', async () => {
    // B: checklist, consent, start, note, times, complete.
    for (const item of [m.site, m.fasting])
      await create(nurse, `/api/v1/surgeries/${m.b.id}/checklist`, { itemId: item.id }, 200);
    await create(nurse, `/api/v1/surgeries/${m.b.id}/consent`, {}, 200);
    let s = (await surgery(m.b.id)).surgery;
    s = (await act(nurse, `/api/v1/surgeries/${m.b.id}/start`, s.version)).surgery;
    const note = await create(surgeon2.agent, `/api/v1/visits/${m.vb.id}/documents`, {
      kind: 'operation_note',
      content: { surgeryId: m.b.id, procedure: 'Excision of lipoma' },
    });
    await ok(
      await surgeon2.agent.post(`/api/v1/clinical-documents/${note.id}/sign`).set(ifMatch(note.version)),
      200,
      'sign',
    );
    s = (
      await act(nurse, `/api/v1/surgeries/${m.b.id}/times`, s.version, {
        outOfTheatreAt: new Date().toISOString(),
      })
    ).surgery;
    const done = await act(nurse, `/api/v1/surgeries/${m.b.id}/complete`, s.version, {
      charges: [{ serviceId: m.anaesthesiaFee.id, role: 'anaesthesia', doctorId: anaesthetist.membershipId }],
    });
    expect(done.charges.map((c: Json) => [c.role, c.inPackage, c.amountMinor])).toEqual([
      ['anaesthesia', false, 300_000],
    ]);
  });
});

describe('AC-B7 register, permissions, isolation, entitlement, read-only and merge', () => {
  it('reports the OT register as JSON and CSV', async () => {
    const q = { branchId: tenant.branchId, from: localDay(-1), to: TOMORROW };
    const r = await ok(await nurse.get('/api/v1/surgeries/register').query(q), 200, 'register');
    const a = r.rows.find((x: Json) => x.id === m.a.id);
    expect(a).toMatchObject({
      status: 'completed',
      surgeon: 'Staff Person',
      anaesthesia: 'General anaesthesia',
    });
    expect(a.minutes).toBe(90);
    expect(r.rows.find((x: Json) => x.id === m.c.id)).toBeUndefined();
    const csv = await nurse.get('/api/v1/surgeries/register').query({ ...q, format: 'csv' });
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('"Number","Date","Patient"');
    expect(csv.text).toContain(m.a.number);
    expect((await reception.get('/api/v1/surgeries/register').query(q)).status).toBe(403);
  });

  it('keeps tenants apart', async () => {
    const o = t.tenant(other.id);
    expect((await o.get(`/api/v1/surgeries/${m.a.id}`)).status).toBe(404);
    expect((await o.get('/api/v1/ot-checklist-items')).body.data).toEqual([]);
    expect((await o.get('/api/v1/anaesthesia-types')).body.data).toEqual([]);
    const lines = [{ medicineId: m.suture.id, quantity: 1 }];
    expect(
      (await o.post(`/api/v1/surgeries/${m.a.id}/supplies`).send({ storeId: m.store.id, lines })).status,
    ).toBe(404);
  });

  it('continues OT work in a read-only subscription but refuses set-up', async () => {
    const redis = t.app.get<Redis>(REDIS);
    const v = await visit();
    await redis.set(`subscription-status:${tenant.id}`, 'expired', 'EX', 60);
    try {
      const d = await ok(
        await request(surgeon.agent, {
          encounterId: v.id,
          procedureName: 'Appendicectomy',
          urgency: 'emergency',
          surgeonId: surgeon.membershipId,
        }),
        201,
        'request',
      );
      m.d = d.surgery;
      await ok(await schedule(m.d.id, { theatreId: m.ot2.id, start: at('12:00') }), 200, 'book');
      await create(nurse, `/api/v1/surgeries/${m.d.id}/checklist`, { itemId: m.site.id }, 200);
      expect(
        (await api().post('/api/v1/theatres').send({ branchId: tenant.branchId, code: 'OT9', name: 'Late' }))
          .status,
      ).toBe(403);
    } finally {
      await redis.del(`subscription-status:${tenant.id}`);
    }
  });

  it('turns the module off by entitlement', async () => {
    await withAdmin((c) =>
      c.query(
        `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by)
         VALUES (gen_random_uuid(), $1, 'feature.module.ot', '{"enabled": false}', 'test', gen_random_uuid())`,
        [tenant.id],
      ),
    );
    try {
      const off = await nurse.get('/api/v1/surgeries').query({ branchId: tenant.branchId });
      expect(off.status).toBe(403);
      expect(off.body.type).toMatch(/entitlement-required/);
    } finally {
      await withAdmin((c) =>
        c.query(
          `UPDATE platform.entitlement_overrides SET revoked_at = now()
            WHERE tenant_id = $1 AND key = 'feature.module.ot' AND revoked_at IS NULL`,
          [tenant.id],
        ),
      );
    }
  });

  it('moves surgeries and consumable issues with a merged patient', async () => {
    expect(t.app.get(PatientLinkRegistry).list()).toEqual(
      expect.arrayContaining(['surgeries', 'ot_supplies']),
    );
    const survivor = await create(api(), '/api/v1/patients', {
      branchId: tenant.branchId,
      name: `${word()} ${word()}`,
      sex: 'female',
      ageYears: 45,
    });
    await ok(
      await api()
        .post('/api/v1/patient-merges')
        .send({ survivorId: survivor.id, mergedId: m.a.patient.id, reason: 'Duplicate registration' }),
      201,
      'merge',
    );
    const d = await surgery(m.a.id);
    expect(d.surgery.patient.id).toBe(survivor.id);
  });
});
