import { Inject, Injectable } from '@nestjs/common';
import type { InvitePlatformUserInput } from '@hms/contracts';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { ENV, Env } from '../../../platform/config';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { MailService } from '../../../platform/mail';
import { credentials, mfaTotp, platformMembers, users } from '../infrastructure/schema';
import { AuthService } from './auth.service';
import { MailTemplates } from './mail-templates';
import { SessionsService } from './sessions.service';
import { AccessCache } from './access-cache';

/** Super Admin and SaaS Support Admin accounts (platform realm). */
@Injectable()
export class PlatformUsersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly templates: MailTemplates,
    private readonly cache: AccessCache,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async list() {
    return this.db.platformTransaction(async (db) => {
      const rows = await db
        .select({ m: platformMembers, u: users, mfa: mfaTotp.confirmedAt })
        .from(platformMembers)
        .innerJoin(users, eq(users.id, platformMembers.userId))
        .leftJoin(mfaTotp, eq(mfaTotp.userId, users.id))
        .orderBy(asc(users.name));
      return rows.map((r) => this.toPublic(r.m, r.u, !!r.mfa));
    });
  }

  /** Invites a platform user. Returns the password set-up link only to the CLI (bootstrap of the first admin). */
  async invite(input: InvitePlatformUserInput, opts: { returnLink?: boolean } = {}) {
    const result = await this.db.platformTransaction(async (db) => {
      const userId = (
        await db.execute<{ id: string }>(
          sql`SELECT identity.ensure_user(${input.email}, ${input.name}) AS id`,
        )
      ).rows[0]!.id;
      const [existing] = await db.select().from(platformMembers).where(eq(platformMembers.userId, userId));
      if (existing) throw Errors.conflict('This person already has platform access.');
      await db.insert(platformMembers).values({ userId, role: input.role });
      const [cred] = await db
        .select({ id: credentials.userId })
        .from(credentials)
        .where(eq(credentials.userId, userId));
      const token = cred ? null : await this.auth.actionToken(userId, 'password_setup', 72 * 60, db);
      await this.audit.record(db, {
        tenantId: null,
        action: 'platform_user.invited',
        resourceType: 'platform_user',
        resourceId: userId,
        changes: { role: input.role },
      });
      return { userId, token };
    });
    const link = result.token ? `${this.env.ADMIN_APP_URL}/set-password?token=${result.token}` : null;
    await this.mail.send(this.templates.platformAccess({ email: input.email, name: input.name }, link));
    const [user] = await this.listOne(result.userId);
    return { user: user!, ...(opts.returnLink ? { link } : {}) };
  }

  async update(
    userId: string,
    input: { role?: 'super_admin' | 'support_admin'; status?: 'active' | 'suspended' },
    expectedVersion: number,
  ) {
    if (userId === RequestContextStore.requireUserId())
      throw Errors.invalidTransition('You cannot change your own platform access.');
    await this.db.platformTransaction(async (db) => {
      const [before] = await db
        .select()
        .from(platformMembers)
        .where(eq(platformMembers.userId, userId))
        .for('update');
      if (!before) throw Errors.notFound('Platform user');
      const demotes = (input.role && input.role !== 'super_admin') || input.status === 'suspended';
      if (before.role === 'super_admin' && before.status === 'active' && demotes)
        await this.assertAnotherSuperAdmin(db, userId);
      const [row] = await db
        .update(platformMembers)
        .set({ ...input, updatedAt: new Date(), version: sql`${platformMembers.version} + 1` })
        .where(and(eq(platformMembers.userId, userId), eq(platformMembers.version, expectedVersion)))
        .returning();
      if (!row) throw Errors.versionMismatch();
      await this.audit.record(db, {
        tenantId: null,
        action: 'platform_user.updated',
        resourceType: 'platform_user',
        resourceId: userId,
        changes: {
          role: { from: before.role, to: row.role },
          status: { from: before.status, to: row.status },
        },
      });
    });
    await this.cache.del(`access-platform:${userId}`);
    if (input.status === 'suspended')
      await this.sessions.revokeWhere({ userId, realm: 'platform' }, 'platform_access_suspended');
    const [user] = await this.listOne(userId);
    return user!;
  }

  private async assertAnotherSuperAdmin(db: Db, userId: string) {
    const rows = await db
      .select({ id: platformMembers.userId })
      .from(platformMembers)
      .where(and(eq(platformMembers.role, 'super_admin'), eq(platformMembers.status, 'active')));
    if (!rows.some((r) => r.id !== userId))
      throw Errors.invalidTransition('The platform must keep at least one active Super Admin.');
  }

  private async listOne(userId: string) {
    return (await this.list()).filter((u) => u.userId === userId);
  }

  private toPublic(
    m: typeof platformMembers.$inferSelect,
    u: typeof users.$inferSelect,
    mfaEnabled: boolean,
  ) {
    return {
      userId: u.id,
      email: u.email,
      name: u.name,
      role: m.role as 'super_admin' | 'support_admin',
      status: m.status as 'active' | 'suspended',
      mfaEnabled,
      createdAt: m.createdAt.toISOString(),
      version: m.version,
    };
  }
}
