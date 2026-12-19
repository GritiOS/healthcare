import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from 'node:crypto';

/**
 * ABDM health-information encryption (Phase 16D, R16-41), the scheme of ABDM's reference "Fidelius" library:
 * ECDH on Curve25519 in short Weierstrass form (as BouncyCastle's `curve25519`), the shared secret's x-coordinate as
 * 32 big-endian bytes, HKDF-SHA256 with the first 20 bytes of the XOR of both 32-byte nonces as salt, and AES-256-GCM
 * with the last 12 bytes of that XOR as IV. Public keys travel as X.509 SubjectPublicKeyInfo with the explicit curve
 * (the form in ABDM's samples); raw 65-byte points are also read.
 *
 * The scalar multiplication is OpenSSL's X25519 ladder: a Weierstrass point maps to the Montgomery u-coordinate by
 * u = x − A/3 (mod p), and back by x = u + A/3, which leaves the x-coordinate of a shared point unchanged.
 */

export const P = 2n ** 255n - 19n;
const A = 486662n;
const mod = (a: bigint) => ((a % P) + P) % P;
function pow(b: bigint, e: bigint): bigint {
  let r = 1n;
  b = mod(b);
  while (e > 0n) {
    if (e & 1n) r = mod(r * b);
    b = mod(b * b);
    e >>= 1n;
  }
  return r;
}
export const inv = (a: bigint) => pow(a, P - 2n);
/** A/3 mod p: the shift between the Montgomery u and the Weierstrass x coordinates. */
export const DELTA = mod(A * inv(3n));
/** Weierstrass coefficients of Curve25519 (B = 1). */
export const WA = mod((3n - A * A) * inv(3n));
export const WB = mod((2n * A * A * A - 9n * A) * inv(27n));
export const ORDER = 2n ** 252n + 27742317777372353535851937790883648493n;

function sqrt(a: bigint): bigint | null {
  // p ≡ 5 (mod 8): Atkin's method.
  const c = pow(a, (P + 3n) / 8n);
  if (mod(c * c) === mod(a)) return c;
  const c2 = mod(c * pow(2n, (P - 1n) / 4n));
  return mod(c2 * c2) === mod(a) ? c2 : null;
}

const toBytesBE = (n: bigint, len = 32) => Buffer.from(n.toString(16).padStart(len * 2, '0'), 'hex');
const fromBytesBE = (b: Buffer) => BigInt(`0x${b.toString('hex') || '0'}`);
const toBytesLE = (n: bigint) => toBytesBE(n).reverse();
const fromBytesLE = (b: Buffer) => fromBytesBE(Buffer.from(b).reverse());

/** The Weierstrass point of a Montgomery u-coordinate (either square root of y² will do for ECDH). */
export function pointOfU(u: bigint): { x: bigint; y: bigint } {
  const y = sqrt(mod(u * u * u + A * u * u + u));
  if (y === null) throw new Error('Not a point of Curve25519.');
  return { x: mod(u + DELTA), y };
}
const uncompressed = (pt: { x: bigint; y: bigint }) =>
  Buffer.concat([Buffer.from([4]), toBytesBE(pt.x), toBytesBE(pt.y)]);

// X.509 SubjectPublicKeyInfo with explicit curve parameters, as BouncyCastle writes it.
const der = (tag: number, body: Buffer) => {
  const len =
    body.length < 128
      ? Buffer.from([body.length])
      : body.length < 256
        ? Buffer.from([0x81, body.length])
        : Buffer.from([0x82, body.length >> 8, body.length & 0xff]);
  return Buffer.concat([Buffer.from([tag]), len, body]);
};
const derInt = (n: bigint) => {
  let b = Buffer.from(
    n
      .toString(16)
      .padStart(2, '0')
      .replace(/^(.(..)*)$/, '0$1'),
    'hex',
  );
  if (b[0]! & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return der(0x02, b);
};
const OID_EC_PUBLIC_KEY = Buffer.from('06072a8648ce3d0201', 'hex');
const OID_PRIME_FIELD = Buffer.from('06072a8648ce3d0101', 'hex');
/** The generator as BouncyCastle (and Wei25519) defines it: u = 9 with this y. */
export const BASE = {
  x: mod(9n + DELTA),
  y: 0x20ae19a1b8a086b4e01edd2c7748d14c923d4d7e6d7c61b229e9c5a27eced3d9n,
};
function spki(point: Buffer): Buffer {
  const params = der(
    0x30,
    Buffer.concat([
      derInt(1n),
      der(0x30, Buffer.concat([OID_PRIME_FIELD, derInt(P)])),
      der(0x30, Buffer.concat([der(0x04, toBytesBE(WA)), der(0x04, toBytesBE(WB))])),
      der(0x04, uncompressed(BASE)),
      derInt(ORDER),
      derInt(8n),
    ]),
  );
  return der(
    0x30,
    Buffer.concat([
      der(0x30, Buffer.concat([OID_EC_PUBLIC_KEY, params])),
      der(0x03, Buffer.concat([Buffer.from([0]), point])),
    ]),
  );
}

/** Reads a peer's public key (X.509, a 65-byte point, or a raw 32-byte X25519 key) as a Montgomery u-coordinate. */
export function peerU(keyValue: string): bigint {
  const b = Buffer.from(keyValue, 'base64');
  if (b.length === 32) return fromBytesLE(b);
  const point = b.length === 65 ? b : b.subarray(b.length - 65);
  if (point.length !== 65 || point[0] !== 4) throw new Error('Unsupported public key.');
  const x = fromBytesBE(point.subarray(1, 33));
  const y = fromBytesBE(point.subarray(33));
  if (mod(y * y) !== mod(x * x * x + WA * x + WB)) throw new Error('The public key is not on Curve25519.');
  return mod(x - DELTA);
}

const PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const SPKI_X25519_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

export interface KeyMaterial {
  /** Raw X25519 private key, base64 (kept encrypted at rest by the caller). */
  privateKey: string;
  /** The public key as ABDM expects it (X.509 with the explicit curve), base64. */
  publicKey: string;
  /** 32 random bytes, base64. */
  nonce: string;
}

export function generateKeyMaterial(): KeyMaterial {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  const raw = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  const u = fromBytesLE(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32));
  return {
    privateKey: raw.toString('base64'),
    publicKey: spki(uncompressed(pointOfU(u))).toString('base64'),
    nonce: randomBytes(32).toString('base64'),
  };
}

/** The ECDH shared secret as BouncyCastle gives it: the shared point's Weierstrass x, 32 bytes big-endian. */
export function sharedSecret(privateKey: string, peerKeyValue: string): Buffer {
  const priv = createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, Buffer.from(privateKey, 'base64')]),
    format: 'der',
    type: 'pkcs8',
  });
  const pub = createPublicKey({
    key: Buffer.concat([SPKI_X25519_PREFIX, toBytesLE(peerU(peerKeyValue))]),
    format: 'der',
    type: 'spki',
  });
  const u = fromBytesLE(diffieHellman({ privateKey: priv, publicKey: pub }));
  return toBytesBE(mod(u + DELTA));
}

function keyAndIv(secret: Buffer, ownNonce: string, peerNonce: string) {
  const a = Buffer.from(ownNonce, 'base64');
  const b = Buffer.from(peerNonce, 'base64');
  if (a.length !== 32 || b.length !== 32) throw new Error('Nonces must be 32 bytes.');
  const xor = Buffer.alloc(32);
  for (let i = 0; i < 32; i++) xor[i] = a[i]! ^ b[i]!;
  const key = Buffer.from(hkdfSync('sha256', secret, xor.subarray(0, 20), Buffer.alloc(0), 32));
  return { key, iv: xor.subarray(20) };
}

/** Encrypts one health-information entry for the requester (the sender's keys and nonce travel with it). */
export function encrypt(
  plain: string,
  own: KeyMaterial,
  requester: { publicKey: string; nonce: string },
): string {
  const { key, iv } = keyAndIv(sharedSecret(own.privateKey, requester.publicKey), own.nonce, requester.nonce);
  const c = createCipheriv('aes-256-gcm', key, iv);
  return Buffer.concat([c.update(plain, 'utf8'), c.final(), c.getAuthTag()]).toString('base64');
}

/** Decrypts an entry sent to us, with our private key and nonce and the sender's public key and nonce. */
export function decrypt(
  data: string,
  own: { privateKey: string; nonce: string },
  sender: { publicKey: string; nonce: string },
): string {
  const { key, iv } = keyAndIv(sharedSecret(own.privateKey, sender.publicKey), own.nonce, sender.nonce);
  const b = Buffer.from(data, 'base64');
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(b.subarray(b.length - 16));
  return Buffer.concat([d.update(b.subarray(0, b.length - 16)), d.final()]).toString('utf8');
}
