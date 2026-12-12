import { expect, Page, test } from '@playwright/test';
import { apiSession, PASSWORD, linkFromMail, signIn } from '../helpers';

/**
 * Phase 10 AC-09: on the visit page the doctor records vitals (flags from the organization's own ranges),
 * writes and signs the consultation note, amends it with a reason, fills a template note, attaches a file and
 * completes the visit with an unsigned draft and a reason; the patient record shows the signed chart.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `emr.${run}@example.test`;
const DOCTOR = 'Meera Pillai';
const PATIENT = 'Anand Kumar';
const istDate = (days = 0) =>
  new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('Phase 10: EMR', () => {
  test('vitals, consultation note, amendment, template note, attachment and the chart', async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('small_clinic');
    await page.getByLabel('Clinic or hospital name').fill(`Pillai Clinic ${run}`);
    await page.getByLabel('Your name').fill(DOCTOR);
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000098');
    await page.getByLabel('Address').fill('9 Beach Road');
    await page.getByLabel('City').fill('Kollam');
    await page.getByLabel('State').fill('Kerala');
    await page.getByLabel('PIN code').fill('691001');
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
    await api.send('PUT', '/api/v1/settings/clinical.vitalRanges', {
      scopeType: 'organization',
      value: { temperatureC: { high: 37.5 }, systolicMmHg: { low: 90, high: 140 } },
    });
    const tpl = await api.send<{ id: string; versions: { id: string; version: number }[] }>(
      'POST',
      '/api/v1/clinical-templates',
      { code: 'RESP', name: 'Respiratory examination', kind: 'examination' },
    );
    const saved = await api.send<{ versions: { id: string; version: number }[] }>(
      'PUT',
      `/api/v1/template-versions/${tpl.versions[0]!.id}`,
      {
        definition: {
          sections: [
            {
              id: 'chest',
              title: 'Chest',
              fields: [
                {
                  id: 'breath_sounds',
                  label: 'Breath sounds',
                  type: 'select',
                  required: true,
                  options: ['Normal', 'Reduced', 'Bronchial'],
                },
                { id: 'crackles', label: 'Crackles', type: 'checkbox' },
              ],
            },
          ],
        },
      },
      tpl.versions[0]!.version,
    );
    await api.send(
      'POST',
      `/api/v1/template-versions/${saved.versions[0]!.id}/publish`,
      {},
      saved.versions[0]!.version,
    );
    const patient = await api.send<{ id: string }>('POST', '/api/v1/patients', {
      branchId,
      name: PATIENT,
      sex: 'male',
      ageYears: 46,
    });
    const token = await api.send<{ encounterId: string }>('POST', '/api/v1/queue/walk-in', {
      branchId,
      doctorId: api.membershipId,
      patientId: patient.id,
      reason: 'Cough and fever',
    });
    const visitId = token.encounterId;

    // Vitals before the consultation, with flags from the organization's ranges and a calculated BMI.
    await page.goto(`${WEB}/visits/${visitId}`);
    const vitals = page.locator('section', { has: page.getByRole('heading', { name: 'Vitals' }) });
    await vitals.getByRole('button', { name: 'Record vitals' }).click();
    const vd = page.getByRole('dialog', { name: 'Record vitals' });
    await vd.getByLabel('Temperature (°C)').fill('38.6');
    await vd.getByLabel('Pulse (/min)').fill('104');
    await vd.getByLabel('BP systolic (mmHg)').fill('128');
    await vd.getByLabel('BP diastolic (mmHg)').fill('82');
    await vd.getByLabel('SpO₂ (%)').fill('96');
    await vd.getByLabel('Height (cm)').fill('170');
    await vd.getByLabel('Weight (kg)').fill('72');
    await expect(vd.getByText('BMI 24.9 (calculated)')).toBeVisible();
    await capture(page, '1-record-vitals');
    await vd.getByRole('button', { name: 'Save vitals' }).click();
    await expect(vd).toBeHidden();
    await expect(vitals.getByText('Temperature 38.6 °C')).toBeVisible();
    await expect(vitals.getByText('High')).toBeVisible();

    // Start the consultation and write the note.
    await page.getByRole('button', { name: 'Start consultation' }).click();
    const note = page.locator('section', { has: page.getByRole('heading', { name: 'Consultation note' }) });
    await note.getByRole('button', { name: 'Write note' }).click();
    await note.getByRole('button', { name: 'Add complaint' }).click();
    await note.getByLabel('Complaint 1').fill('Cough with sputum');
    await note.getByLabel('Duration').fill('5 days');
    await note.getByLabel('History of present illness').fill('Productive cough, fever since three days.');
    await note.getByLabel('Examination').fill('Crackles at the right base.');
    await note.getByLabel('Assessment').fill('Lower respiratory infection');
    await note.getByLabel('Plan').fill('Chest X-ray; review with the report.');
    await note.getByRole('button', { name: 'Save draft' }).click();
    await expect(note.getByText('Draft saved.')).toBeVisible();
    await capture(page, '2-consultation-draft');
    await note.getByRole('button', { name: 'Sign' }).click();
    await expect(note.getByText('Signed', { exact: true })).toBeVisible();

    // Amend the signed note with a reason: version 2, version 1 kept.
    await note.getByRole('button', { name: 'Amend' }).click();
    const amend = page.getByRole('dialog', { name: 'Amend signed note' });
    await amend.getByLabel('Assessment').fill('Right lower lobe pneumonia, suspected');
    await amend.getByLabel('Reason for the amendment').fill('Assessment refined after re-examination');
    await amend.getByRole('button', { name: 'Sign amendment' }).click();
    await expect(amend).toBeHidden();
    await expect(note.getByText(/Version 2: Assessment refined/)).toBeVisible();
    await note.getByRole('button', { name: 'Version history' }).click();
    const history = page.getByRole('dialog', { name: 'Version history' });
    await expect(history.getByText('Replaced by a later version')).toBeVisible();
    await expect(history.getByText('Lower respiratory infection')).toBeVisible();
    await capture(page, '3-version-history');
    await history.press('Escape');

    // A template note: one signed, one left as a draft.
    const tnotes = page.locator('section', { has: page.getByRole('heading', { name: 'Template notes' }) });
    await tnotes.getByRole('button', { name: 'Add from a template' }).click();
    await page
      .getByRole('dialog', { name: 'Add from a template' })
      .getByRole('button', { name: 'Add' })
      .click();
    await tnotes.getByLabel('Breath sounds *').selectOption('Bronchial');
    await tnotes.getByLabel('Crackles').check();
    await capture(page, '4-template-note');
    await tnotes.getByRole('button', { name: 'Sign' }).click();
    await expect(tnotes.getByText('Signed', { exact: true })).toBeVisible();
    await tnotes.getByRole('button', { name: 'Add from a template' }).click();
    await page
      .getByRole('dialog', { name: 'Add from a template' })
      .getByRole('button', { name: 'Add' })
      .click();
    await expect(tnotes.getByText('Draft — not signed')).toBeVisible();

    // Attach a file to the visit.
    const attach = page.locator('section', { has: page.getByRole('heading', { name: 'Attachments' }) });
    await attach
      .getByLabel('File')
      .setInputFiles({ name: 'chest-xray.png', mimeType: 'image/png', buffer: PNG });
    await attach.getByLabel('Title').fill('Chest X-ray');
    await attach.getByLabel('Category').selectOption('imaging');
    await attach.getByRole('button', { name: 'Attach' }).click();
    await expect(attach.getByRole('cell', { name: 'Chest X-ray' })).toBeVisible();
    await capture(page, '5-visit-documented');

    // Completing with an unsigned draft asks for a reason.
    await page.getByRole('button', { name: 'Complete visit' }).click();
    const complete = page.getByRole('dialog', { name: 'Complete the visit' });
    await complete.getByRole('button', { name: 'Complete visit' }).click();
    await expect(complete.getByText('A note is not signed yet.', { exact: false })).toBeVisible();
    await complete
      .getByLabel('Reason for completing with unsigned notes')
      .fill('Second examination to be finished later');
    await capture(page, '6-complete-with-draft');
    await complete.getByRole('button', { name: 'Complete visit' }).click();
    await expect(complete).toBeHidden();
    await expect(page.locator('span', { hasText: /^Finished$/ }).first()).toBeVisible();

    // The patient's clinical record: signed documents only.
    await page.getByRole('link', { name: PATIENT }).first().click();
    await page.getByRole('tab', { name: 'Clinical record' }).click();
    const trend = page.locator('section', { has: page.getByRole('heading', { name: 'Vitals over time' }) });
    await expect(trend.getByText('38.6 °C (high)')).toBeVisible();
    const signed = page.locator('section', { has: page.getByRole('heading', { name: 'Signed notes' }) });
    await expect(signed.getByText('Right lower lobe pneumonia, suspected')).toBeVisible();
    await expect(signed.getByText('Respiratory examination')).toHaveCount(1);
    await capture(page, '7-patient-clinical');
    await signed.getByRole('button', { name: 'Version history' }).click();
    const versions = page.getByRole('dialog', { name: 'Version history' });
    await expect(versions.getByText('Lower respiratory infection')).toBeVisible();
    await versions.press('Escape');
    await page.getByRole('tab', { name: 'Timeline' }).click();
    await expect(page.getByText('Signed clinical record amended')).toBeVisible();
  });
});
