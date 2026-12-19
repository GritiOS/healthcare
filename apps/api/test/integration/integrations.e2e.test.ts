import { createHmac } from 'node:crypto';
import { createServer, IncomingMessage, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebhooksService } from '../../src/modules/integrations';
import { DatabaseService, Db } from '../../src/platform/database';
import type { PublishedEvent } from '../../src/platform/events';
import { NotificationService, NotificationTemplates } from '../../src/platform/notifications';
import {
  addUser,
  Agent,
  agent as bare,
  createTestApp,
  ifMatch,
  registerTenant,
  RegisteredTenant,
  tenantInput,
  TestApp,
  withAdmin,
} from '../helpers/app';

/**
 * Phase 16C acceptance (docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md §7, AC-C1…AC-C6; rules IN-10…IN-12):
 * credentials vault, API clients and the external API, webhooks, online payments, SMS and WhatsApp, and permissions,
 * isolation and entitlement. One local server stands in for Razorpay, MSG91, the WhatsApp Cloud API and a webhook
 * receiver. The browser test is e2e/tests/phase16c.spec.ts (AC-C7).
 */

let t: TestApp;
let tenant: RegisteredTenant;
let other: RegisteredTenant;
const api = () => t.tenant(tenant.id);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const m: Json = {};
const word = () =>
  Array.from({ length: 7 }, (_, i) =>
    String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26)),
  ).join('');

async function ok(res: { status: number; body: unknown }, status: number, what: string) {
  if (res.status !== status) throw new Error(`${what} ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as Json;
}
const create = async (as: Agent, path: string, body: Record<string, unknown> = {}, status = 201) =>
  ok(await as.post(path).send(body), status, path);
const tx = <T>(id: string, fn: (db: Db) => Promise<T>) =>
  t.app.get(DatabaseService).tenantTransaction(id, fn);
const override = (tenantId: string, key: string, value: unknown) =>
  withAdmin((c) =>
    c.query(
      `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by)
       VALUES (gen_random_uuid(), $1, $2, $3, 'test', gen_random_uuid())`,
      [tenantId, key, JSON.stringify(value)],
    ),
  );
const revoke = (tenantId: string, key: string) =>
  withAdmin((c) =>
    c.query(
      `UPDATE platform.entitlement_overrides SET revoked_at = now() WHERE tenant_id = $1 AND key = $2`,
      [tenantId, key],
    ),
  );

// ------------------------------------------------------------------------------------------------ local providers
const stub = {
  server: null as Server | null,
  base: '',
  hooks: [] as { headers: IncomingMessage['headers']; body: string }[],
  hookStatus: 200,
  sms: [] as Json[],
  wa: [] as Json[],
};
const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => resolve(s));
  });

beforeAll(async () => {
  stub.server = createServer(async (req, res) => {
    const body = await readBody(req);
    const json = (status: number, payload: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/hook') {
      stub.hooks.push({ headers: req.headers, body });
      return json(stub.hookStatus, {});
    }
    if (url.pathname.startsWith('/v1/payment_links')) {
      const auth = Buffer.from((req.headers.authorization ?? '').replace('Basic ', ''), 'base64').toString();
      if (auth !== 'rzp_test_key:rzp-secret') return json(401, { error: { description: 'auth' } });
      if (req.method === 'GET') return json(200, { payment_links: [] });
      return json(200, { id: `plink_${word()}`, short_url: 'https://rzp.io/i/test' });
    }
    if (url.pathname === '/api/balance.php') return json(200, 5000);
    if (url.pathname === '/api/v5/flow/') {
      stub.sms.push({ headers: req.headers, body: JSON.parse(body) });
      return json(200, { type: 'success', message: `req-${stub.sms.length}` });
    }
    if (/^\/v20\.0\/\d+$/.test(url.pathname)) return json(200, { display_phone_number: '+91 80000 00000' });
    if (/^\/v20\.0\/\d+\/messages$/.test(url.pathname)) {
      stub.wa.push({ headers: req.headers, body: JSON.parse(body) });
      return json(200, { messages: [{ id: `wamid.${stub.wa.length}` }] });
    }
    json(404, {});
  });
  await new Promise<void>((resolve) => stub.server!.listen(0, '127.0.0.1', resolve));
  stub.base = `http://127.0.0.1:${(stub.server!.address() as AddressInfo).port}`;
  t = await createTestApp({
    INTEGRATION_RAZORPAY_URL: stub.base,
    INTEGRATION_MSG91_URL: stub.base,
    INTEGRATION_WHATSAPP_URL: stub.base,
    WEBHOOKS_ALLOW_PRIVATE: 'true',
    API_PUBLIC_URL: 'https://api.hospital.test',
  });
  tenant = await registerTenant(t, tenantInput());
  other = await registerTenant(t, tenantInput());
  t.app
    .get(NotificationTemplates)
    .register('test.message', async () => ({ subject: 'Token', text: 'Your token is 12.' }));
});
afterAll(async () => {
  await t.close();
  stub.server?.close();
});

// ------------------------------------------------------------------------------------------------ AC-C1
describe('AC-C1 credentials vault (R16-30, IN-10)', () => {
  it('stores secrets encrypted, never returns them, keeps them when left out, and tests the connection', async () => {
    const missing = await api()
      .put('/api/v1/integrations/credentials')
      .send({ provider: 'razorpay', keyId: 'rzp_test_key' });
    expect(missing.status).toBe(422);
    expect(missing.body.errors.map((e: Json) => e.field).sort()).toEqual(['keySecret', 'webhookSecret']);
    const saved = await ok(
      await api().put('/api/v1/integrations/credentials').send({
        provider: 'razorpay',
        keyId: 'rzp_test_key',
        keySecret: 'rzp-secret',
        webhookSecret: 'whk-secret',
      }),
      200,
      'save',
    );
    expect(saved).toMatchObject({
      provider: 'razorpay',
      settings: { keyId: 'rzp_test_key' },
      secretsSaved: ['keySecret', 'webhookSecret'],
    });
    expect(saved.callbackUrl).toMatch(
      new RegExp(
        `^https://api.hospital.test/api/v1/integration-callbacks/razorpay/${tenant.id}/[A-Za-z0-9]{20,}$`,
      ),
    );
    m.razorpayCallback = new URL(saved.callbackUrl).pathname;
    const listed = await ok(await api().get('/api/v1/integrations/credentials'), 200, 'list');
    expect(JSON.stringify(listed)).not.toMatch(/rzp-secret|whk-secret/);
    const stored = await withAdmin(
      async (c) =>
        (
          await c.query(`SELECT secrets_enc FROM app.integration_credentials WHERE tenant_id = $1`, [
            tenant.id,
          ])
        ).rows[0],
    );
    expect(stored.secrets_enc).not.toMatch(/rzp-secret|whk-secret/);
    const audited = await withAdmin(
      async (c) =>
        (
          await c.query(
            `SELECT changes::text AS c FROM audit.events WHERE tenant_id = $1 AND action LIKE 'integration_credentials.%'`,
            [tenant.id],
          )
        ).rows,
    );
    expect(audited.map((r) => r.c).join()).not.toMatch(/rzp-secret|whk-secret/);

    expect(await ok(await api().post('/api/v1/integrations/credentials/razorpay/test'), 200, 'test')).toEqual(
      { ok: true, message: 'Connected.' },
    );
    // Saving again without secrets keeps them; a wrong key id fails the test.
    await ok(
      await api().put('/api/v1/integrations/credentials').send({ provider: 'razorpay', keyId: 'rzp_other' }),
      200,
      'resave',
    );
    expect(
      (await ok(await api().post('/api/v1/integrations/credentials/razorpay/test'), 200, 'bad')).ok,
    ).toBe(false);
    await ok(
      await api()
        .put('/api/v1/integrations/credentials')
        .send({ provider: 'razorpay', keyId: 'rzp_test_key' }),
      200,
      'back',
    );
    expect(
      (await ok(await api().post('/api/v1/integrations/credentials/razorpay/test'), 200, 'good')).ok,
    ).toBe(true);
    const after = (await ok(await api().get('/api/v1/integrations/credentials'), 200, 'list')).data[0];
    expect(after).toMatchObject({ lastTestOk: true, lastTestMessage: 'Connected.' });
  });
});

// ------------------------------------------------------------------------------------------------ AC-C2
describe('AC-C2 API clients and the external API (R16-31)', () => {
  it('shows a key once, authenticates by it, enforces scopes, pages, books, and stops at revocation and quota', async () => {
    const client = await create(api(), '/api/v1/api-clients', {
      name: 'Lab portal',
      scopes: ['patients:read', 'appointments:write'],
    });
    expect(client.key).toMatch(/^hms_[a-z0-9]{12}_[A-Za-z0-9_-]{40,}$/);
    expect(client.key.startsWith(`hms_${client.keyPrefix}_`)).toBe(true);
    const list = await ok(await api().get('/api/v1/api-clients'), 200, 'list');
    expect(JSON.stringify(list)).not.toContain(client.key);
    const stored = await withAdmin(
      async (c) =>
        (await c.query(`SELECT key_hash FROM platform.api_clients WHERE id = $1`, [client.id])).rows[0],
    );
    expect(stored.key_hash).not.toContain(client.key.slice(18));

    const ext = (key = client.key) => ({
      get: (path: string) => bare(t.app).get(`/api/ext/v1${path}`).set('Authorization', `Bearer ${key}`),
      post: (path: string, body: Json) =>
        bare(t.app).post(`/api/ext/v1${path}`).set('Authorization', `Bearer ${key}`).send(body),
    });
    for (let i = 0; i < 3; i++)
      await create(api(), '/api/v1/patients', {
        branchId: tenant.branchId,
        name: `${word()} ${word()}`,
        sex: 'female',
        ageYears: 30 + i,
      });
    expect((await bare(t.app).get('/api/ext/v1/patients')).status).toBe(401);
    expect((await ext('hms_aaaaaaaaaaaa_wrongwrongwrongwrongwrong').get('/patients')).status).toBe(401);
    const first = await ok(await ext().get('/patients?limit=2'), 200, 'page 1');
    expect(first.data).toHaveLength(2);
    expect(first.nextCursor).toBeTruthy();
    const second = await ok(await ext().get(`/patients?limit=2&cursor=${first.nextCursor}`), 200, 'page 2');
    expect(second.data.length).toBeGreaterThanOrEqual(1);
    expect(second.data.map((p: Json) => p.id)).not.toContain(first.data[0].id);
    expect((await ext().get('/visits')).status).toBe(403);
    expect((await ext().get('/patients?cursor=bad')).status).toBe(422);
    const other_ = await ok(await t.tenant(other.id).get('/api/v1/api-clients'), 200, 'theirs');
    expect(other_.data).toEqual([]);

    // A booking through the API: the desk's rules apply and the client is the actor.
    await ok(
      await api()
        .put(`/api/v1/branches/${tenant.branchId}/hours`)
        .send({
          sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
            weekday,
            opensAt: '00:00',
            closesAt: '23:59',
          })),
        }),
      200,
      'hours',
    );
    const doc = await addUser(
      t,
      tenant.id,
      [{ roleKey: 'doctor', scopeType: 'branch', scopeId: tenant.branchId }],
      { isPrescriber: true },
    );
    await ok(
      await api()
        .put(`/api/v1/doctors/${doc.membershipId}/profile`)
        .send({ registrationCouncil: 'State Medical Council', registrationNumber: `R${word()}` }),
      200,
      'profile',
    );
    const from = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    await ok(
      await api()
        .put(`/api/v1/doctors/${doc.membershipId}/availability`)
        .send({
          rows: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
            branchId: tenant.branchId,
            weekday,
            startsAt: '00:00',
            endsAt: '23:45',
            slotMinutes: 15,
            validFrom: from,
          })),
        }),
      200,
      'availability',
    );
    // 10:00 in India two days ahead: always inside the doctor's hours, whatever time the test runs.
    const day = new Date(Date.now() + 5.5 * 3_600_000 + 2 * 86_400_000).toISOString().slice(0, 10);
    const startsAt = new Date(`${day}T10:00:00+05:30`).toISOString();
    const booked = await ext().post('/appointments', {
      branchId: tenant.branchId,
      doctorId: doc.membershipId,
      patientId: first.data[0].id,
      startsAt,
    });
    expect(booked.status, JSON.stringify(booked.body)).toBe(201);
    expect(booked.body).toMatchObject({
      patientId: first.data[0].id,
      doctorId: doc.membershipId,
      status: 'booked',
    });
    const actor = await withAdmin(
      async (c) =>
        (
          await c.query(
            `SELECT actor_type, actor_id FROM audit.events WHERE tenant_id = $1 AND action = 'appointment.booked' ORDER BY occurred_at DESC LIMIT 1`,
            [tenant.id],
          )
        ).rows[0],
    );
    expect(actor).toEqual({ actor_type: 'api_client', actor_id: client.id });
    expect((await ok(await api().get('/api/v1/api-clients'), 200, 'list')).data[0].lastUsedAt).not.toBeNull();

    // The plan's monthly quota, then revocation.
    await override(tenant.id, 'limit.api_calls_monthly', { limit: 0 });
    expect((await ext().get('/patients')).status).toBe(429);
    await revoke(tenant.id, 'limit.api_calls_monthly');
    await create(api(), `/api/v1/api-clients/${client.id}/revoke`, {}, 200);
    expect((await ext().get('/patients')).status).toBe(401);
  });
});

// ------------------------------------------------------------------------------------------------ AC-C3
describe('AC-C3 webhooks and deliveries (R16-32, IN-11)', () => {
  it('signs deliveries of domain events, retries failures, redelivers, and gives up after 24 hours', async () => {
    const hook = await create(api(), '/api/v1/webhooks', {
      url: `${stub.base}/hook`,
      events: ['patient.registered', 'bill.issued'],
    });
    expect(hook.secret).toMatch(/^whsec_/);
    expect(JSON.stringify(await ok(await api().get('/api/v1/webhooks'), 200, 'list'))).not.toContain(
      hook.secret,
    );
    const name = `${word()} ${word()}`;
    const p = await create(api(), '/api/v1/patients', {
      branchId: tenant.branchId,
      name,
      sex: 'male',
      ageYears: 50,
    });
    const row = await withAdmin(
      async (c) =>
        (
          await c.query(
            `SELECT id, tenant_id, event_type, aggregate_type, aggregate_id, payload, occurred_at FROM platform.outbox_events
              WHERE tenant_id = $1 AND event_type = 'patient.registered' AND aggregate_id = $2`,
            [tenant.id, p.id],
          )
        ).rows[0],
    );
    expect(row.payload).toEqual({ patientId: p.id, branchId: tenant.branchId });
    const event: PublishedEvent = {
      id: row.id,
      tenantId: row.tenant_id,
      type: row.event_type,
      aggregateType: row.aggregate_type,
      aggregateId: row.aggregate_id,
      payload: row.payload,
      occurredAt: new Date(row.occurred_at).toISOString(),
    };
    const webhooks = t.app.get(WebhooksService);
    await webhooks.fanOut(event);
    await webhooks.fanOut(event); // the relay may hand over an event twice
    expect(await tx(tenant.id, (db) => webhooks.deliverDue(db))).toBe(1);
    const got = stub.hooks.at(-1)!;
    expect(got.headers['x-hms-event']).toBe('patient.registered');
    const [ts, sig] = String(got.headers['x-hms-signature']).split(',');
    const at = ts!.slice(2);
    expect(sig).toBe(`v1=${createHmac('sha256', hook.secret).update(`${at}.${got.body}`).digest('hex')}`);
    const body = JSON.parse(got.body);
    expect(body).toMatchObject({ id: event.id, type: 'patient.registered', data: { patientId: p.id } });
    expect(got.body).not.toContain(name);
    let log = (await ok(await api().get(`/api/v1/webhooks/${hook.id}/deliveries`), 200, 'log')).data;
    expect(log[0]).toMatchObject({ status: 'delivered', attempts: 1, lastStatusCode: 200 });

    // A failing endpoint: retried with backoff; a manual redelivery; given up after 24 hours.
    stub.hookStatus = 500;
    const test = await create(api(), `/api/v1/webhooks/${hook.id}/test`, {}, 200);
    expect(test).toMatchObject({
      eventType: 'webhook.test',
      status: 'pending',
      attempts: 1,
      lastStatusCode: 500,
    });
    expect(Date.parse(test.nextAttemptAt) - Date.now()).toBeGreaterThan(50_000);
    expect(await tx(tenant.id, (db) => webhooks.deliverDue(db))).toBe(0);
    stub.hookStatus = 200;
    const again = await create(api(), `/api/v1/webhook-deliveries/${test.id}/redeliver`, {}, 200);
    expect(again).toMatchObject({ status: 'delivered', attempts: 1 });
    await withAdmin((c) =>
      c.query(
        `UPDATE app.webhook_deliveries SET created_at = now() - interval '25 hours', next_attempt_at = now() WHERE id = $1`,
        [test.id],
      ),
    );
    stub.hookStatus = 503;
    expect(await tx(tenant.id, (db) => webhooks.deliverDue(db))).toBe(1);
    log = (await ok(await api().get(`/api/v1/webhooks/${hook.id}/deliveries`), 200, 'log')).data;
    expect(log.find((d: Json) => d.id === test.id)).toMatchObject({
      status: 'failed',
      attempts: 2,
      nextAttemptAt: null,
    });
    stub.hookStatus = 200;
    // Paused subscriptions get nothing.
    const paused = await ok(
      await api().patch(`/api/v1/webhooks/${hook.id}`).set(ifMatch(hook.version)).send({ isActive: false }),
      200,
      'pause',
    );
    expect(paused.isActive).toBe(false);
    await webhooks.fanOut({ ...event, id: '01a28d00-0000-7000-8000-000000000001' });
    expect(await tx(tenant.id, (db) => webhooks.deliverDue(db))).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------------ AC-C4
describe('AC-C4 online payments (R16-33, IN-12)', () => {
  it('makes a payment link for the balance and records the signed callback once', async () => {
    const p = await create(api(), '/api/v1/patients', {
      branchId: tenant.branchId,
      name: `${word()} ${word()}`,
      sex: 'female',
      ageYears: 41,
    });
    const cat = await create(api(), '/api/v1/masters/service-categories', {
      code: `C${word().toUpperCase()}`,
      name: 'Procedures',
    });
    const svc = await create(api(), '/api/v1/masters/services', {
      code: `S${word().toUpperCase()}`,
      name: 'Dressing',
      kind: 'procedure',
      categoryId: cat.id,
    });
    await create(api(), '/api/v1/tariffs', {
      serviceId: svc.id,
      scopeType: 'organization',
      amountMinor: 80000,
    });
    const v = await create(api(), '/api/v1/visits/direct', { branchId: tenant.branchId, patientId: p.id });
    await create(api(), `/api/v1/visits/${v.id}/charges`, { serviceId: svc.id });
    const bill = await create(api(), `/api/v1/visits/${v.id}/bills`);
    const link = await create(api(), `/api/v1/bills/${bill.id}/payment-links`);
    expect(link).toMatchObject({
      billId: bill.id,
      amountMinor: 80000,
      status: 'created',
      shortUrl: 'https://rzp.io/i/test',
    });
    const providerLink = await withAdmin(
      async (c) =>
        (await c.query(`SELECT provider_link_id FROM app.payment_links WHERE id = $1`, [link.id])).rows[0]
          .provider_link_id as string,
    );
    const payload = JSON.stringify({
      event: 'payment_link.paid',
      payload: {
        payment_link: { entity: { id: providerLink, status: 'paid', amount_paid: 80000 } },
        payment: { entity: { id: 'pay_TEST123', amount: 80000 } },
      },
    });
    const sign = (secret: string) => createHmac('sha256', secret).update(payload).digest('hex');
    const post = (signature: string) =>
      bare(t.app)
        .post(m.razorpayCallback)
        .set('content-type', 'application/json')
        .set('x-razorpay-signature', signature)
        .send(payload);
    expect((await post(sign('wrong'))).status).toBe(401);
    expect(
      (
        await bare(t.app)
          .post(m.razorpayCallback.replace(/[^/]+$/, 'nottoken'))
          .set('content-type', 'application/json')
          .send(payload)
      ).status,
    ).toBe(404);
    expect((await ok(await post(sign('whk-secret')), 200, 'callback')).recorded).toBe(true);
    expect((await ok(await post(sign('whk-secret')), 200, 'replay')).recorded).toBe(false);
    const paid = await ok(await api().get(`/api/v1/bills/${bill.id}`), 200, 'bill');
    expect(paid).toMatchObject({ status: 'paid', paidMinor: 80000 });
    expect(paid.payments).toEqual([
      expect.objectContaining({ mode: 'online', reference: 'razorpay:pay_TEST123', amountMinor: 80000 }),
    ]);
    expect(
      (await ok(await api().get(`/api/v1/bills/${bill.id}/payment-links`), 200, 'links')).data[0],
    ).toMatchObject({ status: 'paid' });
    expect((await api().post(`/api/v1/bills/${bill.id}/payment-links`)).status).toBe(409);
  });
});

// ------------------------------------------------------------------------------------------------ AC-C5
describe('AC-C5 SMS and WhatsApp (R16-34)', () => {
  const queue = (tenantId: string, channel: 'sms' | 'whatsapp', recipient: string) =>
    tx(tenantId, (db) =>
      t.app.get(NotificationService).enqueue(db, tenantId, {
        channel,
        template: 'test.message',
        recipient,
        resourceType: 'test',
        resourceId: '01a28d00-0000-7000-8000-00000000000a',
        dedupeKey: `${channel}:${recipient}:${Date.now()}`,
      }),
    );
  const statusOf = async (tenantId: string, recipient: string) =>
    withAdmin(
      async (c) =>
        (
          await c.query(
            `SELECT status, skip_reason, provider_message_id, delivery_status FROM app.notifications
              WHERE tenant_id = $1 AND recipient = $2 ORDER BY created_at DESC LIMIT 1`,
            [tenantId, recipient],
          )
        ).rows[0],
    );

  it('sends through the configured providers, maps templates, and records delivery receipts', async () => {
    // Without credentials the channel stays skipped, as before Phase 16C.
    await queue(other.id, 'sms', '+919800000001');
    await t.app.get(NotificationService).dispatchTenant(other.id);
    expect(await statusOf(other.id, '+919800000001')).toMatchObject({
      status: 'skipped',
      skip_reason: 'channel_not_configured',
    });

    const sms = await ok(
      await api()
        .put('/api/v1/integrations/credentials')
        .send({
          provider: 'msg91',
          authKey: 'msg91-key',
          senderId: 'HSPTLX',
          templates: { 'test.message': '1207161234567890' },
        }),
      200,
      'msg91',
    );
    const wa = await ok(
      await api()
        .put('/api/v1/integrations/credentials')
        .send({
          provider: 'whatsapp_cloud',
          accessToken: 'wa-token',
          appSecret: 'wa-app-secret',
          phoneNumberId: '1234567890',
          templates: { 'test.message': { name: 'token_update', language: 'en' } },
        }),
      200,
      'whatsapp',
    );
    expect(
      (await ok(await api().post('/api/v1/integrations/credentials/msg91/test'), 200, 'test sms')).ok,
    ).toBe(true);
    expect(
      (await ok(await api().post('/api/v1/integrations/credentials/whatsapp_cloud/test'), 200, 'test wa')).ok,
    ).toBe(true);
    await queue(tenant.id, 'sms', '+919800000002');
    await queue(tenant.id, 'whatsapp', '+919800000003');
    await t.app.get(NotificationService).dispatchTenant(tenant.id);
    expect(stub.sms.at(-1)).toMatchObject({
      headers: expect.objectContaining({ authkey: 'msg91-key' }),
      body: {
        template_id: '1207161234567890',
        recipients: [{ mobiles: '919800000002', message: 'Your token is 12.' }],
      },
    });
    expect(stub.wa.at(-1)).toMatchObject({
      headers: expect.objectContaining({ authorization: 'Bearer wa-token' }),
      body: {
        to: '919800000003',
        type: 'template',
        template: { name: 'token_update', language: { code: 'en' } },
      },
    });
    const smsRow = await statusOf(tenant.id, '+919800000002');
    expect(smsRow).toMatchObject({ status: 'sent', delivery_status: 'sent' });
    const waRow = await statusOf(tenant.id, '+919800000003');
    expect(waRow).toMatchObject({ status: 'sent', delivery_status: 'sent' });

    // Receipts: MSG91 by token; WhatsApp by token and a signature from the app secret.
    const smsPath = new URL(sms.callbackUrl).pathname;
    expect(
      (
        await bare(t.app)
          .post(smsPath)
          .send([{ requestId: smsRow.provider_message_id, status: '1' }])
      ).body,
    ).toEqual({ updated: 1 });
    expect(await statusOf(tenant.id, '+919800000002')).toMatchObject({ delivery_status: 'delivered' });
    const waPath = new URL(wa.callbackUrl).pathname;
    const token = waPath.split('/').at(-1);
    expect(
      (
        await bare(t.app)
          .get(waPath)
          .query({ 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': '42' })
      ).text,
    ).toBe('42');
    const statuses = JSON.stringify({
      entry: [{ changes: [{ value: { statuses: [{ id: waRow.provider_message_id, status: 'read' }] } }] }],
    });
    const signature = `sha256=${createHmac('sha256', 'wa-app-secret').update(statuses).digest('hex')}`;
    expect(
      (
        await bare(t.app)
          .post(waPath)
          .set('content-type', 'application/json')
          .set('x-hub-signature-256', 'sha256=bad')
          .send(statuses)
      ).status,
    ).toBe(401);
    expect(
      (
        await bare(t.app)
          .post(waPath)
          .set('content-type', 'application/json')
          .set('x-hub-signature-256', signature)
          .send(statuses)
      ).body,
    ).toEqual({ updated: 1 });
    expect(await statusOf(tenant.id, '+919800000003')).toMatchObject({ delivery_status: 'read' });
  });
});

// ------------------------------------------------------------------------------------------------ AC-C6
describe('AC-C6 permissions, isolation and entitlement (R16-35)', () => {
  it('keeps integrations to their managers, inside their organization, and API features to the plan', async () => {
    const reception = (
      await addUser(t, tenant.id, [
        { roleKey: 'receptionist', scopeType: 'branch', scopeId: tenant.branchId },
      ])
    ).agent;
    for (const path of ['/api/v1/integrations/credentials', '/api/v1/api-clients', '/api/v1/webhooks'])
      expect((await reception.get(path)).status, path).toBe(403);
    const theirs = t.tenant(other.id);
    expect((await ok(await theirs.get('/api/v1/integrations/credentials'), 200, 'creds')).data).toEqual([]);
    expect((await ok(await theirs.get('/api/v1/webhooks'), 200, 'hooks')).data).toEqual([]);
    await override(tenant.id, 'feature.module.api', { enabled: false });
    try {
      const res = await api().get('/api/v1/api-clients');
      expect(res.status).toBe(403);
      expect(res.body.type).toMatch(/entitlement/);
      expect((await api().get('/api/v1/integrations/credentials')).status).toBe(200);
    } finally {
      await revoke(tenant.id, 'feature.module.api');
    }
  });
});
