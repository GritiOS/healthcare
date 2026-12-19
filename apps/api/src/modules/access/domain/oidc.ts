import { createHash, createPublicKey, KeyObject, randomBytes, verify as verifySignature } from 'node:crypto';

/** OpenID Connect pieces for single sign-on (R16-20), on Node's own crypto: discovery, PKCE and ID-token checks. */

export interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

export interface IdClaims {
  iss: string;
  sub: string;
  aud: string | string[];
  exp: number;
  iat?: number;
  nonce?: string;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
}

const b64url = (b: Buffer) => b.toString('base64url');

/** A random state or nonce. */
export const randomValue = () => b64url(randomBytes(32));

/** PKCE S256: the verifier stays on the server, the challenge goes to the provider. */
export function pkce() {
  const verifier = b64url(randomBytes(48));
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}

/** Issuers must use https, except a provider on this machine (development and tests). */
export function assertIssuer(issuer: string): void {
  const url = new URL(issuer);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))
    throw new Error('The issuer must use https.');
}

const ALGORITHMS: Record<string, { hash: string; ec?: boolean }> = {
  RS256: { hash: 'sha256' },
  RS384: { hash: 'sha384' },
  RS512: { hash: 'sha512' },
  ES256: { hash: 'sha256', ec: true },
  ES384: { hash: 'sha384', ec: true },
};

export class IdTokenError extends Error {}

/**
 * Verifies an ID token's signature with the provider's keys and its claims (issuer, audience, expiry, nonce).
 * `keys` maps key ids to JWKs; a token without a key id may use the only key.
 */
export function verifyIdToken(
  token: string,
  opts: {
    keys: { kid?: string; kty: string }[];
    issuer: string;
    clientId: string;
    nonce: string;
    now?: number;
  },
): IdClaims {
  const parts = token.split('.');
  if (parts.length !== 3) throw new IdTokenError('Malformed ID token');
  const [h, p, s] = parts as [string, string, string];
  let header: { alg?: string; kid?: string };
  let claims: IdClaims;
  try {
    header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  } catch {
    throw new IdTokenError('Malformed ID token');
  }
  const alg = ALGORITHMS[header.alg ?? ''];
  if (!alg) throw new IdTokenError(`Unsupported signing algorithm ${header.alg}`);
  const jwk = header.kid
    ? opts.keys.find((k) => k.kid === header.kid)
    : opts.keys.length === 1
      ? opts.keys[0]
      : undefined;
  if (!jwk) throw new IdTokenError('Unknown signing key');
  let key: KeyObject;
  try {
    key = createPublicKey({ key: jwk as never, format: 'jwk' });
  } catch {
    throw new IdTokenError('Unusable signing key');
  }
  const ok = verifySignature(
    alg.hash,
    Buffer.from(`${h}.${p}`),
    alg.ec ? { key, dsaEncoding: 'ieee-p1363' } : key,
    Buffer.from(s, 'base64url'),
  );
  if (!ok) throw new IdTokenError('Bad ID token signature');
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== opts.issuer) throw new IdTokenError('ID token from another issuer');
  if (!audiences.includes(opts.clientId)) throw new IdTokenError('ID token for another client');
  if (typeof claims.exp !== 'number' || claims.exp < now - 60) throw new IdTokenError('ID token has expired');
  if (claims.iat && claims.iat > now + 300) throw new IdTokenError('ID token issued in the future');
  if (claims.nonce !== opts.nonce) throw new IdTokenError('ID token nonce does not match');
  return claims;
}
