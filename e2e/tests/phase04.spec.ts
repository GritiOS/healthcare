import { expect, test } from '@playwright/test';
import { linkFromMail, PASSWORD, signIn, state } from '../helpers';

/** Set CAPTURE_DIR to save review screenshots of key screens. */
const capture = async (page: import('@playwright/test').Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const ADMIN = 'http://localhost:5174';
const run = Date.now().toString(36);
const ownerEmail = `owner.${run}@example.test`;
const branchAdminEmail = `branchadmin.${run}@example.test`;
const orgName = `Sunrise Clinic ${run}`;

test.describe.serial('Phase 04: sign-in, workplaces and scoped access', () => {
  test('Super Admin sets a password, enrols MFA and registers an organization', async ({ page }) => {
    const { adminEmail, adminSetupLink } = state();
    await page.goto(adminSetupLink);
    await expect(page.getByRole('heading', { name: 'Set your password' })).toBeVisible();
    await page.getByLabel('New password', { exact: true }).fill(PASSWORD);
    await page.getByLabel('Repeat new password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Save password' }).click();
    await expect(page).toHaveURL(/\/login/);

    await signIn(page, ADMIN, adminEmail);
    await expect(page.getByRole('heading', { name: 'Tenants' })).toBeVisible();

    await page.getByRole('button', { name: 'Register organization' }).click();
    const dialog = page.getByRole('dialog', { name: 'Register organization' });
    await dialog.getByLabel('Slug').fill(`sunrise-${run}`);
    await dialog.getByLabel('Legal name').fill(`${orgName} Pvt Ltd`);
    await dialog.getByLabel('Display name').fill(orgName);
    await dialog.getByLabel('Contact email').fill('office@example.test');
    await dialog.getByLabel('Contact phone').fill('+919800000001');
    await dialog.getByLabel('Address line 1').fill('1 MG Road');
    await dialog.getByLabel('City').fill('Bengaluru');
    await dialog.getByLabel('State').fill('Karnataka');
    await dialog.getByLabel('PIN code').fill('560001');
    await dialog.getByLabel('Hospital code').fill('SUN');
    await dialog.getByLabel('Hospital name').fill('Sunrise Main');
    await dialog.getByLabel('Branch code').fill('SUN-1');
    await dialog.getByLabel('Branch name').fill('MG Road Clinic');
    await dialog.getByLabel('Owner name').fill('Asha Rao');
    await dialog.getByLabel('Owner email').fill(ownerEmail);
    await dialog.getByRole('button', { name: 'Register' }).click();
    await expect(page.getByRole('heading', { name: orgName })).toBeVisible();
    await expect(page.getByText('active', { exact: true })).toBeVisible();
    // The trial plan allows one hospital; this organization negotiated more (Phase 05 override).
    await page.getByLabel('Entitlement').selectOption({ label: 'Hospitals' });
    await page.getByLabel('Reason', { exact: true }).fill('Multi-hospital pilot');
    await page.getByRole('button', { name: 'Add override' }).click();
    await expect(page.getByText('Override added.')).toBeVisible();
    await capture(page, '1-admin-tenant-detail');
  });

  test('the owner accepts the invitation, signs in and manages the organization', async ({ page }) => {
    await page.goto(await linkFromMail(ownerEmail, '/accept-invitation'));
    await expect(page.getByRole('heading', { name: `Join ${orgName}` })).toBeVisible();
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);

    await signIn(page, WEB, ownerEmail);
    await expect(page.getByRole('heading', { name: 'Welcome, Asha Rao' })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Main' });

    // Add a second hospital and a branch under it.
    await nav.getByRole('link', { name: 'Hospitals' }).click();
    await page.getByRole('button', { name: 'Add hospital' }).click();
    const h = page.getByRole('dialog', { name: 'Add hospital' });
    await h.getByLabel('Code').fill('NORTH');
    await h.getByLabel('Name', { exact: true }).fill('North Hospital');
    await h.getByLabel('GSTIN (optional)').fill('29AAPFU0939F1ZV');
    await h.getByRole('button', { name: 'Add hospital' }).click();
    await expect(page.getByRole('heading', { name: 'North Hospital' })).toBeVisible();

    await nav.getByRole('link', { name: 'Branches' }).click();
    await page.getByRole('button', { name: 'Add branch' }).click();
    const b = page.getByRole('dialog', { name: 'Add branch' });
    await b.getByLabel('Hospital').selectOption({ label: 'North Hospital' });
    await b.getByLabel('Code').fill('NORTH-1');
    await b.getByLabel('Name', { exact: true }).fill('North Branch');
    await b.getByRole('button', { name: 'Add branch' }).click();
    await expect(page.getByRole('heading', { name: 'North Branch' })).toBeVisible();

    // Invite a branch admin scoped to the North branch.
    await nav.getByRole('link', { name: 'Users' }).click();
    await page.getByRole('button', { name: 'Invite user' }).click();
    const inv = page.getByRole('dialog', { name: 'Invite user' });
    await inv.getByLabel('Name', { exact: true }).fill('Ravi Kumar');
    await inv.getByLabel('Email').fill(branchAdminEmail);
    await inv.getByLabel('Role').selectOption({ label: 'Branch Admin' });
    await inv.getByLabel('Level').selectOption({ label: 'Branch' });
    await inv.getByLabel('Where').selectOption({ label: 'North Branch' });
    await capture(page, '2-web-invite-user');
    await inv.getByRole('button', { name: 'Send invitation' }).click();
    await expect(page.getByRole('link', { name: 'Ravi Kumar' })).toBeVisible();
    await expect(page.getByRole('row', { name: /Ravi Kumar/ })).toContainText('invited');
    await capture(page, '3-web-users');
  });

  test('a branch admin sees only their branch and no organization-level actions', async ({ page }) => {
    await page.goto(await linkFromMail(branchAdminEmail, '/accept-invitation'));
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    await signIn(page, WEB, branchAdminEmail);
    await expect(page.getByRole('heading', { name: 'Welcome, Ravi Kumar' })).toBeVisible();

    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav.getByRole('link', { name: 'Branches' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Support access' })).toHaveCount(0);

    await nav.getByRole('link', { name: 'Hospitals' }).click();
    await expect(page.getByRole('heading', { name: 'Hospitals' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add hospital' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'North Hospital' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sunrise Main' })).toHaveCount(0);

    await nav.getByRole('link', { name: 'Branches' }).click();
    await expect(page.getByRole('link', { name: 'North Branch' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'MG Road Clinic' })).toHaveCount(0);

    await nav.getByRole('link', { name: 'Organization' }).click();
    await expect(page.getByRole('heading', { name: 'Organization' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit' })).toHaveCount(0);

    // Can manage its own branch.
    await nav.getByRole('link', { name: 'Branches' }).click();
    await page.getByRole('link', { name: 'North Branch' }).click();
    await page.getByRole('button', { name: 'Add department' }).click();
    const d = page.getByRole('dialog', { name: 'Add department' });
    await d.getByLabel('Code').fill('GEN');
    await d.getByLabel('Name', { exact: true }).fill('General Medicine');
    await d.getByRole('button', { name: 'Add department' }).click();
    await expect(page.getByRole('cell', { name: 'General Medicine' })).toBeVisible();
    await capture(page, '4-web-branch-admin-branch');
  });

  test('the session survives a page reload (refresh cookie) and sign-out ends it', async ({ page }) => {
    await signIn(page, WEB, branchAdminEmail);
    await expect(page.getByRole('heading', { name: 'Welcome, Ravi Kumar' })).toBeVisible();
    await page.reload();
    // After a reload the session is restored; the workplace stays selected.
    await expect(page.getByRole('heading', { name: 'Welcome, Ravi Kumar' })).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });
});
