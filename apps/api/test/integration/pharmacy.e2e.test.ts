import type Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
 * Phase 13B acceptance (docs/phases/PHASE_13_BILLING_PHARMACY.md, AC-B1…AC-B6). The branch time zone is chosen so
 * that local time is about noon when the run starts, so "today" holds for the whole run.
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
interface Staff {
  membershipId: string;
  agent: Agent;
}
let doctor: Staff;
let reception: Agent;
let pharmacist: Agent;
let manager: Agent;
let keeper: Agent;
let officer: Agent;
let store: Json;
let vendor: Json;
const m: Json = {};

async function ok(res: { status: number; body: unknown }, status: number, what: string) {
  if (res.status !== status) throw new Error(`${what} ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as Json;
}
const create = async (as: Agent, path: string, body: Record<string, unknown> = {}, status = 201) =>
  ok(await as.post(path).send(body), status, path);
const master = (resource: string, body: Record<string, unknown>) =>
  create(api(), `/api/v1/masters/${resource}`, body);
const code = (e: { body: Json }) => e.body.errors?.map((x: Json) => x.code) ?? [e.body.code ?? e.body.type];

async function setting(key: string, value: unknown, scope = { scopeType: 'branch', scopeId: '' }) {
  const s = { ...scope, scopeId: scope.scopeId || tenant.branchId };
  const current = await api().get('/api/v1/settings').query(s);
  const existing = current.body.data?.find(
    (x: { key: string; source: string }) => x.key === key && x.source === s.scopeType,
  );
  const req = api().put(`/api/v1/settings/${key}`);
  if (existing) req.set(ifMatch(existing.overrideVersion));
  await ok(await req.send({ ...s, value }), 200, `setting ${key}`);
}

const stock = async (medicineId: string) =>
  (await ok(await api().get('/api/v1/stock').query({ storeId: store.id, medicineId }), 200, 'stock'))
    .data[0] as Json | undefined;

/** Receives a direct goods receipt of one or more lines. */
async function receive(lines: Json[], invoice = `INV-${word()}`) {
  return create(manager, '/api/v1/goods-receipts', {
    storeId: store.id,
    vendorId: vendor.id,
    vendorInvoiceNo: invoice,
    vendorInvoiceDate: localDay(),
    lines,
  });
}
const line = (medicineId: string, batchNo: string, quantity: number, extra: Json = {}) => ({
  medicineId,
  batchNo,
  expiryDate: localDay(400),
  quantity,
  rateMinor: 700,
  taxRateBp: 1200,
  mrpMinor: 1120,
  ...extra,
});
const sell = (as: Agent, body: Json) =>
  as.post('/api/v1/pharmacy/sales').send({ storeId: store.id, ...body });

async function patient() {
  return create(api(), '/api/v1/patients', {
    branchId: tenant.branchId,
    name: `${word()} ${word()}`,
    sex: 'male',
    ageYears: 35,
  });
}

/** A walk-in visit with a signed prescription. */
async function prescribe(items: Json[]) {
  const p = await patient();
  const w = await create(reception, '/api/v1/queue/walk-in', {
    branchId: tenant.branchId,
    doctorId: doctor.membershipId,
    patientId: p.id,
  });
  const v = await ok(await api().get(`/api/v1/visits/${w.encounterId}`), 200, 'visit');
  await ok(await doctor.agent.post(`/api/v1/visits/${v.id}/start`).set(ifMatch(v.version)), 200, 'start');
  const d = await create(doctor.agent, `/api/v1/visits/${v.id}/documents`, {
    kind: 'prescription',
    content: { items },
  });
  const s = await ok(
    await doctor.agent.post(`/api/v1/clinical-documents/${d.id}/sign`).set(ifMatch(d.version)).send({}),
    200,
    'sign',
  );
  return { id: s.id as string, patientId: p.id as string, encounterId: v.id as string };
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
  const d = await addUser(
    t,
    tenant.id,
    [{ roleKey: 'doctor', scopeType: 'branch', scopeId: tenant.branchId }],
    {
      isPrescriber: true,
    },
  );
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
          validFrom: localDay(-1),
        })),
      }),
    200,
    'availability',
  );
  doctor = { membershipId: d.membershipId, agent: d.agent };
  const role = async (roleKey: string, scopeType: 'branch' | 'hospital' = 'branch') =>
    (
      await addUser(t, tenant.id, [
        { roleKey, scopeType, scopeId: scopeType === 'branch' ? tenant.branchId : tenant.hospitalId },
      ])
    ).agent;
  reception = await role('receptionist');
  pharmacist = await role('pharmacist');
  manager = await role('inventory_manager', 'hospital');
  keeper = await role('store_keeper');
  officer = await role('purchase_officer', 'hospital');

  m.gst12 = await master('tax-codes', { code: `M${word()}`, name: 'GST 12%', rateBp: 1200, sacHsn: '3004' });
  const med = (genericName: string, schedule = 'none', form = 'tablet') =>
    master('medicines', {
      genericName: `${genericName} ${word()}`,
      dosageForm: form,
      strength: '500 mg',
      route: 'oral',
      schedule,
      taxCodeId: m.gst12.id,
    });
  m.para = await med('Paracetamol');
  m.cetri = await med('Cetirizine');
  m.amox = await med('Amoxicillin', 'H', 'capsule');
  m.azith = await med('Azithromycin', 'H1');
  m.morph = await med('Morphine', 'narcotic');
  m.ors = await med('ORS', 'none', 'powder');

  store = await create(manager, '/api/v1/stores', {
    branchId: tenant.branchId,
    code: 'MAIN-PH',
    name: 'Main pharmacy',
  });
  vendor = await create(manager, '/api/v1/vendors', {
    code: `V${word()}`.toUpperCase().slice(0, 10),
    name: 'City Pharma Distributors',
    gstin: '29ABCDE1234F1Z5',
    drugLicence: 'KA-20B-12345',
  });
});
afterAll(async () => t.close());

describe('AC-B1 stores, vendors, purchase orders, goods receipts and purchase returns', () => {
  it('keeps stores, vendors and reorder levels to their permission holders', async () => {
    expect(
      (await pharmacist.post('/api/v1/stores').send({ branchId: tenant.branchId, code: 'X1', name: 'X' }))
        .status,
    ).toBe(403);
    const dup = await manager
      .post('/api/v1/stores')
      .send({ branchId: tenant.branchId, code: 'main-ph', name: 'Again' });
    expect(dup.status).toBe(409);
    expect((await pharmacist.get('/api/v1/stores')).body.data.map((s: Json) => s.code)).toContain('MAIN-PH');
    expect((await reception.get('/api/v1/stores')).status).toBe(403);
    await ok(
      await manager
        .put('/api/v1/reorder-levels')
        .send({ storeId: store.id, medicineId: m.ors.id, reorderLevel: 20 }),
      200,
      'reorder',
    );
    const bad = await manager.post('/api/v1/vendors').send({ code: 'BADGST', name: 'Bad', gstin: '123' });
    expect(bad.status).toBe(422);
  });

  it('raises, approves and receives a purchase order in parts, with batches and a return to the vendor', async () => {
    const po = await create(officer, '/api/v1/purchase-orders', {
      storeId: store.id,
      vendorId: vendor.id,
      lines: [
        { medicineId: m.ors.id, quantity: 30, rateMinor: 1000, taxRateBp: 1200 },
        { medicineId: m.cetri.id, quantity: 10, rateMinor: 500, taxRateBp: 1200 },
      ],
    });
    expect(po).toMatchObject({ status: 'draft', totalMinor: 30000 + 3600 + 5000 + 600 });
    expect((await officer.get(`/api/v1/purchase-orders/${po.id}/pdf`)).status).toBe(409);
    const sub = await ok(
      await officer.post(`/api/v1/purchase-orders/${po.id}/submit`).set(ifMatch(po.version)),
      200,
      'submit',
    );
    expect(
      (await officer.post(`/api/v1/purchase-orders/${po.id}/approve`).set(ifMatch(sub.version))).status,
    ).toBe(403);
    // Not before approval.
    const early = await manager.post('/api/v1/goods-receipts').send({
      storeId: store.id,
      vendorId: vendor.id,
      purchaseOrderId: po.id,
      vendorInvoiceNo: `E-${word()}`,
      vendorInvoiceDate: localDay(),
      lines: [{ ...line(m.ors.id, 'ORS1', 10), poLineNo: 1 }],
    });
    expect(early.status).toBe(409);
    const appr = await ok(
      await manager.post(`/api/v1/purchase-orders/${po.id}/approve`).set(ifMatch(sub.version)),
      200,
      'approve',
    );
    expect(appr.status).toBe('approved');
    const pdf = await manager.get(`/api/v1/purchase-orders/${po.id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');

    const grnBody = (lines: Json[], invoice: string) => ({
      storeId: store.id,
      vendorId: vendor.id,
      purchaseOrderId: po.id,
      vendorInvoiceNo: invoice,
      vendorInvoiceDate: localDay(),
      lines,
    });
    const over = await keeper
      .post('/api/v1/goods-receipts')
      .send(grnBody([{ ...line(m.ors.id, 'ORS1', 31), poLineNo: 1 }], 'A-1'));
    expect(code(over)).toContain('over_order');
    const g1 = await create(
      keeper,
      '/api/v1/goods-receipts',
      grnBody(
        [
          {
            ...line(m.ors.id, 'ORS1', 20, { freeQuantity: 2, rateMinor: 1000, mrpMinor: 2000 }),
            poLineNo: 1,
          },
        ],
        'A-1',
      ),
    );
    expect(g1).toMatchObject({ subtotalMinor: 20000, taxMinor: 2400, totalMinor: 22400 });
    expect((await ok(await api().get(`/api/v1/purchase-orders/${po.id}`), 200, 'po')).status).toBe(
      'partly_received',
    );
    expect((await stock(m.ors.id))!.onHand).toBe(22);

    const dupInvoice = await keeper
      .post('/api/v1/goods-receipts')
      .send(grnBody([{ ...line(m.ors.id, 'ORS1', 1), poLineNo: 1 }], 'a-1'));
    expect(dupInvoice.status).toBe(409);
    const differs = await keeper
      .post('/api/v1/goods-receipts')
      .send(grnBody([{ ...line(m.ors.id, 'ors1', 5, { mrpMinor: 2500 }), poLineNo: 1 }], 'A-2'));
    expect(code(differs)).toContain('batch_differs');
    const expired = await keeper
      .post('/api/v1/goods-receipts')
      .send(grnBody([{ ...line(m.ors.id, 'ORS9', 5, { expiryDate: localDay() }), poLineNo: 1 }], 'A-2'));
    expect(code(expired)).toContain('expired');

    await create(
      keeper,
      '/api/v1/goods-receipts',
      grnBody(
        [
          { ...line(m.ors.id, 'ors1', 10, { rateMinor: 1000, mrpMinor: 2000 }), poLineNo: 1 },
          { ...line(m.cetri.id, 'CT1', 10, { rateMinor: 500, mrpMinor: 900 }), poLineNo: 2 },
        ],
        'A-2',
      ),
    );
    const closed = await ok(await api().get(`/api/v1/purchase-orders/${po.id}`), 200, 'po');
    expect(closed.status).toBe('closed');
    expect(closed.lines.map((l: Json) => l.receivedQuantity)).toEqual([30, 10]);
    const ors = (await stock(m.ors.id))!;
    expect(ors.batches).toHaveLength(1);
    expect(ors.onHand).toBe(32);

    const ret = await create(keeper, '/api/v1/purchase-returns', {
      storeId: store.id,
      vendorId: vendor.id,
      goodsReceiptId: g1.id,
      reason: 'Leaking sachets',
      lines: [{ batchId: ors.batches[0].id, quantity: 2 }],
    });
    expect(ret).toMatchObject({ subtotalMinor: 2000, taxMinor: 240, totalMinor: 2240 });
    expect((await stock(m.ors.id))!.onHand).toBe(30);
    const tooMany = await keeper.post('/api/v1/purchase-returns').send({
      storeId: store.id,
      vendorId: vendor.id,
      reason: 'Too many',
      lines: [{ batchId: ors.batches[0].id, quantity: 31 }],
    });
    expect(code(tooMany)).toContain('over_stock');
  });

  it('refuses self-approval when the setting is off', async () => {
    await setting('purchase.allowSelfApproval', false, { scopeType: 'hospital', scopeId: tenant.hospitalId });
    try {
      const po = await create(manager, '/api/v1/purchase-orders', {
        storeId: store.id,
        vendorId: vendor.id,
        lines: [{ medicineId: m.ors.id, quantity: 5, rateMinor: 1000 }],
      });
      const sub = await ok(
        await manager.post(`/api/v1/purchase-orders/${po.id}/submit`).set(ifMatch(po.version)),
        200,
        'submit',
      );
      expect(
        (await manager.post(`/api/v1/purchase-orders/${po.id}/approve`).set(ifMatch(sub.version))).status,
      ).toBe(409);
      await ok(
        await api().post(`/api/v1/purchase-orders/${po.id}/approve`).set(ifMatch(sub.version)),
        200,
        'owner approves',
      );
      const cur = await ok(await api().get(`/api/v1/purchase-orders/${po.id}`), 200, 'po');
      const c = await ok(
        await manager
          .post(`/api/v1/purchase-orders/${po.id}/cancel`)
          .set(ifMatch(cur.version))
          .send({ reason: 'Vendor out of stock' }),
        200,
        'cancel',
      );
      expect(c.status).toBe('cancelled');
    } finally {
      await setting('purchase.allowSelfApproval', true, {
        scopeType: 'hospital',
        scopeId: tenant.hospitalId,
      });
    }
  });
});

describe('AC-B2 dispensing from the queue', () => {
  it('dispenses first-expiry-first-out, partly, with substitutes and excess only with reasons', async () => {
    await receive([
      line(m.para.id, 'PLATE', 50, { expiryDate: localDay(500) }),
      line(m.para.id, 'PEARLY', 6, { expiryDate: localDay(200) }),
      line(m.amox.id, 'AM1', 30, { mrpMinor: 1500, rateMinor: 900 }),
    ]);
    const rx = await prescribe([
      { medicineId: m.para.id, genericName: 'Paracetamol', dose: '1 tablet', quantity: '10 tablets' },
      { medicineId: m.amox.id, genericName: 'Amoxicillin', dose: '1 capsule', quantity: '6' },
    ]);
    const q = await ok(
      await pharmacist.get('/api/v1/pharmacy/queue').query({ branchId: tenant.branchId }),
      200,
      'queue',
    );
    expect(q.data.find((x: Json) => x.prescriptionId === rx.id)).toMatchObject({
      status: 'new',
      items: 2,
      pending: 2,
    });
    const view = await ok(
      await pharmacist.get(`/api/v1/pharmacy/prescriptions/${rx.id}`).query({ storeId: store.id }),
      200,
      'view',
    );
    expect(view.lines.map((l: Json) => [l.prescribedUnits, l.dispensedUnits, l.available])).toEqual([
      [10, 0, 56],
      [6, 0, 30],
    ]);

    // Partial: 8 paracetamol take the 6 that expire first, then 2 from the later batch.
    const b1 = await ok(
      await sell(pharmacist, {
        prescriptionId: rx.id,
        lines: [{ medicineId: m.para.id, quantity: 8, prescriptionItem: 0 }],
      }),
      201,
      'sale',
    );
    expect(b1).toMatchObject({
      kind: 'pharmacy',
      prescriptionId: rx.id,
      encounterId: rx.encounterId,
      customer: null,
    });
    expect(b1.patient.id).toBe(rx.patientId);
    expect(b1.number).toMatch(/\/PH\//);
    expect(b1.lines.map((l: Json) => [l.batch.batchNo, l.quantity])).toEqual([
      ['PEARLY', 6],
      ['PLATE', 2],
    ]);
    // MRP ₹11.20 a unit, tax included at 12%: 8 units = ₹89.60 = ₹80.00 + ₹9.60.
    expect(b1).toMatchObject({ subtotalMinor: 8000, taxMinor: 960, totalMinor: 8960 });
    const q2 = await ok(
      await pharmacist.get('/api/v1/pharmacy/queue').query({ branchId: tenant.branchId }),
      200,
      'queue',
    );
    expect(q2.data.find((x: Json) => x.prescriptionId === rx.id)).toMatchObject({
      status: 'partly_dispensed',
      pending: 2,
    });

    const excess = await sell(pharmacist, {
      prescriptionId: rx.id,
      lines: [{ medicineId: m.para.id, quantity: 3, prescriptionItem: 0 }],
    });
    expect(code(excess)).toContain('excess');
    const sub = await sell(pharmacist, {
      prescriptionId: rx.id,
      lines: [{ medicineId: m.cetri.id, quantity: 6, prescriptionItem: 1 }],
    });
    expect(code(sub)).toContain('substitute');
    const b2 = await ok(
      await sell(pharmacist, {
        prescriptionId: rx.id,
        lines: [
          { medicineId: m.para.id, quantity: 2, prescriptionItem: 0 },
          {
            medicineId: m.cetri.id,
            quantity: 6,
            prescriptionItem: 1,
            substituteReason: 'Prescribed brand out of stock',
          },
        ],
      }),
      201,
      'sale 2',
    );
    expect(b2.lines.map((l: Json) => l.substituteReason)).toEqual([null, 'Prescribed brand out of stock']);
    const paid = await ok(
      await pharmacist
        .post(`/api/v1/bills/${b2.id}/payments`)
        .send({ amountMinor: b2.totalMinor, mode: 'cash' }),
      201,
      'pay',
    );
    expect(paid.status).toBe('paid');
    const q3 = await ok(
      await pharmacist.get('/api/v1/pharmacy/queue').query({ branchId: tenant.branchId }),
      200,
      'queue',
    );
    expect(q3.data.find((x: Json) => x.prescriptionId === rx.id)).toBeUndefined();
    const done = await ok(
      await pharmacist.get(`/api/v1/pharmacy/prescriptions/${rx.id}`).query({ storeId: store.id }),
      200,
      'view',
    );
    expect(done.lines.map((l: Json) => l.dispensedUnits)).toEqual([10, 6]);
    expect(done.bills).toHaveLength(2);
    // Visit billing keeps to OPD bills.
    const vb = await ok(await api().get(`/api/v1/visits/${rx.encounterId}/billing`), 200, 'visit billing');
    expect(vb.bills).toHaveLength(0);
  });

  it('closes a prescription with the rest not dispensed', async () => {
    const rx = await prescribe([{ medicineId: m.para.id, genericName: 'Paracetamol', quantity: '5' }]);
    await ok(
      await pharmacist
        .post(`/api/v1/pharmacy/prescriptions/${rx.id}/close`)
        .send({ reason: 'Patient declined' }),
      200,
      'close',
    );
    const q = await ok(
      await pharmacist.get('/api/v1/pharmacy/queue').query({ branchId: tenant.branchId }),
      200,
      'queue',
    );
    expect(q.data.find((x: Json) => x.prescriptionId === rx.id)).toBeUndefined();
    const sale = await sell(pharmacist, {
      prescriptionId: rx.id,
      lines: [{ medicineId: m.para.id, quantity: 1, prescriptionItem: 0 }],
    });
    expect(sale.status).toBe(409);
  });
});

describe('AC-B3 counter sales', () => {
  it('sells to a walk-in customer at MRP and enforces schedules, expiry and blocks', async () => {
    await receive([line(m.azith.id, 'AZ1', 10, { mrpMinor: 2240 })]);
    const walkIn = await ok(
      await sell(pharmacist, {
        customer: { name: 'Walk-in Customer', phone: '9800000000' },
        lines: [{ medicineId: m.cetri.id, quantity: 3 }],
        discount: { kind: 'percent', value: 5, reason: 'Senior citizen' },
      }),
      201,
      'walk-in',
    );
    // 3 × ₹9.00 = ₹27.00, less 5% = ₹25.65, tax worked back at 12%: ₹22.90 + ₹2.75.
    expect(walkIn).toMatchObject({
      patient: null,
      customer: { name: 'Walk-in Customer', phone: '9800000000' },
      discountMinor: 135,
      subtotalMinor: 2290,
      taxMinor: 275,
      totalMinor: 2565,
    });
    expect(walkIn.lines[0].unitPriceMinor).toBe(900);
    const pdf = await pharmacist.get(`/api/v1/bills/${walkIn.id}/pdf`);
    expect(pdf.status).toBe(200);

    const h1 = await sell(pharmacist, {
      customer: { name: 'Walk-in' },
      lines: [{ medicineId: m.azith.id, quantity: 1 }],
    });
    expect(code(h1)).toContain('prescription_required');
    const h1ok = await ok(
      await sell(pharmacist, {
        customer: { name: 'Walk-in' },
        prescriber: { name: 'Dr Outside', registrationNumber: 'KMC-4455' },
        lines: [{ medicineId: m.azith.id, quantity: 2 }],
      }),
      201,
      'h1 sale',
    );
    expect(h1ok.prescriber).toEqual({ name: 'Dr Outside', registrationNumber: 'KMC-4455' });
    expect(h1ok.lines[0].schedule).toBe('H1');

    const nar = await sell(pharmacist, {
      customer: { name: 'Walk-in' },
      lines: [{ medicineId: m.morph.id, quantity: 1 }],
    });
    expect(code(nar)).toContain('controlled');
    const neither = await sell(pharmacist, { lines: [{ medicineId: m.cetri.id, quantity: 1 }] });
    expect(neither.status).toBe(422);

    // Blocked batches are not sold.
    const az = (await stock(m.azith.id))!.batches[0];
    const blocked = await ok(
      await pharmacist
        .post(`/api/v1/stock/batches/${az.id}/block`)
        .set(ifMatch(az.version))
        .send({ reason: 'Manufacturer recall' }),
      200,
      'block',
    );
    expect(blocked.blocked).toBe(true);
    const none = await sell(pharmacist, {
      customer: { name: 'Walk-in' },
      prescriber: { name: 'Dr Outside', registrationNumber: 'KMC-4455' },
      lines: [{ medicineId: m.azith.id, quantity: 1 }],
    });
    expect(code(none)).toContain('stock');
    await ok(
      await pharmacist
        .post(`/api/v1/stock/batches/${az.id}/unblock`)
        .set(ifMatch(blocked.version))
        .send({ reason: 'Recall withdrawn' }),
      200,
      'unblock',
    );

    // An expired batch is never sold.
    await withAdmin(async (c) => {
      const id = (await c.query(`SELECT gen_random_uuid() AS id`)).rows[0].id as string;
      await c.query(
        `INSERT INTO app.stock_batches (id, tenant_id, store_id, medicine_id, batch_no, expiry_date, mrp_minor,
                                        purchase_rate_minor, tax_rate_bp, quantity)
         VALUES ($1, $2, $3, $4, 'OLD1', $5::date, 1000, 500, 1200, 4)`,
        [id, tenant.id, store.id, m.ors.id, localDay(-1)],
      );
      await c.query(
        `INSERT INTO app.stock_movements (id, tenant_id, store_id, batch_id, medicine_id, kind, quantity, balance_after,
                                          ref_type, ref_id, ref_number)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, 'receipt', 4, 4, 'goods_receipt', gen_random_uuid(), 'OPENING')`,
        [tenant.id, store.id, id, m.ors.id],
      );
    });
    const ors = (await stock(m.ors.id))!;
    expect(ors.onHand - ors.available).toBe(4);
    const tooMany = await sell(pharmacist, {
      customer: { name: 'Walk-in' },
      lines: [{ medicineId: m.ors.id, quantity: ors.available + 1 }],
    });
    expect(code(tooMany)).toContain('stock');
  });
});

describe('AC-B4 returns, adjustments and the ledger', () => {
  it('returns units to stock or writes them off, with a credit note in proportion', async () => {
    m.vitc = await master('medicines', {
      genericName: `Vitamin C ${word()}`,
      dosageForm: 'tablet',
      strength: '500 mg',
      route: 'oral',
      taxCodeId: m.gst12.id,
    });
    await receive([line(m.vitc.id, 'VC1', 20, { mrpMinor: 900, rateMinor: 500 })]);
    const before = (await stock(m.vitc.id))!.onHand;
    const b = await ok(
      await sell(pharmacist, {
        customer: { name: 'Return Customer' },
        lines: [{ medicineId: m.vitc.id, quantity: 4 }],
      }),
      201,
      'sale',
    );
    await ok(
      await pharmacist
        .post(`/api/v1/bills/${b.id}/payments`)
        .send({ amountMinor: b.totalMinor, mode: 'cash' }),
      201,
      'pay',
    );
    // General credit notes, credit-note cancellation and bill cancellation are refused on pharmacy bills.
    expect(
      (await api().post(`/api/v1/bills/${b.id}/credit-notes`).send({ reason: 'Wrong', full: true })).status,
    ).toBe(409);
    expect(
      (
        await api()
          .post(`/api/v1/bills/${b.id}/cancel`)
          .set(ifMatch(b.version + 1))
          .send({ reason: 'Wrong' })
      ).status,
    ).toBe(409);

    const cn = await create(pharmacist, `/api/v1/pharmacy/bills/${b.id}/returns`, {
      reason: 'Not needed',
      lines: [{ lineNo: 1, quantity: 2 }],
    });
    // 2 of 4 units: half of ₹32.14 + ₹3.86.
    expect(cn).toMatchObject({
      subtotalMinor: 1607,
      taxMinor: 193,
      totalMinor: 1800,
      customerName: 'Return Customer',
    });
    expect(cn.lines[0]).toMatchObject({ quantity: 2, damaged: false });
    expect((await stock(m.vitc.id))!.onHand).toBe(before - 2);
    const damaged = await create(pharmacist, `/api/v1/pharmacy/bills/${b.id}/returns`, {
      reason: 'Strip torn',
      lines: [{ lineNo: 1, quantity: 2, damaged: true }],
    });
    expect(damaged.totalMinor).toBe(1800);
    expect((await stock(m.vitc.id))!.onHand).toBe(before - 2);
    const over = await pharmacist
      .post(`/api/v1/pharmacy/bills/${b.id}/returns`)
      .send({ reason: 'More', lines: [{ lineNo: 1, quantity: 1 }] });
    expect(code(over)).toContain('over_line');
    const cancel = await api()
      .post(`/api/v1/credit-notes/${cn.id}/cancel`)
      .set(ifMatch(cn.version))
      .send({ reason: 'Undo' });
    expect(cancel.status).toBe(409);

    const after = await ok(await api().get(`/api/v1/bills/${b.id}`), 200, 'bill');
    expect(after).toMatchObject({ status: 'credited', refundDueMinor: 3600 });
    expect(after.lines[0].returnedQuantity).toBe(4);
    await create(pharmacist, `/api/v1/bills/${b.id}/refunds`, {
      amountMinor: 3600,
      mode: 'cash',
      reason: 'Returned',
    });

    const ledger = await ok(
      await api().get(`/api/v1/stock/batches/${b.lines[0].batch.id}/ledger`),
      200,
      'ledger',
    );
    expect(ledger.data.slice(-4).map((x: Json) => [x.kind, x.quantity])).toEqual([
      ['sale', -4],
      ['sale_return', 2],
      ['sale_return', 2],
      ['write_off', -2],
    ]);
  });

  it('posts counts and write-offs with reasons', async () => {
    const ors = (await stock(m.ors.id))!;
    const batch = ors.batches.find((x: Json) => !x.expired);
    const writeUp = await manager.post('/api/v1/stock-adjustments').send({
      storeId: store.id,
      lines: [{ batchId: batch.id, kind: 'damage', quantity: 1, reason: 'Wet' }],
    });
    expect(writeUp.status).toBe(422);
    const tooMuch = await manager.post('/api/v1/stock-adjustments').send({
      storeId: store.id,
      lines: [{ batchId: batch.id, kind: 'count', quantity: -10_000, reason: 'Count' }],
    });
    expect(code(tooMuch)).toContain('over_stock');
    const adj = await create(manager, '/api/v1/stock-adjustments', {
      storeId: store.id,
      note: 'Monthly count',
      lines: [
        { batchId: batch.id, kind: 'count', quantity: 2, reason: 'Found in back shelf' },
        {
          batchId: ors.batches.find((x: Json) => x.expired).id,
          kind: 'expiry',
          quantity: -4,
          reason: 'Expired',
        },
      ],
    });
    expect(adj.number).toMatch(/\/ADJ\//);
    expect((await stock(m.ors.id))!.onHand).toBe(ors.onHand - 2);
    expect(
      (await keeper.post('/api/v1/stock-adjustments').send({ storeId: store.id, lines: [] })).status,
    ).toBe(403);
  });

  it('keeps every batch quantity equal to its ledger', async () => {
    const r = await withAdmin((c) =>
      c.query(
        `SELECT b.id FROM app.stock_batches b
          WHERE b.tenant_id = $1
            AND b.quantity <> coalesce((SELECT sum(quantity) FROM app.stock_movements x WHERE x.batch_id = b.id), 0)`,
        [tenant.id],
      ),
    );
    expect(r.rows).toEqual([]);
    const neg = await withAdmin((c) =>
      c
        .query(`UPDATE app.stock_batches SET quantity = -1 WHERE tenant_id = $1`, [tenant.id])
        .then(() => 'updated')
        .catch((e: Error) => e.message),
    );
    expect(neg).toMatch(/check/);
  });
});

describe('AC-B5 alerts and reports', () => {
  it('shows near expiry, expired and below reorder, and runs every report', async () => {
    await receive([
      line(m.cetri.id, 'CTNEAR', 3, { expiryDate: localDay(30), mrpMinor: 900, rateMinor: 500 }),
    ]);
    await ok(
      await manager
        .put('/api/v1/reorder-levels')
        .send({ storeId: store.id, medicineId: m.ors.id, reorderLevel: 1000 }),
      200,
      'reorder',
    );
    const a = await ok(
      await pharmacist.get('/api/v1/stock-alerts').query({ storeId: store.id }),
      200,
      'alerts',
    );
    expect(a.nearExpiryDays).toBe(90);
    expect(a.nearExpiry.map((b: Json) => b.batchNo)).toContain('CTNEAR');
    expect(a.belowReorder.map((x: Json) => x.medicine.id)).toContain(m.ors.id);
    for (const kind of ['stock', 'ledger', 'expiry', 'reorder', 'sales', 'purchases', 'h1_register']) {
      const r = await ok(
        await pharmacist.get(`/api/v1/stock-reports/${kind}`).query({ storeId: store.id }),
        200,
        kind,
      );
      expect(r.kind).toBe(kind);
    }
    const h1 = await ok(
      await api().get('/api/v1/stock-reports/h1_register').query({ storeId: store.id }),
      200,
      'h1',
    );
    expect(h1.rows[0]).toMatchObject({ quantity: 2, prescriber: 'Dr Outside', registration: 'KMC-4455' });
    const stockReport = await ok(
      await api().get('/api/v1/stock-reports/stock').query({ storeId: store.id }),
      200,
      'stock',
    );
    expect(stockReport.totals.quantity).toBeGreaterThan(0);
    const csv = await api().get('/api/v1/stock-reports/sales').query({ storeId: store.id, format: 'csv' });
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('"Patient or customer"');
    expect((await api().get('/api/v1/stock-reports/nope').query({ storeId: store.id })).status).toBe(404);
  });
});

describe('AC-B6 permissions, isolation, entitlement and read-only behaviour', () => {
  it('enforces permissions and tenant isolation', async () => {
    expect((await reception.get('/api/v1/stock').query({ storeId: store.id })).status).toBe(403);
    expect(
      (
        await keeper.post('/api/v1/pharmacy/sales').send({
          storeId: store.id,
          customer: { name: 'X' },
          lines: [{ medicineId: m.cetri.id, quantity: 1 }],
        })
      ).status,
    ).toBe(403);
    expect((await keeper.get('/api/v1/pharmacy/queue').query({ branchId: tenant.branchId })).status).toBe(
      403,
    );
    const other = await registerTenant(t, tenantInput());
    const o = t.tenant(other.id);
    expect((await o.get('/api/v1/stock').query({ storeId: store.id })).status).toBe(404);
    expect((await o.get('/api/v1/vendors')).body.data).toEqual([]);
    expect(
      (
        await o.post('/api/v1/pharmacy/sales').send({
          storeId: store.id,
          customer: { name: 'X' },
          lines: [{ medicineId: m.cetri.id, quantity: 1 }],
        })
      ).status,
    ).toBe(404);
  });

  it('turns the pharmacy off by entitlement', async () => {
    // The stock core stays open while either the pharmacy or the stores entitlement is on (Phase 15C).
    await withAdmin((c) =>
      c.query(
        `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by)
         VALUES (gen_random_uuid(), $1, 'feature.module.pharmacy', '{"enabled": false}', 'test', gen_random_uuid()),
                (gen_random_uuid(), $1, 'feature.module.stores', '{"enabled": false}', 'test', gen_random_uuid())`,
        [tenant.id],
      ),
    );
    try {
      const res = await pharmacist.get('/api/v1/stock').query({ storeId: store.id });
      expect(res.status).toBe(403);
      expect(res.body.type ?? res.body.code).toMatch(/entitlement/);
      expect(
        (await pharmacist.get('/api/v1/pharmacy/queue').query({ branchId: tenant.branchId })).status,
      ).toBe(403);
    } finally {
      await withAdmin((c) =>
        c.query(
          `UPDATE platform.entitlement_overrides SET revoked_at = now()
            WHERE tenant_id = $1 AND key IN ('feature.module.pharmacy', 'feature.module.stores')`,
          [tenant.id],
        ),
      );
    }
  });

  it('refuses new sales in read-only states but keeps returns and recalls', async () => {
    const b = await ok(
      await sell(pharmacist, {
        customer: { name: 'Late' },
        lines: [{ medicineId: m.cetri.id, quantity: 1 }],
      }),
      201,
      'sale',
    );
    const redis = t.app.get<Redis>(REDIS);
    await redis.set(`subscription-status:${tenant.id}`, 'expired', 'EX', 60);
    try {
      expect(
        (
          await sell(pharmacist, {
            customer: { name: 'Late' },
            lines: [{ medicineId: m.cetri.id, quantity: 1 }],
          })
        ).status,
      ).toBe(403);
      await create(pharmacist, `/api/v1/pharmacy/bills/${b.id}/returns`, {
        reason: 'Changed mind',
        lines: [{ lineNo: 1, quantity: 1 }],
      });
      expect(
        (await manager.post('/api/v1/stock-adjustments').send({ storeId: store.id, lines: [] })).status,
      ).toBe(403);
    } finally {
      await redis.del(`subscription-status:${tenant.id}`);
    }
  });
});
