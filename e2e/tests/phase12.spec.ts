import { expect, Page, test } from '@playwright/test';
import { apiSession, PASSWORD, linkFromMail, signIn } from '../helpers';

/**
 * Phase 12 AC-10: CBC ordered → collected with a label → received → result with a critical value → verified →
 * the doctor sees the critical result and acknowledges it → PDF; an X-ray is booked on a modality → exam
 * started → report written → finalized. Parameters and limits are test data entered as the organization would.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `lab.${run}@example.test`;
const PATIENT = 'Meera Pillai';
const istDate = (days = 0) =>
  new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('Phase 12: laboratory and radiology', () => {
  test('lab order to verified critical result, and an X-ray report', async ({ page }) => {
    test.setTimeout(300_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('small_clinic');
    await page.getByLabel('Clinic or hospital name').fill(`Pillai Diagnostics ${run}`);
    await page.getByLabel('Your name').fill('Arun Menon');
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000098');
    await page.getByLabel('Address').fill('7 Station Road');
    await page.getByLabel('City').fill('Kochi');
    await page.getByLabel('State').fill('Kerala');
    await page.getByLabel('PIN code').fill('682001');
    await page.getByRole('button', { name: 'Start free trial' }).click();
    await expect(page.getByText(`Check ${ownerEmail}`)).toBeVisible();
    await page.goto(await linkFromMail(ownerEmail, '/accept-invitation'));
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    const secret = await signIn(page, WEB, ownerEmail);

    // Set-up through the API (screens tested in earlier phases): the owner practises as the doctor and runs the
    // lab; the organization enters its own CBC definition with ranges and critical limits.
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
      code: 'DIAG',
      name: 'Diagnostics',
    });
    const cbc = await api.send<{ id: string }>('POST', '/api/v1/masters/services', {
      code: 'CBC',
      name: 'Complete blood count',
      kind: 'lab',
      categoryId: cat.id,
    });
    const xray = await api.send<{ id: string }>('POST', '/api/v1/masters/services', {
      code: 'XRCH',
      name: 'X-ray chest PA',
      kind: 'radiology',
      categoryId: cat.id,
    });
    const draft = await api.send<{ id: string; version: number }>(
      'POST',
      `/api/v1/services/${cbc.id}/investigation-definitions`,
      {},
    );
    const saved = await api.send<{ version: number }>(
      'PUT',
      `/api/v1/investigation-definitions/${draft.id}`,
      {
        definition: {
          kind: 'lab',
          sampleType: 'Whole blood',
          container: 'EDTA',
          parameters: [
            {
              code: 'HB',
              name: 'Haemoglobin',
              type: 'numeric',
              unit: 'g/dL',
              decimals: 1,
              ranges: [
                { sex: 'female', low: 12, high: 15 },
                { sex: 'male', low: 13, high: 17 },
              ],
              criticalLow: 7,
              criticalHigh: 20,
            },
            {
              code: 'WBC',
              name: 'Total leucocyte count',
              type: 'numeric',
              unit: '/µL',
              ranges: [{ sex: 'any', low: 4000, high: 11000 }],
            },
          ],
        },
      },
      draft.version,
    );
    await api.send('POST', `/api/v1/investigation-definitions/${draft.id}/publish`, {}, saved.version);
    const patient = await api.send<{ id: string }>('POST', '/api/v1/patients', {
      branchId,
      name: PATIENT,
      sex: 'female',
      ageYears: 52,
      email: `patient.${run}@example.test`,
    });
    const token = await api.send<{ encounterId: string }>('POST', '/api/v1/queue/walk-in', {
      branchId,
      doctorId: api.membershipId,
      patientId: patient.id,
      reason: 'Tiredness',
    });
    const visitId = token.encounterId;
    await api.send('POST', `/api/v1/visits/${visitId}/orders`, {
      items: [
        { serviceId: cbc.id, priority: 'urgent' },
        { serviceId: xray.id, priority: 'routine' },
      ],
    });

    // Investigations setup: the published definition and a new modality.
    await page.goto(`${WEB}/investigations-setup`);
    await expect(
      page.getByRole('row', { name: /Complete blood count/ }).getByText('Version 1'),
    ).toBeVisible();
    await capture(page, '1-definitions');
    await page
      .getByRole('row', { name: /Complete blood count/ })
      .getByRole('button', { name: 'Open' })
      .click();
    await expect(page.getByRole('dialog').getByText('Haemoglobin')).toBeVisible();
    await capture(page, '2-definition');
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: 'Modalities' }).click();
    await page.getByRole('button', { name: 'Add modality' }).click();
    const mod = page.getByRole('dialog', { name: 'Add modality' });
    await mod.getByLabel('Code').fill('XR-1');
    await mod.getByLabel('Name').fill('X-ray room 1');
    await mod.getByLabel(/^Type/).fill('X-ray');
    await mod.getByLabel('Slot length (minutes)').fill('15');
    await mod.getByRole('button', { name: 'Save' }).click();
    await expect(mod).toBeHidden();
    await expect(page.getByRole('cell', { name: 'X-ray room 1' })).toBeVisible();

    // Laboratory: collect with a label, receive, enter a critical value, submit, verify.
    await page.getByRole('link', { name: 'Laboratory' }).click();
    const row = page.getByRole('row', { name: /Complete blood count/ });
    await expect(row.getByText('Urgent')).toBeVisible();
    await row.getByRole('checkbox').check();
    await capture(page, '3-lab-to-collect');
    await page.getByRole('button', { name: /Collect selected/ }).click();
    await expect(page.getByText(/Collected .*\/SP\/.*\(Whole blood\)/)).toBeVisible();
    const labels = page.waitForEvent('popup');
    await page.getByRole('button', { name: 'Print labels' }).click();
    await labels;

    await page.getByRole('tab', { name: 'To receive' }).click();
    await row.getByRole('button', { name: 'Receive' }).click();
    await expect(row).toBeHidden();
    await page.getByRole('tab', { name: 'In the lab' }).click();
    await row.getByRole('button', { name: 'Enter result' }).click();
    const entry = page.getByRole('dialog', { name: /Complete blood count/ });
    await entry.getByLabel('Haemoglobin', { exact: true }).fill('6.2');
    await entry.getByLabel('Total leucocyte count', { exact: true }).fill('12500');
    await expect(entry.getByText('Critical low')).toBeVisible();
    await expect(entry.getByText('High', { exact: true })).toBeVisible();
    await expect(entry.getByText('12 – 15')).toBeVisible();
    await capture(page, '4-result-entry');
    await entry.getByRole('button', { name: 'Submit for verification' }).click();
    await expect(entry.getByText('awaiting verification', { exact: false })).toBeVisible();
    await entry.getByRole('button', { name: 'Verify and release' }).click();
    await expect(entry.getByText(/Verified by Arun Menon/)).toBeVisible();
    await capture(page, '5-result-verified');
    await page.keyboard.press('Escape');

    // The ordering doctor sees the critical result and acknowledges it.
    await page.getByRole('link', { name: 'My patients' }).click();
    const critical = page.locator('section', {
      has: page.getByRole('heading', { name: /Critical results/ }),
    });
    await critical.getByRole('button', { name: /Complete blood count/ }).click();
    await capture(page, '6-critical');
    await critical.getByRole('button', { name: 'Acknowledge critical result' }).click();
    await expect(critical).toBeHidden();

    // Visit: results card with the released result and the PDF report.
    await page.goto(`${WEB}/visits/${visitId}`);
    const results = page.locator('section', {
      has: page.getByRole('heading', { name: 'Results', exact: true }),
    });
    await results.getByRole('button', { name: /Complete blood count/ }).click();
    await expect(results.getByText(/acknowledged by Arun Menon/)).toBeVisible();
    const report = page.waitForEvent('popup');
    await results.getByRole('button', { name: 'Print lab report' }).click();
    await report;
    await capture(page, '7-visit-results');

    // Radiology: book on the modality, start, report, finalize.
    await page.getByRole('link', { name: 'Radiology' }).click();
    const xr = page.getByRole('row', { name: /X-ray chest PA/ });
    await xr.getByRole('button', { name: 'Schedule' }).click();
    const book = page.getByRole('dialog', { name: /Book X-ray chest PA/ });
    await book.getByLabel(/Start time/).fill('16:30');
    await capture(page, '8-radiology-book');
    await book.getByRole('button', { name: 'Book' }).click();
    await expect(book).toBeHidden();
    await page.getByRole('tab', { name: 'Scheduled' }).click();
    await expect(xr.getByText('X-ray room 1')).toBeVisible();
    await xr.getByRole('button', { name: 'Start exam' }).click();
    await expect(xr).toBeHidden();
    await page.getByRole('tab', { name: 'In progress' }).click();
    await xr.getByRole('button', { name: 'Report' }).click();
    const rep = page.getByRole('dialog', { name: /X-ray chest PA/ });
    await rep.getByLabel('Findings').fill('Lung fields are clear. Cardiac silhouette within normal size.');
    await rep.getByLabel('Impression').fill('No abnormality detected.');
    await capture(page, '9-radiology-report');
    await rep.getByRole('button', { name: 'Finalize report' }).click();
    await expect(rep.getByText(/Reported by Arun Menon/)).toBeVisible();
    await page.keyboard.press('Escape');

    // Patient record: both results across visits.
    await page.goto(`${WEB}/patients/${patient.id}`);
    await page.getByRole('tab', { name: 'Results' }).click();
    await expect(page.getByRole('button', { name: /X-ray chest PA/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Complete blood count/ })).toBeVisible();
    await capture(page, '10-patient-results');
  });
});
