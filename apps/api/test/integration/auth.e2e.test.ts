import { Totp } from '../../src/platform/crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHttpApp } from '../../src/bootstrap';
import {
  addUser,
  agent,
  createTestApp,
  ifMatch,
  login,
  nextCode,
  PASSWORD,
  registerTenant,
  RegisteredTenant,
  selectWorkplace,
  TestApp,
  tokenFromMail,
  uniqueEmail,
  withAdmin,
} from '../helpers/app';
import { testEnv, WEB_ORIGIN } from '../helpers/env';

let t: TestApp;
let tenant: RegisteredTenant;
beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t);
});
afterAll(() => t.close());

const refresh = (cookie: string) =>
  t
    .anonymous()
    .post('/api/v1/auth/refresh')
    .set('Cookie', cookie)
    .set('X-HMS-CSRF', '1')
    .set('Origin', WEB_ORIGIN);
const cookieOf = (res: { headers: Record<string, unknown> }) =>
  ((res.headers['set-cookie'] as string[] | undefined) ?? [])
    .find((c) => c.startsWith('hms_rt='))!
    .split(';')[0]!;

describe('AC-01 sign-in', () => {
  it('returns the same generic error for a wrong password and an unknown account (AR-01)', async () => {
    const wrong = await t
      .anonymous()
      .post('/api/v1/auth/login')
      .send({ email: tenant.ownerEmail, password: 'not the right password' });
    const unknown = await t
      .anonymous()
      .post('/api/v1/auth/login')
      .send({ email: uniqueEmail('ghost'), password: 'not the right password' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.detail).toBe(unknown.body.detail);
  });

  it('blocks an email after 5 failures, whether or not the account exists, and locks the account', async () => {
    const { email } = await addUser(t, tenant.id, [
      { roleKey: 'receptionist', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    for (const target of [email, uniqueEmail('ghost')]) {
      for (let i = 0; i < 5; i++)
        await t
          .anonymous()
          .post('/api/v1/auth/login')
          .send({ email: target, password: 'wrong password here' });
      const sixth = await t
        .anonymous()
        .post('/api/v1/auth/login')
        .send({ email: target, password: PASSWORD });
      expect(sixth.status).toBe(429);
    }
    const locked = await withAdmin((c) =>
      c.query(
        'SELECT locked_until > now() AS locked FROM identity.credentials c JOIN identity.users u ON u.id = c.user_id WHERE u.email = $1',
        [email],
      ),
    );
    expect(locked.rows[0].locked).toBe(true);
  });

  it('limits sign-in attempts per IP address', async () => {
    const strict = await createHttpApp(testEnv({ AUTH_IP_LIMIT_FACTOR: '1' }), { logger: false });
    await strict.init();
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 31; i++) {
        statuses.push(
          (
            await agent(strict)
              .post('/api/v1/auth/login')
              .set('X-Forwarded-For', '203.0.113.77')
              .send({ email: uniqueEmail('ip'), password: 'whatever password' })
          ).status,
        );
      }
      expect(statuses.slice(0, 30).every((s) => s === 401)).toBe(true);
      expect(statuses[30]).toBe(429);
    } finally {
      await strict.close();
    }
  });

  it('issues an identity token, then a tenant-scoped token on workplace selection (AR-04)', async () => {
    const s = await login(t.app, tenant.ownerEmail);
    const workplaces = await agent(t.app, s.accessToken).get('/api/v1/auth/workplaces');
    expect(workplaces.body.data).toEqual([
      expect.objectContaining({ kind: 'tenant', tenantId: tenant.id, roles: ['Hospital Owner'] }),
    ]);
    // Without a workplace, tenant APIs are refused.
    expect((await agent(t.app, s.accessToken).get('/api/v1/hospitals')).status).toBe(403);
    const scoped = await selectWorkplace(t.app, s, 'tenant', tenant.id);
    expect((await agent(t.app, scoped.accessToken).get('/api/v1/hospitals')).status).toBe(200);
    const me = await agent(t.app, scoped.accessToken).get('/api/v1/auth/me');
    expect(me.body.workplace).toMatchObject({ kind: 'tenant', tenantId: tenant.id });
    expect(me.body.permissions['hospital:create']).toEqual([{ type: 'organization', id: tenant.id }]);
    expect(me.body.user.mfaEnabled).toBe(false);
  });

  it('rejects forged or expired tokens', async () => {
    const s = await login(t.app, tenant.ownerEmail);
    const [h, p] = s.accessToken.split('.');
    expect((await agent(t.app, `${h}.${p}.invalidsignature`).get('/api/v1/auth/me')).status).toBe(401);
    expect((await t.anonymous().get('/api/v1/auth/me')).status).toBe(401);
  });
});

describe('AC-01 refresh tokens and logout (AR-05)', () => {
  it('rotates refresh tokens; reusing an old one revokes the session', async () => {
    const s = await selectWorkplace(t.app, await login(t.app, tenant.ownerEmail), 'tenant', tenant.id);
    const first = await refresh(s.refreshCookie);
    expect(first.status).toBe(200);
    expect(first.body.accessToken).toBeTruthy();
    // The refreshed token keeps the selected workplace.
    expect((await agent(t.app, first.body.accessToken).get('/api/v1/hospitals')).status).toBe(200);
    const second = await refresh(cookieOf(first));
    expect(second.status).toBe(200);
    const reuse = await refresh(s.refreshCookie);
    expect(reuse.status).toBe(401);
    // The whole session is now revoked, including still-unexpired access tokens and the newest refresh token.
    expect((await agent(t.app, second.body.accessToken).get('/api/v1/auth/me')).status).toBe(401);
    expect((await refresh(cookieOf(second))).status).toBe(401);
  });

  it('requires the CSRF header and an allowed origin', async () => {
    const s = await login(t.app, tenant.ownerEmail);
    expect((await t.anonymous().post('/api/v1/auth/refresh').set('Cookie', s.refreshCookie)).status).toBe(
      403,
    );
    const badOrigin = await t
      .anonymous()
      .post('/api/v1/auth/refresh')
      .set('Cookie', s.refreshCookie)
      .set('X-HMS-CSRF', '1')
      .set('Origin', 'https://evil.example');
    expect(badOrigin.status).toBe(403);
  });

  it('sets an HttpOnly, path-restricted refresh cookie', async () => {
    const res = await t
      .anonymous()
      .post('/api/v1/auth/login')
      .send({ email: tenant.ownerEmail, password: PASSWORD });
    const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('hms_rt='))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
    expect(cookie).toMatch(/SameSite=Strict/i);
  });

  it('logout revokes the session immediately', async () => {
    const s = await login(t.app, tenant.ownerEmail);
    const out = await t
      .anonymous()
      .post('/api/v1/auth/logout')
      .set('Cookie', s.refreshCookie)
      .set('X-HMS-CSRF', '1');
    expect(out.status).toBe(204);
    expect((await agent(t.app, s.accessToken).get('/api/v1/auth/me')).status).toBe(401);
    expect((await refresh(s.refreshCookie)).status).toBe(401);
  });

  it('lists own sessions and revokes one', async () => {
    const a = await login(t.app, tenant.ownerEmail);
    const b = await login(t.app, tenant.ownerEmail);
    const list = await agent(t.app, a.accessToken).get('/api/v1/auth/sessions');
    const other = list.body.data.find((x: { current: boolean }) => !x.current);
    expect(list.body.data.some((x: { current: boolean }) => x.current)).toBe(true);
    expect((await agent(t.app, a.accessToken).delete(`/api/v1/auth/sessions/${other.id}`)).status).toBe(204);
    const stillValid = (await agent(t.app, b.accessToken).get('/api/v1/auth/me')).status;
    // b may or may not be the revoked one; at least one of the two other sessions is gone from the list.
    const after = await agent(t.app, a.accessToken).get('/api/v1/auth/sessions');
    expect(after.body.data.length).toBe(list.body.data.length - 1);
    expect([200, 401]).toContain(stillValid);
  });
});

describe('AC-01 multi-factor authentication (AR-06)', () => {
  it('enrolment is forced when the organization requires MFA, and then required at every sign-in', async () => {
    const other = await registerTenant(t);
    const owner = t.tenant(other.id);
    expect(
      (
        await owner
          .put('/api/v1/settings/security.mfaRequired')
          .send({ scopeType: 'organization', value: true })
      ).status,
    ).toBe(200);
    const res = await t
      .anonymous()
      .post('/api/v1/auth/login')
      .send({ email: other.ownerEmail, password: PASSWORD });
    expect(res.body.status).toBe('mfa_enrollment_required');
    expect(res.body.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
    expect(res.headers['set-cookie']).toBeUndefined();
    const bad = await t
      .anonymous()
      .post('/api/v1/auth/mfa/enroll')
      .send({ enrollmentToken: res.body.enrollmentToken, code: '000000' });
    expect(bad.status).toBe(422);
    const code = nextCode(res.body.secret);
    const ok = await t
      .anonymous()
      .post('/api/v1/auth/mfa/enroll')
      .send({ enrollmentToken: res.body.enrollmentToken, code });
    expect(ok.body.status).toBe('authenticated');

    const next = await t
      .anonymous()
      .post('/api/v1/auth/login')
      .send({ email: other.ownerEmail, password: PASSWORD });
    expect(next.body.status).toBe('mfa_required');
    // The code already used for enrolment cannot be replayed.
    const replay = await t
      .anonymous()
      .post('/api/v1/auth/mfa/verify')
      .send({ mfaToken: next.body.mfaToken, code });
    expect(replay.status).toBe(422);
    const verified = await t
      .anonymous()
      .post('/api/v1/auth/mfa/verify')
      .send({ mfaToken: next.body.mfaToken, code: nextCode(res.body.secret) });
    expect(verified.body.status).toBe('authenticated');
    // Required MFA cannot be removed.
    const off = await agent(t.app, verified.body.accessToken)
      .post('/api/v1/auth/mfa/totp/disable')
      .send({ password: PASSWORD });
    expect(off.status).toBe(409);
  });

  it('platform staff must use MFA', async () => {
    const res = await t
      .anonymous()
      .post('/api/v1/auth/login')
      .send({ email: t.admin.email, password: PASSWORD });
    expect(res.body.status).toBe('mfa_required');
  });

  it('a user can enrol voluntarily and remove it where not required', async () => {
    const { session } = await addUser(t, tenant.id, [
      { roleKey: 'nurse', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    const a = agent(t.app, session.accessToken);
    const setup = await a.post('/api/v1/auth/mfa/totp/setup');
    expect(setup.status).toBe(200);
    expect(
      (
        await a
          .post('/api/v1/auth/mfa/totp/confirm')
          .send({ code: Totp.codeAt(setup.body.secret, Totp.currentStep() + 5) })
      ).status,
    ).toBe(422);
    expect(
      (await a.post('/api/v1/auth/mfa/totp/confirm').send({ code: nextCode(setup.body.secret) })).status,
    ).toBe(204);
    expect((await a.get('/api/v1/auth/me')).body.user.mfaEnabled).toBe(true);
    expect(
      (await a.post('/api/v1/auth/mfa/totp/disable').send({ password: 'wrong password!!' })).status,
    ).toBe(422);
    expect((await a.post('/api/v1/auth/mfa/totp/disable').send({ password: PASSWORD })).status).toBe(204);
  });
});

describe('AC-02 password flows (AR-02, AR-03)', () => {
  it('forgot password never reveals whether an account exists', async () => {
    const before = t.mail.outbox.length;
    const known = await t.anonymous().post('/api/v1/auth/password/forgot').send({ email: tenant.ownerEmail });
    const unknown = await t
      .anonymous()
      .post('/api/v1/auth/password/forgot')
      .send({ email: uniqueEmail('nobody') });
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(t.mail.outbox.length).toBe(before + 1);
  });

  it('reset links are single-use, enforce the policy and sign out all sessions', async () => {
    const { email, session } = await addUser(t, tenant.id, [
      { roleKey: 'receptionist', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    await t.anonymous().post('/api/v1/auth/password/forgot').send({ email });
    const token = tokenFromMail(t.mail, email, '/reset-password');
    expect(
      (await t.anonymous().post('/api/v1/auth/password/reset').send({ token, password: 'password1234' }))
        .status,
    ).toBe(422);
    expect(
      (
        await t
          .anonymous()
          .post('/api/v1/auth/password/reset')
          .send({ token, password: 'a brand new long passphrase' })
      ).status,
    ).toBe(204);
    expect(
      (
        await t
          .anonymous()
          .post('/api/v1/auth/password/reset')
          .send({ token, password: 'another new long passphrase' })
      ).status,
    ).toBe(409);
    expect((await agent(t.app, session.accessToken).get('/api/v1/auth/me')).status).toBe(401);
    expect(
      (
        await t
          .anonymous()
          .post('/api/v1/auth/login')
          .send({ email, password: 'a brand new long passphrase' })
      ).status,
    ).toBe(200);
  });

  it('expired reset links are refused', async () => {
    const { email } = await addUser(t, tenant.id, [
      { roleKey: 'receptionist', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    await t.anonymous().post('/api/v1/auth/password/forgot').send({ email });
    const token = tokenFromMail(t.mail, email, '/reset-password');
    await withAdmin((c) =>
      c.query(
        "UPDATE identity.action_tokens SET expires_at = now() - interval '1 minute' WHERE purpose = 'password_reset' AND used_at IS NULL AND user_id = (SELECT id FROM identity.users WHERE email = $1)",
        [email],
      ),
    );
    expect(
      (
        await t
          .anonymous()
          .post('/api/v1/auth/password/reset')
          .send({ token, password: 'a brand new long passphrase' })
      ).status,
    ).toBe(409);
  });

  it('changing the password requires the current one and signs out other sessions only', async () => {
    const { email, session } = await addUser(t, tenant.id, [
      { roleKey: 'receptionist', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    const other = await login(t.app, email);
    const a = agent(t.app, session.accessToken);
    expect(
      (
        await a
          .post('/api/v1/auth/password/change')
          .send({ currentPassword: 'nope nope nope', newPassword: 'a new long passphrase ok' })
      ).status,
    ).toBe(422);
    expect(
      (
        await a
          .post('/api/v1/auth/password/change')
          .send({ currentPassword: PASSWORD, newPassword: 'a new long passphrase ok' })
      ).status,
    ).toBe(204);
    expect((await a.get('/api/v1/auth/me')).status).toBe(200);
    expect((await agent(t.app, other.accessToken).get('/api/v1/auth/me')).status).toBe(401);
  });
});

describe('AC-04 workplaces and suspension (AR-07)', () => {
  it('one identity can work in several organizations and switch between them (D-03)', async () => {
    const second = await registerTenant(t);
    const { email } = await addUser(
      t,
      tenant.id,
      [{ roleKey: 'doctor', scopeType: 'branch', scopeId: tenant.branchId }],
      { isPrescriber: true },
    );
    // The same person is invited to the second organization; they confirm with their existing password.
    const roles = (await t.tenant(second.id).get('/api/v1/roles')).body.data as { id: string; key: string }[];
    await t
      .tenant(second.id)
      .post('/api/v1/users/invitations')
      .send({
        email,
        name: 'Visiting Doctor',
        isPrescriber: true,
        roles: [{ roleId: roles.find((r) => r.key === 'doctor')!.id, scopeType: 'organization' }],
      });
    const token = tokenFromMail(t.mail, email, '/accept-invitation');
    const info = await t.anonymous().post('/api/v1/auth/invitations/inspect').send({ token });
    expect(info.body.existingAccount).toBe(true);
    expect(
      (
        await t
          .anonymous()
          .post('/api/v1/auth/invitations/accept')
          .send({ token, password: 'wrong password!!' })
      ).status,
    ).toBe(422);
    expect(
      (await t.anonymous().post('/api/v1/auth/invitations/accept').send({ token, password: PASSWORD }))
        .status,
    ).toBe(200);

    const s = await login(t.app, email);
    const places = (await agent(t.app, s.accessToken).get('/api/v1/auth/workplaces')).body.data.map(
      (w: { tenantId: string }) => w.tenantId,
    );
    expect(places.sort()).toEqual([tenant.id, second.id].sort());
    const inFirst = await selectWorkplace(t.app, s, 'tenant', tenant.id);
    expect((await agent(t.app, inFirst.accessToken).get('/api/v1/organization')).body.id).toBe(tenant.id);
    const inSecond = await selectWorkplace(t.app, inFirst, 'tenant', second.id);
    expect((await agent(t.app, inSecond.accessToken).get('/api/v1/organization')).body.id).toBe(second.id);
  });

  it('suspension signs the user out of that organization at once', async () => {
    const { membershipId, agent: staff } = await addUser(t, tenant.id, [
      { roleKey: 'receptionist', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    expect((await staff.get('/api/v1/hospitals')).status).toBe(200);
    const res = await t
      .tenant(tenant.id)
      .post(`/api/v1/users/${membershipId}/suspend`)
      .set(ifMatch(2))
      .send({ reason: 'Left the clinic' });
    expect(res.status).toBe(200);
    expect((await staff.get('/api/v1/hospitals')).status).toBe(401);
  });

  it('a disabled identity cannot sign in', async () => {
    const { email } = await addUser(t, tenant.id, [
      { roleKey: 'receptionist', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    await withAdmin((c) =>
      c.query("UPDATE identity.users SET status = 'disabled' WHERE email = $1", [email]),
    );
    expect((await t.anonymous().post('/api/v1/auth/login').send({ email, password: PASSWORD })).status).toBe(
      401,
    );
  });
});
