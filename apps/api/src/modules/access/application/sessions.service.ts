import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { SessionRevocations } from '../../../platform/auth';
import { hashToken, randomToken } from '../../../platform/crypto';
import { DatabaseService, newId } from '../../../platform/database';
import { refreshTokens, sessions } from '../infrastructure/schema';

export const SESSION_ABSOLUTE_MS = 12 * 3600 * 1000;
export const SESSION_IDLE_MS = 30 * 60 * 1000;

export interface SessionRow {
  id: string;
  userId: string;
  realm: string | null;
  tenantId: string | null;
  membershipId: string | null;
  supportGrantId: string | null;
  expiresAt: Date;
}

export type RefreshResult =
  | { ok: true; session: SessionRow; refreshToken: string; refreshExpiresAt: Date }
  | { ok: false; reason: 'invalid' | 'expired' | 'reused' };

/** Sessions and rotating refresh tokens (AR-04, AR-05). Runs as platform_user. */
@Injectable()
export class SessionsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly revocations: SessionRevocations,
  ) {}

  async create(userId: string, meta: { ip?: string; userAgent?: string }, sso?: { tenantId: string }) {
    const now = Date.now();
    const id = newId();
    const expiresAt = new Date(now + SESSION_ABSOLUTE_MS);
    const refreshToken = randomToken();
    const refreshExpiresAt = new Date(Math.min(now + SESSION_IDLE_MS, expiresAt.getTime()));
    await this.db.platformTransaction(async (db) => {
      await db.insert(sessions).values({
        id,
        userId,
        expiresAt,
        ip: meta.ip ?? null,
        userAgent: meta.userAgent ?? null,
        authMethod: sso ? 'sso' : 'password',
        ssoTenantId: sso?.tenantId ?? null,
      });
      await db.insert(refreshTokens).values({
        id: newId(),
        sessionId: id,
        tokenHash: hashToken(refreshToken),
        expiresAt: refreshExpiresAt,
      });
    });
    return { sessionId: id, refreshToken, refreshExpiresAt };
  }

  /** Rotates a refresh token. Reuse of an already-used token revokes the whole session (theft signal). */
  async refresh(token: string): Promise<RefreshResult> {
    const result = await this.db.platformTransaction(async (db): Promise<RefreshResult> => {
      const [rt] = await db
        .select()
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, hashToken(token)))
        .for('update');
      if (!rt) return { ok: false, reason: 'invalid' };
      const [s] = await db.select().from(sessions).where(eq(sessions.id, rt.sessionId)).for('update');
      if (!s || s.revokedAt) return { ok: false, reason: 'invalid' };
      const now = Date.now();
      if (rt.usedAt) {
        await db
          .update(sessions)
          .set({ revokedAt: new Date(), revokeReason: 'refresh_reuse' })
          .where(eq(sessions.id, s.id));
        return { ok: false, reason: 'reused' };
      }
      if (rt.expiresAt.getTime() <= now || s.expiresAt.getTime() <= now)
        return { ok: false, reason: 'expired' };
      await db.update(refreshTokens).set({ usedAt: new Date() }).where(eq(refreshTokens.id, rt.id));
      const refreshToken = randomToken();
      const refreshExpiresAt = new Date(Math.min(now + SESSION_IDLE_MS, s.expiresAt.getTime()));
      await db.insert(refreshTokens).values({
        id: newId(),
        sessionId: s.id,
        tokenHash: hashToken(refreshToken),
        expiresAt: refreshExpiresAt,
      });
      await db.update(sessions).set({ lastSeenAt: new Date() }).where(eq(sessions.id, s.id));
      return { ok: true, session: s, refreshToken, refreshExpiresAt };
    });
    if (!result.ok && result.reason === 'reused') {
      const [rt] = await this.db.platformTransaction((db) =>
        db
          .select({ sessionId: refreshTokens.sessionId })
          .from(refreshTokens)
          .where(eq(refreshTokens.tokenHash, hashToken(token))),
      );
      if (rt) await this.revocations.revoke([rt.sessionId]);
    }
    return result;
  }

  async get(sessionId: string): Promise<SessionRow | undefined> {
    const [s] = await this.db.platformTransaction((db) =>
      db.select().from(sessions).where(eq(sessions.id, sessionId)),
    );
    return s;
  }

  async findByRefreshToken(token: string): Promise<string | undefined> {
    const [rt] = await this.db.platformTransaction((db) =>
      db
        .select({ sessionId: refreshTokens.sessionId })
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, hashToken(token))),
    );
    return rt?.sessionId;
  }

  async setWorkplace(
    sessionId: string,
    w: { realm: 'platform' | 'tenant'; tenantId?: string; membershipId?: string; supportGrantId?: string },
  ): Promise<void> {
    await this.db.platformTransaction((db) =>
      db
        .update(sessions)
        .set({
          realm: w.realm,
          tenantId: w.tenantId ?? null,
          membershipId: w.membershipId ?? null,
          supportGrantId: w.supportGrantId ?? null,
          lastSeenAt: new Date(),
        })
        .where(eq(sessions.id, sessionId)),
    );
  }

  async list(userId: string) {
    return this.db.platformTransaction((db) =>
      db
        .select()
        .from(sessions)
        .where(
          and(eq(sessions.userId, userId), isNull(sessions.revokedAt), sql`${sessions.expiresAt} > now()`),
        )
        .orderBy(desc(sessions.lastSeenAt)),
    );
  }

  /** Revokes matching active sessions in the database and in the request-time revocation list. */
  async revokeWhere(
    where: {
      userId?: string;
      sessionIds?: string[];
      membershipId?: string;
      supportGrantId?: string;
      realm?: string;
      exceptSessionId?: string;
    },
    reason: string,
  ): Promise<number> {
    const ids = await this.db.platformTransaction(async (db) => {
      const conditions = [isNull(sessions.revokedAt)];
      if (where.userId) conditions.push(eq(sessions.userId, where.userId));
      if (where.sessionIds)
        conditions.push(
          inArray(
            sessions.id,
            where.sessionIds.length ? where.sessionIds : ['00000000-0000-0000-0000-000000000000'],
          ),
        );
      if (where.membershipId) conditions.push(eq(sessions.membershipId, where.membershipId));
      if (where.supportGrantId) conditions.push(eq(sessions.supportGrantId, where.supportGrantId));
      if (where.realm) conditions.push(eq(sessions.realm, where.realm));
      if (where.exceptSessionId) conditions.push(sql`${sessions.id} <> ${where.exceptSessionId}`);
      const rows = await db
        .update(sessions)
        .set({ revokedAt: new Date(), revokeReason: reason })
        .where(and(...conditions))
        .returning({ id: sessions.id });
      return rows.map((r) => r.id);
    });
    await this.revocations.revoke(ids);
    return ids.length;
  }
}
