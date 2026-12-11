import { expect, test } from '@playwright/test';
import { linkFromMail, PASSWORD, signIn } from '../helpers';
import { createSuperAdmin } from '../super-admin';

const capture = async (page: import('@playwright/test').Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const ADMIN = 'http://localhost:5174';
const run = Date.now().toString(36);
const ownerEmail = `trial.${run}@example.test`;
const orgName = `Lotus Clinic ${run}`;
let adminEmail = '';
let adminSecret: string | undefined;

test.describe.serial('Phase 05: trial, plan purchase, invoice, payment and read-only', () => {
  test('Super Admin prices the Starter plan', async ({ page }) => {
    const admin = createSuperAdmin('e2e.billing');
    adminEmail = admin.email;
    await page.goto(admin.link);
    await page.getByLabel('New password', { exact: true }).fill(PASSWORD);
    await page.getByLabel('Repeat new password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Save password' }).click();
    await expect(page).toHaveURL(/\/login/);
    adminSecret = await signIn(page, ADMIN, adminEmail);

    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Plans' }).click();
    await page.getByRole('link', { name: 'Starter' }).click();
    await expect(page.getByRole('heading', { name: 'Starter' })).toBeVisible();
    await page.getByLabel('Cycle').selectOption('monthly');
    await page.getByLabel('Amount (₹, before GST)').fill('499');
    await page.getByRole('button', { name: 'Add price' }).click();
    await expect(page.getByText('Price added.')).toBeVisible();
    await expect(page.getByRole('cell', { name: '₹499.00' }).first()).toBeVisible();
    await capture(page, '5-admin-plan');
  });

  test('a clinic signs up for the free trial and buys the Starter plan', async ({ page }) => {
    await page.goto(`${WEB}/login`);
    await page.getByRole('link', { name: 'New here? Start a free trial' }).click();
    await expect(page.getByRole('heading', { name: 'Start your free trial' })).toBeVisible();
    await page.getByLabel('I am a').selectOption('individual_doctor');
    await page.getByLabel('Clinic or hospital name').fill(orgName);
    await page.getByLabel('Your name').fill('Dr Kavya Iyer');
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000077');
    await page.getByLabel('Address').fill('4 Temple Road');
    await page.getByLabel('City').fill('Chennai');
    await page.getByLabel('State').fill('Tamil Nadu');
    await page.getByLabel('PIN code').fill('600004');
    await page.getByRole('button', { name: 'Start free trial' }).click();
    await expect(page.getByText(`Check ${ownerEmail}`)).toBeVisible();

    await page.goto(await linkFromMail(ownerEmail, '/accept-invitation'));
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    await signIn(page, WEB, ownerEmail);

    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Subscription' }).click();
    await expect(page.getByRole('heading', { name: 'Subscription' })).toBeVisible();
    await expect(page.getByText('(free trial)')).toBeVisible();
    await expect(page.getByRole('meter', { name: 'Branches' })).toBeVisible();
    await capture(page, '6-web-trial');

    await page.getByRole('button', { name: 'Choose a plan' }).click();
    const dialog = page.getByRole('dialog', { name: 'Choose a plan' });
    await dialog.getByLabel('Billing').selectOption('monthly');
    await dialog.getByRole('radio', { name: /Starter/ }).check();
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(page.getByText(/Plan changed\. An invoice has been issued/)).toBeVisible();
    await expect(page.getByText('Starter', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'How to pay' })).toBeVisible();
    await expect(page.getByText('Unpaid')).toBeVisible();
    await page.getByRole('button', { name: /^SAAS\// }).click();
    const invoice = page.getByRole('dialog', { name: 'Invoice' });
    await expect(invoice.getByText('₹588.82').first()).toBeVisible(); // 499 + 18% GST
    await capture(page, '7-web-invoice');
    await page.keyboard.press('Escape');
  });

  test('platform finance records the payment', async ({ page }) => {
    await signIn(page, ADMIN, adminEmail, adminSecret);
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Invoices' }).click();
    const row = page.getByRole('row', { name: new RegExp(orgName) });
    await row.getByRole('button', { name: /^SAAS\// }).click();
    const dialog = page.getByRole('dialog', { name: /Invoice SAAS/ });
    await dialog.getByRole('button', { name: 'Record payment' }).click();
    await dialog.getByLabel('Method').selectOption('upi');
    await dialog.getByLabel('Reference (UTR, cheque number…)').fill(`UPI-${run}`);
    await dialog.getByRole('button', { name: 'Record payment' }).click();
    await expect(dialog.getByText(`UPI-${run}`)).toBeVisible();
    await expect(dialog.locator('span', { hasText: /^Paid$/ })).toBeVisible();
    await capture(page, '8-admin-payment');
  });

  test('after cancellation the organization is read-only and sees why', async ({ page }) => {
    await signIn(page, ADMIN, adminEmail, adminSecret);
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Invoices' }).click();
    await page.getByLabel('Status').selectOption('paid');
    await page
      .getByRole('row', { name: new RegExp(orgName) })
      .getByRole('link')
      .click();
    await expect(page.getByRole('heading', { name: orgName })).toBeVisible();
    await page.getByLabel('Reason for the trial or cancellation change').fill('Customer requested closure');
    await page.getByRole('button', { name: 'Cancel now' }).click();
    await expect(page.getByText(/Subscription cancelled/)).toBeVisible();
    await capture(page, '9-admin-tenant-subscription');

    await page.context().clearCookies();
    await signIn(page, WEB, ownerEmail);
    await expect(
      page.getByText('The subscription has ended. Records can be viewed and exported, but not changed.'),
    ).toBeVisible();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Hospitals' }).click();
    await expect(page.getByRole('cell', { name: 'MAIN' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add hospital' })).toHaveCount(0);
    await capture(page, '10-web-read-only');
  });
});
