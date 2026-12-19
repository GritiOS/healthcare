import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NotificationService } from '../../src/platform/notifications';
import {
  addUser,
  Agent,
  agent as bare,
  createTestApp,
  ifMatch,
  registerTenant,
  RegisteredTenant,
  tenantInput,
  TestApp,
  withAdmin,
} from '../helpers/app';

/**
 * Phase 16E acceptance (docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md §9, AC-E1…AC-E6; rules OP-01, OP-02):
 * accounting export, bank files, biometric devices, barcode lookup, discharge summary sharing, and permissions,
 * isolation and entitlement. The browser test is e2e/tests/phase16e.spec.ts (AC-E7).
 */

let t: TestApp;
let tenant: RegisteredTenant;
let other: RegisteredTenant;
const api = () => t.tenant(tenant.id);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const m: Json = {};
const word = () =>
  Array.from({ length: 7 }, (_, i) =>
    String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26)),
  ).join('');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const ist = new Date(Date.now() + 5.5 * 3600_000);
const prev =
  ist.getUTCMonth() === 0
    ? { year: ist.getUTCFullYear() - 1, month: 12 }
    : { year: ist.getUTCFullYear(), month: ist.getUTCMonth() };
const firstOfPrev = `${prev.year}-${String(prev.month).padStart(2, '0')}-01`;

async function ok(res: { status: number; body: unknown }, status: number, what: string) {
  if (res.status !== status) throw new Error(`${what} ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as Json;
}
const create = async (as: Agent, path: string, body: Record<string, unknown> = {}, status = 201) =>
  ok(await as.post(path).send(body), status, path);
const override = (tenantId: string, key: string, value: unknown) =>
  withAdmin((c) =>
    c.query(
      `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by)
       VALUES (gen_random_uuid(), $1, $2, $3, 'test', gen_random_uuid())`,
      [tenantId, key, JSON.stringify(value)],
    ),
  );
const revoke = (tenantId: string, key: string) =>
  withAdmin((c) =>
    c.query(
      `UPDATE platform.entitlement_overrides SET revoked_at = now() WHERE tenant_id = $1 AND key = $2`,
      [tenantId, key],
    ),
  );

beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t, tenantInput());
  other = await registerTenant(t, tenantInput());
  const role = async (
    roleKey: string,
    scopeType: 'branch' | 'hospital' | 'organization' = 'branch',
    scopeId = tenant.branchId,
  ) => (await addUser(t, tenant.id, [{ roleKey, scopeType, scopeId }])).agent;
  m.billing = await role('billing_executive');
  m.accountant = await role('accountant', 'hospital', tenant.hospitalId);
  m.hr = await role('hr_manager', 'organization', tenant.id);
  m.manager = await role('inventory_manager', 'hospital', tenant.hospitalId);
  m.pharmacist = await role('pharmacist');
  m.reception = await role('receptionist');

  // A bill paid by UPI: the day book of today.
  const master = (resource: string, body: Json) => create(api(), `/api/v1/masters/${resource}`, body);
  const tax = await master('tax-codes', {
    code: `G${word()}`,
    name: 'GST 18',
    rateBp: 1800,
    sacHsn: '999311',
  });
  const cat = await master('service-categories', { code: `C${word()}`, name: 'Procedures' });
  const svc = await master('services', {
    code: `PR${word()}`.toUpperCase().slice(0, 12),
    name: 'Dressing',
    kind: 'procedure',
    categoryId: cat.id,
    taxCodeId: tax.id,
  });
  await create(api(), '/api/v1/tariffs', {
    serviceId: svc.id,
    scopeType: 'organization',
    amountMinor: 50000,
  });
  m.patient = await create(api(), '/api/v1/patients', {
    branchId: tenant.branchId,
    name: `${word()} ${word()}`,
    sex: 'female',
    ageYears: 33,
  });
  const visit = await create(api(), '/api/v1/visits/direct', {
    branchId: tenant.branchId,
    patientId: m.patient.id,
  });
  await create(api(), `/api/v1/visits/${visit.id}/charges`, { serviceId: svc.id });
  m.bill = await create(m.billing, `/api/v1/visits/${visit.id}/bills`, {});
  await create(m.billing, `/api/v1/bills/${m.bill.id}/payments`, {
    amountMinor: m.bill.totalMinor,
    mode: 'upi',
    reference: 'UPI-REF-1',
  });
});

afterAll(async () => t.close());

describe('AC-E1 accounting export', () => {
  it('keeps the organization’s ledger names', async () => {
    const list = await ok(await m.accountant.get('/api/v1/accounting/ledgers'), 200, 'ledgers');
    expect(list.data.find((l: Json) => l.key === 'opd_sales')).toMatchObject({
      name: 'Hospital services income',
      isDefault: true,
    });
    // Ledger names are organization-wide: an accountant of one hospital cannot change them.
    expect(
      (await m.accountant.put('/api/v1/accounting/ledgers').send({ ledgers: { opd_sales: 'X' } })).status,
    ).toBe(403);
    const saved = await ok(
      await api()
        .put('/api/v1/accounting/ledgers')
        .send({ ledgers: { opd_sales: 'Consultation income', upi: 'UPI collections' } }),
      200,
      'save',
    );
    expect(saved.data.find((l: Json) => l.key === 'opd_sales')).toMatchObject({
      name: 'Consultation income',
      isDefault: false,
    });
  });

  it('previews and exports the day books as balanced vouchers, changing nothing (OP-01)', async () => {
    const before = await ok(await api().get(`/api/v1/bills/${m.bill.id}`), 200, 'bill');
    const q = { from: today, to: today, hospitalId: tenant.hospitalId };
    const preview = await ok(await m.accountant.get('/api/v1/accounting/preview').query(q), 200, 'preview');
    expect(preview.byType).toEqual(
      expect.arrayContaining([
        { type: 'Sales', source: 'bill', count: 1, amountMinor: m.bill.totalMinor },
        { type: 'Receipt', source: 'receipt', count: 1, amountMinor: m.bill.totalMinor },
      ]),
    );
    expect(preview.debitMinor).toBe(preview.creditMinor);
    expect(preview.exportedBefore).toEqual([]);
    const csv = await m.accountant.get('/api/v1/accounting/export').query({ ...q, format: 'csv' });
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain(`,Sales,${m.bill.number},Patient receivables,`);
    expect(csv.text).toContain(',Consultation income,');
    expect(csv.text).toContain(`,Receipt,`);
    expect(csv.text).toContain(',UPI collections,');
    const xml = await m.accountant.get('/api/v1/accounting/export').query({ ...q, format: 'tally' });
    expect(xml.headers['content-type']).toContain('application/xml');
    expect(xml.text).toContain('<TALLYREQUEST>Import Data</TALLYREQUEST>');
    expect(xml.text).toContain(`<VOUCHERNUMBER>${m.bill.number}</VOUCHERNUMBER>`);
    const after = await ok(await api().get(`/api/v1/bills/${m.bill.id}`), 200, 'bill');
    expect(after.version).toBe(before.version);
    const again = await ok(await m.accountant.get('/api/v1/accounting/preview').query(q), 200, 'preview');
    expect(again.exportedBefore.map((e: Json) => e.format).sort()).toEqual(['csv', 'tally']);
    const log = await ok(await m.accountant.get('/api/v1/accounting/exports'), 200, 'log');
    expect(log.data).toHaveLength(2);
  });

  it('needs the hospital for a hospital accountant, and the permission', async () => {
    expect(
      (await m.accountant.get('/api/v1/accounting/preview').query({ from: today, to: today })).status,
    ).toBe(422);
    expect((await m.billing.get('/api/v1/accounting/preview').query({ from: today, to: today })).status).toBe(
      403,
    );
    expect(
      (await api().get('/api/v1/accounting/preview').query({ from: today, to: '2020-01-01' })).status,
    ).toBe(422);
  });
});

describe('AC-E2 bank files', () => {
  it('pays an approved payroll run by bulk-payment CSV, decrypting accounts only into the file', async () => {
    const basic = await create(m.hr, '/api/v1/pay-components', {
      kind: 'earning',
      code: 'BASIC',
      name: 'Basic pay',
      calc: 'fixed',
    });
    const paid = await create(m.hr, '/api/v1/employees', {
      branchId: tenant.branchId,
      employmentType: 'permanent',
      joinedOn: firstOfPrev,
      fullName: 'Kavya Reddy',
      designation: 'Staff Nurse',
      bankAccount: '001122334455',
      bankIfsc: 'HDFC0001234',
    });
    const unpaid = await create(m.hr, '/api/v1/employees', {
      branchId: tenant.branchId,
      employmentType: 'permanent',
      joinedOn: firstOfPrev,
      fullName: 'Arjun Das',
      designation: 'Ward Assistant',
    });
    for (const e of [paid, unpaid])
      await ok(
        await m.hr
          .put(`/api/v1/employees/${e.id}/pay`)
          .send({ lines: [{ componentId: basic.id, amountMinor: 3_000_000 }] }),
        200,
        'pay',
      );
    const run = await create(m.hr, '/api/v1/payroll-runs', {
      branchId: tenant.branchId,
      year: prev.year,
      month: prev.month,
    });
    expect((await api().get(`/api/v1/payroll-runs/${run.run.id}/bank-file/preview`)).status).toBe(409);
    await ok(
      await api().post(`/api/v1/payroll-runs/${run.run.id}/approve`).set(ifMatch(run.run.version)).send({}),
      200,
      'approve',
    );
    expect((await m.hr.get(`/api/v1/payroll-runs/${run.run.id}/bank-file/preview`)).status).toBe(403);
    const preview = await ok(
      await api().get(`/api/v1/payroll-runs/${run.run.id}/bank-file/preview`),
      200,
      'preview',
    );
    expect(preview.rows).toEqual([
      {
        name: 'Kavya Reddy',
        accountLast4: '4455',
        ifsc: 'HDFC0001234',
        amountMinor: 3_000_000,
        reference: `SALARY ${prev.year}-${String(prev.month).padStart(2, '0')}`,
      },
    ]);
    expect(preview.missing).toEqual([{ name: 'Arjun Das', reason: 'No bank account or IFSC recorded.' }]);
    expect(JSON.stringify(preview)).not.toContain('001122334455');
    const file = await api().get(`/api/v1/payroll-runs/${run.run.id}/bank-file`);
    expect(file.status).toBe(200);
    expect(file.text).toContain('Kavya Reddy,001122334455,HDFC0001234,30000.00,');
    expect(file.text).not.toContain('Arjun Das');
    const log = await ok(await api().get('/api/v1/bank-files'), 200, 'log');
    expect(log.data[0]).toMatchObject({
      kind: 'payroll',
      reference: run.run.number,
      rows: 1,
      totalMinor: 3_000_000,
      skipped: 1,
    });
    // The audit trail never holds the account number.
    const audit = await withAdmin((c) =>
      c.query(
        `SELECT changes::text AS c FROM audit.events WHERE tenant_id = $1 AND action = 'bank_file.created'`,
        [tenant.id],
      ),
    );
    expect(audit.rows[0].c).not.toContain('001122334455');
  });

  it('pays vendors for chosen goods receipts', async () => {
    m.store = await create(m.manager, '/api/v1/stores', {
      branchId: tenant.branchId,
      code: 'MAIN-PH',
      name: 'Main pharmacy',
    });
    const vendor = await create(m.manager, '/api/v1/vendors', {
      code: `V${word()}`.toUpperCase().slice(0, 10),
      name: 'City Pharma',
    });
    const tax = await create(api(), '/api/v1/masters/tax-codes', {
      code: `M${word()}`,
      name: 'GST 12',
      rateBp: 1200,
      sacHsn: '3004',
    });
    m.medicine = await create(api(), '/api/v1/masters/medicines', {
      genericName: 'Paracetamol',
      dosageForm: 'tablet',
      strength: '500 mg',
      route: 'oral',
      taxCodeId: tax.id,
      barcode: '8901234567890',
    });
    expect(m.medicine.barcode).toBe('8901234567890');
    const grn = await create(m.manager, '/api/v1/goods-receipts', {
      storeId: m.store.id,
      vendorId: vendor.id,
      vendorInvoiceNo: 'INV-77',
      vendorInvoiceDate: today,
      lines: [
        {
          medicineId: m.medicine.id,
          batchNo: 'PCM2401',
          expiryDate: `${Number(today.slice(0, 4)) + 2}${today.slice(4)}`,
          quantity: 100,
          rateMinor: 700,
          taxRateBp: 1200,
          mrpMinor: 1120,
        },
      ],
    });
    m.grn = grn;
    const none = await ok(
      await api()
        .post('/api/v1/bank-files/vendor/preview')
        .send({ goodsReceiptIds: [grn.id] }),
      200,
      'preview',
    );
    expect(none.rows).toEqual([]);
    expect(none.missing[0]).toMatchObject({ name: 'City Pharma' });
    expect(
      (
        await api()
          .put(`/api/v1/vendors/${vendor.id}/bank`)
          .send({ bankAccount: '5566778899', bankIfsc: null })
      ).status,
    ).toBe(422);
    const bank = await ok(
      await api()
        .put(`/api/v1/vendors/${vendor.id}/bank`)
        .send({ bankAccount: '5566778899', bankIfsc: 'icic0004321' }),
      200,
      'bank',
    );
    expect(bank).toEqual({ vendorId: vendor.id, bankAccountLast4: '8899', bankIfsc: 'ICIC0004321' });
    const preview = await ok(
      await api()
        .post('/api/v1/bank-files/vendor/preview')
        .send({ goodsReceiptIds: [grn.id] }),
      200,
      'preview',
    );
    expect(preview.rows[0]).toMatchObject({
      name: 'City Pharma',
      accountLast4: '8899',
      amountMinor: grn.totalMinor,
      reference: 'INV INV-77',
    });
    const file = await api()
      .post('/api/v1/bank-files/vendor')
      .send({ goodsReceiptIds: [grn.id] });
    expect(file.text).toContain('City Pharma,5566778899,ICIC0004321,');
    expect(
      (
        await api()
          .post('/api/v1/bank-files/vendor/preview')
          .send({ goodsReceiptIds: [m.bill.id] })
      ).status,
    ).toBe(404);
    // The purchase is in the day book too.
    const day = await ok(
      await api().get('/api/v1/accounting/preview').query({ from: today, to: today }),
      200,
      'preview',
    );
    expect(day.byType.find((g: Json) => g.source === 'purchase')).toMatchObject({
      type: 'Purchase',
      count: 1,
    });
  });
});

describe('AC-E3 biometric devices', () => {
  it('turns pushed punches into attendance (first in, last out) and refuses what it must (OP-02)', async () => {
    const e = await create(m.hr, '/api/v1/employees', {
      branchId: tenant.branchId,
      employmentType: 'permanent',
      joinedOn: firstOfPrev,
      fullName: 'Meena Iyer',
      designation: 'Lab Technician',
    });
    const device = await create(m.hr, '/api/v1/biometric-devices', {
      branchId: tenant.branchId,
      code: 'GATE-1',
      name: 'Main gate',
    });
    expect(device.key).toMatch(/^hmsdev_[a-z0-9]{12}_/);
    expect(
      (
        await m.reception
          .post('/api/v1/biometric-devices')
          .send({ branchId: tenant.branchId, code: 'X1', name: 'X' })
      ).status,
    ).toBe(403);
    const day = `${firstOfPrev.slice(0, 8)}10`;
    const push = (punches: Json[], key = device.key) =>
      bare(t.app).post('/api/device/v1/punches').set('Authorization', `Bearer ${key}`).send({ punches });
    expect((await push([{ employee: e.number, at: `${day}T09:00:00+05:30` }], 'hmsdev_wrong')).status).toBe(
      401,
    );
    const res = await ok(
      await push([
        { employee: e.number, at: `${day}T09:02:00+05:30` },
        { employee: e.number, at: `${day}T13:00:00+05:30` },
        { employee: e.number, at: `${day}T17:31:00+05:30` },
        { employee: 'NOBODY', at: `${day}T09:00:00+05:30` },
        { employee: e.number, at: `2019-01-01T09:00:00+05:30` },
      ]),
      200,
      'push',
    );
    expect(res).toMatchObject({ accepted: 3, duplicates: 0, days: 1 });
    expect(res.refused.map((r: Json) => r.reason)).toEqual([
      'No employee with this number at the device’s branch.',
      `${e.number} is not employed on 2019-01-01.`,
    ]);
    const again = await ok(await push([{ employee: e.number, at: `${day}T13:00:00+05:30` }]), 200, 'again');
    expect(again).toMatchObject({ accepted: 0, duplicates: 1 });
    const att = await ok(
      await m.hr.get('/api/v1/attendance/day').query({ branchId: tenant.branchId, date: day }),
      200,
      'attendance',
    );
    const row = (att.data as Json[]).find((a) => a.employee.id === e.id)!.entry;
    expect(row).toMatchObject({ status: 'present', source: 'device' });
    expect(new Date(row.inAt).toISOString()).toBe(new Date(`${day}T09:02:00+05:30`).toISOString());
    expect(new Date(row.outAt).toISOString()).toBe(new Date(`${day}T17:31:00+05:30`).toISOString());
    const log = await ok(await m.hr.get(`/api/v1/biometric-devices/${device.id}/punches`), 200, 'log');
    expect(log.data.filter((p: Json) => p.outcome === 'refused')).toHaveLength(2);
    expect(log.data.filter((p: Json) => p.outcome === 'accepted')).toHaveLength(3);
    await ok(await m.hr.post(`/api/v1/biometric-devices/${device.id}/deactivate`), 200, 'deactivate');
    expect((await push([{ employee: e.number, at: `${day}T18:00:00+05:30` }])).status).toBe(401);
    const list = await ok(await m.hr.get('/api/v1/biometric-devices'), 200, 'list');
    expect(list.data[0]).toMatchObject({ code: 'GATE-1', isActive: false });
    expect(list.data[0].lastSeenAt).toBeTruthy();
  });
});

describe('AC-E4 barcode lookup', () => {
  it('finds a medicine by its barcode with the batch to use first, or a batch by its number', async () => {
    const byBarcode = await ok(
      await m.pharmacist.get(`/api/v1/stores/${m.store.id}/barcode`).query({ code: '8901234567890' }),
      200,
      'barcode',
    );
    expect(byBarcode).toMatchObject({
      match: 'medicine',
      medicine: { id: m.medicine.id },
      batch: { batchNo: 'PCM2401', available: 100 },
    });
    const byBatch = await ok(
      await m.pharmacist.get(`/api/v1/stores/${m.store.id}/barcode`).query({ code: 'pcm2401' }),
      200,
      'batch',
    );
    expect(byBatch).toMatchObject({
      match: 'batch',
      medicine: { id: m.medicine.id },
      batch: { batchNo: 'PCM2401' },
    });
    expect(
      (
        await ok(
          await m.pharmacist.get(`/api/v1/stores/${m.store.id}/barcode`).query({ code: 'NOPE' }),
          200,
          'none',
        )
      ).match,
    ).toBe('none');
    expect(
      (await t.tenant(other.id).get(`/api/v1/stores/${m.store.id}/barcode`).query({ code: 'x' })).status,
    ).toBe(404);
  });
});

describe('AC-E5 discharge summary sharing', () => {
  it('sends the signed summary to the patient by email with the PDF, and logs it', async () => {
    const d = await addUser(
      t,
      tenant.id,
      [{ roleKey: 'doctor', scopeType: 'branch', scopeId: tenant.branchId }],
      { isPrescriber: true },
    );
    const dept = await create(api(), '/api/v1/departments', {
      branchId: tenant.branchId,
      code: `MED${word().toUpperCase()}`.slice(0, 12),
      name: 'Medicine',
    });
    const email = `discharge.${word().toLowerCase()}@example.test`;
    const p = await create(api(), '/api/v1/patients', {
      branchId: tenant.branchId,
      name: `${word()} ${word()}`,
      sex: 'male',
      ageYears: 61,
      email,
    });
    const admission = await create(api(), '/api/v1/admissions', {
      branchId: tenant.branchId,
      patientId: p.id,
      doctorId: d.membershipId,
      departmentId: dept.id,
      consentObtained: true,
    });
    expect(
      (
        await d.agent
          .post(`/api/v1/admissions/${admission.id}/discharge-summary/share`)
          .send({ channels: ['email'] })
      ).status,
    ).toBe(409);
    const summary = await create(d.agent, `/api/v1/visits/${admission.encounter.id}/documents`, {
      kind: 'discharge_summary',
      content: { diagnosis: 'As recorded by the doctor', course: 'Uneventful' },
    });
    await ok(
      await d.agent
        .post(`/api/v1/clinical-documents/${summary.id}/sign`)
        .set(ifMatch(summary.version))
        .send({}),
      200,
      'sign',
    );
    expect(
      (
        await m.billing
          .post(`/api/v1/admissions/${admission.id}/discharge-summary/share`)
          .send({ channels: ['email'] })
      ).status,
    ).toBe(403);
    const shared = await ok(
      await d.agent
        .post(`/api/v1/admissions/${admission.id}/discharge-summary/share`)
        .send({ channels: ['email'] }),
      200,
      'share',
    );
    expect(shared.data[0]).toMatchObject({ channel: 'email', recipient: email });
    expect(shared.abdm).toBe('not_applicable');
    await t.app.get(NotificationService).dispatchTenant(tenant.id);
    const mail = t.mail.outbox.find((x) => x.to === email)!;
    expect(mail.subject).toContain('discharge summary');
    expect(mail.attachments?.[0]).toMatchObject({ contentType: 'application/pdf' });
    expect(mail.attachments![0]!.content.subarray(0, 4).toString()).toBe('%PDF');
    const list = await ok(
      await api().get(`/api/v1/admissions/${admission.id}/discharge-summary/shares`),
      200,
      'list',
    );
    expect(list.data).toHaveLength(1);
  });
});

describe('AC-E6 permissions, isolation, entitlement', () => {
  it('keeps every part to its permission, its organization and its plan', async () => {
    const o = t.tenant(other.id);
    expect((await o.get('/api/v1/accounting/exports')).body.data).toEqual([]);
    expect((await o.get('/api/v1/bank-files')).body.data).toEqual([]);
    expect((await o.get('/api/v1/biometric-devices')).body.data).toEqual([]);
    expect((await m.reception.get('/api/v1/bank-files')).status).toBe(403);
    expect((await m.accountant.get('/api/v1/bank-files')).status).toBe(403);
    await override(tenant.id, 'feature.module.hr', { enabled: false });
    expect((await m.hr.get('/api/v1/biometric-devices')).status).toBe(403);
    await revoke(tenant.id, 'feature.module.hr');
  });
});
