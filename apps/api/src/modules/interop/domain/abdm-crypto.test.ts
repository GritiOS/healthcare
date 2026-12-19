import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  BASE,
  decrypt,
  DELTA,
  encrypt,
  generateKeyMaterial,
  inv,
  ORDER,
  P,
  peerU,
  sharedSecret,
  WA,
  WB,
} from './abdm-crypto';

// An independent short-Weierstrass implementation (affine double-and-add), standing in for BouncyCastle's
// `curve25519` on the other side of the exchange.
const mod = (a: bigint) => ((a % P) + P) % P;
type Pt = { x: bigint; y: bigint } | null;
function add(p: Pt, q: Pt): Pt {
  if (!p) return q;
  if (!q) return p;
  if (p.x === q.x && mod(p.y + q.y) === 0n) return null;
  const l =
    p.x === q.x && p.y === q.y
      ? mod((3n * p.x * p.x + WA) * inv(2n * p.y))
      : mod((q.y - p.y) * inv(mod(q.x - p.x)));
  const x = mod(l * l - p.x - q.x);
  return { x, y: mod(l * (p.x - x) - p.y) };
}
function mul(k: bigint, p: Pt): Pt {
  let r: Pt = null;
  let a = p;
  while (k > 0n) {
    if (k & 1n) r = add(r, a);
    a = add(a, a);
    k >>= 1n;
  }
  return r;
}
const hex = (n: bigint) => n.toString(16).padStart(64, '0');
const point65 = (p: { x: bigint; y: bigint }) =>
  Buffer.concat([Buffer.from([4]), Buffer.from(hex(p.x), 'hex'), Buffer.from(hex(p.y), 'hex')]).toString(
    'base64',
  );

describe('ABDM encryption (Fidelius scheme)', () => {
  it('uses the Wei25519 constants of BouncyCastle curve25519', () => {
    expect(hex(WA)).toBe('2aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa984914a144');
    expect(hex(WB)).toBe('7b425ed097b425ed097b425ed097b425ed097b425ed097b4260b5e9c7710c864');
    expect(hex(BASE.x)).toBe('2aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaad245a');
    expect(mod(BASE.y * BASE.y)).toBe(mod(BASE.x ** 3n + WA * BASE.x + WB));
    expect(mul(ORDER, BASE)).toBeNull();
    expect(mod(9n + DELTA)).toBe(BASE.x);
  });

  it('agrees with a Weierstrass peer on the shared secret', () => {
    const ours = generateKeyMaterial();
    const d = BigInt(`0x${randomBytes(32).toString('hex')}`) % ORDER;
    const peerPublic = mul(d, BASE)!;
    // The peer multiplies our public point (read from our X.509 key) by its scalar.
    const oursU = peerU(ours.publicKey);
    const yOurs = (() => {
      const x = mod(oursU + DELTA);
      return { x, y: 0n, x3: mod(x ** 3n + WA * x + WB) };
    })();
    expect(yOurs.x3).toBeGreaterThan(0n);
    const ourPoint = (() => {
      const b = Buffer.from(ours.publicKey, 'base64').subarray(-65);
      return {
        x: BigInt(`0x${b.subarray(1, 33).toString('hex')}`),
        y: BigInt(`0x${b.subarray(33).toString('hex')}`),
      };
    })();
    const theirs = mul(d, ourPoint)!;
    expect(sharedSecret(ours.privateKey, point65(peerPublic)).toString('hex')).toBe(hex(theirs.x));
  });

  it('round-trips an entry between two parties and refuses a tampered one', () => {
    const hip = generateKeyMaterial();
    const hiu = generateKeyMaterial();
    const bundle = JSON.stringify({ resourceType: 'Bundle', type: 'document', id: 'b1' });
    const data = encrypt(bundle, hip, { publicKey: hiu.publicKey, nonce: hiu.nonce });
    expect(data).not.toContain('Bundle');
    expect(decrypt(data, hiu, { publicKey: hip.publicKey, nonce: hip.nonce })).toBe(bundle);
    const bad = Buffer.from(data, 'base64');
    bad[0] = bad[0]! ^ 1;
    expect(() =>
      decrypt(bad.toString('base64'), hiu, { publicKey: hip.publicKey, nonce: hip.nonce }),
    ).toThrow();
  });

  it('refuses a point that is not on the curve', () => {
    expect(() => peerU(point65({ x: 5n, y: 7n }))).toThrow(/not on Curve25519/);
  });
});
