import { expect, Page, test } from '@playwright/test';
import { apiSession, grantOverride, linkFromMail, PASSWORD, signIn } from '../helpers';

/**
 * Phase 14B AC-B8: a frequency is set up → the doctor orders a medicine for an admitted patient → the pharmacy issues
 * it to the ward and takes back a unit → the nurse records the due dose with its batch → intake and output, a
 * nursing note and the shift handover → discharge with the nursing and pharmacy clearances.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `nursing.${run}@example.test`;
const PATIENT = 'Lakshmi Varma';
const IST = 5.5 * 3_600_000;
/** IST wall-clock parts of an instant: date (YYYY-MM-DD) and time (HH:MM). */
const ist = (ms: number) => {
  const s = new Date(ms + IST).toISOString();
  return { date: s.slice(0, 10), time: s.slice(11, 16) };
};
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const card = (page: Page, title: string) =>
  page.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) });

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('Phase 14B: nursing and inpatient medication', () => {
  test('order → ward supply → MAR → intake/output → handover → discharge', async ({ page }) => {
    test.setTimeout(360_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('hospital');
    await page.getByLabel('Clinic or hospital name').fill(`Varma Nursing Home ${run}`);
    await page.getByLabel('Your name').fill('Dr. Arjun Varma');
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000142');
    await page.getByLabel('Address').fill('3 Temple Street');
    await page.getByLabel('City').fill('Thrissur');
    await page.getByLabel('State').fill('Kerala');
    await page.getByLabel('PIN code').fill('680001');
    await page.getByRole('button', { name: 'Start free trial' }).click();
    await expect(page.getByText(`Check ${ownerEmail}`)).toBeVisible();
    await page.goto(await linkFromMail(ownerEmail, '/accept-invitation'));
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    const secret = await signIn(page, WEB, ownerEmail);

    // Set-up through the API (screens tested in earlier phases). The owner holds every permission, so one person
    // plays doctor, pharmacist and nurse here; the role split is covered by the integration tests.
    const api = await apiSession(ownerEmail, secret);
    await grantOverride(api.tenantId, 'limit.beds', { limit: 20 });
    const branchId = (await api.get<{ data: { id: string }[] }>('/api/v1/branches')).data[0]!.id;
    const dept = await api.send<{ id: string }>('POST', '/api/v1/departments', {
      branchId,
      code: 'MED',
      name: 'General Medicine',
    });
    const me = await api.get<{ version: number }>(`/api/v1/users/${api.membershipId}`);
    await api.send('PATCH', `/api/v1/users/${api.membershipId}`, { isPrescriber: true }, me.version);
    await api.send('PUT', `/api/v1/doctors/${api.membershipId}/profile`, {
      registrationCouncil: 'Kerala State Medical Council',
      registrationNumber: `KL14B${run}`,
      departmentIds: [dept.id],
    });
    const cat = await api.send<{ id: string }>('POST', '/api/v1/masters/service-categories', {
      code: 'IPD',
      name: 'Inpatient',
    });
    const bedService = await api.send<{ id: string }>('POST', '/api/v1/masters/services', {
      code: 'BED-GEN',
      name: 'General ward bed (per day)',
      kind: 'bed',
      categoryId: cat.id,
    });
    await api.send('POST', '/api/v1/tariffs', {
      serviceId: bedService.id,
      scopeType: 'organization',
      amountMinor: 150000,
    });
    const bedCat = await api.send<{ id: string }>('POST', '/api/v1/bed-categories', {
      code: 'GEN',
      name: 'General ward',
      serviceId: bedService.id,
    });
    const ward = await api.send<{ id: string }>('POST', '/api/v1/wards', {
      branchId,
      departmentId: dept.id,
      code: 'GW',
      name: 'General Ward',
    });
    const bed = await api.send<{ id: string }>('POST', '/api/v1/beds', {
      wardId: ward.id,
      code: 'GW-1',
      categoryId: bedCat.id,
    });
    const gst = await api.send<{ id: string }>('POST', '/api/v1/masters/tax-codes', {
      code: 'GST12',
      name: 'GST 12%',
      rateBp: 1200,
      sacHsn: '3004',
    });
    await api.send('POST', '/api/v1/masters/medicines', {
      genericName: 'Paracetamol',
      dosageForm: 'tablet',
      strength: '500 mg',
      route: 'oral',
      schedule: 'none',
      taxCodeId: gst.id,
    });
    const medicines = await api.get<{ data: { id: string }[] }>('/api/v1/masters/medicines');
    const store = await api.send<{ id: string }>('POST', '/api/v1/stores', {
      branchId,
      code: 'IP-PH',
      name: 'Inpatient pharmacy',
    });
    const vendor = await api.send<{ id: string }>('POST', '/api/v1/vendors', {
      code: 'KDIST',
      name: 'Kerala Distributors',
    });
    const now = Date.now();
    await api.send('POST', '/api/v1/goods-receipts', {
      storeId: store.id,
      vendorId: vendor.id,
      vendorInvoiceNo: `INV-${run}`,
      vendorInvoiceDate: ist(now).date,
      lines: [
        {
          medicineId: medicines.data[0]!.id,
          batchNo: 'PCM2611',
          expiryDate: ist(now + 400 * 86_400_000).date,
          quantity: 100,
          rateMinor: 150,
          taxRateBp: 1200,
          mrpMinor: 224,
        },
      ],
    });
    const patient = await api.send<{ id: string }>('POST', '/api/v1/patients', {
      branchId,
      name: PATIENT,
      sex: 'female',
      ageYears: 67,
    });
    // Admitted two hours ago and received in the ward.
    const admittedAt = now - 2 * 3_600_000;
    const admission = await api.send<{ id: string; version: number; encounter: { id: string } }>(
      'POST',
      '/api/v1/admissions',
      {
        branchId,
        patientId: patient.id,
        doctorId: api.membershipId,
        departmentId: dept.id,
        bedId: bed.id,
        admittedAt: new Date(admittedAt).toISOString(),
        consentObtained: true,
      },
    );
    await api.send('POST', `/api/v1/admissions/${admission.id}/receive`, {}, admission.version);

    // Ward set-up: a once-daily frequency whose time was 20 minutes ago, so a dose is due now.
    // 20 minutes ago, but never before today's midnight in India (a dose of yesterday is not due on today's chart).
    const sinceMidnight = (now + IST) % 86_400_000;
    const dueAt = ist(now - Math.min(20 * 60_000, sinceMidnight));
    await nav(page, 'Ward set-up');
    const freqCard = card(page, 'Medication frequencies');
    await freqCard.getByRole('button', { name: 'Add frequency' }).click();
    let dialog = page.getByRole('dialog', { name: 'Add frequency' });
    await dialog.getByLabel('Code').fill('OD');
    await dialog.getByLabel('Name').fill('Once a day');
    await dialog.getByLabel('Administration times (HH:MM)').fill(dueAt.time);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect(freqCard.getByRole('cell', { name: dueAt.time })).toBeVisible();

    // The doctor orders paracetamol from the time of admission.
    const chartUrl = `${WEB}/admissions/${admission.id}`;
    await page.goto(chartUrl);
    const meds = card(page, 'Medication orders and MAR');
    await meds.getByRole('button', { name: 'Order medicine' }).click();
    dialog = page.getByRole('dialog', { name: 'Order medicine' });
    await dialog.getByLabel('Medicine (master)').selectOption({ label: 'Paracetamol 500 mg' });
    await dialog.getByLabel('Dose', { exact: true }).fill('500 mg');
    await dialog.getByLabel('Frequency').selectOption({ label: `OD – Once a day (${dueAt.time})` });
    const start = ist(admittedAt + 60_000);
    await dialog.getByLabel('Starts').fill(`${start.date}T${start.time}`);
    await dialog.getByLabel('Duration (days)').fill('3');
    await dialog.getByRole('button', { name: 'Order' }).click();
    await expect(dialog).toBeHidden();
    const order = meds.getByRole('listitem').filter({ hasText: 'Paracetamol 500 mg' });
    await expect(order.getByText('Active')).toBeVisible();
    await expect(order.getByText('Due', { exact: true })).toBeVisible();

    // The pharmacy sees the order on its work list and issues five tablets; one comes back unused.
    await nav(page, 'Ward supply');
    await expect(page.getByRole('link', { name: new RegExp(PATIENT) })).toBeVisible();
    await capture(page, '1-ward-supply-list');
    await page.getByRole('link', { name: new RegExp(PATIENT) }).click();
    const supply = card(page, 'Ward medicines');
    await supply.getByRole('button', { name: 'Issue medicines' }).click();
    dialog = page.getByRole('dialog', { name: 'Issue medicines to the ward' });
    await dialog.getByLabel(/^Paracetamol 500 mg/).fill('5');
    await dialog.getByRole('button', { name: 'Issue' }).click();
    await expect(dialog).toBeHidden();
    await expect(supply.getByText('Unbilled')).toBeVisible();
    await supply.getByRole('button', { name: 'Return' }).click();
    dialog = page.getByRole('dialog', { name: 'Return Paracetamol 500 mg' });
    await dialog.getByLabel('Units (up to 5)').fill('1');
    await dialog.getByRole('button', { name: 'Return to store' }).click();
    await expect(dialog).toBeHidden();
    await expect(supply.getByText('5 (−1)')).toBeVisible();

    // The nurse records the due dose with the supplied batch.
    await order.getByRole('button', { name: 'Record' }).click();
    dialog = page.getByRole('dialog', { name: /^Paracetamol 500 mg – dose of / });
    await dialog.getByLabel('Batch (ward stock)').selectOption({ label: 'PCM2611' });
    await dialog.getByRole('button', { name: 'Record' }).click();
    await expect(dialog).toBeHidden();
    await expect(order.getByText('Given', { exact: true })).toBeVisible();
    await expect(order.getByText(/batch PCM2611/)).toBeVisible();
    await capture(page, '2-mar');

    // Intake and output with the day's balance; a nursing assessment.
    const io = card(page, 'Intake and output');
    for (const [kind, route, ml] of [
      ['Intake', 'Oral', '600'],
      ['Output', 'Urine', '450'],
    ] as const) {
      await io.getByRole('button', { name: 'Record' }).click();
      dialog = page.getByRole('dialog', { name: 'Record intake or output' });
      await dialog.getByLabel('Kind').selectOption({ label: kind });
      await dialog.getByLabel('Route').selectOption({ label: route });
      await dialog.getByLabel('Volume (ml)').fill(ml);
      await dialog.getByRole('button', { name: 'Record' }).click();
      await expect(dialog).toBeHidden();
    }
    const balance = page.getByRole('table', { name: '24-hour balance' });
    await expect(balance.getByRole('cell', { name: '150', exact: true })).toBeVisible();
    const notes = card(page, 'Nursing notes');
    await notes.getByRole('button', { name: 'Write' }).click();
    dialog = page.getByRole('dialog', { name: 'Nursing note' });
    await dialog.getByLabel('Kind').selectOption({ label: 'Nursing assessment' });
    await dialog.getByLabel('Note').fill('Alert and oriented. Skin intact. Ambulant with support.');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect(notes.getByText('Alert and oriented.', { exact: false })).toBeVisible();
    await capture(page, '3-nursing-chart');

    // The nursing station shows the patient; the nurse writes the shift handover.
    await nav(page, 'Nursing station');
    await expect(page.getByRole('link', { name: PATIENT })).toBeVisible();
    await page.getByLabel('Handover note').fill('Bed GW-1: stable, paracetamol given, oral intake fair.');
    await page.getByRole('button', { name: 'Write handover' }).click();
    await expect(page.getByRole('list', { name: 'Handovers today' })).toContainText('paracetamol given');
    await capture(page, '4-nursing-station');

    // Discharge: summary signed and the bill paid through the API (earlier phases test them on screen).
    const doc = await api.send<{ id: string; version: number }>(
      'POST',
      `/api/v1/visits/${admission.encounter.id}/documents`,
      { kind: 'discharge_summary', content: { diagnosis: 'Viral fever', course: 'Recovered with rest.' } },
    );
    await api.send('POST', `/api/v1/clinical-documents/${doc.id}/sign`, {}, doc.version);
    await page.goto(chartUrl);
    await page.getByRole('button', { name: 'Initiate discharge' }).click();
    dialog = page.getByRole('dialog', { name: 'Initiate discharge' });
    await dialog.getByRole('button', { name: 'Initiate discharge' }).click();
    await expect(dialog).toBeHidden();
    const clearances = page.getByRole('list', { name: 'Clearances' });
    await expect(
      clearances.getByRole('listitem').filter({ hasText: 'Nursing' }).getByText('Cleared'),
    ).toBeVisible();
    await expect(
      clearances.getByRole('listitem').filter({ hasText: 'Pharmacy' }).getByText('Pending'),
    ).toBeVisible();
    await capture(page, '5-clearances');
    await card(page, 'Ward medicines').getByRole('button', { name: 'Give pharmacy clearance' }).click();
    await expect(
      clearances.getByRole('listitem').filter({ hasText: 'Pharmacy' }).getByText('Cleared'),
    ).toBeVisible();
    const bill = await api.send<{ id: string; totalMinor: number; lines: { description: string }[] }>(
      'POST',
      `/api/v1/admissions/${admission.id}/bills`,
      {},
    );
    expect(bill.lines.some((l) => l.description.startsWith('Paracetamol'))).toBe(true);
    await api.send('POST', `/api/v1/bills/${bill.id}/payments`, {
      amountMinor: bill.totalMinor,
      mode: 'cash',
    });
    await page.reload();
    await expect(page.getByRole('list', { name: 'Clearances' }).getByText('Cleared')).toHaveCount(4);
    await page.getByRole('button', { name: 'Complete discharge' }).click();
    await expect(page.getByText('The patient is discharged and the bed is sent for cleaning.')).toBeVisible();
    // The order stopped with the stay.
    await expect(card(page, 'Medication orders and MAR').getByText('Stopped', { exact: true })).toBeVisible();
    await capture(page, '6-discharged');
  });
});
