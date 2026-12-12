import { expect, Page, test } from '@playwright/test';
import { apiSession, PASSWORD, linkFromMail, signIn } from '../helpers';

/**
 * Phase 11 AC-08: diagnosis from the organization's list → prescription from a set with an allergy warning and a
 * reason → sign (numbered) → investigation order charged on the bill → print PDF → email → complete; the patient
 * record lists prescriptions and orders, and the bill prints as PDF.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `rx.${run}@example.test`;
const patientEmail = `patient.${run}@example.test`;
const DOCTOR = 'Kavya Nair';
const PATIENT = 'Joseph Mathew';
const istDate = (days = 0) =>
  new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('Phase 11: diagnosis and prescription', () => {
  test('diagnosis, prescription with an allergy reason, order, PDF and email', async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('small_clinic');
    await page.getByLabel('Clinic or hospital name').fill(`Nair Clinic ${run}`);
    await page.getByLabel('Your name').fill(DOCTOR);
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000097');
    await page.getByLabel('Address').fill('4 Temple Road');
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

    // Set-up through the API (screens tested in Phases 06–09): the owner practises as the doctor, the
    // organization enters its own vital-sign ranges and an examination template, and the patient walks in.
    const api = await apiSession(ownerEmail, secret);
    const me = await api.get<{ version: number }>(`/api/v1/users/${api.membershipId}`);
    await api.send('PATCH', `/api/v1/users/${api.membershipId}`, { isPrescriber: true }, me.version);
    await api.send('PUT', `/api/v1/doctors/${api.membershipId}/profile`, {
      registrationCouncil: 'Kerala State Medical Council',
      registrationNumber: `KL8${run}`,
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
    // The organization's own lists: a diagnosis term, medicines, a priced lab test, a personal set.
    await api.send('POST', '/api/v1/masters/diagnosis-terms', { display: 'Acute pharyngitis' });
    const amox = await api.send<{ id: string }>('POST', '/api/v1/masters/medicines', {
      genericName: 'Amoxicillin',
      dosageForm: 'capsule',
      strength: '500 mg',
      route: 'oral',
    });
    const cat = await api.send<{ id: string }>('POST', '/api/v1/masters/service-categories', {
      code: 'LAB',
      name: 'Laboratory',
    });
    const cbc = await api.send<{ id: string }>('POST', '/api/v1/masters/services', {
      code: 'CBC',
      name: 'Complete blood count',
      kind: 'lab',
      categoryId: cat.id,
    });
    await api.send('POST', '/api/v1/tariffs', {
      serviceId: cbc.id,
      scopeType: 'organization',
      amountMinor: 40000,
    });
    await api.send('POST', '/api/v1/doctor-sets', {
      kind: 'prescription',
      name: 'Sore throat',
      items: [
        {
          genericName: 'Paracetamol',
          strength: '500 mg',
          dose: '1 tablet',
          frequency: '1-0-1',
          timing: 'after_food',
          duration: { value: 3, unit: 'days' },
        },
      ],
    });
    const patient = await api.send<{ id: string }>('POST', '/api/v1/patients', {
      branchId,
      name: PATIENT,
      sex: 'male',
      ageYears: 34,
      email: patientEmail,
    });
    await api.send('POST', `/api/v1/patients/${patient.id}/summary/allergies`, {
      category: 'medication',
      substance: 'Amoxicillin',
      reaction: 'Rash',
      severity: 'mild',
    });
    const token = await api.send<{ encounterId: string }>('POST', '/api/v1/queue/walk-in', {
      branchId,
      doctorId: api.membershipId,
      patientId: patient.id,
      reason: 'Sore throat',
    });
    const visitId = token.encounterId;

    await page.goto(`${WEB}/visits/${visitId}`);
    await page.getByRole('button', { name: 'Start consultation' }).click();

    // Diagnosis from the organization's list, marked primary.
    const dx = page.locator('section', {
      has: page.getByRole('heading', { name: 'Diagnosis', exact: true }),
    });
    await dx.getByRole('button', { name: 'Add diagnosis' }).click();
    await dx.getByRole('button', { name: 'Add diagnosis' }).click();
    await dx.getByLabel('From', { exact: true }).selectOption('term');
    await dx.getByLabel('Term').selectOption({ label: 'Acute pharyngitis' });
    await dx.getByLabel('Certainty').selectOption('confirmed');
    await capture(page, '1-diagnosis');
    await dx.getByRole('button', { name: 'Sign' }).click();
    await expect(dx.getByText('Signed', { exact: true })).toBeVisible();
    await expect(dx.getByText('Acute pharyngitis')).toBeVisible();

    // Prescription: a personal set plus a listed medicine that matches the recorded allergy.
    const rx = page.locator('section', {
      has: page.getByRole('heading', { name: 'Prescription', exact: true }),
    });
    await rx.getByRole('button', { name: 'Write prescription' }).click();
    await rx.getByLabel('Apply a prescription set').selectOption({ label: 'Sore throat' });
    await expect(rx.getByLabel('Generic name').first()).toHaveValue('Paracetamol');
    await rx.getByRole('button', { name: 'Add medicine' }).click();
    await rx.getByLabel('From the medicine list').nth(1).selectOption(amox.id);
    await rx.getByLabel('Frequency').nth(1).fill('1-1-1');
    await rx.getByLabel('Duration').nth(1).fill('5');
    await rx.getByLabel('Advice').fill('Warm saline gargles.');
    await rx.getByRole('button', { name: 'Save draft' }).click();
    await expect(
      rx.getByText('the patient has a recorded allergy to Amoxicillin', { exact: false }),
    ).toBeVisible();
    await capture(page, '2-prescription-allergy-alert');
    await rx.getByRole('button', { name: 'Sign' }).click();
    const reason = page.getByRole('dialog', { name: 'Sign despite a recorded allergy' });
    await reason.getByLabel('Reason').fill('Allergy history doubtful; patient tolerated it in 2025');
    await reason.getByRole('button', { name: 'Sign with this reason' }).click();
    await expect(reason).toBeHidden();
    await expect(rx.getByText(/Prescription .*\/RX\//)).toBeVisible();
    await expect(rx.getByText('Signed despite a recorded allergy', { exact: false })).toBeVisible();
    await capture(page, '3-prescription-signed');

    // Print opens the PDF; email queues it to the patient's recorded address.
    const popup = page.waitForEvent('popup');
    await rx.getByRole('button', { name: 'Print / PDF' }).click();
    await popup;
    await rx.getByRole('button', { name: 'Email to patient' }).click();
    await expect(rx.getByText(/Queued to pa\*\*\*@example\.test/)).toBeVisible();

    // An investigation, charged to the visit at the tariff.
    const inv = page.locator('section', {
      has: page.getByRole('heading', { name: 'Investigations and procedures' }),
    });
    await inv.getByRole('button', { name: 'Order' }).click();
    const order = page.getByRole('dialog', { name: 'Order investigations or procedures' });
    await order.getByLabel('Service').selectOption({ label: 'Complete blood count (Lab)' });
    await order.getByLabel('Priority').selectOption('urgent');
    await order.getByLabel('Clinical note').fill('Fever for three days');
    await capture(page, '4-order');
    await order.getByRole('button', { name: 'Place orders' }).click();
    await expect(order).toBeHidden();
    await expect(inv.getByText('₹400.00')).toBeVisible();
    await expect(inv.getByText(/\/LAB\//)).toBeVisible();
    await capture(page, '5-visit-orders');

    await page.getByRole('button', { name: 'Complete visit' }).click();
    const complete = page.getByRole('dialog', { name: 'Complete the visit' });
    await complete.getByRole('button', { name: 'Complete visit' }).click();
    await expect(complete).toBeHidden();

    // The patient record lists prescriptions and orders.
    await page.getByRole('link', { name: PATIENT }).first().click();
    await page.getByRole('tab', { name: 'Prescriptions' }).click();
    await expect(page.getByText('Warm saline gargles.', { exact: false })).toBeVisible();
    await page.getByRole('tab', { name: 'Orders' }).click();
    await expect(page.getByRole('cell', { name: 'Complete blood count' })).toBeVisible();
    await capture(page, '6-patient-orders');
    await page.getByRole('tab', { name: 'Timeline' }).click();
    await expect(page.getByText('Investigation or procedure ordered').first()).toBeVisible();
  });
});
