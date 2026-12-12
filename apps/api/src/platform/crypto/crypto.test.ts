import { describe, expect, it } from 'vitest';
import { Jwt } from './jwt';
import { FieldCipher, hashToken, randomToken } from './tokens';
import { base32Decode, base32Encode, Totp } from './totp';

describe('TOTP (RFC 6238 test vector)', () => {
  // RFC 6238 Appendix B: secret "12345678901234567890", SHA-1, T = 59 s → 94287082 (8 digits) → 287082 (6 digits).
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  it('matches the RFC vector', () => {
    expect(Totp.codeAt(secret, Math.floor(59 / 30))).toBe('287082');
    expect(Totp.codeAt(secret, Math.floor(1111111109 / 30))).toBe('081804');
  });
  it('accepts one step of drift only', () => {
    const now = 1_700_000_000_000;
    const step = Totp.currentStep(now);
    expect(Totp.verify(secret, Totp.codeAt(secret, step - 1), now)).toBe(step - 1);
    expect(Totp.verify(secret, Totp.codeAt(secret, step + 2), now)).toBeNull();
  });
  it('round-trips base32', () => {
    const buf = Buffer.from('hello world!');
    expect(base32Decode(base32Encode(buf)).equals(buf)).toBe(true);
  });
});

describe('JWT', () => {
  const secret = 's'.repeat(32);
  const claims = { sub: 'u', sid: 's', iat: 1, exp: 2_000_000_000, iss: 'hms', aud: 'hms-api' };
  it('verifies its own tokens', () => {
    expect(
      Jwt.verify(Jwt.sign(claims, secret), secret, { iss: 'hms', aud: 'hms-api', now: 10 }),
    ).toMatchObject({ sub: 'u' });
  });
  it('rejects tampering, expiry, wrong audience and other algorithms', () => {
    const t = Jwt.sign(claims, secret);
    const [h, p, s] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ ...claims, sub: 'admin' })).toString('base64url');
    expect(Jwt.verify(`${h}.${forged}.${s}`, secret, { iss: 'hms', aud: 'hms-api', now: 10 })).toBeNull();
    expect(Jwt.verify(t, secret, { iss: 'hms', aud: 'hms-api', now: 2_000_000_001 })).toBeNull();
    expect(Jwt.verify(t, secret, { iss: 'hms', aud: 'other', now: 10 })).toBeNull();
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${p}.`;
    expect(Jwt.verify(none, secret, { iss: 'hms', aud: 'hms-api', now: 10 })).toBeNull();
    expect(Jwt.verify(t, 'x'.repeat(32), { iss: 'hms', aud: 'hms-api', now: 10 })).toBeNull();
  });
});

describe('tokens and field encryption', () => {
  it('creates unique tokens and stable hashes', () => {
    const a = randomToken();
    expect(a).not.toBe(randomToken());
    expect(hashToken(a)).toBe(hashToken(a));
    expect(hashToken(a)).toHaveLength(64);
  });
  it('encrypts with authentication', () => {
    const c = new FieldCipher(Buffer.alloc(32, 7));
    const enc = c.encrypt('JBSWY3DPEHPK3PXP');
    expect(enc).not.toContain('JBSWY3DPEHPK3PXP');
    expect(c.decrypt(enc)).toBe('JBSWY3DPEHPK3PXP');
    // Change a character in the middle: the last base64 character can carry ignored bits, so changing it may not
    // change the decoded bytes.
    const mid = Math.floor(enc.length / 2);
    const tampered = enc.slice(0, mid) + (enc[mid] === 'A' ? 'B' : 'A') + enc.slice(mid + 1);
    expect(() => c.decrypt(tampered)).toThrow();
  });
});
