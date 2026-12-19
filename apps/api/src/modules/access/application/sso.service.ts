import { Inject, Injectable } from '@nestjs/common';
import type { SsoConnection, SsoConnectionInput, SsoStartResult } from '@hms/contracts';
import { eq, sql } from 'drizzle-orm';
import type Redis from 'ioredis';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { ENV, Env } from '../../../platform/config';
import { RequestContextStore } from '../../../platform/context';
import { FieldCipher } from '../../../platform/crypto';
import { DatabaseService } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { AppError, Errors } from '../../../platform/http';
import { REDIS } from '../../../platform/redis';
import { assertIssuer, Discovery, IdTokenError, pkce, randomValue, verifyIdToken } from '../domain/oidc';
import { SsoConnectionRow, ssoConnections, users } from '../infrastructure/schema';
import { AuthService, ClientMeta } from './auth.service';

const STATE_SECONDS = 600;
const CACHE_MS = 60 * 60 * 1000;
type Jwk = { kid?: string; kty: string };
interface Pending {
  tenantId: string;
  verifier: string;
  nonce: string;
}

/**
 * R16-20 single sign-on with the organization's OpenID Connect provider (authorization code with PKCE). EN-01: SSO
 * never creates an organization, an account or a role; the provider's verified email must belong to an active member
 * of the organization, and its domain to the organization's list.
 */
@Injectable()
export class SsoService {
  private readonly cipher: FieldCipher;
  private readonly discoveries = new Map<string, { at: number; doc: Discovery }>();
  private readonly keySets = new Map<string, { at: number; keys: Jwk[] }>();

  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly entitlements: EntitlementService,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.cipher = new FieldCipher(Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64'));
  }

  /** The address to register at the identity provider: the staff app's callback page. */
  redirectUri(): string {
    return `${this.env.WEB_APP_URL.replace(/\/$/, '')}/sso/callback`;
  }

  private describe(r: SsoConnectionRow): SsoConnection {
    return {
      issuer: r.issuer,
      clientId: r.clientId,
      hasSecret: !!r.clientSecretEnc,
      domains: r.domains,
      passwordSignIn: r.passwordSignIn,
      isEnabled: r.isEnabled,
      redirectUri: this.redirectUri(),
      version: r.version,
    };
  }

  // ------------------------------------------------------------------------------------------------ provider calls
  private async discover(issuer: string): Promise<Discovery> {
    const hit = this.discoveries.get(issuer);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.doc;
    const res = await fetch(`${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Discovery answered ${res.status}`);
    const doc = (await res.json()) as Discovery;
    if (!doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri || !doc.issuer)
      throw new Error('Discovery document is incomplete');
    this.discoveries.set(issuer, { at: Date.now(), doc });
    return doc;
  }

  private async keys(uri: string, refresh = false): Promise<Jwk[]> {
    const hit = this.keySets.get(uri);
    if (hit && !refresh && Date.now() - hit.at < CACHE_MS) return hit.keys;
    const res = await fetch(uri, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Key set answered ${res.status}`);
    const keys = ((await res.json()) as { keys?: Jwk[] }).keys ?? [];
    this.keySets.set(uri, { at: Date.now(), keys });
    return keys;
  }

  // ------------------------------------------------------------------------------------------------ set-up
  async get(tenantId: string) {
    this.access.assertOrganization('sso:manage');
    const [row] = await this.db.platformTransaction((db) =>
      db.select().from(ssoConnections).where(eq(ssoConnections.tenantId, tenantId)),
    );
    return { connection: row ? this.describe(row) : null, redirectUri: this.redirectUri() };
  }

  async put(tenantId: string, input: SsoConnectionInput) {
    this.access.assertOrganization('sso:manage');
    try {
      assertIssuer(input.issuer);
      await this.discover(input.issuer);
    } catch (e) {
      throw Errors.validation([
        {
          field: 'issuer',
          code: 'unreachable',
          message: `The issuer could not be used: ${(e as Error).message}`,
        },
      ]);
    }
    const domains = [...new Set(input.domains)];
    const actor = RequestContextStore.get()?.actor?.id ?? null;
    const saved = await this.db.platformTransaction(async (db) => {
      // A domain belongs to one organization, so sign-in never sends staff to another organization's provider.
      const taken = await db.execute<{ domain: string }>(sql`
        SELECT DISTINCT d AS domain FROM platform.sso_connections c, unnest(c.domains) d
         WHERE c.tenant_id <> ${tenantId}::uuid AND d = ANY(${`{${domains.join(',')}}`}::text[])`);
      if (taken.rows.length)
        throw Errors.conflict(
          `Another organization already signs in with ${taken.rows.map((r) => r.domain).join(', ')}.`,
          {
            code: 'domain_taken',
          },
        );
      const [before] = await db
        .select()
        .from(ssoConnections)
        .where(eq(ssoConnections.tenantId, tenantId))
        .for('update');
      if (!before && !input.clientSecret)
        throw Errors.validation([
          { field: 'clientSecret', code: 'required', message: 'Enter the client secret.' },
        ]);
      const secret = input.clientSecret ? this.cipher.encrypt(input.clientSecret) : before!.clientSecretEnc;
      const values = {
        issuer: input.issuer.replace(/\/$/, ''),
        clientId: input.clientId,
        clientSecretEnc: secret,
        domains,
        passwordSignIn: input.passwordSignIn,
        isEnabled: input.isEnabled,
        updatedAt: new Date(),
        updatedBy: actor,
      };
      const [row] = before
        ? await db
            .update(ssoConnections)
            .set({ ...values, version: before.version + 1 })
            .where(eq(ssoConnections.tenantId, tenantId))
            .returning()
        : await db
            .insert(ssoConnections)
            .values({ tenantId, ...values, createdBy: actor })
            .returning();
      return row!;
    });
    await this.db.tenantTransaction(tenantId, (db) =>
      this.audit.record(db, {
        tenantId,
        action: 'sso_connection.saved',
        resourceType: 'sso_connection',
        resourceId: tenantId,
        changes: {
          issuer: saved.issuer,
          domains,
          passwordSignIn: saved.passwordSignIn,
          isEnabled: saved.isEnabled,
          secretChanged: !!input.clientSecret,
        },
      }),
    );
    return { connection: this.describe(saved), redirectUri: this.redirectUri() };
  }

  // ------------------------------------------------------------------------------------------------ sign-in
  private async enabled(tenantId: string) {
    return this.db.tenantTransaction(tenantId, (db) =>
      this.entitlements.isFeatureEnabled(db, tenantId, 'module.sso'),
    );
  }

  async start(input: { email: string; tenantId?: string }): Promise<SsoStartResult> {
    const domain = input.email.split('@')[1]!.toLowerCase();
    const rows = await this.db.platformTransaction((db) =>
      db.execute<{ tenant_id: string; issuer: string; client_id: string; name: string }>(sql`
        SELECT c.tenant_id::text, c.issuer, c.client_id, t.display_name AS name
          FROM platform.sso_connections c JOIN platform.tenants t ON t.id = c.tenant_id
         WHERE c.is_enabled AND t.status = 'active' AND ${domain} = ANY(c.domains)
         ORDER BY t.display_name`),
    );
    const usable = [];
    for (const r of rows.rows)
      if ((!input.tenantId || r.tenant_id === input.tenantId) && (await this.enabled(r.tenant_id)))
        usable.push(r);
    if (!usable.length) throw Errors.notFound('Single sign-on for this email');
    const organizations = usable.map((r) => ({ id: r.tenant_id, name: r.name }));
    if (usable.length > 1) return { redirectUrl: null, organizations };
    const c = usable[0]!;
    let doc: Discovery;
    try {
      doc = await this.discover(c.issuer);
    } catch {
      throw Errors.badRequest("Your organization's identity provider could not be reached. Try again later.");
    }
    const state = randomValue();
    const nonce = randomValue();
    const { verifier, challenge } = pkce();
    const pending: Pending = { tenantId: c.tenant_id, verifier, nonce };
    await this.redis.set(`sso:state:${state}`, JSON.stringify(pending), 'EX', STATE_SECONDS);
    const url = new URL(doc.authorization_endpoint);
    for (const [k, v] of Object.entries({
      response_type: 'code',
      client_id: c.client_id,
      redirect_uri: this.redirectUri(),
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      login_hint: input.email,
    }))
      url.searchParams.set(k, v);
    return { redirectUrl: url.toString(), organizations };
  }

  async callback(input: { code: string; state: string }, meta: ClientMeta) {
    const key = `sso:state:${input.state}`;
    const raw = await this.redis.get(key);
    await this.redis.del(key);
    if (!raw) throw new AppError('unauthenticated', 'This sign-in has expired. Start again.');
    const pending = JSON.parse(raw) as Pending;
    const fail = async (reason: string, message: string) => {
      await this.auth.loginEvent(null, 'login.sso', 'failure', reason, meta);
      return new AppError('unauthenticated', message);
    };
    const [c] = await this.db.platformTransaction((db) =>
      db.select().from(ssoConnections).where(eq(ssoConnections.tenantId, pending.tenantId)),
    );
    if (!c || !c.isEnabled || !(await this.enabled(c.tenantId)))
      throw await fail('sso_disabled', 'Single sign-on is not available for this organization.');
    let email: string;
    try {
      const doc = await this.discover(c.issuer);
      const res = await fetch(doc.token_endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
          authorization: `Basic ${Buffer.from(
            `${encodeURIComponent(c.clientId)}:${encodeURIComponent(this.cipher.decrypt(c.clientSecretEnc))}`,
          ).toString('base64')}`,
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: input.code,
          redirect_uri: this.redirectUri(),
          code_verifier: pending.verifier,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new IdTokenError(`Token endpoint answered ${res.status}`);
      const token = ((await res.json()) as { id_token?: string }).id_token;
      if (!token) throw new IdTokenError('No ID token');
      const check = async (refresh: boolean) =>
        verifyIdToken(token, {
          keys: await this.keys(doc.jwks_uri, refresh),
          issuer: doc.issuer,
          clientId: c.clientId,
          nonce: pending.nonce,
        });
      let claims;
      try {
        claims = await check(false);
      } catch (e) {
        // The provider may have rotated its keys since they were cached.
        if (!(e instanceof IdTokenError) || !/Unknown signing key/.test(e.message)) throw e;
        claims = await check(true);
      }
      if (!claims.email || claims.email_verified === false || claims.email_verified === 'false')
        throw new IdTokenError('The identity provider did not confirm an email address');
      email = claims.email.toLowerCase();
    } catch (e) {
      throw await fail('sso_token_rejected', `Single sign-on failed: ${(e as Error).message}.`);
    }
    if (!c.domains.includes(email.split('@')[1] ?? ''))
      throw await fail('sso_domain', 'This email domain does not sign in to this organization.');
    const [user] = await this.db.platformTransaction((db) =>
      db.select().from(users).where(eq(users.email, email)),
    );
    const member =
      user?.status === 'active' &&
      (await this.auth.workplaces(user.id)).some((w) => w.kind === 'tenant' && w.tenantId === c.tenantId);
    if (!user || !member)
      throw await fail(
        'sso_no_membership',
        'There is no active account for this email in the organization. Ask an administrator to invite you.',
      );
    return this.auth.completeSso(user, meta, c.tenantId);
  }
}
