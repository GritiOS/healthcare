import { expect, Page, test } from '@playwright/test';
import { apiSession, PASSWORD, linkFromMail, signIn } from '../helpers';

/**
 * Phase 09 AC-09: walk-in with a visit type → visit opens with the consultation fee → bill and cash payment →
 * receipt print → the doctor's worklist → consultation → complete with a follow-up date; the display board.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `opd.${run}@example.test`;
const mobile = `96${String(Date.now()).slice(-8)}`;
const DOCTOR = 'Kavya Nair';
const PATIENT = 'Ravi Shankar';
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const istDate = (days = 0) =>
  new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('Phase 09: OPD and billing', () => {
  test('walk-in visit, bill and payment, consultation and display board', async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('small_clinic');
    await page.getByLabel('Clinic or hospital name').fill(`Nair Clinic ${run}`);
    await page.getByLabel('Your name').fill(DOCTOR);
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000099');
    await page.getByLabel('Address').fill('4 Temple Street');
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

    // Set-up through the API (each screen was tested in Phases 06–08): the owner practises as the doctor,
    // the clinic is open all day, and a priced consultation visit type exists.
    const api = await apiSession(ownerEmail, secret);
    const me = await api.get<{ version: number }>(`/api/v1/users/${api.membershipId}`);
    await api.send('PATCH', `/api/v1/users/${api.membershipId}`, { isPrescriber: true }, me.version);
    await api.send('PUT', `/api/v1/doctors/${api.membershipId}/profile`, {
      registrationCouncil: 'Kerala State Medical Council',
      registrationNumber: `KL9${run}`,
    });
    const branchId = (await api.get<{ data: { id: string }[] }>('/api/v1/branches')).data[0]!.id;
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
      code: 'CONS',
      name: 'Consultation',
    });
    const consult = await api.send<{ id: string }>('POST', '/api/v1/masters/services', {
      code: 'OPC',
      name: 'OPD consultation',
      kind: 'consultation',
      categoryId: cat.id,
    });
    await api.send('POST', '/api/v1/masters/visit-types', {
      code: 'NEW',
      name: 'New consultation',
      category: 'new',
      defaultMinutes: 15,
      followUpDays: 7,
      serviceId: consult.id,
    });
    await api.send('POST', '/api/v1/tariffs', {
      serviceId: consult.id,
      scopeType: 'organization',
      amountMinor: 50000,
    });

    // Register the patient at the desk.
    await nav(page, 'Patients');
    await page.getByRole('button', { name: 'Register patient' }).click();
    await page.getByLabel('Full name').fill(PATIENT);
    await page.getByLabel('Sex').selectOption('male');
    await page.getByLabel('Date of birth').fill('1968-07-14');
    await page.getByLabel('Mobile', { exact: true }).fill(mobile);
    await page.getByLabel('City / village').fill('Thrissur');
    await page.getByRole('button', { name: 'Register' }).click();
    await expect(page.getByRole('heading', { name: PATIENT })).toBeVisible();

    // Walk-in with a visit type: a token and a visit with the consultation fee.
    await nav(page, 'Queue');
    await page.getByRole('button', { name: 'Add walk-in' }).click();
    const walkIn = page.getByRole('dialog', { name: 'Add walk-in' });
    await walkIn.getByLabel('Find the patient (UHID, mobile or name)').fill(mobile);
    await walkIn.getByRole('button', { name: 'Search' }).click();
    await walkIn.getByRole('radio', { name: new RegExp(PATIENT) }).check();
    await walkIn
      .getByLabel('Visit type (sets the consultation fee)')
      .selectOption({ label: 'New consultation' });
    await walkIn.getByLabel('Reason for visit (optional, shown to the doctor)').fill('Fever for three days');
    await capture(page, '1-walk-in');
    await walkIn.getByRole('button', { name: 'Issue token' }).click();
    await expect(walkIn).toBeHidden();
    const row = page.getByRole('row', { name: new RegExp(PATIENT) });
    await expect(row.getByText('Waiting')).toBeVisible();

    // The waiting-room board shows tokens and doctor names only.
    const board = await page.context().newPage();
    await board.goto(`${WEB}/queue-display?branchId=${branchId}`);
    await expect(board.getByRole('heading', { name: DOCTOR })).toBeVisible();
    await expect(board.getByText('1 waiting')).toBeVisible();
    await expect(board.getByText(PATIENT)).toHaveCount(0);
    await capture(board, '2-display-board');
    await board.close();

    await row.getByRole('link', { name: 'Open' }).click();

    // The visit page: bill the consultation fee and take cash.
    await expect(page.getByRole('heading', { name: /^Visit / })).toBeVisible();
    const billing = page.locator('section', { has: page.getByRole('heading', { name: 'Billing' }) });
    await expect(billing.getByText('OPD consultation (OPC)')).toBeVisible();
    await billing.getByRole('button', { name: /Issue bill/ }).click();
    const issue = page.getByRole('dialog', { name: 'Issue bill' });
    await issue.getByRole('button', { name: 'Issue bill' }).click();
    await expect(issue).toBeHidden();
    await billing.getByRole('button', { name: 'Collect payment' }).click();
    const pay = page.getByRole('dialog', { name: 'Collect payment' });
    await expect(pay.getByLabel('Amount (₹)')).toHaveValue('500.00');
    await pay.getByRole('button', { name: 'Record payment' }).click();
    await expect(pay).toBeHidden();
    await expect(billing.getByText('Paid', { exact: true })).toBeVisible();
    await capture(page, '3-visit-billed');

    // The receipt prints without the application menu.
    const receiptLink = billing.getByRole('link', { name: 'Print receipt' });
    const receipt = await page.context().newPage();
    await receipt.goto(`${WEB}${await receiptLink.getAttribute('href')}`);
    await expect(receipt.getByRole('heading', { name: 'Payment receipt' })).toBeVisible();
    await expect(receipt.getByText('₹500.00').first()).toBeVisible();
    await expect(receipt.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
    await capture(receipt, '4-receipt');
    await receipt.close();

    // The doctor's worklist: start the consultation.
    await nav(page, 'My patients');
    const mine = page.getByRole('row', { name: new RegExp(PATIENT) });
    await expect(mine.getByText('Fever for three days')).toBeVisible();
    await capture(page, '5-worklist');
    await mine.getByRole('button', { name: 'Start' }).click();
    await expect(mine.getByText('In consultation')).toBeVisible();
    await mine.getByRole('link', { name: 'Open' }).click();

    // Complete with a review in a week.
    await page.getByRole('button', { name: 'Complete visit' }).click();
    const complete = page.getByRole('dialog', { name: 'Complete the visit' });
    await complete.getByLabel('Follow-up').selectOption('date');
    await complete.getByLabel('Advice for the patient (optional)').fill('Review with the blood report');
    await capture(page, '6-complete');
    await complete.getByRole('button', { name: 'Complete visit' }).click();
    await expect(complete).toBeHidden();
    await expect(page.locator('span', { hasText: /^Finished$/ }).first()).toBeVisible();
    await expect(page.getByText(/Review with the blood report/)).toBeVisible();
    await capture(page, '7-visit-finished');

    // The patient record lists the visit.
    await page.getByRole('link', { name: PATIENT }).first().click();
    await page.getByRole('tab', { name: 'Visits' }).click();
    await expect(page.getByRole('row', { name: /Finished/ })).toBeVisible();
    await capture(page, '8-patient-visits');
  });
});
