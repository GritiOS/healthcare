import { expect, Page, test } from '@playwright/test';
import { linkFromMail, PASSWORD, signIn } from '../helpers';

const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `patients.${run}@example.test`;
const mobile = `98${String(Date.now()).slice(-8)}`;
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();

const PDF = Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');

async function registerPatient(page: Page, name: string, opts: { confirm?: boolean } = {}) {
  await nav(page, 'Patients');
  await page.getByRole('button', { name: 'Register patient' }).click();
  await page.getByLabel('Full name').fill(name);
  await page.getByLabel('Sex').selectOption('female');
  await page.getByLabel('Date of birth').fill('1988-07-14');
  await page.getByLabel('Mobile', { exact: true }).fill(mobile);
  if (opts.confirm) {
    const warning = page.getByText(/Possible existing records \(1\)/);
    await expect(warning).toBeVisible();
    await expect(page.getByRole('button', { name: 'Register' })).toBeDisabled();
    await capture(page, '3-duplicate-warning');
    await page.getByLabel('I checked these records — this is a different person').check();
  } else {
    await page.getByLabel('City / village').fill('Kochi');
  }
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  return (await page.getByText(/^UHID\d{7} ·/).textContent())!.split(' ')[0]!;
}

test.describe.serial('Phase 07: patient management', () => {
  test('register → duplicate warning → summary → document → consent → merge', async ({ page }) => {
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('small_clinic');
    await page.getByLabel('Clinic or hospital name').fill(`Neem Clinic ${run}`);
    await page.getByLabel('Your name').fill('Kavya Rao');
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000077');
    await page.getByLabel('Address').fill('3 Temple Street');
    await page.getByLabel('City').fill('Mysuru');
    await page.getByLabel('State').fill('Karnataka');
    await page.getByLabel('PIN code').fill('570001');
    await page.getByRole('button', { name: 'Start free trial' }).click();
    await expect(page.getByText(`Check ${ownerEmail}`)).toBeVisible();
    await page.goto(await linkFromMail(ownerEmail, '/accept-invitation'));
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    await signIn(page, WEB, ownerEmail);

    // The organization writes and publishes its own privacy notice.
    await nav(page, 'Privacy notice');
    await page.getByLabel('Title').fill('How Neem Clinic uses your information');
    await page
      .getByLabel('Notice text')
      .fill(
        'We record your details to treat you, to bill you and to remind you of follow-ups. Ask reception to see or correct them.',
      );
    await page.getByRole('button', { name: 'Publish' }).click();
    await expect(page.getByRole('cell', { name: 'published' })).toBeVisible();
    await capture(page, '1-privacy-notice');

    const uhid = await registerPatient(page, 'Lakshmi Narayan');
    expect(uhid).toMatch(/^UHID\d{7}$/);
    await nav(page, 'Patients');
    await page.getByLabel('UHID, mobile, ID or name').fill(mobile);
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(page.getByRole('link', { name: uhid })).toBeVisible();
    await capture(page, '2-patient-search');

    // Same person registered again: the warning lists the existing record, then the user confirms.
    const second = await registerPatient(page, 'Lakshmi Narayanan', { confirm: true });
    expect(second).not.toBe(uhid);

    // Clinical summary.
    await page.getByRole('tab', { name: 'Clinical summary' }).click();
    await page.getByRole('button', { name: 'Add allergy' }).click();
    const allergy = page.getByRole('dialog', { name: 'Add allergy' });
    await allergy.getByLabel('Category').selectOption('food');
    await allergy.getByLabel('Substance').fill('Peanut');
    await allergy.getByLabel('Reaction').fill('Hives');
    await allergy.getByRole('button', { name: 'Add' }).click();
    await expect(page.getByRole('cell', { name: 'Peanut' })).toBeVisible();
    await expect(page.getByText('Has allergies')).toBeVisible();
    await capture(page, '4-clinical-summary');

    // Document upload (type checked from the bytes) and view.
    await page.getByRole('tab', { name: 'Documents' }).click();
    await page
      .getByLabel('File')
      .setInputFiles({ name: 'discharge.pdf', mimeType: 'application/pdf', buffer: PDF });
    await page.getByLabel('Title').fill('Discharge summary 2024');
    await page.getByRole('button', { name: 'Upload' }).click();
    await expect(page.getByText('Uploaded.')).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Discharge summary 2024' })).toBeVisible();
    await capture(page, '5-documents');

    // Consent against the published notice.
    await page.getByRole('tab', { name: 'Privacy consent' }).click();
    await page.getByLabel('Decision').selectOption('accepted');
    await page.getByLabel('How').selectOption('signed_paper');
    await page.getByRole('button', { name: 'Record answer' }).click();
    await expect(page.getByText(/privacy notice version 1/)).toBeVisible();
    await capture(page, '6-consent');

    // Merge the second registration into the first.
    await page.getByRole('button', { name: 'Merge duplicate' }).click();
    const merge = page.getByRole('dialog', { name: 'Merge a duplicate record' });
    await merge.getByLabel('Find the duplicate (UHID, mobile or name)').fill(uhid);
    await merge.getByRole('button', { name: 'Search' }).click();
    await merge.getByRole('radio', { name: new RegExp(uhid) }).check();
    await merge.getByLabel(`Keep ${uhid}`, { exact: false }).check();
    await merge.getByLabel('Reason').fill('Same patient registered twice at the front desk');
    await capture(page, '7-merge-dialog');
    await merge.getByRole('button', { name: 'Merge records' }).click();
    await expect(page.getByText(`This record was merged into`)).toBeVisible();
    await page.getByRole('link', { name: new RegExp(`${uhid} · Lakshmi Narayan$`) }).click();
    await expect(page.getByRole('heading', { name: 'Lakshmi Narayan', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: 'Clinical summary' }).click();
    await expect(page.getByRole('cell', { name: 'Peanut' })).toBeVisible();
    await page.getByRole('tab', { name: 'Timeline' }).click();
    await expect(page.getByText('Duplicate merged into this record')).toBeVisible();
    await expect(page.getByText('Allergy recorded')).toBeVisible();
    await capture(page, '8-timeline');

    // The merged UHID still finds the kept record.
    await nav(page, 'Patients');
    await page.getByLabel('UHID, mobile, ID or name').fill(second);
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(page.getByText(`Merged UHID ${second}`)).toBeVisible();
    await expect(page.getByRole('link', { name: uhid })).toBeVisible();
  });
});
