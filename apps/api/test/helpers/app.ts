import type { INestApplication } from '@nestjs/common';
import type { RegisterTenantInput } from '@hms/contracts';
import { Client } from 'pg';
import request from 'supertest';
import { v4 } from 'uuid';
import { PlatformUsersService } from '../../src/modules/access';
import { createHttpApp } from '../../src/bootstrap';
import { Totp } from '../../src/platform/crypto';
import { MailService } from '../../src/platform/mail';
import { adminUrl, testEnv } from './env';

export const PASSWORD = 'correct horse battery staple';

export type Agent = ReturnType<typeof agent>;

/** Request builder with an optional bearer token. */
export function agent(app: INestApplication, token?: string, extra: Record<string, string> = {}) {
  const server = app.getHttpServer();
  const wrap = (method: 'get' | 'post' | 'patch' | 'put' | 'delete') => (path: string) => {
    let req = request(server)[method](path);
    if (token) req = req.set('Authorization', `Bearer ${token}`);
    for (const [k, v] of Object.entries(extra)) req = req.set(k, v);
    return req;
  };
  return {
    get: wrap('get'),
    post: wrap('post'),
    patch: wrap('patch'),
    put: wrap('put'),
    delete: wrap('delete'),
    token,
  };
}

export interface Session {
  userId?: string;
  email: string;
  accessToken: string;
  refreshCookie: string;
  totpSecret?: string;
}

export interface TestApp {
  app: INestApplication;
  /** Super Admin agent (platform workplace). */
  platform: () => Agent;
  /** Owner agent of a tenant registered through `registerTenant`. */
  tenant: (tenantId: string) => Agent;
  anonymous: () => Agent;
  mail: MailService;
  owners: Map<string, Session>;
  admin: Session;
  close: () => Promise<void>;
}

const lastStep = new Map<string, number>();

/** Next TOTP code that the server will accept (never reuses a step; ±1 step drift is allowed). */
export function nextCode(secret: string): string {
  const step = Math.max(Totp.currentStep(), (lastStep.get(secret) ?? 0) + 1);
  if (step > Totp.currentStep() + 1) throw new Error('No unused TOTP step available; wait 30 s');
  lastStep.set(secret, step);
  return Totp.codeAt(secret, step);
}

export function tokenFromMail(mail: MailService, to: string, path: string): string {
  const message = [...mail.outbox].reverse().find((m) => m.to === to.toLowerCase() || m.to === to);
  const match = message?.text.match(new RegExp(`${path}\\?token=([A-Za-z0-9_-]+)`));
  if (!match) throw new Error(`No ${path} email for ${to}`);
  return match[1]!;
}

const refreshCookieOf = (res: request.Response) =>
  ((res.headers['set-cookie'] as unknown as string[] | undefined) ?? [])
    .find((c) => c.startsWith('hms_rt='))
    ?.split(';')[0] ?? '';

/** Signs in (completing MFA enrolment or verification if needed); returns an identity-realm session. */
export async function login(
  app: INestApplication,
  email: string,
  password = PASSWORD,
  totpSecret?: string,
): Promise<Session> {
  const res = await agent(app).post('/api/v1/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`login ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  let step = res.body;
  let cookie = refreshCookieOf(res);
  let secret = totpSecret;
  if (step.status === 'mfa_enrollment_required') {
    secret = step.secret;
    const r = await agent(app)
      .post('/api/v1/auth/mfa/enroll')
      .send({ enrollmentToken: step.enrollmentToken, code: nextCode(secret!) });
    if (r.status !== 200) throw new Error(`enroll: ${r.status} ${JSON.stringify(r.body)}`);
    step = r.body;
    cookie = refreshCookieOf(r);
  } else if (step.status === 'mfa_required') {
    const r = await agent(app)
      .post('/api/v1/auth/mfa/verify')
      .send({ mfaToken: step.mfaToken, code: nextCode(secret!) });
    if (r.status !== 200) throw new Error(`mfa: ${r.status} ${JSON.stringify(r.body)}`);
    step = r.body;
    cookie = refreshCookieOf(r);
  }
  return { email, accessToken: step.accessToken, refreshCookie: cookie, totpSecret: secret };
}

export async function selectWorkplace(
  app: INestApplication,
  s: Session,
  kind: 'platform' | 'tenant' | 'support',
  tenantId?: string,
) {
  const res = await agent(app, s.accessToken)
    .post('/api/v1/auth/workplace')
    .send({ kind, ...(tenantId ? { tenantId } : {}) });
  if (res.status !== 200) throw new Error(`workplace: ${res.status} ${JSON.stringify(res.body)}`);
  return { ...s, accessToken: res.body.accessToken as string };
}

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(counter += 1)}${Math.random().toString(36).slice(2, 6)}`;
export const uniqueEmail = (prefix = 'user') => `${prefix}.${unique()}@example.test`;

/** A test app; `env` overrides settings such as provider addresses pointed at local stand-ins. */
export async function createTestApp(env: Record<string, string> = {}): Promise<TestApp> {
  const app = await createHttpApp(testEnv(env), { logger: false });
  await app.init();
  const mail = app.get(MailService);
  const adminEmail = uniqueEmail('superadmin');
  const { link } = await app
    .get(PlatformUsersService)
    .invite({ email: adminEmail, name: 'Test Super Admin', role: 'super_admin' }, { returnLink: true });
  const token = new URL(link!).searchParams.get('token')!;
  const set = await agent(app).post('/api/v1/auth/password/reset').send({ token, password: PASSWORD });
  if (set.status !== 204) throw new Error(`password setup ${set.status} ${JSON.stringify(set.body)}`);
  const admin = await selectWorkplace(app, await login(app, adminEmail), 'platform');
  const owners = new Map<string, Session>();
  return {
    app,
    mail,
    owners,
    admin,
    platform: () => agent(app, admin.accessToken),
    tenant: (tenantId: string) => {
      const s = owners.get(tenantId);
      if (!s) throw new Error(`No owner session for ${tenantId}`);
      return agent(app, s.accessToken);
    },
    anonymous: () => agent(app),
    close: () => app.close(),
  };
}

export function tenantInput(overrides: Partial<RegisterTenantInput> = {}): RegisterTenantInput {
  const u = unique();
  return {
    slug: `t-${u}`,
    customerCategory: 'small_clinic',
    organization: {
      legalName: `Test Health ${u} Pvt Ltd`,
      displayName: `Test Clinic ${u}`,
      contactEmail: 'office@example.test',
      contactPhone: '+919800000000',
      address: {
        line1: '1 Test Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560001',
        country: 'IN',
      },
    },
    hospital: { code: 'MAIN', name: 'Main Hospital' },
    branch: { code: 'MAIN-1', name: 'Main Branch', type: 'clinic' },
    owner: { name: 'Owner Person', email: uniqueEmail('owner') },
    ...overrides,
  };
}

export interface RegisteredTenant {
  id: string;
  hospitalId: string;
  branchId: string;
  ownerMembershipId: string;
  version: number;
  ownerEmail: string;
}

/** Accepts an invitation emailed to `email` and returns a session in that tenant's workplace. */
export async function joinTenant(
  t: TestApp,
  email: string,
  tenantId: string,
  password = PASSWORD,
): Promise<Session> {
  const token = tokenFromMail(t.mail, email, '/accept-invitation');
  const accept = await t.anonymous().post('/api/v1/auth/invitations/accept').send({ token, password });
  if (accept.status !== 200) throw new Error(`accept ${accept.status} ${JSON.stringify(accept.body)}`);
  return selectWorkplace(t.app, await login(t.app, email, password), 'tenant', tenantId);
}

/** Registers a tenant as Super Admin, then signs its owner in (owner sessions back `t.tenant(id)`). */
export async function registerTenant(t: TestApp, input = tenantInput()): Promise<RegisteredTenant> {
  const res = await t.platform().post('/api/v1/platform/tenants').send(input);
  if (res.status !== 201) throw new Error(`register failed ${res.status} ${JSON.stringify(res.body)}`);
  t.owners.set(res.body.id, await joinTenant(t, input.owner.email, res.body.id));
  return { ...(res.body as RegisteredTenant), ownerEmail: input.owner.email };
}

/** Invites a staff user with roles (as the tenant owner) and returns their tenant session. */
export async function addUser(
  t: TestApp,
  tenantId: string,
  roles: {
    roleKey: string;
    scopeType: 'organization' | 'hospital' | 'branch' | 'department';
    scopeId?: string;
  }[],
  opts: { isPrescriber?: boolean; email?: string } = {},
) {
  const owner = t.tenant(tenantId);
  const roleList = (await owner.get('/api/v1/roles')).body.data as { id: string; key: string }[];
  const email = opts.email ?? uniqueEmail('staff');
  const res = await owner.post('/api/v1/users/invitations').send({
    email,
    name: 'Staff Person',
    isPrescriber: opts.isPrescriber ?? false,
    roles: roles.map((r) => ({
      roleId: roleList.find((x) => x.key === r.roleKey)!.id,
      scopeType: r.scopeType,
      scopeId: r.scopeId,
    })),
  });
  if (res.status !== 201) throw new Error(`invite ${res.status} ${JSON.stringify(res.body)}`);
  const session = await joinTenant(t, email, tenantId);
  return { membershipId: res.body.id as string, email, session, agent: agent(t.app, session.accessToken) };
}

/** Superuser connection for assertions that must look past RLS. */
export async function withAdmin<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: adminUrl() });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

/** Per-organization limit through an entitlement override (null removes the override). */
export async function setLimit(tenantId: string, metric: string, limit: number | null): Promise<void> {
  await withAdmin(async (c) => {
    await c.query(
      `UPDATE platform.entitlement_overrides SET revoked_at = now() WHERE tenant_id = $1 AND key = $2 AND revoked_at IS NULL`,
      [tenantId, `limit.${metric}`],
    );
    if (limit !== null) {
      await c.query(
        `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by) VALUES (gen_random_uuid(), $1, $2, $3, 'test', gen_random_uuid())`,
        [tenantId, `limit.${metric}`, JSON.stringify({ limit })],
      );
    }
  });
}

/** Platform default limit (applies when no subscription or plan value exists). */
export async function setDefaultLimit(metric: string, limit: number | null): Promise<void> {
  await withAdmin((c) =>
    c.query('UPDATE platform.entitlement_defaults SET value = $1 WHERE key = $2', [
      JSON.stringify({ limit }),
      `limit.${metric}`,
    ]),
  );
}

/** Changes a limit on a plan's published version (affects every organization on that plan). */
export async function setPlanLimit(planCode: string, metric: string, limit: number | null): Promise<void> {
  await withAdmin((c) =>
    c.query(
      `UPDATE platform.plan_entitlements e SET value = $3 FROM platform.plan_versions v JOIN platform.plans p ON p.id = v.plan_id
       WHERE e.plan_version_id = v.id AND v.status = 'published' AND p.code = $1 AND e.key = $2`,
      [planCode, `limit.${metric}`, JSON.stringify({ limit })],
    ),
  );
}

export const ifMatch = (version: number) => ({ 'If-Match': `"${version}"` });
export const newKey = () => v4();
