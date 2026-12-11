import { createHmac } from 'node:crypto';
import { safeEqual } from './tokens';

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
const HEADER = b64({ alg: 'HS256', typ: 'JWT' });

export interface JwtClaims {
  sub: string;
  sid: string;
  iat: number;
  exp: number;
  iss: string;
  aud: string;
  [key: string]: unknown;
}

/** Minimal HS256 JWT (no algorithm negotiation: only HS256 is accepted). */
export const Jwt = {
  sign(claims: JwtClaims, secret: string): string {
    const body = `${HEADER}.${b64(claims)}`;
    return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
  },

  verify(
    token: string,
    secret: string,
    expect: { iss: string; aud: string; now?: number },
  ): JwtClaims | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, payload, signature] = parts as [string, string, string];
    if (header !== HEADER) return null;
    const expected = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
    if (!safeEqual(expected, signature)) return null;
    let claims: JwtClaims;
    try {
      claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as JwtClaims;
    } catch {
      return null;
    }
    const now = expect.now ?? Math.floor(Date.now() / 1000);
    if (typeof claims.exp !== 'number' || claims.exp <= now) return null;
    if (claims.iss !== expect.iss || claims.aud !== expect.aud) return null;
    if (typeof claims.sub !== 'string' || typeof claims.sid !== 'string') return null;
    return claims;
  },
};
