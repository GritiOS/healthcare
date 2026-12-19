import { expect, Page, test } from '@playwright/test';
import { ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { API_ENV } from '../env';
import { apiSession, fromMail, linkFromMail, PASSWORD, signIn } from '../helpers';

/**
 * Phase 08 AC-09: desk booking → reschedule → check-in → queue call; online booking with the emailed code →
 * manage link → reception links the patient. Times are shown in the branch zone (Asia/Kolkata by default).
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `appointments.${run}@example.test`;
const patientEmail = `meera.${run}@example.test`;
const mobile = `97${String(Date.now()).slice(-8)}`;
const DOCTOR = 'Arjun Menon';
const PATIENT = 'Meera Iyer';
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const istDate = (days = 0) =>
  new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

test.use({ timezoneId: 'Asia/Kolkata' });

let worker: ChildProcess | undefined;
test.afterAll(() => {
  worker?.kill();
});

test.describe.serial('Phase 08: appointments', () => {
  test('desk booking, queue, online booking and linking the patient', async ({ page }) => {
    test.setTimeout(240_000);
    // The test books and checks in one of today's slots; the doctor's last slot starts at 23:30 IST.
    const istMinutes = Math.floor((Date.now() / 60_000 + 330) % 1440);
    test.skip(
      istMinutes >= 23 * 60 + 20,
      'No slot is left today after 23:20 IST; this test runs at any other time.',
    );
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('small_clinic');
    await page.getByLabel('Clinic or hospital name').fill(`Menon Clinic ${run}`);
    await page.getByLabel('Your name').fill(DOCTOR);
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000088');
    await page.getByLabel('Address').fill('12 Beach Road');
    await page.getByLabel('City').fill('Kozhikode');
    await page.getByLabel('State').fill('Kerala');
    await page.getByLabel('PIN code').fill('673001');
    await page.getByRole('button', { name: 'Start free trial' }).click();
    await expect(page.getByText(`Check ${ownerEmail}`)).toBeVisible();
    await page.goto(await linkFromMail(ownerEmail, '/accept-invitation'));
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    const secret = await signIn(page, WEB, ownerEmail);

    // Set-up done through the API (each step has its own screen tested in Phase 06): the owner also practises
    // as the doctor, the clinic is open all day and online booking is on.
    const api = await apiSession(ownerEmail, secret);
    const me = await api.get<{ version: number }>(`/api/v1/users/${api.membershipId}`);
    await api.send('PATCH', `/api/v1/users/${api.membershipId}`, { isPrescriber: true }, me.version);
    await api.send('PUT', `/api/v1/doctors/${api.membershipId}/profile`, {
      registrationCouncil: 'Kerala State Medical Council',
      registrationNumber: `KL${run}`,
      onlineBooking: true,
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
    await api.send('PUT', '/api/v1/settings/booking.onlineEnabled', {
      scopeType: 'branch',
      scopeId: branchId,
      value: true,
    });

    // Register the patient at the desk.
    await nav(page, 'Patients');
    await page.getByRole('button', { name: 'Register patient' }).click();
    await page.getByLabel('Full name').fill(PATIENT);
    await page.getByLabel('Sex').selectOption('female');
    await page.getByLabel('Date of birth').fill('1979-03-02');
    await page.getByLabel('Mobile', { exact: true }).fill(mobile);
    await page.getByLabel('City / village').fill('Kozhikode');
    await page.getByRole('button', { name: 'Register' }).click();
    await expect(page.getByRole('heading', { name: PATIENT })).toBeVisible();

    // Book today's first free slot from the day view.
    await nav(page, 'Appointments');
    const day = page.getByRole('list', { name: `Slots of ${DOCTOR}` });
    await expect(day).toBeVisible();
    await day.getByRole('button', { name: 'Book', exact: true }).first().click();
    const book = page.getByRole('dialog', { name: 'Book appointment' });
    await book.getByLabel('Find the patient (UHID, mobile or name)').fill(mobile);
    await book.getByRole('button', { name: 'Search' }).click();
    await book.getByRole('radio', { name: new RegExp(PATIENT) }).check();
    await capture(page, '1-book-dialog');
    await book.getByRole('button', { name: 'Book appointment' }).click();
    const detail = page.getByRole('dialog', { name: 'Appointment' });
    await expect(detail.getByText('Booked', { exact: true })).toBeVisible();

    // Move it two slots later.
    await detail.getByRole('button', { name: 'Reschedule' }).click();
    await detail.locator('fieldset button').nth(2).click();
    await detail.getByRole('button', { name: 'Move appointment' }).click();
    await expect(detail).toBeHidden();
    const chip = day.getByRole('button', { name: new RegExp(PATIENT) });
    await expect(chip).toHaveCount(1);
    await capture(page, '2-day-view');

    // Check in: a token is issued.
    await chip.click();
    await detail.getByRole('button', { name: 'Check in' }).click();
    await detail.getByRole('button', { name: 'Check in and issue token' }).click();
    await expect(detail.getByText('Token 1')).toBeVisible();
    await capture(page, '3-checked-in');
    await page.keyboard.press('Escape');

    // The queue calls the patient.
    await nav(page, 'Queue');
    const row = page.getByRole('row', { name: new RegExp(PATIENT) });
    await expect(row.getByText('Waiting')).toBeVisible();
    await row.getByRole('button', { name: 'Call', exact: true }).click();
    await expect(row.getByText('Called')).toBeVisible();
    await capture(page, '4-queue');

    // The public booking page, shared from the Appointments page.
    await nav(page, 'Appointments');
    const bookingUrl = (await page.getByRole('link', { name: /localhost:5175\// }).textContent())!;

    worker = spawn('node', [join(__dirname, '..', '..', 'apps', 'api', 'dist', 'src', 'main.worker.js')], {
      env: { ...process.env, ...API_ENV },
      stdio: 'ignore',
    });

    const pub = await page.context().newPage();
    await pub.goto(bookingUrl);
    await pub.getByLabel('Doctor').selectOption({ label: DOCTOR });
    await pub.getByLabel('Date').fill(istDate(1));
    await pub.locator('fieldset button').first().click();
    await capture(pub, '5-booking-page');
    await pub.getByRole('button', { name: 'Continue' }).click();
    await pub.getByLabel("Patient's full name").fill(PATIENT);
    await pub.getByLabel('Sex').selectOption('female');
    await pub.getByLabel('Year of birth').fill('1979');
    await pub.getByLabel('Mobile (optional)').fill(mobile);
    await pub.getByLabel('Email').fill(patientEmail);
    await pub.getByRole('button', { name: 'Send code' }).click();
    const code = await fromMail(patientEmail, /Your booking code: (\d{6})/);
    await pub.getByLabel('Code').fill(code);
    await pub.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(pub.getByText('Your appointment is booked.')).toBeVisible();
    await capture(pub, '6-booking-done');

    // The confirmation email (sent by the worker) carries the manage link.
    const manage = await fromMail(patientEmail, /(http\S+\/manage#t=[A-Za-z0-9._-]+)/, 120_000);
    await pub.goto(manage);
    await expect(pub.getByText('Booked', { exact: true })).toBeVisible();
    await expect(pub).toHaveURL(/\/manage$/);
    await capture(pub, '7-manage');
    await pub.close();

    // Reception links the online booking to the registered patient.
    await page.reload();
    await page.getByLabel('Date').fill(istDate(1));
    await day.getByRole('button', { name: /not linked/ }).click();
    await detail.getByRole('button', { name: 'Link patient' }).click();
    await detail.getByRole('button', { name: 'Search' }).click();
    await detail.getByRole('radio', { name: new RegExp(PATIENT) }).check();
    await capture(page, '8-link-patient');
    await detail.getByRole('button', { name: 'Link patient' }).click();
    await expect(detail.getByRole('link', { name: new RegExp(PATIENT) })).toBeVisible();

    // The patient record lists both appointments.
    await detail.getByRole('link', { name: new RegExp(PATIENT) }).click();
    await page.getByRole('tab', { name: 'Appointments' }).click();
    await expect(page.getByRole('row')).toHaveCount(4);
    await capture(page, '9-patient-appointments');
  });
});
