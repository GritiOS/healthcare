import { expect, Page, test } from '@playwright/test';
import { linkFromMail, PASSWORD, signIn } from '../helpers';
import { createSuperAdmin } from '../super-admin';

const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const ADMIN = 'http://localhost:5174';
const run = Date.now().toString(36);
const ownerEmail = `masters.${run}@example.test`;
const icdLabel = `e2e-${run}`;
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();

test.describe.serial('Phase 06: master data', () => {
  test('Super Admin imports and publishes an ICD-10 list', async ({ page }) => {
    const admin = createSuperAdmin('e2e.terms');
    await page.goto(admin.link);
    await page.getByLabel('New password', { exact: true }).fill(PASSWORD);
    await page.getByLabel('Repeat new password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Save password' }).click();
    await expect(page).toHaveURL(/\/login/);
    await signIn(page, ADMIN, admin.email);

    await nav(page, 'Terminology');
    const icd = page.locator('section', { has: page.getByRole('heading', { name: /\(icd10\)/ }) });
    await expect(icd).toBeVisible();
    // A draft left by another run would block a new version.
    while (await icd.getByRole('button', { name: 'Discard' }).isVisible()) {
      await icd.getByRole('button', { name: 'Discard' }).click();
      await expect(page.getByText('Draft discarded.')).toBeVisible();
    }
    await icd.getByRole('button', { name: 'New version' }).click();
    const dialog = page.getByRole('dialog', { name: 'New version' });
    await dialog.getByLabel('Version label').fill(icdLabel);
    await dialog.getByLabel('Source and licence').fill('End-to-end test codes, not clinical data');
    await dialog.getByRole('button', { name: 'Create draft' }).click();
    const row = icd.getByRole('row', { name: new RegExp(icdLabel) });
    await row.getByRole('button', { name: 'Import CSV' }).click();
    const importer = page.getByRole('dialog', { name: /Import codes/ });
    await importer.getByLabel('CSV file').setInputFiles({
      name: 'codes.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('code,display\nZ99.1,"Test condition, first"\nZ99.2,Test condition second\n'),
    });
    await expect(importer.getByText('2 codes ready.')).toBeVisible();
    await importer.getByRole('button', { name: 'Import' }).click();
    await expect(row.getByRole('cell', { name: '2', exact: true })).toBeVisible();
    await row.getByRole('button', { name: 'Publish' }).click();
    await expect(page.getByText(`${icdLabel} published.`)).toBeVisible();
    await expect(row.getByText('published')).toBeVisible();
    await capture(page, '1-admin-terminology');
  });

  test('an organization owner builds master data', async ({ page }) => {
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('hospital');
    await page.getByLabel('Clinic or hospital name').fill(`Banyan Hospital ${run}`);
    await page.getByLabel('Your name').fill('Asha Menon');
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000066');
    await page.getByLabel('Address').fill('12 Lake Road');
    await page.getByLabel('City').fill('Kochi');
    await page.getByLabel('State').fill('Kerala');
    await page.getByLabel('PIN code').fill('682001');
    await page.getByRole('button', { name: 'Start free trial' }).click();
    await expect(page.getByText(`Check ${ownerEmail}`)).toBeVisible();
    await page.goto(await linkFromMail(ownerEmail, '/accept-invitation'));
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    await signIn(page, WEB, ownerEmail);

    // Specialty, then a duplicate code is refused (codes are unique per organization).
    await nav(page, 'Master data');
    await expect(page.getByRole('heading', { name: 'Master data' })).toBeVisible();
    await capture(page, '2-web-master-hub');
    await page.getByRole('link', { name: 'Specialties' }).click();
    await page.getByRole('button', { name: 'Add specialty' }).click();
    let dialog = page.getByRole('dialog', { name: 'Add specialty' });
    await dialog.getByLabel('Code', { exact: true }).fill('gm');
    await dialog.getByLabel('Name', { exact: true }).fill('General medicine');
    await dialog.getByRole('button', { name: 'Add specialty' }).click();
    await expect(page.getByRole('cell', { name: 'General medicine' })).toBeVisible();
    await page.getByRole('button', { name: 'Add specialty' }).click();
    await dialog.getByLabel('Code', { exact: true }).fill('GM');
    await dialog.getByLabel('Name', { exact: true }).fill('Other');
    await dialog.getByRole('button', { name: 'Add specialty' }).click();
    await expect(dialog.getByText(/already/i)).toBeVisible();
    await page.keyboard.press('Escape');

    // Billing masters and a price.
    await page.goto(`${WEB}/masters/service-categories`);
    await page.getByRole('button', { name: 'Add service category' }).click();
    dialog = page.getByRole('dialog', { name: 'Add service category' });
    await dialog.getByLabel('Code', { exact: true }).fill('CONS');
    await dialog.getByLabel('Name', { exact: true }).fill('Consultations');
    await dialog.getByRole('button', { name: 'Add service category' }).click();
    await expect(page.getByRole('cell', { name: 'Consultations' })).toBeVisible();

    await page.goto(`${WEB}/masters/services`);
    await page.getByRole('button', { name: 'Add service' }).click();
    dialog = page.getByRole('dialog', { name: 'Add service' });
    await dialog.getByLabel('Code', { exact: true }).fill('OPD-GEN');
    await dialog.getByLabel('Name', { exact: true }).fill('General OPD consultation');
    await dialog.getByLabel('Kind', { exact: true }).selectOption('consultation');
    await dialog.getByLabel('Category', { exact: true }).selectOption({ label: 'Consultations (CONS)' });
    await dialog.getByRole('button', { name: 'Add service' }).click();
    const service = page.getByRole('row', { name: /General OPD consultation/ });
    await expect(service).toBeVisible();
    await service.getByRole('button', { name: 'Prices' }).click();
    const prices = page.getByRole('dialog', { name: /Prices/ });
    await expect(prices.getByText('No price yet.')).toBeVisible();
    await prices.getByLabel('Price (₹)').fill('500');
    await prices.getByRole('button', { name: 'Save price' }).click();
    await expect(prices.getByRole('cell', { name: '₹500.00' })).toBeVisible();
    await capture(page, '3-web-service-prices');
    await prices.getByRole('button', { name: 'Close' }).click();

    // Diagnosis linked to the published ICD-10 list.
    await page.goto(`${WEB}/masters/diagnosis-terms`);
    await page.getByRole('button', { name: 'Add diagnosis term' }).click();
    dialog = page.getByRole('dialog', { name: 'Add diagnosis term' });
    await dialog.getByLabel('Term').fill('Test condition');
    await dialog.getByLabel('ICD-10 code (optional)').fill('Z99');
    await dialog.getByRole('option', { name: /Z99\.1/ }).click();
    await expect(dialog.getByText(icdLabel)).toBeVisible();
    await dialog.getByRole('button', { name: 'Add diagnosis term' }).click();
    await expect(page.getByRole('cell', { name: /Z99\.1 · Test condition, first/ })).toBeVisible();
    await capture(page, '4-web-diagnosis');
  });

  test('working hours, holidays and the document number preview', async ({ page }) => {
    await signIn(page, WEB, ownerEmail);
    await nav(page, 'Branches');
    await page.getByRole('table').getByRole('link').first().click();
    const hours = page.locator('section', { has: page.getByRole('heading', { name: 'Working hours' }) });
    await hours
      .getByRole('listitem')
      .filter({ hasText: 'Monday' })
      .getByRole('button', { name: 'Add session' })
      .click();
    await hours.getByRole('button', { name: 'Save hours' }).click();
    await expect(page.getByText('Working hours saved.')).toBeVisible();
    await expect(hours.getByLabel('Monday opens')).toHaveValue('09:00');

    const holidays = page.locator('section', { has: page.getByRole('heading', { name: 'Holidays' }) });
    const year = new Date().getFullYear();
    await holidays.getByLabel('Date').fill(`${year}-12-25`);
    await holidays.getByLabel('Holiday name').fill('Christmas');
    await holidays.getByRole('button', { name: 'Add holiday' }).click();
    await expect(holidays.getByRole('cell', { name: 'Christmas' })).toBeVisible();
    await capture(page, '5-web-branch-schedule');

    await nav(page, 'Settings');
    const bill = page.getByRole('listitem').filter({ hasText: 'Bill / invoice' });
    await expect(bill.getByText('Next number:')).toBeVisible();
    await expect(bill.getByText(/\/BL\/\d{4}-\d{2}\/000001$/)).toBeVisible();
    await capture(page, '6-web-numbering');
  });

  test('a clinical template is designed, previewed and published', async ({ page }) => {
    await signIn(page, WEB, ownerEmail);
    await nav(page, 'Clinical templates');
    await page.getByRole('button', { name: 'Add template' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add template' });
    await dialog.getByLabel('Code', { exact: true }).fill('GEN-EXAM');
    await dialog.getByLabel('Name', { exact: true }).fill('General examination');
    await dialog.getByRole('button', { name: 'Add template' }).click();
    await expect(page.getByRole('heading', { name: 'General examination' })).toBeVisible();

    await page.getByRole('button', { name: 'Add section' }).click();
    await page.getByLabel('Section 1 title').fill('Vitals');
    await page.getByRole('button', { name: 'Add field' }).click();
    await page.getByLabel('Label').fill('Pulse');
    await page.getByLabel('Type').selectOption('number');
    await page.getByLabel('Unit').fill('/min');
    await page.getByRole('button', { name: 'Add field' }).click();
    await page.getByLabel('Label').nth(1).fill('General condition');
    await page.getByLabel('Type').nth(1).selectOption('select');
    await page.getByLabel('Options (one per line)').fill('Stable\nUnwell');
    const preview = page.getByRole('form', { name: 'Template preview' });
    await expect(preview.getByLabel('Pulse (/min)')).toBeVisible();
    await expect(preview.getByLabel('General condition').locator('option')).toHaveText([
      'Choose…',
      'Stable',
      'Unwell',
    ]);
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByText('Draft saved.')).toBeVisible();
    await page.getByRole('button', { name: 'Publish' }).click();
    await expect(page.getByText('Version 1 published.')).toBeVisible();
    await expect(page.getByText(/Published versions never change/)).toBeVisible();
    await capture(page, '7-web-template');
  });
});
