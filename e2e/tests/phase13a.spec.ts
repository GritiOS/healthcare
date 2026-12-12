import { expect, Page, test } from '@playwright/test';
import { apiSession, linkFromMail, PASSWORD, signIn } from '../helpers';

/**
 * Phase 13A AC-A9: a direct visit for a dressing and a test → a deposit → a discount above the limit, requested
 * by the receptionist and approved by the owner → bill → paid from the deposit and in cash → a partial credit
 * note and its refund → the receptionist closes the day → finance reports with CSV download.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `fin.${run}@example.test`;
const deskEmail = `desk.${run}@example.test`;
const PATIENT = 'Lakshmi Varma';
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('Phase 13A: billing completion', () => {
  test('discount with approval, deposit, credit note, refund, day-end closing and reports', async ({
    page,
    browser,
  }) => {
    test.setTimeout(300_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('small_clinic');
    await page.getByLabel('Clinic or hospital name').fill(`Varma Clinic ${run}`);
    await page.getByLabel('Your name').fill('Suresh Nair');
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000131');
    await page.getByLabel('Address').fill('3 Temple Road');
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

    // Set-up through the API (screens tested in earlier phases): two priced services, a patient and a
    // receptionist at the branch.
    const api = await apiSession(ownerEmail, secret);
    const branchId = (await api.get<{ data: { id: string }[] }>('/api/v1/branches')).data[0]!.id;
    const cat = await api.send<{ id: string }>('POST', '/api/v1/masters/service-categories', {
      code: 'PROC',
      name: 'Procedures and tests',
    });
    const dressing = await api.send<{ id: string }>('POST', '/api/v1/masters/services', {
      code: 'DRS',
      name: 'Wound dressing',
      kind: 'procedure',
      categoryId: cat.id,
    });
    const sugar = await api.send<{ id: string }>('POST', '/api/v1/masters/services', {
      code: 'FBS',
      name: 'Fasting blood sugar',
      kind: 'lab',
      categoryId: cat.id,
    });
    for (const [serviceId, amountMinor] of [
      [dressing.id, 100000],
      [sugar.id, 50000],
    ] as const)
      await api.send('POST', '/api/v1/tariffs', { serviceId, scopeType: 'organization', amountMinor });
    const patient = await api.send<{ id: string; uhid: string }>('POST', '/api/v1/patients', {
      branchId,
      name: PATIENT,
      sex: 'female',
      ageYears: 61,
      email: `patient.${run}@example.test`,
    });
    const roles = await api.get<{ data: { id: string; key: string }[] }>('/api/v1/roles');
    await api.send('POST', '/api/v1/users/invitations', {
      email: deskEmail,
      name: 'Anil Kumar',
      roles: [
        {
          roleId: roles.data.find((r) => r.key === 'receptionist')!.id,
          scopeType: 'branch',
          scopeId: branchId,
        },
      ],
    });
    const deskContext = await browser.newContext({ timezoneId: 'Asia/Kolkata' });
    const desk = await deskContext.newPage();
    await desk.goto(await linkFromMail(deskEmail, '/accept-invitation'));
    await desk.getByLabel('Choose a password').fill(PASSWORD);
    await desk.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(desk).toHaveURL(/\/login/);
    await signIn(desk, WEB, deskEmail);

    const pickPatient = async (scope: ReturnType<Page['getByRole']>) => {
      await scope.getByLabel('Find the patient (UHID, mobile or name)').fill(patient.uhid);
      await scope.getByRole('button', { name: 'Search' }).click();
      await scope.getByRole('radio', { name: new RegExp(PATIENT) }).check();
    };

    // The receptionist opens a direct visit (no doctor, no token) and adds the two charges.
    await nav(desk, 'Visits');
    await desk.getByRole('button', { name: 'Direct visit (tests)' }).click();
    const direct = desk.getByRole('dialog', { name: 'Direct visit for tests or procedures' });
    await pickPatient(direct);
    await direct.getByLabel('Referring doctor (optional)').fill('Dr. Rema Menon');
    await direct.getByRole('button', { name: 'Open visit' }).click();
    await expect(desk.getByRole('heading', { name: /^Visit / })).toBeVisible();
    const visitUrl = desk.url();
    for (const service of ['Wound dressing (DRS)', 'Fasting blood sugar (FBS)']) {
      await desk.getByRole('button', { name: 'Add charge' }).click();
      const charge = desk.getByRole('dialog', { name: 'Add a charge' });
      await charge.getByLabel('Service').selectOption({ label: service });
      await charge.getByRole('button', { name: 'Add charge' }).click();
      await expect(charge).toBeHidden();
    }
    await expect(desk.getByRole('button', { name: /Issue bill \(₹1,500/ })).toBeVisible();

    // A deposit of ₹500 and a discount approval request for ₹300 (above the 10% limit of ₹150).
    await nav(desk, 'Cash & deposits');
    const deposits = desk
      .locator('section')
      .filter({ has: desk.getByRole('heading', { name: 'Deposits', exact: true }) });
    await pickPatient(deposits);
    await desk.getByRole('button', { name: 'Receive deposit' }).click();
    const receive = desk.getByRole('dialog', { name: 'Receive a deposit' });
    await receive.getByLabel('Amount (₹)').fill('500');
    await receive.getByRole('button', { name: 'Receive deposit' }).click();
    await expect(receive).toBeHidden();
    await expect(desk.getByText('Unused balance: ₹500.00')).toBeVisible();
    await desk.getByRole('button', { name: 'Request approval' }).click();
    const request = desk.getByRole('dialog', { name: 'Request a discount approval' });
    await pickPatient(request);
    await request.getByLabel('Largest discount (₹)').fill('300');
    await request.getByLabel('Reason').fill('Senior citizen, hardship');
    await request.getByRole('button', { name: 'Send request' }).click();
    await expect(request).toBeHidden();
    await expect(desk.getByRole('row', { name: /Senior citizen/ }).getByText('Pending')).toBeVisible();
    await capture(desk, '1-cash-desk-request');

    // The owner approves it.
    await nav(page, 'Cash & deposits');
    const pending = page.getByRole('row', { name: /Senior citizen/ });
    await pending.getByRole('button', { name: 'Approve' }).click();
    await expect(pending.getByText('Approved')).toBeVisible();

    // The receptionist issues the bill with the approved discount, then takes ₹500 from the deposit and ₹700 cash.
    await desk.goto(visitUrl);
    await desk.getByRole('button', { name: /Issue bill/ }).click();
    const issue = desk.getByRole('dialog', { name: 'Issue bill' });
    await issue.getByLabel('Discount', { exact: true }).selectOption('amount');
    await issue.getByLabel('Discount (₹)').fill('300');
    await issue.getByLabel('Discount reason').fill('Senior citizen, hardship');
    await issue.getByLabel('Approval').selectOption({ index: 1 });
    await capture(desk, '2-issue-bill-discount');
    await issue.getByRole('button', { name: 'Issue bill' }).click();
    await expect(issue).toBeHidden();
    await expect(desk.getByText(/Total ₹1,200\.00 · Paid ₹0\.00/)).toBeVisible();
    await expect(desk.getByText(/Discount ₹300\.00/)).toBeVisible();
    await desk.getByRole('button', { name: 'Pay from deposit' }).click();
    const fromDeposit = desk.getByRole('dialog', { name: 'Pay from deposit' });
    await fromDeposit.getByLabel('Deposit').selectOption({ index: 1 });
    await fromDeposit.getByRole('button', { name: 'Pay from deposit' }).click();
    await expect(fromDeposit).toBeHidden();
    await desk.getByRole('button', { name: 'Collect payment' }).click();
    const pay = desk.getByRole('dialog', { name: 'Collect payment' });
    await expect(pay.getByLabel('Amount (₹)')).toHaveValue('700.00');
    await pay.getByRole('button', { name: 'Record payment' }).click();
    await expect(pay).toBeHidden();
    await expect(desk.getByText(/Total ₹1,200\.00 · Paid ₹1,200\.00/)).toBeVisible();

    // The owner credits ₹400 of the dressing line and refunds it in cash.
    await page.goto(visitUrl);
    await page.getByRole('button', { name: 'Credit note' }).click();
    const credit = page.getByRole('dialog', { name: 'Issue a credit note' });
    await credit.getByLabel('Line 1 (₹)').fill('400');
    await credit.getByLabel('Reason').fill('Dressing done once instead of twice');
    await credit.getByRole('button', { name: 'Issue credit note' }).click();
    await expect(credit).toBeHidden();
    await expect(page.getByText(/Refund due ₹400\.00/)).toBeVisible();
    await page.getByRole('button', { name: 'Refund', exact: true }).click();
    const refund = page.getByRole('dialog', { name: 'Refund' });
    await expect(refund.getByLabel('Amount (₹)')).toHaveValue('400.00');
    await refund.getByLabel('Reason').fill('Credit note refund');
    await refund.getByRole('button', { name: 'Pay refund' }).click();
    await expect(refund).toBeHidden();
    await expect(page.getByText(/Credited ₹400\.00 · Refunded ₹400\.00/)).toBeVisible();
    await capture(page, '3-visit-bill-credit-refund');

    // The receptionist closes the day: ₹500 deposit and ₹700 payment in cash.
    await nav(desk, 'Cash & deposits');
    await expect(desk.getByText('Cash expected in hand: ₹1,200.00')).toBeVisible();
    await desk.getByLabel('Cash counted (₹)').fill('1200');
    await desk.getByRole('button', { name: 'Close the day' }).click();
    await expect(desk.getByText(/Closed .*counted ₹1,200\.00, difference ₹0\.00/)).toBeVisible();
    await capture(desk, '4-day-closed');
    await deskContext.close();

    // The owner reads the finance reports and downloads one as CSV.
    await nav(page, 'Finance reports');
    await page.getByLabel('Report').selectOption('collection');
    await expect(page.getByRole('cell', { name: 'Anil Kumar' }).first()).toBeVisible();
    await page.getByLabel('Report').selectOption('credit_notes');
    await expect(page.getByRole('cell', { name: /\/CN\// })).toBeVisible();
    await capture(page, '5-finance-report');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download CSV' }).click();
    expect((await download).suggestedFilename()).toMatch(/^credit_notes-.*\.csv$/);
  });
});
