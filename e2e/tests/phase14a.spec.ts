import { expect, Page, test } from '@playwright/test';
import { apiSession, grantOverride, linkFromMail, PASSWORD, signIn } from '../helpers';

/**
 * Phase 14A AC-A9: ward set-up → a doctor advises admission on an OPD visit → a deposit → the desk admits the
 * patient to a bed and the ward receives them → bed transfer and cleaning → a progress note → an interim bill →
 * the discharge summary → discharge initiated → the final bill with the bed day, paid → discharge completed → the
 * bed is cleaned.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `ipd.${run}@example.test`;
const deskEmail = `ipdesk.${run}@example.test`;
const DOCTOR = 'Dr. Meera Pillai';
const PATIENT = 'Joseph Mathew';
const istDate = (days = 0) =>
  new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const card = (page: Page, title: string) =>
  page.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) });

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('Phase 14A: wards, beds and admissions', () => {
  test('admission request to discharge, with bed transfer, notes and bills', async ({ page, browser }) => {
    test.setTimeout(360_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('hospital');
    await page.getByLabel('Clinic or hospital name').fill(`Pillai Hospital ${run}`);
    await page.getByLabel('Your name').fill(DOCTOR);
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000141');
    await page.getByLabel('Address').fill('8 Church Road');
    await page.getByLabel('City').fill('Kottayam');
    await page.getByLabel('State').fill('Kerala');
    await page.getByLabel('PIN code').fill('686001');
    await page.getByRole('button', { name: 'Start free trial' }).click();
    await expect(page.getByText(`Check ${ownerEmail}`)).toBeVisible();
    await page.goto(await linkFromMail(ownerEmail, '/accept-invitation'));
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    const secret = await signIn(page, WEB, ownerEmail);

    // Set-up through the API (screens tested in earlier phases): the owner practises as a doctor of the medicine
    // department; a bed service and a dressing are priced; the trial gets a bed limit (P14-4); a receptionist.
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
      registrationNumber: `KL14${run}`,
      departmentIds: [dept.id],
    });
    // This journey covers the 14A clearances; nursing and pharmacy (14B) are covered by phase14b.spec.ts.
    await api.send('PUT', '/api/v1/settings/ipd.dischargeClearances', {
      scopeType: 'branch',
      scopeId: branchId,
      value: ['summary', 'billing'],
    });
    const days = [1, 2, 3, 4, 5, 6, 7];
    await api.send('PUT', `/api/v1/branches/${branchId}/hours`, {
      sessions: days.map((weekday) => ({ weekday, opensAt: '00:00', closesAt: '23:59' })),
    });
    await api.send('PUT', `/api/v1/doctors/${api.membershipId}/availability`, {
      rows: days.map((weekday) => ({
        branchId,
        weekday,
        startsAt: '00:00',
        endsAt: '23:45',
        slotMinutes: 15,
        validFrom: istDate(-1),
      })),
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
    const dressing = await api.send<{ id: string }>('POST', '/api/v1/masters/services', {
      code: 'DRS',
      name: 'Wound dressing',
      kind: 'procedure',
      categoryId: cat.id,
    });
    for (const [serviceId, amountMinor] of [
      [bedService.id, 150000],
      [dressing.id, 50000],
    ] as const)
      await api.send('POST', '/api/v1/tariffs', { serviceId, scopeType: 'organization', amountMinor });
    const patient = await api.send<{ id: string; uhid: string }>('POST', '/api/v1/patients', {
      branchId,
      name: PATIENT,
      sex: 'male',
      ageYears: 58,
    });
    const roles = await api.get<{ data: { id: string; key: string }[] }>('/api/v1/roles');
    await api.send('POST', '/api/v1/users/invitations', {
      email: deskEmail,
      name: 'Anitha Joseph',
      roles: [
        {
          roleId: roles.data.find((r) => r.key === 'receptionist')!.id,
          scopeType: 'branch',
          scopeId: branchId,
        },
      ],
    });

    // Ward set-up on screen: a bed category priced by the bed service, a ward of the department and two beds.
    await nav(page, 'Ward set-up');
    await card(page, 'Bed categories').getByRole('button', { name: 'Add category' }).click();
    let dialog = page.getByRole('dialog', { name: 'Add bed category' });
    await dialog.getByLabel('Code').fill('GEN');
    await dialog.getByLabel('Name').fill('General ward');
    await dialog
      .getByLabel('Bed service (priced by its tariff)')
      .selectOption({ label: 'General ward bed (per day) (BED-GEN)' });
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await card(page, 'Wards').getByRole('button', { name: 'Add ward' }).click();
    dialog = page.getByRole('dialog', { name: 'Add ward' });
    await dialog.getByLabel('Code').fill('GW');
    await dialog.getByLabel('Name').fill('General Ward');
    await dialog.getByLabel('Department (optional)').selectOption({ label: 'General Medicine' });
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    for (const code of ['GW-1', 'GW-2']) {
      await card(page, 'Beds').getByRole('button', { name: 'Add bed' }).click();
      dialog = page.getByRole('dialog', { name: 'Add bed' });
      await dialog.getByLabel('Ward').selectOption({ label: 'General Ward' });
      await dialog.getByLabel('Bed code').fill(code);
      await dialog.getByLabel('Category').selectOption({ label: 'General ward' });
      await dialog.getByRole('button', { name: 'Save' }).click();
      await expect(dialog).toBeHidden();
    }
    await expect(card(page, 'Beds').getByRole('row')).toHaveCount(3);
    await capture(page, '1-ward-setup');

    // The doctor sees the patient in OPD and advises admission.
    const token = await api.send<{ encounterId: string }>('POST', '/api/v1/queue/walk-in', {
      branchId,
      doctorId: api.membershipId,
      patientId: patient.id,
      reason: 'Fever and breathlessness',
    });
    await page.goto(`${WEB}/visits/${token.encounterId}`);
    await page.getByRole('button', { name: 'Start consultation' }).click();
    await page.getByRole('button', { name: 'Advise admission' }).click();
    dialog = page.getByRole('dialog', { name: 'Advise admission' });
    await dialog
      .getByLabel('Reason for admission')
      .fill('Community-acquired pneumonia, needs IV antibiotics');
    await dialog.getByLabel('Preferred bed category (optional)').selectOption({ label: 'General ward' });
    await dialog.getByRole('button', { name: 'Send to admission desk' }).click();
    await expect(dialog).toBeHidden();

    // The receptionist takes a deposit, then admits the patient from the request into bed GW-1.
    const deskContext = await browser.newContext({ timezoneId: 'Asia/Kolkata' });
    const desk = await deskContext.newPage();
    await desk.goto(await linkFromMail(deskEmail, '/accept-invitation'));
    await desk.getByLabel('Choose a password').fill(PASSWORD);
    await desk.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(desk).toHaveURL(/\/login/);
    await signIn(desk, WEB, deskEmail);
    await nav(desk, 'Cash & deposits');
    const deposits = card(desk, 'Deposits');
    await deposits.getByLabel('Find the patient (UHID, mobile or name)').fill(patient.uhid);
    await deposits.getByRole('button', { name: 'Search' }).click();
    await deposits.getByRole('radio', { name: new RegExp(PATIENT) }).check();
    await desk.getByRole('button', { name: 'Receive deposit' }).click();
    dialog = desk.getByRole('dialog', { name: 'Receive a deposit' });
    await dialog.getByLabel('Amount (₹)').fill('1000');
    await dialog.getByRole('button', { name: 'Receive deposit' }).click();
    await expect(dialog).toBeHidden();

    await nav(desk, 'Admissions');
    const request = desk.getByRole('row', { name: /Community-acquired pneumonia/ });
    await expect(request).toBeVisible();
    await capture(desk, '2-admission-requests');
    await request.getByRole('button', { name: 'Admit' }).click();
    dialog = desk.getByRole('dialog', { name: `Admit ${PATIENT}` });
    await expect(dialog.getByLabel('Treating doctor')).toHaveValue(api.membershipId);
    await dialog.getByLabel('Bed').selectOption({ label: 'General Ward / GW-1 — General ward' });
    await dialog.getByLabel('Attendant name (optional)').fill('Mary Mathew');
    await dialog.getByLabel('Attendant relation').fill('Wife');
    await dialog.getByText("The hospital's admission consent form was signed").click();
    await dialog.getByRole('button', { name: 'Admit' }).click();
    await expect(desk.getByRole('heading', { name: /^Admission .*\/IP\// })).toBeVisible();
    await expect(desk.getByText('Bed GW / GW-1 (awaiting ward)')).toBeVisible();
    const chartUrl = desk.url();
    await desk.getByRole('button', { name: 'Receive in ward' }).click();
    await expect(desk.getByText('Bed GW / GW-1', { exact: true })).toBeVisible();

    // Transfer to GW-2: GW-1 goes for cleaning and is marked clean on the bed board.
    await desk.getByRole('button', { name: 'Transfer bed' }).click();
    dialog = desk.getByRole('dialog', { name: 'Transfer to another bed' });
    await dialog.getByLabel('Bed').selectOption({ label: 'General Ward / GW-2 — General ward' });
    await dialog.getByLabel('Reason').fill('Patient asked for a window bed');
    await dialog.getByRole('button', { name: 'Transfer' }).click();
    await expect(dialog).toBeHidden();
    await desk.getByRole('button', { name: 'Receive in ward' }).click();
    await expect(desk.getByText('Bed GW / GW-2', { exact: true })).toBeVisible();
    await expect(card(desk, 'Timeline').getByText(/GW-1 → GW-2/)).toBeVisible();
    await capture(desk, '3-inpatient-chart');
    await nav(desk, 'Bed board');
    const gw1 = desk.getByRole('listitem', { name: 'Bed GW-1' });
    await expect(gw1.getByText('Cleaning')).toBeVisible();
    await expect(desk.getByRole('listitem', { name: 'Bed GW-2' }).getByText(PATIENT)).toBeVisible();
    await capture(desk, '4-bed-board');
    await gw1.getByRole('button', { name: 'Mark clean' }).click();
    await expect(gw1.getByText('Available')).toBeVisible();

    // The doctor writes and signs a progress note on the inpatient visit; a dressing is charged.
    await page.goto(chartUrl);
    await page.getByRole('link', { name: 'Notes, orders and payments' }).click();
    await expect(page.getByRole('link', { name: /Inpatient chart/ })).toBeVisible();
    await card(page, 'Progress notes').getByRole('button', { name: 'New progress note' }).click();
    dialog = page.getByRole('dialog', { name: 'New progress note' });
    await dialog
      .getByLabel('Progress note')
      .fill('Afebrile since morning. Chest clearer. Continue antibiotics.');
    await dialog.getByRole('button', { name: 'Save and sign' }).click();
    await expect(dialog).toBeHidden();
    await expect(card(page, 'Progress notes').getByText('Signed', { exact: true })).toBeVisible();
    await capture(page, '5-progress-note');
    const visitUrl = page.url();
    await desk.goto(visitUrl);
    await desk.getByRole('button', { name: 'Add charge' }).click();
    dialog = desk.getByRole('dialog', { name: 'Add a charge' });
    await dialog.getByLabel('Service').selectOption({ label: 'Wound dressing (DRS)' });
    await dialog.getByRole('button', { name: 'Add charge' }).click();
    await expect(dialog).toBeHidden();

    // Interim bill from the chart (bed days to date are posted first), paid from the deposit.
    await desk.goto(chartUrl);
    await card(desk, 'Billing').getByRole('button', { name: 'Issue bill' }).click();
    await desk
      .getByRole('dialog', { name: 'Issue bill' })
      .getByRole('button', { name: 'Issue bill' })
      .click();
    await expect(desk.getByText(/Bill .* issued/)).toBeVisible();
    await desk.goto(visitUrl);
    await desk.getByRole('button', { name: 'Pay from deposit' }).click();
    dialog = desk.getByRole('dialog', { name: 'Pay from deposit' });
    await dialog.getByLabel('Deposit').selectOption({ index: 1 });
    await dialog.getByRole('button', { name: 'Pay from deposit' }).click();
    await expect(dialog).toBeHidden();

    // The doctor signs the discharge summary and initiates a normal discharge.
    const summary = card(page, 'Discharge summary');
    await summary.getByRole('button', { name: 'Write discharge summary' }).click();
    await summary.getByLabel('Diagnosis').fill('Community-acquired pneumonia');
    await summary.getByLabel('Course in hospital').fill('Treated with IV antibiotics; improved.');
    await summary.getByLabel('Follow-up').fill('Review in OPD after one week.');
    await summary.getByRole('button', { name: 'Sign' }).click();
    await expect(summary.getByText('Signed', { exact: true })).toBeVisible();
    await page.goto(chartUrl);
    await page.getByRole('button', { name: 'Initiate discharge' }).click();
    dialog = page.getByRole('dialog', { name: 'Initiate discharge' });
    await dialog.getByRole('button', { name: 'Initiate discharge' }).click();
    await expect(dialog).toBeHidden();
    const clearances = page.getByRole('list', { name: 'Clearances' });
    await expect(clearances.getByText('Cleared')).toHaveCount(1);
    await capture(page, '6-discharge-clearances');

    // Final bill with the bed day, paid in cash; the desk completes the discharge.
    await desk.goto(chartUrl);
    await card(desk, 'Billing').getByRole('button', { name: 'Issue bill' }).click();
    await desk
      .getByRole('dialog', { name: 'Issue bill' })
      .getByRole('button', { name: 'Issue bill' })
      .click();
    await expect(desk.getByText(/Bill .* issued/)).toBeVisible();
    await desk.goto(visitUrl);
    await desk.getByRole('button', { name: 'Collect payment' }).click();
    dialog = desk.getByRole('dialog', { name: 'Collect payment' });
    await dialog.getByRole('button', { name: 'Record payment' }).click();
    await expect(dialog).toBeHidden();
    await desk.goto(chartUrl);
    await expect(desk.getByRole('list', { name: 'Clearances' }).getByText('Cleared')).toHaveCount(2);
    await desk.getByRole('button', { name: 'Complete discharge' }).click();
    await expect(desk.getByText('The patient is discharged and the bed is sent for cleaning.')).toBeVisible();
    await expect(desk.getByText('Discharged', { exact: true }).first()).toBeVisible();
    await capture(desk, '7-discharged');

    // The bed goes for cleaning and is marked clean.
    await nav(desk, 'Bed board');
    const gw2 = desk.getByRole('listitem', { name: 'Bed GW-2' });
    await expect(gw2.getByText('Cleaning')).toBeVisible();
    await gw2.getByRole('button', { name: 'Mark clean' }).click();
    await expect(gw2.getByText('Available')).toBeVisible();

    // IPD reports: one discharge in the movement report.
    await nav(page, 'IPD reports');
    await page.getByLabel('Report').selectOption('movement');
    await expect(page.getByRole('heading', { name: /Admissions and discharges|Movement/ })).toBeVisible();
    await capture(page, '8-ipd-reports');
    await deskContext.close();
  });
});
