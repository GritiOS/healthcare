import { readFile } from 'node:fs/promises';
import { expect, Page, test } from '@playwright/test';
import { apiSession, grantOverride, linkFromMail, PASSWORD, signIn } from '../helpers';

/**
 * Phase 16A AC-A6: activity recorded at two branches → the organization's dashboard figures → the branches compared
 * for the hospital → the trend as a table → the dashboard as CSV → the report library → a weekly scheduled report,
 * sent on request and logged.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `analytics.${run}@example.test`;
const HOSPITAL = `Lakeview Hospital ${run}`;
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const card = (page: Page, title: string) =>
  page.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) });
const kpi = (page: Page, label: string) => page.getByTestId(`kpi-${label}`);

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('Phase 16A: analytics', () => {
  test('activity → dashboard → comparison → CSV → report library → scheduled report', async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('hospital');
    await page.getByLabel('Clinic or hospital name').fill(HOSPITAL);
    await page.getByLabel('Your name').fill('Dr. Farah Siddiqui');
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000161');
    await page.getByLabel('Address').fill('12 Lake Road');
    await page.getByLabel('City').fill('Bhopal');
    await page.getByLabel('State').fill('Madhya Pradesh');
    await page.getByLabel('PIN code').fill('462001');
    await page.getByRole('button', { name: 'Start free trial' }).click();
    await expect(page.getByText(`Check ${ownerEmail}`)).toBeVisible();
    await page.goto(await linkFromMail(ownerEmail, '/accept-invitation'));
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    const secret = await signIn(page, WEB, ownerEmail);

    // Activity through the API (screens tested in earlier phases): a second branch, a ₹1,000 procedure, and three
    // direct visits billed: two at the main branch (one paid in cash) and one at the new branch (paid by UPI).
    const api = await apiSession(ownerEmail, secret);
    await grantOverride(api.tenantId, 'limit.branches', { limit: 5 });
    const hospitalId = (await api.get<{ data: { id: string }[] }>('/api/v1/hospitals')).data[0]!.id;
    const mainId = (await api.get<{ data: { id: string }[] }>('/api/v1/branches')).data[0]!.id;
    const south = await api.send<{ id: string }>('POST', '/api/v1/branches', {
      hospitalId,
      code: 'SOUTH',
      name: 'South Branch',
      type: 'clinic',
    });
    const cat = await api.send<{ id: string }>('POST', '/api/v1/masters/service-categories', {
      code: 'PROC',
      name: 'Procedures',
    });
    const dressing = await api.send<{ id: string }>('POST', '/api/v1/masters/services', {
      code: 'DRS',
      name: 'Wound dressing',
      kind: 'procedure',
      categoryId: cat.id,
    });
    await api.send('POST', '/api/v1/tariffs', {
      serviceId: dressing.id,
      scopeType: 'organization',
      amountMinor: 100000,
    });
    const billed = async (branchId: string, name: string) => {
      const p = await api.send<{ id: string }>('POST', '/api/v1/patients', {
        branchId,
        name,
        sex: 'male',
        ageYears: 52,
      });
      const v = await api.send<{ id: string }>('POST', '/api/v1/visits/direct', {
        branchId,
        patientId: p.id,
      });
      await api.send('POST', `/api/v1/visits/${v.id}/charges`, { serviceId: dressing.id });
      return api.send<{ id: string }>('POST', `/api/v1/visits/${v.id}/bills`, {});
    };
    const b1 = await billed(mainId, 'Ramesh Verma');
    await billed(mainId, 'Sunil Patel');
    const b3 = await billed(south.id, 'Imran Khan');
    await api.send('POST', `/api/v1/bills/${b1.id}/payments`, { amountMinor: 100000, mode: 'cash' });
    await api.send('POST', `/api/v1/bills/${b3.id}/payments`, {
      amountMinor: 100000,
      mode: 'upi',
      reference: 'UPI-42',
    });

    // The organization's dashboard for this month, against last month.
    await page.reload();
    await nav(page, 'Analytics');
    await expect(page.getByRole('heading', { name: 'Analytics', exact: true })).toBeVisible();
    await expect(page.getByLabel('Show figures for')).toHaveValue('organization');
    await expect(page.getByLabel('Period')).toHaveValue('month');
    await expect(kpi(page, 'Patients registered')).toContainText('3');
    await expect(kpi(page, 'Patients registered')).toContainText('None in the previous period');
    await expect(kpi(page, 'Billed (net of credit notes)')).toContainText('₹3,000.00');
    await expect(kpi(page, 'Collected (net of refunds)')).toContainText('₹2,000.00');
    await expect(kpi(page, 'Patient dues on these bills')).toContainText('₹1,000.00');
    await expect(kpi(page, 'Payroll cost (approved runs)')).toContainText('₹0.00');
    const hospitals = card(page, 'Hospitals compared');
    await expect(hospitals.getByRole('row', { name: new RegExp(HOSPITAL) })).toContainText('₹3,000.00');
    await expect(
      card(page, 'Billed by who pays').getByRole('row', { name: /Patients \(self-pay share\)/ }),
    ).toContainText('₹3,000.00');
    await capture(page, 'analytics-dashboard');

    // The hospital: its branches compared.
    await page.getByLabel('Show figures for').selectOption({ label: `Hospital: ${HOSPITAL}` });
    const branches = card(page, 'Branches compared');
    await expect(branches.getByRole('row', { name: /South Branch/ })).toContainText('₹1,000.00');
    await expect(branches.getByRole('row')).toHaveCount(3);
    await capture(page, 'analytics-comparison');

    // One branch, today only; the trend as a table.
    await page.getByLabel('Show figures for').selectOption({ label: 'Branch: South Branch' });
    await page.getByLabel('Period').selectOption('today');
    await expect(kpi(page, 'Billed (net of credit notes)')).toContainText('₹1,000.00');
    await expect(page.getByRole('heading', { name: 'Branches compared' })).toBeHidden();
    await page.getByRole('button', { name: 'Show as table' }).click();
    await expect(card(page, 'Trend (daily)').getByRole('row')).toHaveCount(2);
    await expect(card(page, 'Trend (daily)').getByRole('row').nth(1)).toContainText('₹1,000.00');

    // The organization's month as CSV.
    await page.getByLabel('Show figures for').selectOption('organization');
    await page.getByLabel('Period').selectOption('month');
    await expect(kpi(page, 'Billed (net of credit notes)')).toContainText('₹3,000.00');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download CSV' }).click(),
    ]);
    const csv = await readFile((await download.path())!, 'utf8');
    expect(csv).toContain('"Billed",3000.00,0.00,');
    expect(csv).toContain('"Collected",2000.00,0.00,');
    expect(csv).not.toContain('Ramesh Verma');

    // The report library lists the reports the owner may open.
    await nav(page, 'Report library');
    for (const title of ['Management dashboard', 'Finance reports', 'IPD reports', 'Payroll registers'])
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await capture(page, 'report-library');

    // A weekly report of the organization, sent now as a test and logged.
    await nav(page, 'Scheduled reports');
    await page.getByRole('button', { name: 'New scheduled report' }).click();
    const dialog = page.getByRole('dialog', { name: 'New scheduled report' });
    await dialog.getByLabel('Name').fill('Weekly figures');
    await dialog.getByLabel('Show figures for').selectOption('organization');
    await dialog.getByLabel('How often').selectOption('weekly');
    await dialog.getByLabel('Send to').fill(`owner.office.${run}@example.test, accounts.${run}@example.test`);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    const row = page.getByRole('row', { name: /Weekly figures/ });
    await expect(row).toContainText('Weekly on Monday');
    await expect(row).toContainText('Active');
    await expect(row).toContainText('Never');
    await row.getByRole('button', { name: 'Send now' }).click();
    await expect(page.getByText(/Sent the report for .* to 2 addresses\./)).toBeVisible();
    await expect(row).not.toContainText('Never');
    await row.getByRole('button', { name: 'History' }).click();
    const history = page.getByRole('dialog', { name: 'Reports sent: Weekly figures' });
    await expect(history.getByRole('row')).toHaveCount(2);
    await expect(history.getByRole('row').nth(1)).toContainText(`accounts.${run}@example.test`);
    await capture(page, 'scheduled-report-history');
    await history.getByRole('button', { name: 'Close' }).click();
    await row.getByRole('button', { name: 'Pause' }).click();
    await expect(row).toContainText('Paused');
    await capture(page, 'scheduled-reports');
  });
});
