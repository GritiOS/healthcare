import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, IncomingMessage, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { expect, Page, test } from '@playwright/test';
import { apiSession, dbExec, grantOverride, linkFromMail, PASSWORD, signIn } from '../helpers';

/**
 * Phase 16B AC-B7: single sign-on set up on screen and used by an invited admin through a local identity provider →
 * a psychiatry visit marked sensitive → the admin sees it restricted, breaks the glass with a reason and reads it →
 * the owner reviews the access → an old record archived and opened again with a reason → configuration copied to a
 * new branch → the organization exported.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `owner.${run}@example.test`;
const DOMAIN = `riverside-${run}.test`;
const adminEmail = `admin.${run}@${DOMAIN}`;
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const istDate = (days = 0) =>
  new Date(Date.now() + 330 * 60_000 + days * 86_400_000).toISOString().slice(0, 10);

// ------------------------------------------------------------------------------------------------ identity provider
const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
const codes = new Map<string, { nonce: string; challenge: string; email: string }>();
let idp: Server;
let issuer = '';
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const body = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => resolve(s));
  });

test.beforeAll(async () => {
  idp = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', issuer);
    const json = (status: number, payload: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    if (url.pathname === '/.well-known/openid-configuration')
      return json(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
      });
    if (url.pathname === '/jwks')
      return json(200, {
        keys: [{ ...key.publicKey.export({ format: 'jwk' }), kid: 'e2e', alg: 'RS256', use: 'sig' }],
      });
    if (url.pathname === '/authorize') {
      // The provider's own sign-in page is out of scope: the person in login_hint consents at once.
      const code = randomUUID();
      codes.set(code, {
        nonce: url.searchParams.get('nonce')!,
        challenge: url.searchParams.get('code_challenge')!,
        email: url.searchParams.get('login_hint')!,
      });
      const back = new URL(url.searchParams.get('redirect_uri')!);
      back.searchParams.set('code', code);
      back.searchParams.set('state', url.searchParams.get('state')!);
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      const form = new URLSearchParams(await body(req));
      const grant = codes.get(form.get('code') ?? '');
      codes.delete(form.get('code') ?? '');
      const okVerifier =
        grant &&
        createHash('sha256')
          .update(form.get('code_verifier') ?? '')
          .digest('base64url') === grant.challenge;
      if (!grant || !okVerifier) return json(400, { error: 'invalid_grant' });
      const now = Math.floor(Date.now() / 1000);
      const head = b64({ alg: 'RS256', kid: 'e2e', typ: 'JWT' });
      const claims = b64({
        iss: issuer,
        sub: grant.email,
        aud: 'hms-e2e',
        exp: now + 300,
        iat: now,
        nonce: grant.nonce,
        email: grant.email,
        email_verified: true,
      });
      const sig = sign('sha256', Buffer.from(`${head}.${claims}`), key.privateKey).toString('base64url');
      return json(200, { token_type: 'Bearer', access_token: 'x', id_token: `${head}.${claims}.${sig}` });
    }
    json(404, {});
  });
  await new Promise<void>((resolve) => idp.listen(0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
});
test.afterAll(() => idp?.close());

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('Phase 16B: enterprise and security', () => {
  test('SSO → sensitive record and break-glass → review → archive → configuration copy → export', async ({
    page,
    browser,
  }) => {
    test.setTimeout(300_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('hospital');
    await page.getByLabel('Clinic or hospital name').fill(`Riverside Hospital ${run}`);
    await page.getByLabel('Your name').fill('Dr. Kavita Rao');
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000162');
    await page.getByLabel('Address').fill('7 River Road');
    await page.getByLabel('City').fill('Mysuru');
    await page.getByLabel('State').fill('Karnataka');
    await page.getByLabel('PIN code').fill('570001');
    await page.getByRole('button', { name: 'Start free trial' }).click();
    await expect(page.getByText(`Check ${ownerEmail}`)).toBeVisible();
    await page.goto(await linkFromMail(ownerEmail, '/accept-invitation'));
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    const secret = await signIn(page, WEB, ownerEmail);

    // Set-up through the API (screens tested earlier): SSO on the plan, the owner as a psychiatrist who sees a
    // patient and signs a note, an admin invited with an email at the hospital's domain, and an old patient record.
    const api = await apiSession(ownerEmail, secret);
    await grantOverride(api.tenantId, 'feature.module.sso', { enabled: true });
    await grantOverride(api.tenantId, 'limit.branches', { limit: 5 });
    const branchId = (await api.get<{ data: { id: string }[] }>('/api/v1/branches')).data[0]!.id;
    const hospitalId = (await api.get<{ data: { id: string }[] }>('/api/v1/hospitals')).data[0]!.id;
    const psych = await api.send<{ id: string }>('POST', '/api/v1/departments', {
      branchId,
      code: 'PSY',
      name: 'Psychiatry',
    });
    const me = await api.get<{ version: number }>(`/api/v1/users/${api.membershipId}`);
    await api.send('PATCH', `/api/v1/users/${api.membershipId}`, { isPrescriber: true }, me.version);
    await api.send('PUT', `/api/v1/doctors/${api.membershipId}/profile`, {
      registrationCouncil: 'Karnataka Medical Council',
      registrationNumber: `KA${run}`,
      departmentIds: [psych.id],
    });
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
    const patient = await api.send<{ id: string; uhid: string }>('POST', '/api/v1/patients', {
      branchId,
      name: 'Rahul Menon',
      sex: 'male',
      ageYears: 29,
    });
    const walk = await api.send<{ encounterId: string }>('POST', '/api/v1/queue/walk-in', {
      branchId,
      doctorId: api.membershipId,
      patientId: patient.id,
    });
    const visit = await api.get<{ version: number }>(`/api/v1/visits/${walk.encounterId}`);
    await api.send('POST', `/api/v1/visits/${walk.encounterId}/start`, {}, visit.version);
    const note = await api.send<{ id: string; version: number }>(
      'POST',
      `/api/v1/visits/${walk.encounterId}/documents`,
      {
        kind: 'consultation_note',
        content: { complaints: [{ text: 'Poor sleep for a month' }], assessment: 'Generalised anxiety' },
      },
    );
    await api.send('POST', `/api/v1/clinical-documents/${note.id}/sign`, {}, note.version);
    const roles = await api.get<{ data: { id: string; key: string }[] }>('/api/v1/roles');
    await api.send('POST', '/api/v1/users/invitations', {
      email: adminEmail,
      name: 'Arjun Shetty',
      roles: [{ roleId: roles.data.find((r) => r.key === 'hospital_admin')!.id, scopeType: 'organization' }],
    });
    const old = await api.send<{ id: string; uhid: string }>('POST', '/api/v1/patients', {
      branchId,
      name: 'Lakshmi Bai',
      sex: 'female',
      ageYears: 81,
    });
    await dbExec(`UPDATE app.patients SET created_at = now() - interval '4 years' WHERE id = $1`, [old.id]);
    await api.send('PUT', '/api/v1/settings/retention.outpatientYears', {
      scopeType: 'organization',
      value: 3,
    });
    await page.reload();

    // Single sign-on set up on screen.
    await nav(page, 'Single sign-on');
    await expect(page.getByLabel('Redirect address to register at the provider')).toHaveValue(
      `${WEB}/sso/callback`,
    );
    await page.getByLabel('Issuer URL').fill(issuer);
    await page.getByLabel('Client ID').fill('hms-e2e');
    await page.getByLabel('Client secret').fill('e2e-secret');
    await page.getByLabel('Email domains').fill(DOMAIN);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
    await expect(page.getByText('Saved. Leave empty to keep it.')).toBeVisible();
    await capture(page, 'sso-settings');

    // Psychiatry marked sensitive on screen.
    await nav(page, 'Sensitive records');
    await page.getByLabel('Kind').selectOption('department');
    await page.getByLabel('Department', { exact: true }).selectOption({ label: 'Psychiatry' });
    await page.getByLabel('Label').fill('Psychiatry');
    await page.getByRole('button', { name: 'Add' }).click();
    await expect(page.getByRole('row', { name: /Psychiatry.*Department/ })).toContainText('On');
    await capture(page, 'sensitive-records');

    // The admin accepts the invitation, then signs in through the identity provider.
    const adminContext = await browser.newContext({ timezoneId: 'Asia/Kolkata' });
    const admin = await adminContext.newPage();
    await admin.goto(await linkFromMail(adminEmail, '/accept-invitation'));
    await admin.getByLabel('Choose a password').fill(PASSWORD);
    await admin.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(admin).toHaveURL(/\/login/);
    await admin.getByRole('button', { name: 'Sign in with single sign-on' }).click();
    await admin.getByLabel('Work email').fill(adminEmail);
    await admin.getByRole('button', { name: 'Continue' }).click();
    await expect(admin.getByRole('navigation', { name: 'Main' })).toBeVisible({ timeout: 15_000 });
    await expect(admin.getByText('Arjun Shetty').first()).toBeVisible();

    // The admin is outside the treating team: the note is restricted until a reason is declared.
    await admin.goto(`${WEB}/visits/${walk.encounterId}`);
    await expect(admin.getByText('Restricted record.').first()).toBeVisible();
    await expect(admin.getByText('Generalised anxiety')).toHaveCount(0);
    await capture(admin, 'restricted-record');
    await admin.getByRole('button', { name: 'Declare a reason to view' }).first().click();
    const glass = admin.getByRole('dialog', { name: 'Open restricted records (break-glass)' });
    await glass.getByLabel('Reason').fill('Covering the night shift; patient readmitted');
    await glass.getByRole('button', { name: 'Open records' }).click();
    await expect(admin.getByText('Generalised anxiety').first()).toBeVisible();
    await adminContext.close();

    // The owner reviews the access.
    await nav(page, 'Record access review');
    const row = page.getByRole('row', { name: /Arjun Shetty/ });
    await expect(row).toContainText('Covering the night shift');
    await expect(row).toContainText(patient.uhid);
    await capture(page, 'record-access-review');
    await row.getByRole('button', { name: 'Appropriate', exact: true }).click();
    await page.getByLabel('Show').selectOption('yes');
    await expect(page.getByRole('row', { name: /Arjun Shetty/ })).toContainText('Appropriate');

    // The four-year-old record is archived, then opened again with a reason.
    await nav(page, 'Retention');
    await expect(page.getByText('Outpatients: 3 years')).toBeVisible();
    await page.getByLabel(`Choose ${old.uhid}`).check();
    await page.getByRole('button', { name: 'Archive 1' }).click();
    const archive = page.getByRole('dialog', { name: 'Archive records' });
    await archive.getByLabel('Reason').fill('Past the three-year period');
    await archive.getByRole('button', { name: 'Archive' }).click();
    await expect(page.getByText('Archived 1; skipped 0.')).toBeVisible();
    await expect(page.getByRole('row', { name: new RegExp(old.uhid) })).toContainText(
      'Past the three-year period',
    );
    await capture(page, 'retention');
    await page.goto(`${WEB}/patients/${old.id}`);
    await expect(page.getByRole('heading', { name: 'Archived record' })).toBeVisible();
    await page.getByRole('button', { name: 'Declare a reason to open' }).click();
    const reopen = page.getByRole('dialog', { name: 'Open an archived record' });
    await reopen.getByLabel('Reason').fill('Legal heir asked for a copy');
    await reopen.getByRole('button', { name: 'Open record' }).click();
    await expect(page.getByText('Lakshmi Bai').first()).toBeVisible();

    // A new branch set up from the main one.
    await api.send('POST', '/api/v1/branches', {
      hospitalId,
      code: 'EAST',
      name: 'East Branch',
      type: 'clinic',
    });
    await page.reload();
    await nav(page, 'Copy configuration');
    await page.getByLabel('From').selectOption({ index: 1 });
    await page.getByLabel('To').selectOption({ label: 'East Branch' });
    await page.getByRole('button', { name: 'Preview' }).click();
    await expect(page.getByText(/Departments: 1 to add/)).toBeVisible();
    await expect(page.getByText('Add: PSY Psychiatry')).toBeVisible();
    await capture(page, 'configuration-copy');
    await page.getByRole('button', { name: 'Copy', exact: true }).click();
    await expect(page.getByText(/Copied: \d+ items? added or changed\./)).toBeVisible();
    await expect(page.getByRole('row', { name: /East Branch/ })).toBeVisible();

    // The organization exported and downloaded.
    await nav(page, 'Data export');
    await page.getByRole('button', { name: 'Export now' }).click();
    const exportRow = page.getByRole('row', { name: /patients/ });
    await expect(exportRow).toContainText('2 patients');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      exportRow.getByRole('button', { name: 'Download' }).click(),
    ]);
    const zip = await readFile((await download.path())!);
    expect(zip.subarray(0, 2).toString()).toBe('PK');
    expect(download.suggestedFilename()).toMatch(/^organization-export-\d{4}-\d{2}-\d{2}\.zip$/);
    await capture(page, 'data-export');
  });
});
