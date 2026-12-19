import { expect, Page, test } from '@playwright/test';
import { apiSession, grantOverride, linkFromMail, PASSWORD, signIn } from '../helpers';

/**
 * Phase 15A AC-7: payers are set up on screen → an insured inpatient is billed to the insurer → a pre-authorization
 * is approved and then enhanced → the bill carries the payer share within the approval → a claim is made and
 * submitted → the payer settles in two parts, the second with a deduction moved to the patient → the patient pays
 * the deduction → the payer receivables ageing is clear.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `insurance.${run}@example.test`;
const DOCTOR = 'Dr. Kavita Rao';
const PATIENT = 'Ramesh Iyer';
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const card = (page: Page, title: string) =>
  page.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) });

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('Phase 15A: insurance, TPA and claims', () => {
  test('payers → pre-authorization → payer bill → claim → settlement with deduction → receivables clear', async ({
    page,
  }) => {
    test.setTimeout(360_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('hospital');
    await page.getByLabel('Clinic or hospital name').fill(`Rao Hospital ${run}`);
    await page.getByLabel('Your name').fill(DOCTOR);
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000151');
    await page.getByLabel('Address').fill('12 Lake Road');
    await page.getByLabel('City').fill('Bengaluru');
    await page.getByLabel('State').fill('Karnataka');
    await page.getByLabel('PIN code').fill('560001');
    await page.getByRole('button', { name: 'Start free trial' }).click();
    await expect(page.getByText(`Check ${ownerEmail}`)).toBeVisible();
    await page.goto(await linkFromMail(ownerEmail, '/accept-invitation'));
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    const secret = await signIn(page, WEB, ownerEmail);

    // Set-up through the API (screens tested in earlier phases). The owner holds every permission and plays the
    // insurance desk, billing and accounts; the role split is covered by the integration tests.
    const api = await apiSession(ownerEmail, secret);
    await grantOverride(api.tenantId, 'limit.beds', { limit: 20 });
    const branchId = (await api.get<{ data: { id: string }[] }>('/api/v1/branches')).data[0]!.id;
    const dept = await api.send<{ id: string }>('POST', '/api/v1/departments', {
      branchId,
      code: 'SUR',
      name: 'General Surgery',
    });
    const me = await api.get<{ version: number }>(`/api/v1/users/${api.membershipId}`);
    await api.send('PATCH', `/api/v1/users/${api.membershipId}`, { isPrescriber: true }, me.version);
    await api.send('PUT', `/api/v1/doctors/${api.membershipId}/profile`, {
      registrationCouncil: 'Karnataka Medical Council',
      registrationNumber: `KA15A${run}`,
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
    const surgery = await api.send<{ id: string }>('POST', '/api/v1/masters/services', {
      code: 'APPX',
      name: 'Laparoscopic appendectomy',
      kind: 'procedure',
      categoryId: cat.id,
    });
    for (const [serviceId, amountMinor] of [
      [bedService.id, 200000],
      [surgery.id, 4000000],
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
    const bed = await api.send<{ id: string }>('POST', '/api/v1/beds', {
      wardId: ward.id,
      code: 'GW-1',
      categoryId: bedCat.id,
    });

    // Payers: the TPA, then the insurer it administers.
    await nav(page, 'Payers');
    await page.getByRole('button', { name: 'New payer' }).click();
    let dialog = page.getByRole('dialog', { name: 'New payer' });
    await dialog.getByLabel('Code', { exact: true }).fill('MDA');
    await dialog.getByLabel('Name').fill('Medi Assist TPA');
    await dialog.getByLabel('Kind').selectOption({ label: 'TPA' });
    await dialog.getByRole('button', { name: 'Add payer' }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'New payer' }).click();
    dialog = page.getByRole('dialog', { name: 'New payer' });
    await dialog.getByLabel('Code', { exact: true }).fill('STAR');
    await dialog.getByLabel('Name').fill('Star Health Insurance');
    await dialog.getByLabel('Kind').selectOption({ label: 'Insurer' });
    await dialog.getByLabel('Administered by (TPA)').selectOption({ label: 'Medi Assist TPA' });
    await dialog.getByLabel('Credit days').fill('45');
    await dialog.getByRole('button', { name: 'Add payer' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('cell', { name: 'Star Health Insurance' })).toBeVisible();
    await capture(page, '1-payers');

    // The insured patient is admitted (set-up through the API).
    const payers = await api.get<{ data: { id: string; code: string }[] }>('/api/v1/payers');
    const star = payers.data.find((p) => p.code === 'STAR')!;
    const patient = await api.send<{ id: string; uhid: string }>('POST', '/api/v1/patients', {
      branchId,
      name: PATIENT,
      sex: 'male',
      ageYears: 46,
    });
    await api.send('POST', `/api/v1/patients/${patient.id}/coverages`, {
      payerId: star.id,
      policyNumber: 'SH-2026-55120',
      memberId: 'M-1',
    });
    const admission = await api.send<{ id: string; version: number; encounter: { id: string } }>(
      'POST',
      '/api/v1/admissions',
      {
        branchId,
        patientId: patient.id,
        doctorId: api.membershipId,
        departmentId: dept.id,
        bedId: bed.id,
        // Two hours ago, but within today in India, so that no bed day falls due (it is charged at midnight).
        admittedAt: new Date(
          Date.now() -
            Math.max(0, Math.min(2 * 3_600_000, ((Date.now() + 5.5 * 3_600_000) % 86_400_000) - 60_000)),
        ).toISOString(),
        consentObtained: true,
      },
    );
    await api.send('POST', `/api/v1/admissions/${admission.id}/receive`, {}, admission.version);
    const chartUrl = `${WEB}/admissions/${admission.id}`;
    const visitUrl = `${WEB}/visits/${admission.encounter.id}`;

    // The desk bills the stay to the insurer and asks for a pre-authorization.
    await page.goto(chartUrl);
    const insurance = card(page, 'Insurance');
    await insurance.getByRole('button', { name: 'Bill to a payer' }).click();
    dialog = page.getByRole('dialog', { name: 'Payer of the visit' });
    await expect(dialog.getByLabel('Coverage')).toHaveValue(/.+/);
    await dialog.getByLabel('Reason').fill('Cashless admission under the Star Health policy');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect(insurance.getByText('Star Health Insurance', { exact: true })).toBeVisible();
    await insurance.getByRole('button', { name: 'New pre-authorization' }).click();
    dialog = page.getByRole('dialog', { name: 'New pre-authorization' });
    await dialog.getByLabel('Amount requested (₹)').fill('40000');
    await dialog.getByLabel('Diagnosis').fill('Acute appendicitis');
    await dialog.getByLabel('Planned treatment').fill('Laparoscopic appendectomy');
    await dialog.getByLabel('Expected stay (days)').fill('3');
    await dialog.getByRole('button', { name: 'Save draft' }).click();
    await expect(dialog).toBeHidden();
    await insurance.getByRole('link', { name: /\/PA\// }).click();
    await expect(page.getByRole('heading', { name: /^Pre-authorization .*\/PA\// })).toBeVisible();

    // Submitted, approved in part, then enhanced and approved in full.
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    dialog = page.getByRole('dialog', { name: 'Submit to the payer' });
    await dialog.getByLabel('Payer reference').fill('MDA-PA-7781');
    await dialog.getByRole('button', { name: 'Submit' }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Record decision' }).click();
    dialog = page.getByRole('dialog', { name: 'Payer decision' });
    await dialog.getByLabel('Amount approved now (₹, 0 rejects)').fill('35000');
    await dialog.getByRole('button', { name: 'Record decision' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Partly approved').first()).toBeVisible();
    await page.getByRole('button', { name: 'Request enhancement' }).click();
    dialog = page.getByRole('dialog', { name: 'Request an enhancement' });
    await dialog.getByLabel('Further amount (₹)').fill('5000');
    await dialog.getByLabel('Why more is needed').fill('Stay extended by one day for drain removal');
    await dialog.getByRole('button', { name: 'Request' }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Record decision' }).click();
    dialog = page.getByRole('dialog', { name: 'Payer decision' });
    await expect(dialog.getByLabel('Amount approved now (₹, 0 rejects)')).toHaveValue('10000.00');
    await dialog.getByLabel('Amount approved now (₹, 0 rejects)').fill('10000');
    await dialog.getByRole('button', { name: 'Record decision' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Approved', { exact: true }).first()).toBeVisible();
    await expect(card(page, 'History').getByText('Enhancement requested')).toBeVisible();
    await capture(page, '2-preauthorization');

    // The surgery is charged at the insurer's prices; the bill puts ₹40,000 on the payer, within the approval.
    await api.send('POST', `/api/v1/visits/${admission.encounter.id}/charges`, { serviceId: surgery.id });
    await page.goto(chartUrl);
    await expect(card(page, 'Insurance').getByText(/Approved ₹45,000\.00/)).toBeVisible();
    await card(page, 'Billing').getByRole('button', { name: 'Issue bill' }).click();
    dialog = page.getByRole('dialog', { name: 'Issue bill' });
    await expect(dialog.getByLabel('Payer (insurance or corporate)')).not.toHaveValue('');
    await dialog.getByLabel('Payer share (₹)').fill('40000');
    await expect(dialog.getByText(/up to ₹45,000\.00 for the payer/)).toBeVisible();
    await capture(page, '3-bill-with-payer-share');
    await dialog.getByRole('button', { name: 'Issue bill' }).click();
    await expect(page.getByText(/Bill .* issued/)).toBeVisible();

    // The claim is made from the chart and submitted.
    await card(page, 'Insurance').getByRole('button', { name: 'Make claim' }).click();
    await card(page, 'Insurance')
      .getByRole('link', { name: /\/CL\// })
      .click();
    await expect(page.getByRole('heading', { name: /^Claim .*\/CL\// })).toBeVisible();
    await page.getByRole('button', { name: 'Submit claim' }).click();
    dialog = page.getByRole('dialog', { name: 'Submit the claim' });
    await dialog.getByLabel('Payer reference').fill('MDA-CL-90211');
    await dialog.getByRole('button', { name: 'Submit' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Submitted', { exact: true }).first()).toBeVisible();
    const claimUrl = page.url();

    // First part: ₹20,000 received and ₹2,000 TDS.
    await page.getByRole('button', { name: 'Record settlement' }).click();
    dialog = page.getByRole('dialog', { name: /^Settlement of / });
    await dialog.getByLabel('Amount received (₹)').fill('20000');
    await dialog.getByLabel('Payment reference (UTR)').fill('UTR0001');
    await dialog.getByLabel('TDS deducted (₹)').fill('2000');
    await dialog.getByRole('button', { name: 'Record settlement' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Partly settled', { exact: true }).first()).toBeVisible();

    // The receivables ageing shows the ₹18,000 still due from the insurer.
    await nav(page, 'Insurance desk');
    await page.getByRole('tab', { name: 'Reports' }).click();
    await page.getByLabel('Report').selectOption({ label: 'Payer receivables ageing' });
    const report = page.getByRole('tabpanel');
    await expect(report.getByRole('row', { name: /Star Health Insurance/ })).toContainText('₹18,000.00');
    await capture(page, '4-receivables-ageing');

    // Final part: ₹13,000 received; ₹5,000 for consumables is disallowed and moved to the patient.
    await page.goto(claimUrl);
    await page.getByRole('button', { name: 'Record settlement' }).click();
    dialog = page.getByRole('dialog', { name: /^Settlement of / });
    await dialog.getByLabel('Amount received (₹)').fill('13000');
    await dialog.getByLabel('Payment reference (UTR)').fill('UTR0002');
    await dialog.getByLabel('Disallowed (₹)').fill('5000');
    await dialog.getByLabel('Disallowed amount').selectOption({ label: 'Move to the patient’s share' });
    await dialog.getByLabel('Reason for the deduction').fill('Non-payable consumables under the policy');
    await dialog.getByRole('button', { name: 'Record settlement' }).click();
    await expect(dialog).toBeHidden();
    await expect(card(page, 'Settlements').getByRole('row')).toHaveCount(3);
    await expect(page.getByRole('button', { name: 'Record settlement' })).toBeHidden();
    await capture(page, '5-claim-settled');

    // The patient pays the deduction moved to them: ₹5,000 (no bed day is due yet on a two-hour stay).
    await page.goto(visitUrl);
    await page.getByRole('button', { name: 'Collect payment' }).click();
    dialog = page.getByRole('dialog', { name: 'Collect payment' });
    await expect(dialog.getByLabel('Amount (₹)')).toHaveValue('5000.00');
    await dialog.getByRole('button', { name: 'Record payment' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Paid', { exact: true }).first()).toBeVisible();

    // Nothing is left due from the insurer.
    await nav(page, 'Insurance desk');
    await page.getByRole('tab', { name: 'Reports' }).click();
    await page.getByLabel('Report').selectOption({ label: 'Payer receivables ageing' });
    const clear = page.getByRole('tabpanel');
    await expect(clear.getByRole('row', { name: /^Total/ })).toContainText('₹0.00');
    await expect(clear.getByRole('row', { name: /Star Health Insurance/ })).toHaveCount(0);
    await capture(page, '6-receivables-clear');
  });
});
