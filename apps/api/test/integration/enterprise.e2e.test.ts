import { createHash, generateKeyPairSync, KeyObject, randomUUID, sign as signWith } from 'node:crypto';
import { createServer, IncomingMessage, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addUser,
  Agent,
  agent as anonymousAgent,
  createTestApp,
  ifMatch,
  login,
  registerTenant,
  RegisteredTenant,
  selectWorkplace,
  setLimit,
  tenantInput,
  TestApp,
  withAdmin,
} from '../helpers/app';

/**
 * Phase 16B acceptance (docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md §6, AC-B1…AC-B6; rules EN-01…EN-03): single
 * sign-on against a local OpenID Connect provider, configuration copy, sensitive records with break-glass, retention
 * and archiving, the organization export, and permissions, isolation and entitlement. The browser test is
 * e2e/tests/phase16b.spec.ts (AC-B7).
 */

let t: TestApp;
let tenant: RegisteredTenant;
let other: RegisteredTenant;
const api = () => t.tenant(tenant.id);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const m: Json = {};
const run = randomUUID().slice(0, 8);
const DOMAIN = `lakeview-${run}.test`;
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
const revoke = (tenantId: string, key: string) =>
  withAdmin((c) =>
    c.query(
      `UPDATE platform.entitlement_overrides SET revoked_at = now() WHERE tenant_id = $1 AND key = $2`,
      [tenantId, key],
    ),
  );
const override = (tenantId: string, key: string, value: unknown) =>
  withAdmin((c) =>
    c.query(
      `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by)
       VALUES (gen_random_uuid(), $1, $2, $3, 'test', gen_random_uuid())`,
      [tenantId, key, JSON.stringify(value)],
    ),
  );

// ------------------------------------------------------------------------------------------------ local provider
/** A minimal OpenID Connect provider: discovery, keys, and a token endpoint for codes the test hands out. */
const provider = {
  server: null as Server | null,
  base: '',
  key: generateKeyPairSync('rsa', { modulusLength: 2048 }),
  rogue: generateKeyPairSync('rsa', { modulusLength: 2048 }),
  codes: new Map<string, { nonce: string; challenge: string; email: string; signer?: KeyObject }>(),
};
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function idToken(claims: Json, signer: KeyObject = provider.key.privateKey) {
  const head = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' });
  const body = b64(claims);
  return `${head}.${body}.${signWith('sha256', Buffer.from(`${head}.${body}`), signer).toString('base64url')}`;
}
const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => resolve(s));
  });

async function startProvider() {
  provider.server = createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/.well-known/openid-configuration')
      return send(200, {
        issuer: provider.base,
        authorization_endpoint: `${provider.base}/authorize`,
        token_endpoint: `${provider.base}/token`,
        jwks_uri: `${provider.base}/jwks`,
      });
    if (req.url === '/jwks')
      return send(200, {
        keys: [{ ...provider.key.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' }],
      });
    if (req.url === '/token' && req.method === 'POST') {
      const form = new URLSearchParams(await readBody(req));
      const auth = Buffer.from((req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString();
      if (auth !== 'hms-test:s3cret-value') return send(401, { error: 'invalid_client' });
      const grant = provider.codes.get(form.get('code') ?? '');
      provider.codes.delete(form.get('code') ?? '');
      const verifier = form.get('code_verifier') ?? '';
      if (!grant || createHash('sha256').update(verifier).digest('base64url') !== grant.challenge)
        return send(400, { error: 'invalid_grant' });
      const now = Math.floor(Date.now() / 1000);
      return send(200, {
        token_type: 'Bearer',
        access_token: 'at',
        id_token: idToken(
          {
            iss: provider.base,
            sub: grant.email,
            aud: 'hms-test',
            exp: now + 300,
            iat: now,
            nonce: grant.nonce,
            email: grant.email,
            email_verified: true,
          },
          grant.signer,
        ),
      });
    }
    send(404, {});
  });
  await new Promise<void>((resolve) => provider.server!.listen(0, '127.0.0.1', resolve));
  provider.base = `http://127.0.0.1:${(provider.server!.address() as AddressInfo).port}`;
}

/** Runs the browser part of the sign-in: start, the provider's consent (a code), and the callback. */
async function ssoSignIn(email: string, opts: { as?: string; signer?: KeyObject; nonce?: string } = {}) {
  const started = await ok(
    await anonymousAgent(t.app).post('/api/v1/auth/sso/start').send({ email }),
    200,
    'start',
  );
  const url = new URL(started.redirectUrl);
  expect(url.origin + url.pathname).toBe(`${provider.base}/authorize`);
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  const code = randomUUID();
  provider.codes.set(code, {
    nonce: opts.nonce ?? url.searchParams.get('nonce')!,
    challenge: url.searchParams.get('code_challenge')!,
    email: opts.as ?? email,
    signer: opts.signer,
  });
  const state = url.searchParams.get('state')!;
  return {
    res: await anonymousAgent(t.app).post('/api/v1/auth/sso/callback').send({ code, state }),
    state,
    code,
  };
}

beforeAll(async () => {
  await startProvider();
  t = await createTestApp();
  tenant = await registerTenant(t, tenantInput());
  other = await registerTenant(t, tenantInput());
});
afterAll(async () => {
  await t.close();
  provider.server?.close();
});

// ------------------------------------------------------------------------------------------------ AC-B1
describe('AC-B1 single sign-on and the sign-in policy (R16-20, EN-01)', () => {
  it('needs the Enterprise entitlement; the secret is write-only; a domain belongs to one organization', async () => {
    // Test organizations run on an Enterprise trial, which includes SSO; a plan without it refuses.
    await override(tenant.id, 'feature.module.sso', { enabled: false });
    const off = await api().get('/api/v1/sso-connection');
    expect(off.status).toBe(403);
    expect(off.body.type).toMatch(/entitlement/);
    await revoke(tenant.id, 'feature.module.sso');
    expect((await ok(await api().get('/api/v1/sso-connection'), 200, 'get')).connection).toBeNull();
    const body = {
      issuer: provider.base,
      clientId: 'hms-test',
      domains: [DOMAIN],
      passwordSignIn: true,
      isEnabled: true,
    };
    expect((await api().put('/api/v1/sso-connection').send(body)).body.errors[0].field).toBe('clientSecret');
    const unreachable = await api()
      .put('/api/v1/sso-connection')
      .send({ ...body, clientSecret: 'x', issuer: 'http://127.0.0.1:9/none' });
    expect(unreachable.status).toBe(422);
    const saved = await ok(
      await api()
        .put('/api/v1/sso-connection')
        .send({ ...body, clientSecret: 's3cret-value' }),
      200,
      'save',
    );
    expect(saved.connection).toMatchObject({
      issuer: provider.base,
      hasSecret: true,
      domains: [DOMAIN],
      version: 1,
    });
    expect(JSON.stringify(saved)).not.toContain('s3cret');
    expect(saved.redirectUri).toMatch(/\/sso\/callback$/);
    const stored = await withAdmin(
      async (c) =>
        (
          await c.query('SELECT client_secret_enc FROM platform.sso_connections WHERE tenant_id = $1', [
            tenant.id,
          ])
        ).rows[0],
    );
    expect(stored.client_secret_enc).not.toContain('s3cret');
    const taken = await t
      .tenant(other.id)
      .put('/api/v1/sso-connection')
      .send({ ...body, clientSecret: 'y' });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe('domain_taken');
  });

  it('signs a member in through the provider, as an SSO session, and refuses everyone else', async () => {
    m.member = await addUser(
      t,
      tenant.id,
      [{ roleKey: 'receptionist', scopeType: 'branch', scopeId: tenant.branchId }],
      {
        email: `nurse.${run}@${DOMAIN}`,
      },
    );
    const { res } = await ssoSignIn(`nurse.${run}@${DOMAIN}`);
    const step = await ok(res, 200, 'callback');
    expect(step.status).toBe('authenticated');
    expect(step.workplaces.map((w: Json) => w.tenantId)).toContain(tenant.id);
    expect(String(res.headers['set-cookie'])).toMatch(/HttpOnly/);
    const session = await withAdmin(
      async (c) =>
        (
          await c.query(
            `SELECT s.auth_method, s.sso_tenant_id FROM identity.sessions s JOIN identity.users u ON u.id = s.user_id
              WHERE u.email = $1 ORDER BY s.created_at DESC LIMIT 1`,
            [`nurse.${run}@${DOMAIN}`],
          )
        ).rows[0],
    );
    expect(session).toEqual({ auth_method: 'sso', sso_tenant_id: tenant.id });

    // EN-01: no account is created for an unknown email; other domains, bad signatures and replays are refused.
    expect((await ssoSignIn(`stranger.${run}@${DOMAIN}`)).res.status).toBe(401);
    const users = await withAdmin(
      async (c) =>
        (
          await c.query('SELECT count(*)::int AS n FROM identity.users WHERE email = $1', [
            `stranger.${run}@${DOMAIN}`,
          ])
        ).rows[0].n,
    );
    expect(users).toBe(0);
    expect(
      (await ssoSignIn(`nurse.${run}@${DOMAIN}`, { as: `nurse.${run}@elsewhere.test` })).res.status,
    ).toBe(401);
    expect(
      (await ssoSignIn(`nurse.${run}@${DOMAIN}`, { signer: provider.rogue.privateKey })).res.status,
    ).toBe(401);
    expect((await ssoSignIn(`nurse.${run}@${DOMAIN}`, { nonce: 'other' })).res.status).toBe(401);
    const once = await ssoSignIn(`nurse.${run}@${DOMAIN}`);
    expect(once.res.status).toBe(200);
    const replay = await anonymousAgent(t.app)
      .post('/api/v1/auth/sso/callback')
      .send({ code: once.code, state: once.state });
    expect(replay.status).toBe(401);
    expect(
      (await anonymousAgent(t.app).post('/api/v1/auth/sso/start').send({ email: 'a@unknown-domain.test' }))
        .status,
    ).toBe(404);
  });

  it('with password sign-in turned off, members enter only through SSO; owners still may use a password', async () => {
    const conn = (await ok(await api().get('/api/v1/sso-connection'), 200, 'get')).connection;
    await ok(
      await api().put('/api/v1/sso-connection').send({
        issuer: conn.issuer,
        clientId: conn.clientId,
        domains: conn.domains,
        passwordSignIn: false,
        isEnabled: true,
      }),
      200,
      'policy',
    );
    const pw = await login(t.app, `nurse.${run}@${DOMAIN}`);
    const refused = await anonymousAgent(t.app, pw.accessToken)
      .post('/api/v1/auth/workplace')
      .send({ kind: 'tenant', tenantId: tenant.id });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('sso_required');
    const step = await ok((await ssoSignIn(`nurse.${run}@${DOMAIN}`)).res, 200, 'sso');
    await selectWorkplace(
      t.app,
      { email: '', accessToken: step.accessToken, refreshCookie: '' },
      'tenant',
      tenant.id,
    );
    const owner = t.owners.get(tenant.id)!;
    const ownerPw = await login(t.app, owner.email, undefined, owner.totpSecret);
    await selectWorkplace(t.app, ownerPw, 'tenant', tenant.id);
    // Turning SSO off for the plan lifts the policy, so nobody is locked out.
    await override(tenant.id, 'feature.module.sso', { enabled: false });
    const pw2 = await login(t.app, `nurse.${run}@${DOMAIN}`);
    await selectWorkplace(t.app, pw2, 'tenant', tenant.id);
    expect(
      (
        await anonymousAgent(t.app)
          .post('/api/v1/auth/sso/start')
          .send({ email: `nurse.${run}@${DOMAIN}` })
      ).status,
    ).toBe(404);
    await revoke(tenant.id, 'feature.module.sso');
    // Password sign-in back on for the rest of this file's members.
    await ok(
      await api().put('/api/v1/sso-connection').send({
        issuer: conn.issuer,
        clientId: conn.clientId,
        domains: conn.domains,
        passwordSignIn: true,
        isEnabled: true,
      }),
      200,
      'policy back',
    );
  });
});

// ------------------------------------------------------------------------------------------------ AC-B2
describe('AC-B2 configuration copy (R16-21)', () => {
  it('previews, copies and logs settings, tariffs, departments, hours, holidays and shifts between branches', async () => {
    await setLimit(tenant.id, 'branches', 5);
    m.target = await create(api(), '/api/v1/branches', {
      hospitalId: tenant.hospitalId,
      code: `NEW${run.slice(0, 4).toUpperCase()}`,
      name: 'New Branch',
      type: 'clinic',
    });
    const src = tenant.branchId;
    await create(api(), '/api/v1/departments', { branchId: src, code: 'GEN', name: 'General Medicine' });
    await create(api(), '/api/v1/departments', { branchId: src, code: 'PED', name: 'Paediatrics' });
    await create(api(), '/api/v1/departments', { branchId: m.target.id, code: 'GEN', name: 'General' });
    await ok(
      await api()
        .put(`/api/v1/branches/${src}/hours`)
        .send({
          sessions: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, opensAt: '09:00', closesAt: '17:00' })),
        }),
      200,
      'hours',
    );
    await ok(
      await api()
        .put('/api/v1/settings/general.timeZone')
        .send({ scopeType: 'branch', scopeId: src, value: 'Asia/Kolkata' }),
      200,
      'setting',
    );
    await create(api(), '/api/v1/shifts', {
      branchId: src,
      code: 'MOR',
      name: 'Morning',
      startsAt: '08:00',
      endsAt: '14:00',
    });
    const cat = await create(api(), '/api/v1/masters/service-categories', {
      code: `C${run.slice(0, 4).toUpperCase()}`,
      name: 'Consults',
    });
    const svc = await create(api(), '/api/v1/masters/services', {
      code: `S${run.slice(0, 5).toUpperCase()}`,
      name: 'Consultation',
      kind: 'consultation',
      categoryId: cat.id,
    });
    await create(api(), '/api/v1/tariffs', {
      serviceId: svc.id,
      scopeType: 'branch',
      scopeId: src,
      amountMinor: 45000,
    });

    const input = {
      sourceType: 'branch',
      sourceId: src,
      targetId: m.target.id,
      parts: ['settings', 'tariffs', 'departments', 'hours', 'shifts'],
    };
    const preview = await ok(
      await api().post('/api/v1/configuration-copies/preview').send(input),
      200,
      'preview',
    );
    const part = (p: string) => preview.parts.find((x: Json) => x.part === p);
    expect(part('departments')).toMatchObject({ add: 1, change: 1, same: 0 });
    expect(part('hours')).toMatchObject({ add: 1 });
    expect(part('shifts')).toMatchObject({ add: 1 });
    expect(part('tariffs')).toMatchObject({ add: 1 });
    expect(part('settings').add).toBeGreaterThanOrEqual(1);
    const copied = await create(api(), '/api/v1/configuration-copies', input);
    expect(copied.copy).toMatchObject({
      source: { id: src },
      target: { id: m.target.id, name: 'New Branch' },
    });
    const again = await ok(
      await api().post('/api/v1/configuration-copies/preview').send(input),
      200,
      'again',
    );
    for (const p of again.parts) expect(p.add + p.change, p.part).toBe(0);
    const depts = (await api().get('/api/v1/departments').query({ branchId: m.target.id })).body
      .data as Json[];
    expect(depts.map((d) => [d.code, d.name]).sort()).toEqual([
      ['GEN', 'General Medicine'],
      ['PED', 'Paediatrics'],
    ]);
    const price = await withAdmin(
      async (c) =>
        (
          await c.query(
            `SELECT amount_minor::int AS a FROM app.tariffs WHERE scope_id = $1 AND effective_to IS NULL`,
            [m.target.id],
          )
        ).rows,
    );
    expect(price).toEqual([{ a: 45000 }]);
    expect((await ok(await api().get('/api/v1/configuration-copies'), 200, 'list')).data[0].id).toBe(
      copied.copy.id,
    );
    const hospitalShifts = await api()
      .post('/api/v1/configuration-copies/preview')
      .send({
        sourceType: 'hospital',
        sourceId: tenant.hospitalId,
        targetId: randomUUID(),
        parts: ['shifts'],
      });
    expect(hospitalShifts.status).toBe(422);
  });

  it('copies only between scopes the caller manages', async () => {
    const branchAdmin = (
      await addUser(t, tenant.id, [
        { roleKey: 'branch_admin', scopeType: 'branch', scopeId: tenant.branchId },
      ])
    ).agent;
    const res = await branchAdmin.post('/api/v1/configuration-copies/preview').send({
      sourceType: 'branch',
      sourceId: tenant.branchId,
      targetId: m.target.id,
      parts: ['departments'],
    });
    expect([403, 404]).toContain(res.status);
  });
});

// ------------------------------------------------------------------------------------------------ AC-B3
describe('AC-B3 sensitive records and break-glass (R16-22, EN-02)', () => {
  it('hides a sensitive visit from staff outside the treating team until they declare a reason', async () => {
    const dept = await create(api(), '/api/v1/departments', {
      branchId: tenant.branchId,
      code: 'PSY',
      name: 'Psychiatry',
    });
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
        .send({
          registrationCouncil: 'State Medical Council',
          registrationNumber: `R${word()}`,
          departmentIds: [dept.id],
        }),
      200,
      'profile',
    );
    const p = await create(api(), '/api/v1/patients', {
      branchId: tenant.branchId,
      name: `${word()} ${word()}`,
      sex: 'male',
      ageYears: 33,
    });
    m.patient = p;
    const w = await create(api(), '/api/v1/queue/walk-in', {
      branchId: tenant.branchId,
      doctorId: doc.membershipId,
      patientId: p.id,
    });
    const visit = (await api().get(`/api/v1/visits/${w.encounterId}`)).body;
    await ok(
      await doc.agent.post(`/api/v1/visits/${w.encounterId}/start`).set(ifMatch(visit.version)),
      200,
      'start',
    );
    const note = await create(doc.agent, `/api/v1/visits/${w.encounterId}/documents`, {
      kind: 'consultation_note',
      content: { complaints: [{ text: 'Low mood' }], assessment: 'Depressive episode' },
    });
    await ok(
      await doc.agent.post(`/api/v1/clinical-documents/${note.id}/sign`).set(ifMatch(note.version)),
      200,
      'sign',
    );

    // Not sensitive yet: the owner reads the note.
    const before = (await api().get(`/api/v1/visits/${w.encounterId}/documents`)).body.data as Json[];
    expect(before[0]).toMatchObject({ restricted: false, content: { assessment: 'Depressive episode' } });

    m.rule = await create(api(), '/api/v1/sensitive-rules', {
      kind: 'department',
      departmentId: dept.id,
      label: 'Psychiatry',
    });
    expect(m.rule).toMatchObject({
      kind: 'department',
      department: { id: dept.id, name: 'Psychiatry' },
      isActive: true,
    });
    expect(
      (
        await api()
          .post('/api/v1/sensitive-rules')
          .send({ kind: 'department', departmentId: dept.id, label: 'Again' })
      ).status,
    ).toBe(409);
    await create(api(), '/api/v1/sensitive-rules', {
      kind: 'diagnosis_code',
      codePrefix: 'b20',
      label: 'HIV disease',
    });

    const hidden = (await api().get(`/api/v1/visits/${w.encounterId}/documents`)).body.data as Json[];
    expect(hidden[0]).toMatchObject({
      restricted: true,
      title: 'Restricted record',
      content: {},
      addenda: [],
    });
    expect(JSON.stringify(hidden)).not.toContain('Depressive');
    const chart = await ok(
      await api().get(`/api/v1/patients/${p.id}/clinical-documents`).query({ limit: 20 }),
      200,
      'chart',
    );
    expect(chart.data[0].restricted).toBe(true);
    expect(JSON.stringify(chart.data)).not.toContain('Depressive');
    // The treating doctor reads it.
    const own = (await doc.agent.get(`/api/v1/visits/${w.encounterId}/documents`)).body.data as Json[];
    expect(own[0]).toMatchObject({ restricted: false, content: { assessment: 'Depressive episode' } });

    // Nobody adds to a restricted record unread.
    const blind = await api().post(`/api/v1/clinical-documents/${note.id}/addenda`).send({ text: 'Seen' });
    expect(blind.status).toBe(403);
    expect(blind.body.code).toBe('break_glass_required');
    expect((await api().post(`/api/v1/patients/${p.id}/break-glass`).send({ reason: 'x' })).status).toBe(422);
    const glass = await create(
      api(),
      `/api/v1/patients/${p.id}/break-glass`,
      { reason: 'Emergency review at night' },
      200,
    );
    expect(Date.parse(glass.expiresAt) - Date.now()).toBeGreaterThan(55 * 60_000);
    const open = (await api().get(`/api/v1/visits/${w.encounterId}/documents`)).body.data as Json[];
    expect(open[0]).toMatchObject({ restricted: false, content: { assessment: 'Depressive episode' } });
    expect(
      (await ok(await api().get(`/api/v1/patients/${p.id}/record-access`), 200, 'status')).breakGlassUntil,
    ).not.toBeNull();
    const audit = await withAdmin(
      async (c) =>
        (
          await c.query(
            `SELECT changes FROM audit.events WHERE tenant_id = $1 AND action = 'record_access.break_glass'`,
            [tenant.id],
          )
        ).rows,
    );
    expect(audit[0].changes.reason).toBe('Emergency review at night');

    // Switching the rule off lifts the restriction for everyone.
    const off = await ok(
      await api()
        .patch(`/api/v1/sensitive-rules/${m.rule.id}`)
        .set(ifMatch(m.rule.version))
        .send({ isActive: false }),
      200,
      'off',
    );
    expect(off.isActive).toBe(false);
    const colleague = (
      await addUser(t, tenant.id, [{ roleKey: 'doctor', scopeType: 'branch', scopeId: tenant.branchId }])
    ).agent;
    const firstOf = async () =>
      ((await colleague.get(`/api/v1/visits/${w.encounterId}/documents`)).body.data as Json[])[0]!;
    expect((await firstOf()).restricted).toBe(false);
    await ok(
      await api()
        .patch(`/api/v1/sensitive-rules/${m.rule.id}`)
        .set(ifMatch(off.version))
        .send({ isActive: true }),
      200,
      'on',
    );
    expect((await firstOf()).restricted).toBe(true);
  });

  it("lists every break-glass for the privacy officer's review, once each, never by the person concerned", async () => {
    const officer = await addUser(t, tenant.id, [{ roleKey: 'privacy_officer', scopeType: 'organization' }]);
    const list = await ok(
      await officer.agent.get('/api/v1/record-access').query({ reviewed: 'no' }),
      200,
      'list',
    );
    const entry = list.data.find((x: Json) => x.patient.id === m.patient.id && x.purpose === 'break_glass');
    expect(entry).toMatchObject({ reason: 'Emergency review at night', review: null });
    const reviewed = await create(
      officer.agent,
      `/api/v1/record-access/${entry.id}/review`,
      { outcome: 'appropriate', note: 'Night duty' },
      200,
    );
    expect(reviewed.review).toMatchObject({ outcome: 'appropriate', note: 'Night duty' });
    expect(
      (
        await officer.agent
          .post(`/api/v1/record-access/${entry.id}/review`)
          .send({ outcome: 'inappropriate' })
      ).status,
    ).toBe(409);
    expect(
      (
        await ok(await officer.agent.get('/api/v1/record-access').query({ reviewed: 'yes' }), 200, 'yes')
      ).data.map((x: Json) => x.id),
    ).toContain(entry.id);
    const nurse = (
      await addUser(t, tenant.id, [{ roleKey: 'nurse', scopeType: 'branch', scopeId: tenant.branchId }])
    ).agent;
    expect((await nurse.get('/api/v1/record-access')).status).toBe(403);
  });
});

// ------------------------------------------------------------------------------------------------ AC-B4
describe('AC-B4 retention and archiving (R16-23, EN-03)', () => {
  it('lists records past their period, skips held ones, archives, and opens an archived record by audited request', async () => {
    const make = async () =>
      create(api(), '/api/v1/patients', {
        branchId: tenant.branchId,
        name: `${word()} ${word()}`,
        sex: 'female',
        ageYears: 70,
      });
    const old = await make();
    const held = await make();
    const recent = await make();
    await withAdmin((c) =>
      c.query(`UPDATE app.patients SET created_at = now() - interval '3 years' WHERE id = ANY($1::uuid[])`, [
        [old.id, held.id],
      ]),
    );
    await withAdmin((c) =>
      c.query(
        `UPDATE app.patients SET legal_hold_reason = 'Court case', legal_hold_at = now() WHERE id = $1`,
        [held.id],
      ),
    );
    expect((await ok(await api().get('/api/v1/retention/due'), 200, 'due')).data).toEqual([]); // no period set
    await ok(
      await api()
        .put('/api/v1/settings/retention.outpatientYears')
        .send({ scopeType: 'organization', scopeId: tenant.id, value: 2 }),
      200,
      'period',
    );
    const due = await ok(await api().get('/api/v1/retention/due'), 200, 'due');
    expect(due.periods).toEqual({ outpatientYears: 2, inpatientYears: 0, medicoLegalYears: 0 });
    const ids = due.data.map((d: Json) => d.patientId);
    expect(ids).toEqual(expect.arrayContaining([old.id, held.id]));
    expect(ids).not.toContain(recent.id);
    expect(due.data.find((d: Json) => d.patientId === held.id).legalHold).toBe(true);

    const result = await create(
      api(),
      '/api/v1/retention/archive',
      { patientIds: [old.id, held.id, recent.id], reason: 'Past two years' },
      200,
    );
    expect(result.archived).toEqual([old.id]);
    expect(result.skipped).toEqual(
      expect.arrayContaining([
        { patientId: held.id, reason: 'legal_hold' },
        { patientId: recent.id, reason: 'not_due' },
      ]),
    );
    // Out of everyday lists; opening needs a reason; nothing was deleted.
    const found = await ok(
      await api().post('/api/v1/patients/search').send({ query: old.uhid }),
      200,
      'search',
    );
    expect(found.data.map((x: Json) => x.id)).not.toContain(old.id);
    const closed = await api().get(`/api/v1/patients/${old.id}`);
    expect(closed.status).toBe(403);
    expect(closed.body.code).toBe('archived');
    expect((await ok(await api().get('/api/v1/retention/archived'), 200, 'archived')).data[0]).toMatchObject({
      patientId: old.id,
      reason: 'Past two years',
    });
    await create(
      api(),
      `/api/v1/patients/${old.id}/archived-access`,
      { reason: 'Insurance query on old visit' },
      200,
    );
    expect((await api().get(`/api/v1/patients/${old.id}`)).status).toBe(200);
    expect(
      (await api().post(`/api/v1/patients/${recent.id}/archived-access`).send({ reason: 'Not archived' }))
        .status,
    ).toBe(409);

    await create(api(), `/api/v1/retention/archived/${old.id}/restore`, { reason: 'Patient came back' }, 200);
    const again = await addUser(t, tenant.id, [
      { roleKey: 'receptionist', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    expect((await again.agent.get(`/api/v1/patients/${old.id}`)).status).toBe(200);
    const mrd = (
      await addUser(t, tenant.id, [
        { roleKey: 'medical_records_officer', scopeType: 'branch', scopeId: tenant.branchId },
      ])
    ).agent;
    expect((await mrd.get('/api/v1/retention/due')).status).toBe(200);
    expect((await again.agent.get('/api/v1/retention/due')).status).toBe(403);
  });
});

// ------------------------------------------------------------------------------------------------ AC-B5
describe('AC-B5 organization export (R16-24)', () => {
  it("exports the organization's data as CSV files in a ZIP for the owner only, for 24 hours, audited", async () => {
    const made = await create(api(), '/api/v1/organization/exports');
    expect(made.fileName).toMatch(/^organization-export-\d{4}-\d{2}-\d{2}\.zip$/);
    expect(made.counts.patients).toBeGreaterThanOrEqual(4);
    expect(made.counts.documents).toBeGreaterThanOrEqual(1);
    expect(Date.parse(made.expiresAt) - Date.now()).toBeGreaterThan(23 * 3_600_000);
    const res = await api()
      .get(`/api/v1/organization/exports/${made.id}/file`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/zip');
    const files = unzip(res.body as Buffer);
    expect(Object.keys(files).sort()).toEqual([
      'README.txt',
      'bills.csv',
      'documents.csv',
      'patients.csv',
      'payments.csv',
      'visits.csv',
    ]);
    expect(files['patients.csv']).toContain(m.patient.uhid);
    expect(files['documents.csv']).toContain('consultation_note');
    expect(files['documents.csv']).not.toContain('Depressive');
    const actions = await withAdmin(async (c) =>
      (
        await c.query(
          `SELECT action FROM audit.events WHERE tenant_id = $1 AND resource_type = 'organization_export'`,
          [tenant.id],
        )
      ).rows.map((r) => r.action),
    );
    expect(actions).toEqual(
      expect.arrayContaining(['organization.exported', 'organization_export.downloaded']),
    );
    const admin = (await addUser(t, tenant.id, [{ roleKey: 'hospital_admin', scopeType: 'organization' }]))
      .agent;
    expect((await admin.post('/api/v1/organization/exports')).status).toBe(403);
    await withAdmin((c) =>
      c.query(`UPDATE app.organization_exports SET expires_at = now() - interval '1 minute' WHERE id = $1`, [
        made.id,
      ]),
    );
    expect((await api().get(`/api/v1/organization/exports/${made.id}/file`)).status).toBe(409);
    expect((await ok(await api().get('/api/v1/organization/exports'), 200, 'list')).data[0]).toMatchObject({
      id: made.id,
      expired: true,
    });
  });
});

// ------------------------------------------------------------------------------------------------ AC-B6
describe('AC-B6 permissions and isolation', () => {
  it("never shows another organization's rules, access log, exports or copies", async () => {
    const theirs = t.tenant(other.id);
    expect((await ok(await theirs.get('/api/v1/sensitive-rules'), 200, 'rules')).data).toEqual([]);
    expect(
      (await ok(await theirs.get('/api/v1/record-access').query({ reviewed: 'all' }), 200, 'access')).data,
    ).toEqual([]);
    expect((await ok(await theirs.get('/api/v1/organization/exports'), 200, 'exports')).data).toEqual([]);
    expect((await ok(await theirs.get('/api/v1/configuration-copies'), 200, 'copies')).data).toEqual([]);
    expect(
      (await theirs.patch(`/api/v1/sensitive-rules/${m.rule.id}`).set(ifMatch(1)).send({ label: 'Renamed' }))
        .status,
    ).toBe(404);
    expect(
      (await theirs.post(`/api/v1/patients/${m.patient.id}/break-glass`).send({ reason: 'Looking around' }))
        .status,
    ).toBe(404);
  });
});

/** Reads a ZIP back through its central directory. */
function unzip(buf: Buffer) {
  const end = buf.length - 22;
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    const size = buf.readUInt32LE(p + 20);
    const nameLength = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLength).toString('utf8');
    const start = local + 30 + buf.readUInt16LE(local + 26);
    out[name] = inflateRawSync(buf.subarray(start, start + size)).toString('utf8');
    p += 46 + nameLength;
  }
  return out;
}
