import { createHmac } from 'node:crypto';
import { createServer, IncomingMessage, Server } from 'node:http';
import { expect, Page, test } from '@playwright/test';
import { PROVIDER_STUB_PORT } from '../env';
import { apiSession, grantOverride, linkFromMail, PASSWORD, signIn } from '../helpers';

/**
 * Phase 16C AC-C7: Razorpay keys saved and tested on screen → an API client whose key reads patients through the
 * external API → a webhook that receives a signed test event → a payment link for a bill → the gateway's signed
 * callback marks the bill paid online.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const API = 'http://localhost:3000';
const run = Date.now().toString(36);
const ownerEmail = `integrations.${run}@example.test`;
const STUB = `http://127.0.0.1:${PROVIDER_STUB_PORT}`;
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const card = (page: Page, title: string) =>
  page.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) });

// ------------------------------------------------------------------------------------------------ provider stand-in
const hooks: { headers: IncomingMessage['headers']; body: string }[] = [];
let stub: Server;
test.beforeAll(async () => {
  stub = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const json = (status: number, payload: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      if (req.url === '/hook') {
        hooks.push({ headers: req.headers, body });
        return json(200, {});
      }
      if (req.url?.startsWith('/v1/payment_links')) {
        const auth = Buffer.from(
          (req.headers.authorization ?? '').replace('Basic ', ''),
          'base64',
        ).toString();
        if (auth !== 'rzp_test_e2e:rzp-e2e-secret') return json(401, {});
        if (req.method === 'GET') return json(200, { payment_links: [] });
        return json(200, { id: `plink_${run}`, short_url: `https://rzp.io/i/${run}` });
      }
      json(404, {});
    });
  });
  await new Promise<void>((resolve) => stub.listen(PROVIDER_STUB_PORT, '127.0.0.1', resolve));
});
test.afterAll(() => stub?.close());

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('Phase 16C: integrations', () => {
  test('Razorpay keys → API client → webhook → payment link → paid by the signed callback', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('hospital');
    await page.getByLabel('Clinic or hospital name').fill(`Harbour Hospital ${run}`);
    await page.getByLabel('Your name').fill('Dr. Neha Kulkarni');
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000163');
    await page.getByLabel('Address').fill('3 Harbour Road');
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

    // Set-up through the API (screens tested earlier): API features on the plan, a patient and an unpaid bill.
    const api = await apiSession(ownerEmail, secret);
    await grantOverride(api.tenantId, 'feature.module.api', { enabled: true });
    const branchId = (await api.get<{ data: { id: string }[] }>('/api/v1/branches')).data[0]!.id;
    const cat = await api.send<{ id: string }>('POST', '/api/v1/masters/service-categories', {
      code: 'PROC',
      name: 'Procedures',
    });
    const svc = await api.send<{ id: string }>('POST', '/api/v1/masters/services', {
      code: 'XRAY',
      name: 'Chest X-ray',
      kind: 'procedure',
      categoryId: cat.id,
    });
    await api.send('POST', '/api/v1/tariffs', {
      serviceId: svc.id,
      scopeType: 'organization',
      amountMinor: 60000,
    });
    const patient = await api.send<{ id: string; uhid: string }>('POST', '/api/v1/patients', {
      branchId,
      name: 'Joseph Mathew',
      sex: 'male',
      ageYears: 58,
    });
    const visit = await api.send<{ id: string }>('POST', '/api/v1/visits/direct', {
      branchId,
      patientId: patient.id,
    });
    await api.send('POST', `/api/v1/visits/${visit.id}/charges`, { serviceId: svc.id });
    await api.send('POST', `/api/v1/visits/${visit.id}/bills`, {});
    await page.reload();

    // Razorpay keys saved and tested on screen; the secrets are not shown again.
    await nav(page, 'Integrations');
    const rzp = card(page, 'Online payments (Razorpay)');
    await rzp.getByLabel('Key ID').fill('rzp_test_e2e');
    await rzp.getByLabel('Key secret').fill('rzp-e2e-secret');
    await rzp.getByLabel('Webhook secret').fill('rzp-e2e-webhook');
    await rzp.getByRole('button', { name: 'Save' }).click();
    await expect(rzp.getByText('Saved.', { exact: true })).toBeVisible();
    await expect(rzp.getByLabel('Key secret')).toHaveValue('');
    await expect(rzp.getByText('Saved. Leave empty to keep it.').first()).toBeVisible();
    await rzp.getByRole('button', { name: 'Test connection' }).click();
    await expect(rzp.getByText('Connected.', { exact: true })).toBeVisible();
    const callbackUrl = await rzp.getByLabel('Callback address').inputValue();
    expect(callbackUrl).toMatch(new RegExp(`^${API}/api/v1/integration-callbacks/razorpay/${api.tenantId}/`));

    // An API client: its key is shown once and reads patients through the external API.
    const clients = card(page, 'API clients');
    await clients.getByLabel('Client name').fill('Lab portal');
    await clients.getByRole('button', { name: 'Create client' }).click();
    const key = (await page.getByTestId('new-api-key').textContent())!.trim();
    expect(key).toMatch(/^hms_[a-z0-9]{12}_/);
    const res = await fetch(`${API}/api/ext/v1/patients`, { headers: { authorization: `Bearer ${key}` } });
    expect(res.status).toBe(200);
    const patients = (await res.json()) as { data: { uhid: string }[] };
    expect(patients.data.map((p) => p.uhid)).toContain(patient.uhid);
    await expect(clients.getByRole('row', { name: /Lab portal/ })).toContainText('Read patients');

    // A webhook receives a signed test event.
    const webhooks = card(page, 'Webhooks');
    await webhooks.getByLabel('Address (https)').fill(`${STUB}/hook`);
    await webhooks.getByRole('button', { name: 'Add webhook' }).click();
    const signingSecret = (await webhooks
      .locator('code')
      .filter({ hasText: /^whsec_/ })
      .textContent())!.trim();
    await webhooks
      .getByRole('row', { name: /\/hook/ })
      .getByRole('button', { name: 'Send test' })
      .click();
    await expect(page.getByText('Test event delivered.')).toBeVisible();
    const got = hooks.at(-1)!;
    expect(got.headers['x-hms-event']).toBe('webhook.test');
    const [t, v1] = String(got.headers['x-hms-signature']).split(',');
    expect(v1).toBe(
      `v1=${createHmac('sha256', signingSecret)
        .update(`${t!.slice(2)}.${got.body}`)
        .digest('hex')}`,
    );
    await capture(page, 'integrations');

    // A payment link for the bill, then the gateway's signed callback.
    await page.goto(`${WEB}/visits/${visit.id}`);
    await page.getByRole('button', { name: 'Payment link' }).click();
    const dialog = page.getByRole('dialog', { name: 'Online payment link' });
    await dialog.getByRole('button', { name: 'Make link for the balance' }).click();
    await expect(dialog.getByRole('row', { name: new RegExp(`rzp.io/i/${run}`) })).toContainText('₹600.00');
    await capture(page, 'payment-link');
    const payload = JSON.stringify({
      event: 'payment_link.paid',
      payload: {
        payment_link: { entity: { id: `plink_${run}`, status: 'paid', amount_paid: 60000 } },
        payment: { entity: { id: `pay_${run}`, amount: 60000 } },
      },
    });
    const callback = await fetch(callbackUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': createHmac('sha256', 'rzp-e2e-webhook').update(payload).digest('hex'),
      },
      body: payload,
    });
    expect(await callback.json()).toEqual({ recorded: true });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await page.reload();
    await expect(page.getByText(/Paid ₹600\.00/).first()).toBeVisible();
    await expect(page.getByText(/Online/).first()).toBeVisible();
    await capture(page, 'bill-paid-online');
  });
});
