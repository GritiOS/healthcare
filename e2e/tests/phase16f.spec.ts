import { expect, Page, test } from '@playwright/test';
import { linkFromMail, PASSWORD, signIn } from '../helpers';

/**
 * Phase 16F AC-F2 (R16-61): the production build of the staff app, served with the headers it ships with
 * (dist/_headers), signs up, signs in and opens its busiest screens without the browser blocking anything under the
 * content security policy.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const PREVIEW = 'http://localhost:5183';
const run = Date.now().toString(36);
const ownerEmail = `hardening.${run}@example.test`;
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();

test.describe.serial('Phase 16F: production readiness', () => {
  test('the built staff app runs under its content security policy', async ({ page }) => {
    test.setTimeout(180_000);
    const violations: string[] = [];
    page.on('console', (m) => {
      if (/Content Security Policy/i.test(m.text())) violations.push(m.text());
    });
    page.on('pageerror', (e) => violations.push(`page error: ${e.message}`));

    const res = await page.goto(`${PREVIEW}/signup`);
    const headers = res!.headers();
    expect(headers['content-security-policy']).toContain("script-src 'self'");
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(headers['content-security-policy']).not.toContain('unsafe-inline');
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');

    await page.getByLabel('I am a').selectOption('hospital');
    await page.getByLabel('Clinic or hospital name').fill(`Hilltop Hospital ${run}`);
    await page.getByLabel('Your name').fill('Dr. Neha Rao');
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000166');
    await page.getByLabel('Address').fill('1 Hill Road');
    await page.getByLabel('City').fill('Shimla');
    await page.getByLabel('State').fill('Himachal Pradesh');
    await page.getByLabel('PIN code').fill('171001');
    await page.getByRole('button', { name: 'Start free trial' }).click();
    await expect(page.getByText(`Check ${ownerEmail}`)).toBeVisible();
    // The invitation link names the development address; the same page is opened on the production build.
    const link = new URL(await linkFromMail(ownerEmail, '/accept-invitation'));
    await page.goto(`${PREVIEW}${link.pathname}${link.search}`);
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    await signIn(page, PREVIEW, ownerEmail);

    for (const screen of [
      'Overview',
      'Analytics',
      'Patients',
      'Emergency',
      'Bed board',
      'Accounting export',
      'Subscription',
    ]) {
      await nav(page, screen);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForTimeout(1000);
    }
    await capture(page, '1-production-build-subscription');
    expect(violations).toEqual([]);
  });
});
