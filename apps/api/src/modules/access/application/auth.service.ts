import { Inject, Injectable } from '@nestjs/common';
import type { AuthStep, Me, SelectWorkplaceInput, Workplace } from '@hms/contracts';
import { OWNER_ROLE_KEY, PLATFORM_ROLES, PlatformRole } from '@hms/permissions';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AccessTokenService } from '../../../platform/auth';
import { AuditService } from '../../../platform/audit';
import { ENV, Env } from '../../../platform/config';
import { RequestContextStore } from '../../../platform/context';
import { FieldCipher, hashToken, randomToken, Totp } from '../../../platform/crypto';
import { DatabaseService, Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { AppError, Errors, RateLimitService } from '../../../platform/http';
import { MailService } from '../../../platform/mail';
import { SettingsService } from '../../../platform/settings';
import { SubscriptionStatusCache, TenantStatusCache } from '../../../platform/tenancy';
import { assertPasswordAllowed } from '../domain/password-policy';
import {
  actionTokens,
  credentials,
  loginEvents,
  mfaTotp,
  platformMembers,
  roleAssignments,
  roles,
  users,
} from '../infrastructure/schema';
import { AccessResolver } from './access-resolver';
import { MailTemplates } from './mail-templates';
import { dummyHash, Passwords } from './passwords';
import { SessionRow, SessionsService } from './sessions.service';

const LOCK_AFTER = 5;
const LOCK_MINUTES = 15;
const ISSUER = 'Hospital Platform';

export interface ClientMeta {
  ip?: string;
  userAgent?: string;
}

export interface AuthenticatedResult {
  step: AuthStep;
  /** Set only when a session was created. */
  refresh?: { token: string; expiresAt: Date };
}

type UserRow = typeof users.$inferSelect;

/** Login, MFA, workplaces, password flows and own-account operations (ADR-0008, AR-01…AR-07). */
@Injectable()
export class AuthService {
  private readonly cipher: FieldCipher;

  constructor(
    private readonly db: DatabaseService,
    private readonly sessions: SessionsService,
    private readonly tokens: AccessTokenService,
    private readonly rateLimit: RateLimitService,
    private readonly settings: SettingsService,
    private readonly tenantStatus: TenantStatusCache,
    private readonly subscriptionStatus: SubscriptionStatusCache,
    private readonly resolver: AccessResolver,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly templates: MailTemplates,
    private readonly entitlements: EntitlementService,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.cipher = new FieldCipher(Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64'));
  }

  // ---------------------------------------------------------------------------------------------- login

  async login(email: string, password: string, meta: ClientMeta): Promise<AuthenticatedResult> {
    const emailKey = hashToken(email.toLowerCase());
    await this.rateLimit.consume(`login:ip:${meta.ip ?? 'unknown'}`, 30 * this.env.AUTH_IP_LIMIT_FACTOR, 300);
    if (await this.rateLimit.isBlocked(`login:fail:${emailKey}`, LOCK_AFTER)) {
      throw new AppError('rate-limited', 'Too many attempts. Try again later.');
    }
    const found = await this.db.platformTransaction(async (db) => {
      const [user] = await db.select().from(users).where(eq(users.email, email.toLowerCase()));
      const [cred] = user ? await db.select().from(credentials).where(eq(credentials.userId, user.id)) : [];
      return { user, cred };
    });
    const { user, cred } = found;
    const ok = cred
      ? await Passwords.verify(cred.passwordHash, password)
      : (await Passwords.verify(await dummyHash(), password), false);
    const locked = !!cred?.lockedUntil && cred.lockedUntil.getTime() > Date.now();

    if (!user || !cred || !ok || locked || user.status !== 'active') {
      await this.rateLimit.consume(`login:fail:${emailKey}`, Number.MAX_SAFE_INTEGER, LOCK_MINUTES * 60);
      if (user && cred && !ok) {
        await this.db.platformTransaction((db) =>
          db
            .update(credentials)
            .set({
              failedAttempts: sql`${credentials.failedAttempts} + 1`,
              lockedUntil: sql`CASE WHEN ${credentials.failedAttempts} + 1 >= ${LOCK_AFTER} THEN now() + interval '${sql.raw(String(LOCK_MINUTES))} minutes' ELSE ${credentials.lockedUntil} END`,
            })
            .where(eq(credentials.userId, user.id)),
        );
      }
      await this.loginEvent(
        user?.id ?? null,
        'login',
        'failure',
        locked ? 'locked' : user?.status === 'disabled' ? 'disabled' : 'invalid_credentials',
        meta,
      );
      throw new AppError('unauthenticated', 'Invalid email or password.');
    }

    await this.rateLimit.reset(`login:fail:${emailKey}`);
    await this.db.platformTransaction((db) =>
      db
        .update(credentials)
        .set({ failedAttempts: 0, lockedUntil: null })
        .where(eq(credentials.userId, user.id)),
    );

    const totp = await this.totpRow(user.id);
    if (totp?.confirmedAt) {
      const mfaToken = await this.actionToken(user.id, 'mfa_challenge', 5);
      await this.loginEvent(user.id, 'login.password', 'success', null, meta);
      return { step: { status: 'mfa_required', mfaToken } };
    }
    if (await this.mfaRequired(user.id)) {
      const secret = Totp.generateSecret();
      await this.storeTotpSecret(user.id, secret);
      const enrollmentToken = await this.actionToken(user.id, 'mfa_enrollment', 10);
      await this.loginEvent(user.id, 'login.password', 'success', 'mfa_enrollment_required', meta);
      return {
        step: {
          status: 'mfa_enrollment_required',
          enrollmentToken,
          secret,
          otpauthUri: Totp.uri(secret, user.email, ISSUER),
        },
      };
    }
    return this.startSession(user, meta);
  }

  async verifyMfa(mfaToken: string, code: string, meta: ClientMeta): Promise<AuthenticatedResult> {
    const token = await this.useActionToken(mfaToken, 'mfa_challenge', code);
    const user = await this.userById(token.userId);
    await this.checkTotp(user.id, code, true);
    await this.consumeActionToken(token.id);
    return this.startSession(user, meta, 'login.mfa');
  }

  async enrollMfa(enrollmentToken: string, code: string, meta: ClientMeta): Promise<AuthenticatedResult> {
    const token = await this.useActionToken(enrollmentToken, 'mfa_enrollment', code);
    const user = await this.userById(token.userId);
    await this.checkTotp(user.id, code, false);
    await this.db.platformTransaction((db) =>
      db.update(mfaTotp).set({ confirmedAt: new Date() }).where(eq(mfaTotp.userId, user.id)),
    );
    await this.consumeActionToken(token.id);
    await this.loginEvent(user.id, 'mfa.enrolled', 'success', null, meta);
    return this.startSession(user, meta, 'login.mfa');
  }

  /** R16-20: a sign-in completed at the organization's identity provider (MFA is the provider's, by design). */
  completeSso(user: UserRow, meta: ClientMeta, tenantId: string): Promise<AuthenticatedResult> {
    return this.startSession(user, meta, 'login.sso', { tenantId });
  }

  private async startSession(
    user: UserRow,
    meta: ClientMeta,
    event = 'login',
    sso?: { tenantId: string },
  ): Promise<AuthenticatedResult> {
    const { sessionId, refreshToken, refreshExpiresAt } = await this.sessions.create(user.id, meta, sso);
    await this.loginEvent(user.id, event, 'success', null, meta);
    const { accessToken, expiresIn } = this.tokens.issue({
      userId: user.id,
      sessionId,
      name: user.name,
      realm: 'identity',
    });
    return {
      step: { status: 'authenticated', accessToken, expiresIn, workplaces: await this.workplaces(user.id) },
      refresh: { token: refreshToken, expiresAt: refreshExpiresAt },
    };
  }

  // ---------------------------------------------------------------------------------------------- tokens

  async refresh(refreshToken: string) {
    const result = await this.sessions.refresh(refreshToken);
    if (!result.ok) {
      if (result.reason === 'reused')
        await this.loginEvent(null, 'refresh', 'failure', 'refresh_token_reuse', {});
      throw Errors.unauthenticated();
    }
    const user = await this.userById(result.session.userId);
    if (user.status !== 'active') throw Errors.unauthenticated();
    const token = await this.tokenForSession(user, result.session);
    return { ...token, refresh: { token: result.refreshToken, expiresAt: result.refreshExpiresAt } };
  }

  async logout(sessionId: string | undefined): Promise<void> {
    if (sessionId) await this.sessions.revokeWhere({ sessionIds: [sessionId] }, 'logout');
  }

  /** Re-issues a token for the session's current workplace if it is still valid; otherwise an identity token. */
  private async tokenForSession(user: UserRow, s: SessionRow) {
    const base = { userId: user.id, sessionId: s.id, name: user.name };
    const valid = (await this.workplaces(user.id)).some(
      (w) =>
        (s.realm === 'platform' && w.kind === 'platform') ||
        (s.realm === 'tenant' &&
          s.supportGrantId &&
          w.kind === 'support' &&
          w.supportGrantId === s.supportGrantId) ||
        (s.realm === 'tenant' && s.membershipId && w.kind === 'tenant' && w.membershipId === s.membershipId),
    );
    if (!valid || !s.realm) return this.tokens.issue({ ...base, realm: 'identity' });
    return this.tokens.issue({
      ...base,
      realm: s.realm as 'platform' | 'tenant',
      tenantId: s.tenantId ?? undefined,
      membershipId: s.membershipId ?? undefined,
      supportGrantId: s.supportGrantId ?? undefined,
    });
  }

  // ---------------------------------------------------------------------------------------------- workplaces

  /** Platform access, active memberships of active tenants, and active support grants (ADR-0008). */
  async workplaces(userId: string): Promise<Workplace[]> {
    const rows = await this.db.platformTransaction(async (db) => {
      await db.execute(sql`SELECT set_config('app.user_id', ${userId}, true)`);
      const [platform] = await db.select().from(platformMembers).where(eq(platformMembers.userId, userId));
      const members = await db.execute<{ membership_id: string; tenant_id: string; name: string }>(sql`
        SELECT m.id AS membership_id, m.tenant_id, t.display_name AS name
        FROM app.memberships m JOIN platform.tenants t ON t.id = m.tenant_id
        WHERE m.user_id = ${userId} AND m.status = 'active' AND t.status = 'active'
        ORDER BY t.display_name`);
      const grants =
        platform?.status === 'active'
          ? await db.execute<{ id: string; tenant_id: string; name: string; ends_at: Date }>(sql`
              SELECT g.id, g.tenant_id, t.display_name AS name, g.ends_at
              FROM app.support_access_grants g JOIN platform.tenants t ON t.id = g.tenant_id
              WHERE g.platform_user_id = ${userId} AND g.status = 'approved' AND g.starts_at <= now() AND g.ends_at > now()
                AND t.status = 'active'`)
          : { rows: [] };
      return { platform, members: members.rows, grants: grants.rows };
    });
    const out: Workplace[] = [];
    if (rows.platform?.status === 'active') {
      out.push({
        kind: 'platform',
        tenantId: null,
        name: 'Platform administration',
        membershipId: null,
        supportGrantId: null,
        roles: [PLATFORM_ROLES[rows.platform.role as PlatformRole].name],
        endsAt: null,
      });
    }
    for (const m of rows.members) {
      const roleNames = await this.db.tenantTransaction(m.tenant_id, async (db) =>
        (
          await db
            .selectDistinct({ name: roles.name })
            .from(roleAssignments)
            .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
            .where(eq(roleAssignments.membershipId, m.membership_id))
        ).map((r) => r.name),
      );
      out.push({
        kind: 'tenant',
        tenantId: m.tenant_id,
        name: m.name,
        membershipId: m.membership_id,
        supportGrantId: null,
        roles: roleNames,
        endsAt: null,
      });
    }
    for (const g of rows.grants) {
      out.push({
        kind: 'support',
        tenantId: g.tenant_id,
        name: `${g.name} (support access)`,
        membershipId: null,
        supportGrantId: g.id,
        roles: ['Support (read-only)'],
        endsAt: new Date(g.ends_at).toISOString(),
      });
    }
    return out;
  }

  async selectWorkplace(input: SelectWorkplaceInput) {
    const ctx = RequestContextStore.require();
    const user = await this.userById(ctx.userId!);
    const choice = (await this.workplaces(user.id)).find(
      (w) => w.kind === input.kind && (input.kind === 'platform' || w.tenantId === input.tenantId),
    );
    if (!choice) throw Errors.notFound('Workplace');
    if (choice.tenantId && (await this.tenantStatus.status(choice.tenantId)) !== 'active')
      throw Errors.tenantInactive();
    if (choice.kind === 'tenant')
      await this.assertSignInPolicy(choice.tenantId!, choice.membershipId!, ctx.sessionId!);
    const realm = choice.kind === 'platform' ? 'platform' : 'tenant';
    await this.sessions.setWorkplace(ctx.sessionId!, {
      realm,
      tenantId: choice.tenantId ?? undefined,
      membershipId: choice.membershipId ?? undefined,
      supportGrantId: choice.supportGrantId ?? undefined,
    });
    if (choice.tenantId) {
      ctx.actor =
        choice.kind === 'support'
          ? { type: 'platform_user', id: user.id, label: `${user.name} (support access)` }
          : { type: 'user', id: choice.membershipId, label: user.name };
      await this.db.platformTransaction(
        (db) =>
          this.audit.record(db, {
            tenantId: choice.tenantId,
            action: choice.kind === 'support' ? 'support_access.session_started' : 'auth.workplace_entered',
            resourceType: choice.kind === 'support' ? 'support_access' : 'membership',
            resourceId: choice.supportGrantId ?? choice.membershipId ?? undefined,
          }),
        choice.tenantId,
      );
    }
    return this.tokens.issue({
      userId: user.id,
      sessionId: ctx.sessionId!,
      name: user.name,
      realm,
      tenantId: choice.tenantId ?? undefined,
      membershipId: choice.membershipId ?? undefined,
      supportGrantId: choice.supportGrantId ?? undefined,
    });
  }

  /**
   * R16-20: an organization that turned password sign-in off is entered only from a single sign-on session for it,
   * except by its owners (so nobody is locked out when the identity provider fails). Not enforced while the plan has
   * SSO turned off.
   */
  private async assertSignInPolicy(tenantId: string, membershipId: string, sessionId: string): Promise<void> {
    const policy = await this.db.platformTransaction(async (db) => {
      const r = await db.execute<{
        password_sign_in: boolean;
        is_enabled: boolean;
        auth_method: string;
        sso_tenant_id: string | null;
      }>(sql`SELECT c.password_sign_in, c.is_enabled, s.auth_method, s.sso_tenant_id::text AS sso_tenant_id
               FROM platform.sso_connections c, identity.sessions s
              WHERE c.tenant_id = ${tenantId}::uuid AND s.id = ${sessionId}::uuid`);
      return r.rows[0];
    });
    if (!policy || !policy.is_enabled || policy.password_sign_in) return;
    if (policy.auth_method === 'sso' && policy.sso_tenant_id === tenantId) return;
    const allowed = await this.db.tenantTransaction(tenantId, async (db) => {
      if (!(await this.entitlements.isFeatureEnabled(db, tenantId, 'module.sso'))) return true;
      const r = await db.execute<{ owner: boolean }>(sql`
        SELECT EXISTS (SELECT 1 FROM app.role_assignments ra JOIN app.roles r ON r.id = ra.role_id
                        WHERE ra.membership_id = ${membershipId}::uuid AND r.key = ${OWNER_ROLE_KEY}) AS owner`);
      return r.rows[0]!.owner;
    });
    if (!allowed)
      throw new AppError(
        'permission-denied',
        'This organization signs in with its single sign-on. Choose "Sign in with single sign-on".',
        undefined,
        { code: 'sso_required' },
      );
  }

  async me(): Promise<Me> {
    const ctx = RequestContextStore.require();
    const user = await this.userById(ctx.userId!);
    const totp = await this.totpRow(user.id);
    const workplace =
      ctx.realm === 'identity'
        ? null
        : ((await this.workplaces(user.id)).find(
            (w) =>
              (ctx.realm === 'platform' && w.kind === 'platform') ||
              (ctx.supportGrantId && w.supportGrantId === ctx.supportGrantId) ||
              (ctx.membershipId && w.membershipId === ctx.membershipId),
          ) ?? null);
    const access = ctx.realm === 'identity' ? null : (ctx.access ??= await this.resolver.load(ctx));
    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        phone: user.phone,
        mfaEnabled: !!totp?.confirmedAt,
      },
      workplace,
      permissions: (access ? access.toJSON() : {}) as Me['permissions'],
      readOnly: !!ctx.readOnly,
      subscriptionStatus: ctx.tenantId ? await this.subscriptionStatus.status(ctx.tenantId) : null,
    };
  }

  async updateMe(input: { name?: string; phone?: string | null }) {
    const userId = RequestContextStore.requireUserId();
    await this.db.platformTransaction((db) =>
      db
        .update(users)
        .set({
          ...(input.name !== undefined && { name: input.name }),
          ...(input.phone !== undefined && { phone: input.phone }),
          updatedAt: new Date(),
          version: sql`${users.version} + 1`,
        })
        .where(eq(users.id, userId)),
    );
    return this.me();
  }

  // ---------------------------------------------------------------------------------------------- passwords

  /** Always succeeds from the caller's point of view (no account enumeration). */
  async forgotPassword(email: string, meta: ClientMeta): Promise<void> {
    await this.rateLimit.consume(
      `forgot:ip:${meta.ip ?? 'unknown'}`,
      10 * this.env.AUTH_IP_LIMIT_FACTOR,
      3600,
    );
    await this.rateLimit.consume(`forgot:email:${hashToken(email.toLowerCase())}`, 3, 3600);
    const [user] = await this.db.platformTransaction((db) =>
      db.select().from(users).where(eq(users.email, email.toLowerCase())),
    );
    if (!user || user.status !== 'active') return;
    const token = await this.actionToken(user.id, 'password_reset', 30);
    await this.mail.send(
      this.templates.passwordReset(user, `${this.env.WEB_APP_URL}/reset-password?token=${token}`),
    );
    await this.loginEvent(user.id, 'password.reset_requested', 'success', null, meta);
  }

  /** Completes a password reset or an initial password set-up (AR-03). Revokes all sessions. */
  async resetPassword(token: string, password: string, meta: ClientMeta): Promise<void> {
    await this.rateLimit.consume(
      `reset:ip:${meta.ip ?? 'unknown'}`,
      20 * this.env.AUTH_IP_LIMIT_FACTOR,
      3600,
    );
    const row = await this.findActionToken(token, ['password_reset', 'password_setup']);
    const user = await this.userById(row.userId);
    assertPasswordAllowed(password, user.email);
    await this.setPassword(user.id, password);
    await this.consumeActionToken(row.id);
    await this.sessions.revokeWhere({ userId: user.id }, 'password_reset');
    await this.loginEvent(
      user.id,
      row.purpose === 'password_setup' ? 'password.set' : 'password.reset',
      'success',
      null,
      meta,
    );
  }

  async changePassword(currentPassword: string, newPassword: string, meta: ClientMeta): Promise<void> {
    const ctx = RequestContextStore.require();
    const user = await this.userById(ctx.userId!);
    await this.assertPassword(user.id, currentPassword);
    assertPasswordAllowed(newPassword, user.email);
    await this.setPassword(user.id, newPassword);
    await this.sessions.revokeWhere({ userId: user.id, exceptSessionId: ctx.sessionId }, 'password_changed');
    await this.loginEvent(user.id, 'password.changed', 'success', null, meta);
  }

  async assertPassword(userId: string, password: string): Promise<void> {
    const [cred] = await this.db.platformTransaction((db) =>
      db.select().from(credentials).where(eq(credentials.userId, userId)),
    );
    if (!cred || !(await Passwords.verify(cred.passwordHash, password))) {
      throw Errors.validation([
        { field: 'password', code: 'incorrect', message: 'The password is incorrect.' },
      ]);
    }
  }

  async hasPassword(userId: string): Promise<boolean> {
    const [cred] = await this.db.platformTransaction((db) =>
      db.select({ id: credentials.userId }).from(credentials).where(eq(credentials.userId, userId)),
    );
    return !!cred;
  }

  async setPassword(userId: string, password: string, db?: Db): Promise<void> {
    const passwordHash = await Passwords.hash(password);
    const write = (tx: Db) =>
      tx
        .insert(credentials)
        .values({ userId, passwordHash })
        .onConflictDoUpdate({
          target: credentials.userId,
          set: { passwordHash, passwordChangedAt: new Date(), failedAttempts: 0, lockedUntil: null },
        });
    if (db) await write(db);
    else await this.db.platformTransaction(write);
  }

  // ---------------------------------------------------------------------------------------------- MFA self-service

  async totpSetup() {
    const user = await this.userById(RequestContextStore.requireUserId());
    const existing = await this.totpRow(user.id);
    if (existing?.confirmedAt) throw Errors.invalidTransition('An authenticator app is already set up.');
    const secret = Totp.generateSecret();
    await this.storeTotpSecret(user.id, secret);
    return { secret, otpauthUri: Totp.uri(secret, user.email, ISSUER) };
  }

  async totpConfirm(code: string, meta: ClientMeta) {
    const userId = RequestContextStore.requireUserId();
    const row = await this.totpRow(userId);
    if (!row || row.confirmedAt) throw Errors.invalidTransition('Start authenticator set-up first.');
    await this.checkTotp(userId, code, false);
    await this.db.platformTransaction((db) =>
      db.update(mfaTotp).set({ confirmedAt: new Date() }).where(eq(mfaTotp.userId, userId)),
    );
    await this.loginEvent(userId, 'mfa.enrolled', 'success', null, meta);
  }

  async totpDisable(password: string, meta: ClientMeta) {
    const userId = RequestContextStore.requireUserId();
    await this.assertPassword(userId, password);
    if (await this.mfaRequired(userId)) {
      throw Errors.invalidTransition('Your organization or role requires an authenticator app.');
    }
    await this.db.platformTransaction((db) => db.delete(mfaTotp).where(eq(mfaTotp.userId, userId)));
    await this.loginEvent(userId, 'mfa.disabled', 'success', null, meta);
  }

  /** AR-06: platform staff, or any active membership in a tenant that requires MFA. */
  async mfaRequired(userId: string): Promise<boolean> {
    const workplaces = await this.workplaces(userId);
    if (workplaces.some((w) => w.kind === 'platform')) return true;
    for (const w of workplaces.filter((x) => x.kind === 'tenant')) {
      const required = await this.db.tenantTransaction(w.tenantId!, (db) =>
        this.settings.value<boolean>(db, w.tenantId!, 'security.mfaRequired', {
          scopeType: 'organization',
          scopeId: w.tenantId!,
        }),
      );
      if (required) return true;
    }
    return false;
  }

  async loginHistory() {
    const userId = RequestContextStore.requireUserId();
    const rows = await this.db.platformTransaction((db) =>
      db
        .select()
        .from(loginEvents)
        .where(eq(loginEvents.userId, userId))
        .orderBy(desc(loginEvents.occurredAt))
        .limit(50),
    );
    return rows.map((r) => ({
      event: r.event,
      outcome: r.outcome as 'success' | 'failure',
      reason: r.reason,
      ip: r.ip,
      occurredAt: r.occurredAt.toISOString(),
    }));
  }

  // ---------------------------------------------------------------------------------------------- helpers

  async userById(id: string): Promise<UserRow> {
    const [user] = await this.db.platformTransaction((db) => db.select().from(users).where(eq(users.id, id)));
    if (!user) throw Errors.unauthenticated();
    return user;
  }

  private async totpRow(userId: string) {
    const [row] = await this.db.platformTransaction((db) =>
      db.select().from(mfaTotp).where(eq(mfaTotp.userId, userId)),
    );
    return row;
  }

  private async storeTotpSecret(userId: string, secret: string) {
    const secretEnc = this.cipher.encrypt(secret);
    await this.db.platformTransaction((db) =>
      db
        .insert(mfaTotp)
        .values({ userId, secretEnc })
        .onConflictDoUpdate({
          target: mfaTotp.userId,
          set: { secretEnc, confirmedAt: null, lastUsedStep: 0, createdAt: new Date() },
        }),
    );
  }

  /** Verifies a code and records its time step to prevent replay. */
  private async checkTotp(userId: string, code: string, requireConfirmed: boolean) {
    const row = await this.totpRow(userId);
    if (!row || (requireConfirmed && !row.confirmedAt)) throw Errors.unauthenticated();
    const step = Totp.verify(this.cipher.decrypt(row.secretEnc), code);
    if (step === null || step <= row.lastUsedStep) {
      throw Errors.validation([
        { field: 'code', code: 'invalid_code', message: 'The code is not valid. Try the next code.' },
      ]);
    }
    await this.db.platformTransaction((db) =>
      db.update(mfaTotp).set({ lastUsedStep: step }).where(eq(mfaTotp.userId, userId)),
    );
  }

  async actionToken(
    userId: string,
    purpose: 'password_reset' | 'mfa_challenge' | 'mfa_enrollment' | 'password_setup',
    minutes: number,
    db?: Db,
  ) {
    const token = randomToken();
    const write = async (tx: Db) => {
      // Only the newest token of a purpose stays usable.
      await tx
        .update(actionTokens)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(actionTokens.userId, userId),
            eq(actionTokens.purpose, purpose),
            isNull(actionTokens.usedAt),
          ),
        );
      await tx.insert(actionTokens).values({
        id: newId(),
        userId,
        purpose,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + minutes * 60_000),
      });
    };
    if (db) await write(db);
    else await this.db.platformTransaction(write);
    return token;
  }

  private async findActionToken(token: string, purposes: string[]) {
    const [row] = await this.db.platformTransaction((db) =>
      db
        .select()
        .from(actionTokens)
        .where(and(eq(actionTokens.tokenHash, hashToken(token)), inArray(actionTokens.purpose, purposes))),
    );
    if (!row || row.usedAt || row.expiresAt.getTime() <= Date.now()) {
      throw Errors.invalidTransition('This link or code has expired or was already used.');
    }
    return row;
  }

  /** MFA tokens allow 5 attempts. */
  private async useActionToken(token: string, purpose: string, _code: string) {
    const row = await this.findActionToken(token, [purpose]);
    if (row.attempts >= 5) throw Errors.invalidTransition('Too many attempts. Sign in again.');
    await this.db.platformTransaction((db) =>
      db
        .update(actionTokens)
        .set({ attempts: sql`${actionTokens.attempts} + 1` })
        .where(eq(actionTokens.id, row.id)),
    );
    return row;
  }

  private async consumeActionToken(id: string) {
    await this.db.platformTransaction((db) =>
      db.update(actionTokens).set({ usedAt: new Date() }).where(eq(actionTokens.id, id)),
    );
  }

  async loginEvent(
    userId: string | null,
    event: string,
    outcome: 'success' | 'failure',
    reason: string | null,
    meta: ClientMeta,
  ) {
    await this.db.platformTransaction((db) =>
      db.insert(loginEvents).values({
        id: newId(),
        userId,
        event,
        outcome,
        reason,
        ip: meta.ip ?? null,
        userAgent: meta.userAgent?.slice(0, 300) ?? null,
      }),
    );
  }
}
