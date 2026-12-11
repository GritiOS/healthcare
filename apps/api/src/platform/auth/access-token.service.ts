import { Inject, Injectable } from '@nestjs/common';
import { ENV, Env } from '../config/env';
import { Jwt } from '../crypto/jwt';

export const ACCESS_TOKEN_TTL_SECONDS = 600;
const ISS = 'hms';
const AUD = 'hms-api';

export interface AccessClaims {
  userId: string;
  sessionId: string;
  name: string;
  realm: 'identity' | 'platform' | 'tenant';
  tenantId?: string;
  membershipId?: string;
  supportGrantId?: string;
}

/** Short-lived access tokens (AR-04). Permissions are not embedded, so revocation and role changes are immediate. */
@Injectable()
export class AccessTokenService {
  constructor(@Inject(ENV) private readonly env: Env) {}

  issue(c: AccessClaims): { accessToken: string; expiresIn: number } {
    const iat = Math.floor(Date.now() / 1000);
    const accessToken = Jwt.sign(
      {
        sub: c.userId,
        sid: c.sessionId,
        iat,
        exp: iat + ACCESS_TOKEN_TTL_SECONDS,
        iss: ISS,
        aud: AUD,
        name: c.name,
        realm: c.realm,
        ...(c.tenantId ? { tid: c.tenantId } : {}),
        ...(c.membershipId ? { mid: c.membershipId } : {}),
        ...(c.supportGrantId ? { sg: c.supportGrantId } : {}),
      },
      this.env.JWT_SECRET,
    );
    return { accessToken, expiresIn: ACCESS_TOKEN_TTL_SECONDS };
  }

  verify(token: string): AccessClaims | null {
    const c = Jwt.verify(token, this.env.JWT_SECRET, { iss: ISS, aud: AUD });
    if (!c) return null;
    const realm = c.realm;
    if (realm !== 'identity' && realm !== 'platform' && realm !== 'tenant') return null;
    if (
      realm === 'tenant' &&
      (typeof c.tid !== 'string' || (typeof c.mid !== 'string' && typeof c.sg !== 'string'))
    )
      return null;
    return {
      userId: c.sub,
      sessionId: c.sid,
      name: typeof c.name === 'string' ? c.name : '',
      realm,
      tenantId: typeof c.tid === 'string' ? c.tid : undefined,
      membershipId: typeof c.mid === 'string' ? c.mid : undefined,
      supportGrantId: typeof c.sg === 'string' ? c.sg : undefined,
    };
  }
}
