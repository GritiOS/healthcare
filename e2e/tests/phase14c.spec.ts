import { expect, Page, test } from '@playwright/test';
import { apiSession, grantOverride, linkFromMail, PASSWORD, signIn } from '../helpers';

/**
 * Phase 14C AC-C7: an unknown patient is registered in the emergency department → triaged against the hospital's
 * own scale, put in a bay and given a doctor → marked medico-legal and treated with an order on the emergency visit
 * → admitted into IPD → identified and merged with the real patient record. Medical records then sees the file.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `emergency.${run}@example.test`;
const DOCTOR = 'Dr. Meera Pillai';
const REAL = 'Suresh Nair';
const TEMP = 'Unknown male ~40 y (red shirt)';
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const card = (page: Page, title: string) =>
  page.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) });

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('Phase 14C: emergency department and medical records', () => {
  test('unknown patient → triage → treatment → admission → merge with the real record', async ({ page }) => {
    test.setTimeout(360_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('hospital');
    await page.getByLabel('Clinic or hospital name').fill(`Pillai Hospital ${run}`);
    await page.getByLabel('Your name').fill(DOCTOR);
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000143');
    await page.getByLabel('Address').fill('7 Beach Road');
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

    // Set-up through the API (screens tested in earlier phases). The owner holds every permission and plays
    // receptionist, nurse, doctor and medical records officer; the role split is covered by the integration tests.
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
      registrationNumber: `KL14C${run}`,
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
    const labCat = await api.send<{ id: string }>('POST', '/api/v1/masters/service-categories', {
      code: 'LAB',
      name: 'Laboratory',
    });
    const lab = await api.send<{ id: string }>('POST', '/api/v1/masters/services', {
      code: 'CBC',
      name: 'Complete blood count',
      kind: 'lab',
      categoryId: labCat.id,
      sampleType: 'Blood',
    });
    for (const [serviceId, amountMinor] of [
      [bedService.id, 150000],
      [lab.id, 40000],
    ] as const)
      await api.send('POST', '/api/v1/tariffs', { serviceId, scopeType: 'organization', amountMinor });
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
    await api.send('POST', '/api/v1/beds', { wardId: ward.id, code: 'GW-1', categoryId: bedCat.id });

    // Ward set-up: the emergency bays are a ward of kind "Emergency bays".
    await nav(page, 'Ward set-up');
    await card(page, 'Wards').getByRole('button', { name: 'Add ward' }).click();
    let dialog = page.getByRole('dialog', { name: 'Add ward' });
    await dialog.getByLabel('Code').fill('ER');
    await dialog.getByLabel('Name').fill('Emergency');
    await dialog.getByLabel('Kind').selectOption({ label: 'Emergency bays' });
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect(card(page, 'Wards').getByRole('cell', { name: 'Emergency bays' })).toBeVisible();
    const er = (
      await api.get<{ data: { id: string; code: string }[] }>(`/api/v1/wards?branchId=${branchId}`)
    ).data.find((w) => w.code === 'ER')!;
    await api.send('POST', '/api/v1/beds', { wardId: er.id, code: 'E1', categoryId: bedCat.id });

    // The hospital's own triage scale.
    await nav(page, 'Triage scale');
    for (const [code, name, order, minutes] of [
      ['RED', 'Immediate', '0', '0'],
      ['YELLOW', 'Urgent', '1', '30'],
    ]) {
      await page.getByRole('button', { name: 'Add category' }).click();
      dialog = page.getByRole('dialog', { name: 'Add triage category' });
      await dialog.getByLabel('Code').fill(code!);
      await dialog.getByLabel('Name').fill(name!);
      await dialog.getByLabel('Board order (0 first)').fill(order!);
      await dialog.getByLabel('To be seen within (minutes)').fill(minutes!);
      await dialog.getByRole('button', { name: 'Save' }).click();
      await expect(dialog).toBeHidden();
    }
    await expect(page.getByRole('cell', { name: 'Urgent' })).toBeVisible();
    await capture(page, '1-triage-scale');

    // An unconscious man is brought in by the police.
    await nav(page, 'Emergency');
    await page.getByRole('button', { name: 'Register emergency patient' }).click();
    dialog = page.getByRole('dialog', { name: 'Register emergency patient' });
    await dialog.getByLabel('Unknown patient').check();
    await dialog.getByLabel('Sex').selectOption('male');
    await dialog.getByLabel('Apparent age (years)').fill('40');
    await dialog.getByLabel('Distinguishing note').fill('red shirt');
    await dialog.getByLabel('Arrival').selectOption({ label: 'Brought by police' });
    await dialog.getByLabel('Brought by (optional)').fill('Highway patrol');
    await dialog.getByLabel('Presenting complaint').fill('Road traffic accident, unconscious');
    await dialog.getByRole('button', { name: 'Register' }).click();
    await expect(
      page.getByRole('heading', { name: new RegExp(`^${TEMP.replace(/[()~]/g, '\\$&')}`) }),
    ).toBeVisible();
    await expect(page.getByText('Waiting for triage')).toBeVisible();
    const caseUrl = page.url();
    const caseId = caseUrl.split('/').pop()!;

    // Triage, bay and doctor.
    await page.getByRole('button', { name: 'Triage', exact: true }).click();
    dialog = page.getByRole('dialog', { name: 'Triage' });
    await dialog.getByLabel('Triage category').selectOption({ label: 'Immediate (seen within 0 min)' });
    await dialog.getByLabel('Note (optional)').fill('GCS 9');
    await dialog.getByRole('button', { name: 'Save triage' }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Assign bay' }).click();
    dialog = page.getByRole('dialog', { name: 'Assign a bay' });
    await dialog.getByLabel('Bay').selectOption({ label: 'Emergency / E1' });
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await nav(page, 'Emergency');
    await expect(page.getByRole('link', { name: TEMP })).toBeVisible();
    await expect(page.getByLabel('Bay E1')).toContainText(TEMP);
    await capture(page, '2-emergency-board');
    await page.getByRole('link', { name: TEMP }).click();
    await page.getByRole('button', { name: 'Assign doctor' }).click();
    dialog = page.getByRole('dialog', { name: 'Doctor taking the case' });
    await dialog.getByLabel('Doctor').selectOption({ label: DOCTOR });
    await dialog.getByRole('button', { name: 'Assign' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Under treatment', { exact: true })).toBeVisible();

    // Medico-legal: the police were informed.
    await page.getByRole('button', { name: 'Mark medico-legal' }).click();
    dialog = page.getByRole('dialog', { name: 'Mark as medico-legal case' });
    await dialog.getByLabel('MLC number').fill(`MLC-${run}`);
    await dialog.getByLabel('Police station').fill('Ernakulam Central');
    await dialog.getByRole('button', { name: 'Mark MLC' }).click();
    await expect(dialog).toBeHidden();
    await expect(card(page, 'Medico-legal details')).toContainText('Ernakulam Central');

    // Treatment on the emergency visit (the notes and orders screens are those of earlier phases).
    const detail = await api.get<{ case: { encounterId: string } }>(`/api/v1/emergency/cases/${caseId}`);
    await api.send('POST', `/api/v1/visits/${detail.case.encounterId}/orders`, {
      items: [{ serviceId: lab.id }],
    });
    await page.getByRole('link', { name: 'Notes and orders' }).click();
    await expect(page.getByRole('link', { name: 'Emergency case' })).toBeVisible();
    await expect(page.getByText('Complete blood count').first()).toBeVisible();
    await page.getByRole('link', { name: 'Emergency case' }).click();
    await expect(page).toHaveURL(caseUrl);
    await capture(page, '3-emergency-case');

    // Disposition: admitted to the general ward.
    await page.getByRole('button', { name: 'Disposition', exact: true }).click();
    dialog = page.getByRole('dialog', { name: `Disposition of ${TEMP}` });
    await dialog.getByLabel('Outcome').selectOption('admitted');
    await dialog.getByLabel('Treating doctor').selectOption({ label: DOCTOR });
    await dialog.getByLabel('Department').selectOption({ label: 'General Medicine' });
    await dialog.getByLabel('Bed').selectOption({ label: 'General Ward / GW-1 — General ward' });
    await dialog.getByLabel("The hospital's admission consent form was signed").check();
    await dialog.getByRole('button', { name: 'Record disposition' }).click();
    await expect(page).toHaveURL(/\/admissions\//);
    await expect(page.getByText('GW-1').first()).toBeVisible();
    await capture(page, '4-admitted-from-emergency');

    // The family identifies him: his existing record survives and the emergency case moves to it.
    const real = await api.send<{ id: string }>('POST', '/api/v1/patients', {
      branchId,
      name: REAL,
      sex: 'male',
      ageYears: 41,
      mobile: '9811122233',
    });
    const caseNow = await api.get<{ case: { patient: { id: string } } }>(`/api/v1/emergency/cases/${caseId}`);
    await api.send('POST', '/api/v1/patient-merges', {
      survivorId: real.id,
      mergedId: caseNow.case.patient.id,
      reason: 'Identified by his family',
    });
    await page.goto(caseUrl);
    await expect(page.getByRole('heading', { name: new RegExp(`^${REAL}`) })).toBeVisible();
    await expect(page.getByText('Admitted', { exact: true })).toBeVisible();
    await capture(page, '5-merged-with-real-patient');

    // Medical records sees the open request log and the checklist screen.
    await nav(page, 'Medical records');
    await page.getByRole('tab', { name: 'Checklist' }).click();
    await page.getByRole('button', { name: 'Add item' }).click();
    dialog = page.getByRole('dialog', { name: 'Add checklist item' });
    await dialog.getByLabel('Item').fill('Consent forms filed');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('cell', { name: 'Consent forms filed' })).toBeVisible();
    await capture(page, '6-medical-records-checklist');
  });
});
