import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PatientLinkRegistry } from '../../src/modules/patients';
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
 * Phase 15C acceptance (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md, AC-C1…AC-C8): general items, store kinds,
 * indents, transfers, assets and maintenance, housekeeping tasks and ambulance trips.
 */

let t: TestApp;
let tenant: RegisteredTenant;
let other: RegisteredTenant;
const api = () => t.tenant(tenant.id);
const TZ = 'Asia/Kolkata';
const OFFSET = 330 * 60_000;
const localDay = (days = 0) => new Date(Date.now() + OFFSET + days * 86_400_000).toISOString().slice(0, 10);
const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const word = () =>
  Array.from({ length: 7 }, (_, i) =>
    String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26)),
  ).join('');
const CODE = () => word().toUpperCase().slice(0, 8);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
let manager: Agent;
let keeper: Agent;
let nurse: Agent;
let nurseOther: Agent;
let biomed: Agent;
let housekeeper: Agent;
let reception: Agent;
let branchAdmin: Agent;
let doctor: { membershipId: string; agent: Agent };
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
const get = async (as: Agent, path: string, query: Json = {}) =>
  ok(await as.get(path).query(query), 200, path);
const itemStock = async (storeId: string, itemId: string) =>
  ((await get(manager, '/api/v1/stock', { storeId, itemId, all: true })).data[0] ?? null) as Json | null;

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
    sex: 'male',
    ageYears: 50,
  });
}
const bed = async (code: string) =>
  (await get(reception, '/api/v1/beds', { branchId: tenant.branchId })).data.find(
    (b: Json) => b.code === code,
  ) as Json;
const tasks = async (query: Json = {}) =>
  get(housekeeper, '/api/v1/housekeeping-tasks', { branchId: tenant.branchId, ...query });

beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t, tenantInput());
  other = await registerTenant(t, tenantInput());
  await setting('general.timeZone', TZ);
  m.ortho = await create(api(), '/api/v1/departments', {
    branchId: tenant.branchId,
    code: `ORT${CODE()}`.slice(0, 12),
    name: 'Orthopaedics',
  });
  m.medicine = await create(api(), '/api/v1/departments', {
    branchId: tenant.branchId,
    code: `MED${CODE()}`.slice(0, 12),
    name: 'General medicine',
  });
  const role = async (roleKey: string, scopeType = 'branch', scopeId = tenant.branchId) =>
    (await addUser(t, tenant.id, [{ roleKey, scopeType: scopeType as 'branch', scopeId }])).agent;
  manager = await role('inventory_manager', 'hospital', tenant.hospitalId);
  keeper = await role('store_keeper');
  nurse = await role('nurse', 'department', m.ortho.id);
  nurseOther = await role('nurse', 'department', m.medicine.id);
  biomed = await role('biomedical_engineer');
  housekeeper = await role('housekeeping_supervisor');
  reception = await role('receptionist');
  branchAdmin = await role('branch_admin');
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
        departmentIds: [m.ortho.id, m.medicine.id],
      }),
    200,
    'profile',
  );
  m.gst = await master('tax-codes', { code: `G${word()}`, name: 'GST 18%', rateBp: 1800, sacHsn: '4818' });
  m.vendor = await create(manager, '/api/v1/vendors', {
    code: `V${word()}`.toUpperCase().slice(0, 10),
    name: 'Hospital supplies',
  });
});
afterAll(async () => t.close());

describe('AC-C1 items and stores', () => {
  it('keeps a general item master with batch tracking and tax', async () => {
    m.gloves = await create(api(), '/api/v1/items', {
      code: `GLV${CODE()}`.slice(0, 12),
      name: 'Examination gloves',
      unit: 'box',
      category: 'Consumables',
      hsnCode: '4015',
      taxCodeId: m.gst.id,
    });
    expect(m.gloves).toMatchObject({ batchTracked: false, isActive: true, taxCode: { rateBp: 1800 } });
    m.sanitiser = await create(api(), '/api/v1/items', {
      code: `SAN${CODE()}`.slice(0, 12),
      name: 'Hand sanitiser 500 ml',
      unit: 'bottle',
      batchTracked: true,
    });
    m.paper = await create(api(), '/api/v1/items', {
      code: `PAP${CODE()}`.slice(0, 12),
      name: 'A4 paper',
      unit: 'ream',
      category: 'Stationery',
    });
    const dup = await api().post('/api/v1/items').send({ code: m.gloves.code, name: 'Again', unit: 'box' });
    expect(dup.status).toBe(409);
    expect((await nurse.post('/api/v1/items').send({ code: 'NX1', name: 'X', unit: 'box' })).status).toBe(
      403,
    );
    const list = await get(nurse, '/api/v1/items', { search: 'gloves' });
    expect(list.data.map((i: Json) => i.id)).toEqual([m.gloves.id]);
  });

  it('has central, department and OT stores; a department store names its department', async () => {
    m.central = await create(manager, '/api/v1/stores', {
      branchId: tenant.branchId,
      code: 'CS',
      name: 'Central store',
      kind: 'central',
    });
    expect(m.central).toMatchObject({ kind: 'central', department: null });
    const noDept = await manager
      .post('/api/v1/stores')
      .send({ branchId: tenant.branchId, code: 'DS', name: 'Ortho store', kind: 'department' });
    expect(noDept.status).toBe(422);
    m.orthoStore = await create(manager, '/api/v1/stores', {
      branchId: tenant.branchId,
      code: 'DS',
      name: 'Ortho store',
      kind: 'department',
      departmentId: m.ortho.id,
    });
    expect(m.orthoStore.department).toMatchObject({ id: m.ortho.id, name: 'Orthopaedics' });
    const otherDept = await create(t.tenant(other.id), '/api/v1/departments', {
      branchId: other.branchId,
      code: 'OTHER1',
      name: 'Elsewhere',
    });
    const foreign = await manager.post('/api/v1/stores').send({
      branchId: tenant.branchId,
      code: 'DX',
      name: 'Bad',
      kind: 'department',
      departmentId: otherDept.id,
    });
    expect([404, 422]).toContain(foreign.status);
    await ok(
      await manager
        .put('/api/v1/reorder-levels')
        .send({ storeId: m.central.id, itemId: m.gloves.id, reorderLevel: 50 }),
      200,
      'reorder',
    );
  });
});

describe('AC-C2 purchase and receipt of items', () => {
  it('orders items and receives them; untracked items are numbered by the receipt', async () => {
    const po = await create(api(), '/api/v1/purchase-orders', {
      storeId: m.central.id,
      vendorId: m.vendor.id,
      lines: [
        { itemId: m.gloves.id, quantity: 100, rateMinor: 25000, taxRateBp: 1800 },
        { itemId: m.sanitiser.id, quantity: 40, rateMinor: 12000, taxRateBp: 1800 },
      ],
    });
    expect(po.lines[0]).toMatchObject({ medicine: null, item: { id: m.gloves.id, unit: 'box' } });
    const sub = await act(api(), `/api/v1/purchase-orders/${po.id}/submit`, po.version);
    const approved = await act(api(), `/api/v1/purchase-orders/${po.id}/approve`, sub.version);
    expect(approved.status).toBe('approved');
    const receipt = (lines: Json[]) =>
      api()
        .post('/api/v1/goods-receipts')
        .send({
          storeId: m.central.id,
          vendorId: m.vendor.id,
          purchaseOrderId: po.id,
          vendorInvoiceNo: `INV-${word()}`,
          vendorInvoiceDate: localDay(),
          lines,
        });
    const noBatch = await receipt([
      { itemId: m.sanitiser.id, poLineNo: 2, quantity: 40, rateMinor: 12000, taxRateBp: 1800 },
    ]);
    expect(noBatch.status).toBe(422);
    const mrp = await receipt([
      { itemId: m.gloves.id, poLineNo: 1, quantity: 100, rateMinor: 25000, taxRateBp: 1800, mrpMinor: 30000 },
    ]);
    expect(mrp.status).toBe(422);
    const grn = await ok(
      await receipt([
        { itemId: m.gloves.id, poLineNo: 1, quantity: 100, rateMinor: 25000, taxRateBp: 1800 },
        {
          itemId: m.sanitiser.id,
          poLineNo: 2,
          batchNo: 'SN-01',
          expiryDate: localDay(300),
          quantity: 40,
          rateMinor: 12000,
          taxRateBp: 1800,
        },
      ]),
      201,
      'grn',
    );
    expect(grn.lines[0].batchNo).toBe(`${grn.number}/1`);
    const gloves = (await itemStock(m.central.id, m.gloves.id))!;
    expect(gloves).toMatchObject({
      medicine: null,
      item: { id: m.gloves.id },
      onHand: 100,
      reorderLevel: 50,
    });
    expect(gloves.batches[0]).toMatchObject({ expiryDate: null, mrpMinor: 0 });
    const closed = await get(api(), `/api/v1/purchase-orders/${po.id}`);
    expect(closed.status).toBe('closed');
    // A second receipt of an untracked item adds a second batch.
    await ok(
      await api()
        .post('/api/v1/goods-receipts')
        .send({
          storeId: m.central.id,
          vendorId: m.vendor.id,
          vendorInvoiceNo: `INV-${word()}`,
          vendorInvoiceDate: localDay(),
          lines: [
            { itemId: m.gloves.id, quantity: 20, rateMinor: 26000, taxRateBp: 1800 },
            { itemId: m.paper.id, quantity: 10, rateMinor: 30000, taxRateBp: 1200 },
          ],
        }),
      201,
      'grn 2',
    );
    expect((await itemStock(m.central.id, m.gloves.id))!.batches).toHaveLength(2);
    const items = await get(manager, '/api/v1/stock', { storeId: m.central.id, articles: 'items' });
    expect(items.data.every((i: Json) => i.item && !i.medicine)).toBe(true);
    const report = await get(manager, '/api/v1/stock-reports/stock', { storeId: m.central.id });
    expect(report.rows.map((r: Json) => r.medicine)).toEqual(
      expect.arrayContaining(['Examination gloves (box)']),
    );
  });
});

describe('AC-C3 indents and consumption', () => {
  it('lets a department ask a store for stock and the store issue it in parts', async () => {
    const indent = await create(nurse, '/api/v1/indents', {
      storeId: m.central.id,
      departmentId: m.ortho.id,
      note: 'Weekly',
      lines: [
        { itemId: m.gloves.id, quantity: 30 },
        { itemId: m.sanitiser.id, quantity: 5 },
      ],
    });
    m.indent = indent;
    expect(indent).toMatchObject({
      status: 'submitted',
      department: { id: m.ortho.id },
      store: { id: m.central.id },
    });
    expect(indent.number).toMatch(/IND/);
    const twice = await nurse.post('/api/v1/indents').send({
      storeId: m.central.id,
      departmentId: m.ortho.id,
      lines: [
        { itemId: m.gloves.id, quantity: 1 },
        { itemId: m.gloves.id, quantity: 2 },
      ],
    });
    expect(twice.status).toBe(422);
    expect((await nurseOther.get(`/api/v1/indents/${indent.id}`)).status).toBe(404);
    expect(
      (
        await nurseOther.post('/api/v1/indents').send({
          storeId: m.central.id,
          departmentId: m.ortho.id,
          lines: [{ itemId: m.gloves.id, quantity: 1 }],
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await nurse
          .post(`/api/v1/indents/${indent.id}/issue`)
          .set(ifMatch(indent.version))
          .send({
            lines: [{ indentLineId: indent.lines[0].id, quantity: 1 }],
          })
      ).status,
    ).toBe(403);
    const mine = await get(nurse, '/api/v1/indents', { departmentId: m.ortho.id });
    expect(mine.data.map((i: Json) => i.id)).toContain(indent.id);

    const over = await keeper
      .post(`/api/v1/indents/${indent.id}/issue`)
      .set(ifMatch(indent.version))
      .send({ lines: [{ indentLineId: indent.lines[0].id, quantity: 31 }] });
    expect([409, 422]).toContain(over.status);
    // First-expiry-first-out: untracked items go oldest batch first (100 from the first receipt).
    const part = await act(keeper, `/api/v1/indents/${indent.id}/issue`, indent.version, {
      lines: [{ indentLineId: indent.lines[0].id, quantity: 30 }],
    });
    expect(part.status).toBe('partly_issued');
    expect(part.lines[0].issuedQuantity).toBe(30);
    expect(part.issues[0].lines[0]).toMatchObject({ quantity: 30, valueMinor: 30 * 25000 });
    const cancel = await nurse
      .post(`/api/v1/indents/${indent.id}/cancel`)
      .set(ifMatch(part.version))
      .send({ reason: 'Not needed' });
    expect(cancel.status).toBe(409);
    const closed = await act(keeper, `/api/v1/indents/${indent.id}/close`, part.version, {
      reason: 'Sanitiser short; reorder raised',
    });
    expect(closed).toMatchObject({ status: 'closed', closeReason: 'Sanitiser short; reorder raised' });
    expect((await itemStock(m.central.id, m.gloves.id))!.onHand).toBe(90);
    const ledger = await get(manager, '/api/v1/stock-reports/ledger', {
      storeId: m.central.id,
      from: localDay(-1),
      to: localDay(1),
    });
    expect(ledger.rows.some((r: Json) => r.kind === 'indent issue' && r.quantity === -30)).toBe(true);
    const consumption = await get(manager, '/api/v1/stock-reports/consumption', {
      storeId: m.central.id,
      from: localDay(-1),
      to: localDay(1),
    });
    expect(consumption.rows).toEqual([
      expect.objectContaining({
        department: 'Orthopaedics',
        medicine: 'Examination gloves (box)',
        quantity: 30,
      }),
    ]);
  });

  it('rejects an indent nothing was issued on, and the requester can withdraw one', async () => {
    const a = await create(nurse, '/api/v1/indents', {
      storeId: m.central.id,
      departmentId: m.ortho.id,
      lines: [{ itemId: m.paper.id, quantity: 2 }],
    });
    const rejected = await act(keeper, `/api/v1/indents/${a.id}/close`, a.version, {
      reason: 'Use the ward stock',
    });
    expect(rejected.status).toBe('rejected');
    const b = await create(nurse, '/api/v1/indents', {
      storeId: m.central.id,
      departmentId: m.ortho.id,
      lines: [{ itemId: m.paper.id, quantity: 1 }],
    });
    const withdrawn = await act(nurse, `/api/v1/indents/${b.id}/cancel`, b.version, {
      reason: 'Raised twice',
    });
    expect(withdrawn.status).toBe('cancelled');
  });
});

describe('AC-C4 transfers with discrepancy', () => {
  it('dispatches stock in transit and receives it with a shortage recorded', async () => {
    const tr = await create(manager, '/api/v1/transfers', {
      fromStoreId: m.central.id,
      toStoreId: m.orthoStore.id,
      lines: [{ itemId: m.sanitiser.id, quantity: 10 }],
    });
    m.transfer = tr;
    expect(tr).toMatchObject({ status: 'in_transit', valueMinor: 10 * 12000 });
    expect(tr.number).toMatch(/STR/);
    expect(tr.lines[0]).toMatchObject({ batchNo: 'SN-01', quantity: 10, receivedQuantity: null });
    expect((await itemStock(m.central.id, m.sanitiser.id))!.onHand).toBe(30);
    expect(await itemStock(m.orthoStore.id, m.sanitiser.id)).toBeNull();
    const transit = await get(manager, '/api/v1/stock-reports/in_transit', { storeId: m.central.id });
    expect(transit.rows).toEqual([expect.objectContaining({ transfer: tr.number, quantity: 10 })]);
    expect(
      (
        await nurse.post('/api/v1/transfers').send({
          fromStoreId: m.central.id,
          toStoreId: m.orthoStore.id,
          lines: [{ itemId: m.sanitiser.id, quantity: 1 }],
        })
      ).status,
    ).toBe(403);

    const noReason = await keeper
      .post(`/api/v1/transfers/${tr.id}/receive`)
      .set(ifMatch(tr.version))
      .send({ lines: [{ lineId: tr.lines[0].id, receivedQuantity: 9 }] });
    expect(noReason.status).toBe(422);
    const got = await act(keeper, `/api/v1/transfers/${tr.id}/receive`, tr.version, {
      lines: [{ lineId: tr.lines[0].id, receivedQuantity: 9, discrepancyReason: 'One bottle broken' }],
    });
    expect(got.status).toBe('received');
    expect(got.lines[0]).toMatchObject({
      receivedQuantity: 9,
      discrepancyQuantity: 1,
      discrepancyReason: 'One bottle broken',
    });
    const there = (await itemStock(m.orthoStore.id, m.sanitiser.id))!;
    expect(there.onHand).toBe(9);
    expect(there.batches[0]).toMatchObject({ batchNo: 'SN-01', expiryDate: localDay(300) });
    const again = await keeper
      .post(`/api/v1/transfers/${tr.id}/receive`)
      .set(ifMatch(got.version))
      .send({ lines: [{ lineId: tr.lines[0].id, receivedQuantity: 10 }] });
    expect(again.status).toBe(409);
    const list = await get(keeper, '/api/v1/transfers', { storeId: m.orthoStore.id, direction: 'in' });
    expect(list.data.map((x: Json) => x.id)).toEqual([tr.id]);
    expect((await get(manager, '/api/v1/stock-reports/in_transit', { storeId: m.central.id })).rows).toEqual(
      [],
    );
  });
});

describe('AC-C5 assets, maintenance schedules, tickets, calibration', () => {
  it('keeps an asset register; only biomedical staff manage it', async () => {
    const body = {
      branchId: tenant.branchId,
      name: 'Defibrillator',
      kind: 'equipment',
      category: 'Critical care',
      departmentId: m.ortho.id,
      serialNo: `SN${CODE()}`,
      make: 'Acme',
      model: 'D-200',
      vendorId: m.vendor.id,
      purchaseDate: localDay(-400),
      costMinor: 35_000_000,
      warrantyUntil: localDay(330),
    };
    expect((await nurse.post('/api/v1/assets').send(body)).status).toBe(403);
    const bad = await biomed.post('/api/v1/assets').send({ ...body, warrantyUntil: localDay(-500) });
    expect(bad.status).toBe(422);
    m.defib = await create(biomed, '/api/v1/assets', body);
    expect(m.defib).toMatchObject({ status: 'in_use', department: { name: 'Orthopaedics' }, openTickets: 0 });
    expect(m.defib.number).toMatch(/AST/);
    const list = await get(biomed, '/api/v1/assets', { branchId: tenant.branchId, search: 'defib' });
    expect(list.data.map((a: Json) => a.id)).toEqual([m.defib.id]);
    expect((await nurse.get('/api/v1/assets').query({ branchId: tenant.branchId })).status).toBe(403);
    const reportable = await get(nurse, '/api/v1/assets/reportable', { branchId: tenant.branchId });
    expect(reportable.data.map((a: Json) => a.id)).toContain(m.defib.id);
    const otherNurse = await get(nurseOther, '/api/v1/assets/reportable', { branchId: tenant.branchId });
    expect(otherNurse.data.map((a: Json) => a.id)).not.toContain(m.defib.id);
  });

  it('tracks preventive maintenance and calibration due dates', async () => {
    const pm = await create(biomed, `/api/v1/assets/${m.defib.id}/schedules`, {
      kind: 'preventive',
      everyDays: 90,
      nextDue: localDay(-1),
    });
    expect(pm).toMatchObject({ overdue: true, lastDone: null });
    const cal = await create(biomed, `/api/v1/assets/${m.defib.id}/schedules`, {
      kind: 'calibration',
      everyDays: 365,
    });
    expect(cal.nextDue).toBe(addDays(localDay(), 365));
    const dup = await biomed
      .post(`/api/v1/assets/${m.defib.id}/schedules`)
      .send({ kind: 'preventive', everyDays: 30 });
    expect(dup.status).toBe(409);
    const due = await get(biomed, '/api/v1/assets/maintenance-due', { branchId: tenant.branchId });
    expect(due.data.map((s: Json) => s.id)).toEqual([pm.id]);
    const detail = await ok(
      await biomed.post(`/api/v1/assets/${m.defib.id}/work`).send({
        kind: 'preventive',
        doneOn: localDay(),
        action: 'Battery and paddles checked',
        costMinor: 150000,
        vendorId: m.vendor.id,
      }),
      201,
      'work',
    );
    const moved = detail.schedules.find((s: Json) => s.kind === 'preventive');
    expect(moved).toMatchObject({ lastDone: localDay(), nextDue: addDays(localDay(), 90), overdue: false });
    expect(detail.work[0]).toMatchObject({ kind: 'preventive', vendor: { name: 'Hospital supplies' } });
    const stop = await ok(
      await biomed
        .patch(`/api/v1/asset-schedules/${cal.id}`)
        .set(ifMatch(cal.version))
        .send({ isActive: false }),
      200,
      'stop',
    );
    expect(stop.isActive).toBe(false);
  });

  it('takes breakdown tickets from any reporter; a repair resolves the ticket and returns the asset to use', async () => {
    const tk = await create(nurse, `/api/v1/assets/${m.defib.id}/tickets`, {
      problem: 'Does not charge',
      outOfService: true,
    });
    expect(tk).toMatchObject({ status: 'open', outOfService: true, asset: { id: m.defib.id } });
    expect(tk.number).toMatch(/BRK/);
    let asset = (await get(biomed, `/api/v1/assets/${m.defib.id}`)).asset;
    expect(asset).toMatchObject({ status: 'under_repair', openTickets: 1 });
    expect(
      (await nurseOther.post(`/api/v1/assets/${m.defib.id}/tickets`).send({ problem: 'xyz' })).status,
    ).toBe(404);
    const noTicket = await biomed
      .post(`/api/v1/assets/${m.defib.id}/work`)
      .send({ kind: 'breakdown', doneOn: localDay(), action: 'Replaced capacitor' });
    expect(noTicket.status).toBe(422);
    const condemnOpen = await biomed
      .post(`/api/v1/assets/${m.defib.id}/condemn`)
      .set(ifMatch(asset.version))
      .send({ reason: 'Beyond repair' });
    expect(condemnOpen.status).toBe(409);
    const repaired = await ok(
      await biomed.post(`/api/v1/assets/${m.defib.id}/work`).send({
        kind: 'breakdown',
        ticketId: tk.id,
        doneOn: localDay(),
        action: 'Replaced capacitor',
        parts: 'Capacitor C12',
        costMinor: 420000,
        downtimeMinutes: 240,
      }),
      201,
      'repair',
    );
    expect(repaired.asset).toMatchObject({ status: 'in_use', openTickets: 0 });
    expect(repaired.tickets[0]).toMatchObject({ status: 'resolved' });
    expect(repaired.work[0]).toMatchObject({
      kind: 'breakdown',
      ticket: { number: tk.number },
      downtimeMinutes: 240,
    });
    const tickets = await get(biomed, '/api/v1/asset-tickets', {
      branchId: tenant.branchId,
      status: 'resolved',
    });
    expect(tickets.data.map((x: Json) => x.id)).toEqual([tk.id]);

    const spare = await create(nurse, `/api/v1/assets/${m.defib.id}/tickets`, {
      problem: 'Raised by mistake',
    });
    const cancelled = await act(biomed, `/api/v1/asset-tickets/${spare.id}/cancel`, spare.version, {
      reason: 'Not a fault',
    });
    expect(cancelled.status).toBe('cancelled');
    asset = (await get(biomed, `/api/v1/assets/${m.defib.id}`)).asset;
    const condemned = await act(biomed, `/api/v1/assets/${m.defib.id}/condemn`, asset.version, {
      reason: 'Replaced by a newer model',
    });
    expect(condemned).toMatchObject({ status: 'condemned', nextDue: null });
    const edit = await biomed
      .patch(`/api/v1/assets/${m.defib.id}`)
      .set(ifMatch(condemned.version))
      .send({ locationNote: 'Store room' });
    expect(edit.status).toBe(409);
    const register = await get(biomed, '/api/v1/assets', { branchId: tenant.branchId, status: 'condemned' });
    expect(register.data.map((a: Json) => a.id)).toEqual([m.defib.id]);
  });
});

describe('AC-C6 housekeeping tasks from bed cleaning', () => {
  it('raises a cleaning task when a patient leaves a bed; done makes the bed available', async () => {
    await setLimit(tenant.id, 'beds', 10);
    const svcCat = await master('service-categories', { code: `B${word()}`, name: 'Room charges' });
    const svc = await master('services', {
      code: `GW${CODE()}`,
      name: 'General bed',
      kind: 'bed',
      categoryId: svcCat.id,
    });
    await create(api(), '/api/v1/tariffs', {
      serviceId: svc.id,
      scopeType: 'organization',
      amountMinor: 100000,
    });
    const cat = await create(api(), '/api/v1/bed-categories', {
      code: 'GEN',
      name: 'General',
      serviceId: svc.id,
    });
    m.ward = await create(branchAdmin, '/api/v1/wards', {
      branchId: tenant.branchId,
      departmentId: m.ortho.id,
      code: 'OW',
      name: 'Ortho ward',
    });
    for (const code of ['W1', 'W2', 'W3'])
      await create(branchAdmin, '/api/v1/beds', { wardId: m.ward.id, code, categoryId: cat.id });
    const p = await patient();
    const a = await create(reception, '/api/v1/admissions', {
      branchId: tenant.branchId,
      patientId: p.id,
      doctorId: doctor.membershipId,
      departmentId: m.ortho.id,
      consentObtained: true,
      bedId: (await bed('W1')).id,
    });
    const moved = await act(reception, `/api/v1/admissions/${a.id}/transfer-bed`, a.version, {
      bedId: (await bed('W2')).id,
      reason: 'Closer to the nursing station',
    });
    expect(moved.bed.code).toBe('W2');
    expect((await bed('W1')).status).toBe('cleaning');
    const open = await tasks({ open: true });
    const task = open.data.find((x: Json) => x.bed?.code === 'W1');
    expect(task).toMatchObject({ kind: 'bed_cleaning', status: 'open', ward: { name: 'Ortho ward' } });
    const refused = await housekeeper
      .post(`/api/v1/housekeeping-tasks/${task.id}/cancel`)
      .set(ifMatch(task.version))
      .send({ reason: 'Not needed' });
    expect(refused.status).toBe(409);
    expect(
      (await nurse.post(`/api/v1/housekeeping-tasks/${task.id}/start`).set(ifMatch(task.version))).status,
    ).toBe(403);
    const started = await act(housekeeper, `/api/v1/housekeeping-tasks/${task.id}/start`, task.version);
    expect(started.status).toBe('in_progress');
    const done = await act(housekeeper, `/api/v1/housekeeping-tasks/${task.id}/done`, started.version);
    expect(done.status).toBe('done');
    expect(done.turnaroundMinutes).toBeGreaterThanOrEqual(0);
    expect((await bed('W1')).status).toBe('available');

    // A bed marked clean on the bed board closes its task.
    m.admission = await ok(await reception.get(`/api/v1/admissions/${a.id}`), 200, 'admission');
    const back = await act(
      reception,
      `/api/v1/admissions/${a.id}/transfer-bed`,
      m.admission.admission.version,
      {
        bedId: (await bed('W3')).id,
        reason: 'Back to the window bed',
      },
    );
    expect(back.bed.code).toBe('W3');
    const w2 = await bed('W2');
    expect(w2.status).toBe('cleaning');
    await act(reception, `/api/v1/beds/${w2.id}/clean`, w2.version);
    const closed = (await tasks()).data.find((x: Json) => x.bed?.code === 'W2');
    expect(closed.status).toBe('done');
  });

  it('takes area tasks by hand, assigned, started and done, with the average turnaround', async () => {
    const area = await create(housekeeper, '/api/v1/housekeeping-tasks', {
      branchId: tenant.branchId,
      kind: 'area_cleaning',
      wardId: m.ward.id,
      area: 'Nursing station',
    });
    expect(area).toMatchObject({ status: 'open', area: 'Nursing station', bed: null });
    const assigned = await act(housekeeper, `/api/v1/housekeeping-tasks/${area.id}/assign`, area.version, {
      assignedTo: null,
    });
    const done = await act(housekeeper, `/api/v1/housekeeping-tasks/${area.id}/done`, assigned.version);
    expect(done.status).toBe('done');
    const spare = await create(housekeeper, '/api/v1/housekeeping-tasks', {
      branchId: tenant.branchId,
      kind: 'other',
      area: 'Lift lobby',
    });
    const cancelled = await act(housekeeper, `/api/v1/housekeeping-tasks/${spare.id}/cancel`, spare.version, {
      reason: 'Done by the contractor',
    });
    expect(cancelled.status).toBe('cancelled');
    const all = await tasks({ from: localDay(), to: localDay() });
    expect(all.averageTurnaroundMinutes).toBeGreaterThanOrEqual(0);
    expect(
      (await tasks({ open: true })).data.every((x: Json) => ['open', 'in_progress'].includes(x.status)),
    ).toBe(true);
  });
});

describe('AC-C7 ambulance trips and charges', () => {
  it('books, runs and completes trips; a trip with a visit charges its service', async () => {
    m.amb = await create(biomed, '/api/v1/assets', {
      branchId: tenant.branchId,
      name: 'Ambulance 1',
      kind: 'ambulance',
      registrationNo: 'KA01AB1234',
    });
    const cat = await master('service-categories', { code: `A${word()}`, name: 'Ambulance' });
    m.ambSvc = await master('services', {
      code: `AM${CODE()}`,
      name: 'Ambulance within city',
      kind: 'other',
      categoryId: cat.id,
    });
    await create(api(), '/api/v1/tariffs', {
      serviceId: m.ambSvc.id,
      scopeType: 'organization',
      amountMinor: 150000,
    });
    const p = await patient();
    const v = await create(api(), '/api/v1/visits/direct', {
      branchId: tenant.branchId,
      patientId: p.id,
      departmentId: m.medicine.id,
    });
    const notAmb = await reception.post('/api/v1/ambulance-trips').send({
      branchId: tenant.branchId,
      vehicleId: (await get(biomed, '/api/v1/assets', { branchId: tenant.branchId, status: 'condemned' }))
        .data[0].id,
      pickup: 'Home',
      dropoff: 'Hospital',
      scheduledAt: new Date().toISOString(),
    });
    expect(notAmb.status).toBe(422);
    const trip = await create(reception, '/api/v1/ambulance-trips', {
      branchId: tenant.branchId,
      vehicleId: m.amb.id,
      patientId: p.id,
      encounterId: v.id,
      pickup: 'MG Road',
      dropoff: 'Emergency',
      driverName: 'Suresh',
      scheduledAt: new Date().toISOString(),
      serviceId: m.ambSvc.id,
    });
    expect(trip).toMatchObject({
      status: 'scheduled',
      vehicle: { registrationNo: 'KA01AB1234' },
      patient: { id: p.id },
      encounter: { id: v.id },
    });
    expect(trip.number).toMatch(/AMB/);
    const second = await create(reception, '/api/v1/ambulance-trips', {
      branchId: tenant.branchId,
      vehicleId: m.amb.id,
      pickup: 'Station',
      dropoff: 'Hospital',
      scheduledAt: new Date().toISOString(),
    });
    const started = await act(reception, `/api/v1/ambulance-trips/${trip.id}/start`, trip.version, {
      startOdometer: 12000,
    });
    expect(started.status).toBe('on_trip');
    const busy = await reception
      .post(`/api/v1/ambulance-trips/${second.id}/start`)
      .set(ifMatch(second.version))
      .send({ startOdometer: 12000 });
    expect(busy.status).toBe(409);
    const low = await reception
      .post(`/api/v1/ambulance-trips/${trip.id}/complete`)
      .set(ifMatch(started.version))
      .send({ endOdometer: 11000 });
    expect(low.status).toBe(422);
    const done = await act(reception, `/api/v1/ambulance-trips/${trip.id}/complete`, started.version, {
      endOdometer: 12018,
    });
    expect(done).toMatchObject({ status: 'completed', distanceKm: 18 });
    expect(done.charge.amountMinor).toBeGreaterThanOrEqual(150000);
    const billing = await get(api(), `/api/v1/visits/${v.id}/billing`);
    expect(billing.charges.map((c: Json) => c.id)).toContain(done.charge.id);
    const behind = await reception
      .post(`/api/v1/ambulance-trips/${second.id}/start`)
      .set(ifMatch(second.version))
      .send({ startOdometer: 12000 });
    expect(behind.status).toBe(422);
    const s2 = await act(reception, `/api/v1/ambulance-trips/${second.id}/start`, second.version, {
      startOdometer: 12020,
    });
    const free = await act(reception, `/api/v1/ambulance-trips/${second.id}/complete`, s2.version, {
      endOdometer: 12030,
    });
    expect(free).toMatchObject({ status: 'completed', charge: null, distanceKm: 10 });
    const after = await reception
      .post(`/api/v1/ambulance-trips/${second.id}/cancel`)
      .set(ifMatch(free.version))
      .send({ reason: 'Too late' });
    expect(after.status).toBe(409);
    const today = await get(reception, '/api/v1/ambulance-trips', {
      branchId: tenant.branchId,
      date: localDay(),
    });
    expect(today.data.map((x: Json) => x.id)).toEqual(expect.arrayContaining([trip.id, second.id]));
  });

  it('refuses an ambulance under repair', async () => {
    // The ambulance belongs to no department: a department nurse cannot see it.
    expect((await nurse.post(`/api/v1/assets/${m.amb.id}/tickets`).send({ problem: 'Brakes' })).status).toBe(
      404,
    );
    await create(reception, `/api/v1/assets/${m.amb.id}/tickets`, { problem: 'Brakes', outOfService: true });
    const res = await reception.post('/api/v1/ambulance-trips').send({
      branchId: tenant.branchId,
      vehicleId: m.amb.id,
      pickup: 'A',
      dropoff: 'B',
      scheduledAt: new Date().toISOString(),
    });
    expect(res.status).toBe(409);
  });
});

describe('AC-C8 permissions, isolation, entitlement', () => {
  it('keeps every record inside its organization', async () => {
    const o = t.tenant(other.id);
    for (const path of [
      `/api/v1/items/${m.gloves.id}`,
      `/api/v1/indents/${m.indent.id}`,
      `/api/v1/transfers/${m.transfer.id}`,
      `/api/v1/assets/${m.defib.id}`,
    ])
      expect((await o.get(path)).status).toBe(404);
    expect((await o.get('/api/v1/items')).body.data).toEqual([]);
  });

  it('registers ambulance trips for patient merges', () => {
    expect(t.app.get(PatientLinkRegistry).list()).toContain('ambulance_trips');
  });

  it('turns stores and support services off by entitlement; pharmacy stock stays open', async () => {
    await withAdmin((c) =>
      c.query(
        `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by)
         VALUES (gen_random_uuid(), $1, 'feature.module.stores', '{"enabled": false}', 'test', gen_random_uuid())`,
        [tenant.id],
      ),
    );
    try {
      for (const [path, q] of [
        ['/api/v1/items', {}],
        ['/api/v1/indents', { storeId: m.central.id }],
        ['/api/v1/assets', { branchId: tenant.branchId }],
        ['/api/v1/housekeeping-tasks', { branchId: tenant.branchId }],
        ['/api/v1/ambulance-trips', { branchId: tenant.branchId }],
      ] as const) {
        const res = await api().get(path).query(q);
        expect(res.status, path).toBe(403);
        expect(res.body.type).toMatch(/entitlement/);
      }
      expect((await manager.get('/api/v1/stock').query({ storeId: m.central.id })).status).toBe(200);
    } finally {
      await withAdmin((c) =>
        c.query(
          `UPDATE platform.entitlement_overrides SET revoked_at = now()
            WHERE tenant_id = $1 AND key = 'feature.module.stores'`,
          [tenant.id],
        ),
      );
    }
  });
});
