import { Inject, Injectable } from '@nestjs/common';
import type { AcceptInvitationInput } from '@hms/contracts';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { ENV, Env } from '../../../platform/config';
import { RequestContextStore } from '../../../platform/context';
import { hashToken } from '../../../platform/crypto';
import { DatabaseService, Db } from '../../../platform/database';
import { OutboxService } from '../../../platform/events';
import { Errors, RateLimitService } from '../../../platform/http';
import { assertPasswordAllowed } from '../domain/password-policy';
import { credentials, invitations, memberships, users } from '../infrastructure/schema';
import { AccessCache } from './access-cache';
import { AuthService, ClientMeta } from './auth.service';
import { MembersService } from './members.service';

interface InvitationContext {
  invitationId: string;
  tenantId: string;
  membershipId: string;
  expiresAt: Date;
  user: typeof users.$inferSelect;
  hasPassword: boolean;
  organizationName: string;
  membershipStatus: string;
}

/** Public invitation inspection and acceptance (AR-03). Runs as platform_user with a token-bound look-up. */
@Injectable()
export class InvitationsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
    private readonly members: MembersService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly rateLimit: RateLimitService,
    private readonly cache: AccessCache,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async inspect(token: string, meta: ClientMeta) {
    await this.rateLimit.consume(
      `invite:ip:${meta.ip ?? 'unknown'}`,
      30 * this.env.AUTH_IP_LIMIT_FACTOR,
      3600,
    );
    const c = await this.db.platformTransaction((db) => this.load(db, token));
    return {
      organizationName: c.organizationName,
      email: c.user.email,
      existingAccount: c.hasPassword,
      expiresAt: c.expiresAt.toISOString(),
    };
  }

  /** New identities set a name and password; existing identities confirm with their current password. */
  async accept(
    input: AcceptInvitationInput,
    meta: ClientMeta,
  ): Promise<{ status: 'accepted'; organizationName: string }> {
    await this.rateLimit.consume(
      `invite:ip:${meta.ip ?? 'unknown'}`,
      30 * this.env.AUTH_IP_LIMIT_FACTOR,
      3600,
    );
    const preview = await this.db.platformTransaction((db) => this.load(db, input.token));
    if (preview.hasPassword) await this.auth.assertPassword(preview.user.id, input.password);
    else assertPasswordAllowed(input.password, preview.user.email);

    await this.db.platformTransaction(async (db) => {
      const c = await this.load(db, input.token);
      await db.execute(sql`SELECT set_config('app.tenant_id', ${c.tenantId}, true)`);
      const ctx = RequestContextStore.get();
      if (ctx) ctx.actor = { type: 'user', id: c.membershipId, label: input.name ?? c.user.name };
      const [m] = await db.select().from(memberships).where(eq(memberships.id, c.membershipId)).for('update');
      if (m?.status !== 'invited')
        throw Errors.invalidTransition('This invitation can no longer be accepted.');
      await this.members.assertLimit(db, c.tenantId, m.isPrescriber);
      if (!c.hasPassword) {
        const [existing] = await db
          .select({ id: credentials.userId })
          .from(credentials)
          .where(eq(credentials.userId, c.user.id));
        if (existing) throw Errors.invalidTransition('This account already has a password; sign in instead.');
        await this.auth.setPassword(c.user.id, input.password, db);
        if (input.name)
          await db
            .update(users)
            .set({ name: input.name, updatedAt: new Date() })
            .where(eq(users.id, c.user.id));
      }
      await db
        .update(memberships)
        .set({
          status: 'active',
          joinedAt: new Date(),
          version: sql`${memberships.version} + 1`,
          updatedAt: new Date(),
          updatedBy: c.membershipId,
        })
        .where(eq(memberships.id, c.membershipId));
      await db.update(invitations).set({ acceptedAt: new Date() }).where(eq(invitations.id, c.invitationId));
      await this.audit.record(db, {
        tenantId: c.tenantId,
        action: 'user.invitation_accepted',
        resourceType: 'membership',
        resourceId: c.membershipId,
      });
      await this.outbox.add(db, {
        tenantId: c.tenantId,
        type: 'user.activated',
        aggregateType: 'membership',
        aggregateId: c.membershipId,
        payload: { membershipId: c.membershipId },
      });
    });
    await this.cache.bump(preview.tenantId);
    await this.auth.loginEvent(preview.user.id, 'invitation.accepted', 'success', null, meta);
    return { status: 'accepted', organizationName: preview.organizationName };
  }

  private async load(db: Db, token: string): Promise<InvitationContext> {
    await db.execute(sql`SELECT set_config('app.lookup_token', ${hashToken(token)}, true)`);
    const [inv] = await db
      .select()
      .from(invitations)
      .where(
        and(
          eq(invitations.tokenHash, hashToken(token)),
          isNull(invitations.acceptedAt),
          isNull(invitations.revokedAt),
        ),
      );
    if (!inv || inv.expiresAt.getTime() <= Date.now()) {
      throw Errors.invalidTransition(
        'This invitation is invalid or has expired. Ask your administrator to send a new one.',
      );
    }
    await db.execute(sql`SELECT set_config('app.tenant_id', ${inv.tenantId}, true)`);
    const rows = await db.execute<{
      user_id: string;
      status: string;
      org: string;
      tenant_status: string;
    }>(sql`
      SELECT m.user_id, m.status, o.display_name AS org, t.status AS tenant_status
      FROM app.memberships m JOIN app.organizations o ON o.id = m.tenant_id JOIN platform.tenants t ON t.id = m.tenant_id
      WHERE m.id = ${inv.membershipId}`);
    const row = rows.rows[0];
    if (!row || row.tenant_status !== 'active')
      throw Errors.invalidTransition('This invitation can no longer be accepted.');
    const [user] = await db.select().from(users).where(eq(users.id, row.user_id));
    const [cred] = await db
      .select({ id: credentials.userId })
      .from(credentials)
      .where(eq(credentials.userId, row.user_id));
    return {
      invitationId: inv.id,
      tenantId: inv.tenantId,
      membershipId: inv.membershipId,
      expiresAt: inv.expiresAt,
      user: user!,
      hasPassword: !!cred,
      organizationName: row.org,
      membershipStatus: row.status,
    };
  }
}
