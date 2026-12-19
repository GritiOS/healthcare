import { readFileSync } from 'node:fs';
import { expect, Page } from '@playwright/test';
import { test } from '@playwright/test';
import { apiSession, linkFromMail, PASSWORD, signIn } from '../helpers';

/**
 * Phase 16E AC-E7: a day's UPI bill previewed and exported as a balanced journal, a ledger renamed → salaries of an
 * approved payroll run and a vendor's goods receipt paid by bank files → an attendance device registered on screen and
 * its pushed punches seen (accepted and refused) → a medicine scanned into a counter sale by its barcode → the
 * wristband checked before giving medicines → the signed discharge summary sent to the patient and logged.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const API = 'http://localhost:3000';
const run = Date.now().toString(36);
const ownerEmail = `operations.${run}@example.test`;
const patientEmail = `meena.${run}@example.test`;
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const card = (page: Page, title: string) =>
  page.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) });
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const ist = new Date(Date.now() + 5.5 * 3600_000);
const prev =
  ist.getUTCMonth() === 0
    ? { year: ist.getUTCFullYear() - 1, month: 12 }
    : { year: ist.getUTCFullYear(), month: ist.getUTCMonth() };
const firstOfPrev = `${prev.year}-${String(prev.month).padStart(2, '0')}-01`;
const BARCODE = `890${run.padStart(10, '0').slice(-10)}`;

test.use({ timezoneId: 'Asia/Kolkata', acceptDownloads: true });

test.describe.serial('Phase 16E: operations integrations', () => {
  test('accounting export → bank files → attendance device → barcode sale → wristband → discharge summary sent', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('hospital');
    await page.getByLabel('Clinic or hospital name').fill(`Riverside Hospital ${run}`);
    await page.getByLabel('Your name').fill('Dr. Anil Kapoor');
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000165');
    await page.getByLabel('Address').fill('3 River Road');
    await page.getByLabel('City').fill('Nagpur');
    await page.getByLabel('State').fill('Maharashtra');
    await page.getByLabel('PIN code').fill('440001');
    await page.getByRole('button', { name: 'Start free trial' }).click();
    await expect(page.getByText(`Check ${ownerEmail}`)).toBeVisible();
    await page.goto(await linkFromMail(ownerEmail, '/accept-invitation'));
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    const secret = await signIn(page, WEB, ownerEmail);

    // Set-up through the API (screens tested in earlier phases): a bill paid by UPI today, an approved payroll run,
    // a pharmacy store with a goods receipt of a barcoded medicine, and an admission with a signed discharge summary.
    const api = await apiSession(ownerEmail, secret);
    const branchId = (await api.get<{ data: { id: string }[] }>('/api/v1/branches')).data[0]!.id;
    const me = await api.get<{ version: number }>(`/api/v1/users/${api.membershipId}`);
    await api.send('PATCH', `/api/v1/users/${api.membershipId}`, { isPrescriber: true }, me.version);
    const gst = await api.send<{ id: string }>('POST', '/api/v1/masters/tax-codes', {
      code: 'GST18',
      name: 'GST 18',
      rateBp: 1800,
      sacHsn: '999311',
    });
    const cat = await api.send<{ id: string }>('POST', '/api/v1/masters/service-categories', {
      code: 'PROC',
      name: 'Procedures',
    });
    const svc = await api.send<{ id: string }>('POST', '/api/v1/masters/services', {
      code: 'DRESS',
      name: 'Dressing',
      kind: 'procedure',
      categoryId: cat.id,
      taxCodeId: gst.id,
    });
    await api.send('POST', '/api/v1/tariffs', {
      serviceId: svc.id,
      scopeType: 'organization',
      amountMinor: 50000,
    });
    const patient = await api.send<{ id: string }>('POST', '/api/v1/patients', {
      branchId,
      name: 'Meena Joshi',
      sex: 'female',
      ageYears: 58,
      email: patientEmail,
    });
    const visit = await api.send<{ id: string }>('POST', '/api/v1/visits/direct', {
      branchId,
      patientId: patient.id,
    });
    await api.send('POST', `/api/v1/visits/${visit.id}/charges`, { serviceId: svc.id });
    const bill = await api.send<{ id: string; totalMinor: number }>(
      'POST',
      `/api/v1/visits/${visit.id}/bills`,
      {},
    );
    await api.send('POST', `/api/v1/bills/${bill.id}/payments`, {
      amountMinor: bill.totalMinor,
      mode: 'upi',
      reference: 'UPI-16E',
    });

    const basic = await api.send<{ id: string }>('POST', '/api/v1/pay-components', {
      kind: 'earning',
      code: 'BASIC',
      name: 'Basic pay',
      calc: 'fixed',
    });
    const nurse = await api.send<{ id: string; number: string }>('POST', '/api/v1/employees', {
      branchId,
      employmentType: 'permanent',
      joinedOn: firstOfPrev,
      fullName: 'Kavya Reddy',
      designation: 'Staff Nurse',
      bankAccount: '001122334455',
      bankIfsc: 'HDFC0001234',
    });
    await api.send('PUT', `/api/v1/employees/${nurse.id}/pay`, {
      lines: [{ componentId: basic.id, amountMinor: 3_000_000 }],
    });
    const payroll = await api.send<{ run: { id: string; number: string; version: number } }>(
      'POST',
      '/api/v1/payroll-runs',
      { branchId, year: prev.year, month: prev.month },
    );
    await api.send('POST', `/api/v1/payroll-runs/${payroll.run.id}/approve`, {}, payroll.run.version);

    const store = await api.send<{ id: string }>('POST', '/api/v1/stores', {
      branchId,
      code: 'MAIN-PH',
      name: 'Main pharmacy',
    });
    const vendor = await api.send<{ id: string }>('POST', '/api/v1/vendors', {
      code: 'CITYPH',
      name: 'City Pharma',
    });
    const gst12 = await api.send<{ id: string }>('POST', '/api/v1/masters/tax-codes', {
      code: 'GST12',
      name: 'GST 12',
      rateBp: 1200,
      sacHsn: '3004',
    });
    const medicine = await api.send<{ id: string }>('POST', '/api/v1/masters/medicines', {
      genericName: 'Paracetamol',
      dosageForm: 'tablet',
      strength: '500 mg',
      route: 'oral',
      taxCodeId: gst12.id,
      barcode: BARCODE,
    });
    const grn = await api.send<{ id: string; number: string }>('POST', '/api/v1/goods-receipts', {
      storeId: store.id,
      vendorId: vendor.id,
      vendorInvoiceNo: 'INV-77',
      vendorInvoiceDate: today,
      lines: [
        {
          medicineId: medicine.id,
          batchNo: 'PCM2401',
          expiryDate: `${Number(today.slice(0, 4)) + 2}${today.slice(4)}`,
          quantity: 100,
          rateMinor: 700,
          taxRateBp: 1200,
          mrpMinor: 1120,
        },
      ],
    });

    const dept = await api.send<{ id: string }>('POST', '/api/v1/departments', {
      branchId,
      code: 'MED',
      name: 'General Medicine',
    });
    const admission = await api.send<{ id: string; number: string; encounter: { id: string } }>(
      'POST',
      '/api/v1/admissions',
      {
        branchId,
        patientId: patient.id,
        doctorId: api.membershipId,
        departmentId: dept.id,
        consentObtained: true,
      },
    );
    const summary = await api.send<{ id: string; version: number }>(
      'POST',
      `/api/v1/visits/${admission.encounter.id}/documents`,
      {
        kind: 'discharge_summary',
        content: { diagnosis: 'Cellulitis of the left leg', course: 'Settled on IV antibiotics.' },
      },
    );
    await api.send('POST', `/api/v1/clinical-documents/${summary.id}/sign`, {}, summary.version);
    const adm = await api.get<{ admission: { version: number } }>(`/api/v1/admissions/${admission.id}`);
    await api.send(
      'POST',
      `/api/v1/admissions/${admission.id}/discharge/initiate`,
      { type: 'normal' },
      adm.admission.version,
    );
    await page.reload();

    // AC-E1: the day book previewed as balanced vouchers, a ledger renamed, and the journal downloaded and logged.
    await nav(page, 'Accounting export');
    const ledgers = card(page, 'Ledger names');
    await ledgers.getByLabel('Ledger for UPI receipts').fill('UPI collections');
    await ledgers.getByRole('button', { name: 'Save names' }).click();
    await expect(ledgers.getByRole('button', { name: 'Save names' })).toBeDisabled();
    const exp = card(page, 'Export');
    await exp.getByLabel('From').fill(today);
    await exp.getByLabel('To').fill(today);
    await exp.getByRole('button', { name: 'Preview' }).click();
    await expect(exp.getByRole('row', { name: /Sales/ }).first()).toBeVisible();
    await expect(exp.getByText('Balanced')).toBeVisible();
    await capture(page, '1-accounting-preview');
    const [journal] = await Promise.all([
      page.waitForEvent('download'),
      exp.getByRole('button', { name: 'Download' }).click(),
    ]);
    const csv = readFileSync((await journal.path())!, 'utf8');
    expect(csv.split('\r\n')[0]).toBe('Date,Voucher type,Voucher number,Ledger,Debit,Credit,Narration');
    expect(csv).toContain('UPI collections');
    expect(csv).toContain('Output GST');
    await expect(card(page, 'Exports made').getByRole('row')).toHaveCount(2);
    await capture(page, '2-accounting-exported');

    // AC-E2: salaries of the approved run, then a vendor's goods receipt once its bank details are recorded.
    await nav(page, 'Bank files');
    const salaries = card(page, 'Salaries');
    await salaries.getByLabel('Approved payroll run').selectOption({ index: 1 });
    await salaries.getByRole('button', { name: 'Preview' }).click();
    const payee = salaries.getByRole('row', { name: /Kavya Reddy/ });
    await expect(payee).toContainText('••••4455');
    await expect(payee).not.toContainText('001122334455');
    const [salaryFile] = await Promise.all([
      page.waitForEvent('download'),
      salaries.getByRole('button', { name: 'Download file' }).click(),
    ]);
    expect(readFileSync((await salaryFile.path())!, 'utf8')).toContain(
      'Kavya Reddy,001122334455,HDFC0001234,30000.00,',
    );
    const bankCard = card(page, 'Vendor bank details');
    await bankCard.getByLabel('Vendor').selectOption({ label: 'City Pharma' });
    await bankCard.getByLabel('Account number').fill('5566778899');
    await bankCard.getByLabel('IFSC').fill('ICIC0004321');
    await bankCard.getByRole('button', { name: 'Save bank details' }).click();
    await expect(bankCard.getByLabel('Account number')).toHaveValue('');
    const vendorsCard = card(page, 'Vendor payments');
    await vendorsCard.getByLabel(new RegExp(grn.number)).check();
    await vendorsCard.getByRole('button', { name: 'Preview' }).click();
    await expect(vendorsCard.getByRole('row', { name: /City Pharma/ })).toContainText('INV INV-77');
    const [vendorFile] = await Promise.all([
      page.waitForEvent('download'),
      vendorsCard.getByRole('button', { name: 'Download file' }).click(),
    ]);
    expect(readFileSync((await vendorFile.path())!, 'utf8')).toContain('City Pharma,5566778899,ICIC0004321,');
    await expect(card(page, 'Files made').getByRole('row')).toHaveCount(3);
    await capture(page, '3-bank-files');

    // AC-E3: a device registered on screen; its key pushes punches; a stranger's punch is refused and logged.
    await nav(page, 'Attendance devices');
    const reg = card(page, 'Register a device');
    await reg.getByLabel('Branch').selectOption(branchId);
    await reg.getByLabel('Device code').fill('GATE-1');
    await reg.getByLabel('Device name').fill('Main gate reader');
    await reg.getByRole('button', { name: 'Register device' }).click();
    const key = (await page.getByTestId('new-device-key').textContent())!.trim();
    expect(key).toMatch(/^hmsdev_/);
    const day = `${firstOfPrev.slice(0, 8)}10`;
    const push = await fetch(`${API}/api/device/v1/punches`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        punches: [
          { employee: nurse.number, at: `${day}T09:02:00+05:30` },
          { employee: nurse.number, at: `${day}T17:31:00+05:30` },
          { employee: 'NOBODY-9', at: `${day}T09:00:00+05:30` },
        ],
      }),
    });
    expect(push.status).toBe(200);
    const pushed = (await push.json()) as { accepted: number; refused: { employee: string }[] };
    expect(pushed.accepted).toBe(2);
    expect(pushed.refused.map((r) => r.employee)).toEqual(['NOBODY-9']);
    await page.reload();
    const device = card(page, 'Devices').getByRole('row', { name: /GATE-1/ });
    await expect(device).toContainText('Main gate reader');
    await device.getByRole('button', { name: 'Punches' }).click();
    const log = page.getByRole('dialog', { name: 'Punches from GATE-1' });
    await expect(log.getByText('accepted')).toHaveCount(2);
    await expect(log.getByRole('row', { name: /refused/ })).toContainText('NOBODY-9');
    await capture(page, '4-device-punches');
    await page.keyboard.press('Escape');
    const attendance = await api.get<{
      data: { employee: { id: string }; entry: { source: string; status: string } | null }[];
    }>(`/api/v1/attendance/day?branchId=${branchId}&date=${day}`);
    expect(attendance.data.find((d) => d.employee.id === nurse.id)?.entry).toMatchObject({
      source: 'device',
      status: 'present',
    });

    // AC-E4: the pack's barcode adds the medicine to a counter sale; a second scan adds a unit.
    await nav(page, 'Pharmacy');
    await page.getByRole('button', { name: 'New counter sale' }).click();
    const sale = page.getByRole('dialog', { name: 'Counter sale' });
    const scan = sale.getByLabel('Scan barcode');
    await scan.fill(BARCODE);
    await scan.press('Enter');
    await expect(sale.getByText('batch PCM2401 (100 in stock)')).toBeVisible();
    await expect(sale.getByLabel('Medicine 1')).toHaveValue(medicine.id);
    await expect(sale.getByLabel('Units 1')).toHaveValue('1');
    await scan.fill(BARCODE);
    await scan.press('Enter');
    await expect(sale.getByLabel('Units 1')).toHaveValue('2');
    await scan.fill('NO-SUCH-CODE');
    await scan.press('Enter');
    await expect(sale.getByText('Nothing in this store matches NO-SUCH-CODE.')).toBeVisible();
    await capture(page, '5-barcode-sale');
    await page.keyboard.press('Escape');

    // AC-E4: the wristband scanned before giving medicines; AC-E5: the signed summary sent to the patient.
    await page.goto(`${WEB}/admissions/${admission.id}`);
    const wrist = page.getByLabel('Scan wristband');
    await wrist.fill('IP-WRONG');
    await wrist.press('Enter');
    await expect(page.getByText(`Wrong patient: this wristband is not ${admission.number}`)).toBeVisible();
    await wrist.fill(admission.number);
    await wrist.press('Enter');
    await expect(page.getByText(`Right patient (${admission.number})`)).toBeVisible();
    await page.getByRole('button', { name: 'Send summary to patient' }).click();
    const share = page.getByRole('dialog', { name: 'Send the discharge summary' });
    await share.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(share.getByText('Sent.')).toBeVisible();
    await expect(share.getByRole('row', { name: new RegExp(patientEmail) })).toContainText('Email');
    await capture(page, '6-discharge-summary-sent');

    // The email itself (with the PDF) goes out from the worker, which browser tests do not run: the integration
    // test operations.e2e.test.ts checks it.
  });
});
