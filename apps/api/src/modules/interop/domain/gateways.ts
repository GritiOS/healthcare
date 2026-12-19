import {
  constants,
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  randomUUID,
  X509Certificate,
} from 'node:crypto';
import { ProviderError } from '../../integrations';

/**
 * Calls to the national systems and image archives (Phase 16D), built against their published interfaces. Every
 * call times out after fifteen seconds. Paths are kept together here so that sandbox certification can correct them
 * in one place.
 */

async function call(
  url: string,
  init: RequestInit,
  accept = 'json',
): Promise<{ status: number; body: unknown }> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  } catch (e) {
    throw new ProviderError(`could not reach the service (${(e as Error).message})`);
  }
  const text = await res.text();
  if (!res.ok) throw new ProviderError(`the service answered ${res.status}`, res.status);
  if (!text) return { status: res.status, body: null };
  if (accept === 'text') return { status: res.status, body: text };
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    throw new ProviderError('the service answered with something other than JSON');
  }
}

// ------------------------------------------------------------------------------------------------ ABDM gateway
/** ABDM HIE-CM v3 paths (gateway side) and the callbacks it makes to the facility's bridge address. */
export const ABDM_PATHS = {
  session: '/api/hiecm/gateway/v3/sessions',
  linkToken: '/api/hiecm/v3/token/generate-token',
  linkCareContext: '/api/hiecm/hip/v3/link/carecontext',
  consentOnNotifyHip: '/api/hiecm/consent/v3/request/hip/on-notify',
  hiOnRequest: '/api/hiecm/data-flow/v3/health-information/hip/on-request',
  hiNotify: '/api/hiecm/data-flow/v3/health-information/notify',
  consentInit: '/api/hiecm/consent/v3/request/init',
  consentOnNotifyHiu: '/api/hiecm/consent/v3/request/hiu/on-notify',
  consentFetch: '/api/hiecm/consent/v3/fetch',
  hiRequest: '/api/hiecm/data-flow/v3/health-information/request',
} as const;
/** ABHA (sandbox `abhasbx`) v3 paths used to verify an ABHA number with an OTP to the patient's mobile. */
export const ABHA_PATHS = {
  certificate: '/v3/profile/public/certificate',
  requestOtp: '/v3/profile/login/request/otp',
  verifyOtp: '/v3/profile/login/verify',
} as const;

export interface AbdmCredentials {
  base: string;
  clientId: string;
  clientSecret: string;
  cmId: string;
}
const tokens = new Map<string, { token: string; until: number }>();

export const abdm = {
  async session(c: AbdmCredentials): Promise<string> {
    const key = `${c.base}|${c.clientId}`;
    const hit = tokens.get(key);
    if (hit && hit.until > Date.now()) return hit.token;
    const { body } = await call(`${c.base}${ABDM_PATHS.session}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'REQUEST-ID': randomUUID(),
        TIMESTAMP: new Date().toISOString(),
        'X-CM-ID': c.cmId,
      },
      body: JSON.stringify({
        clientId: c.clientId,
        clientSecret: c.clientSecret,
        grantType: 'client_credentials',
      }),
    });
    const b = body as { accessToken?: string; expiresIn?: number };
    if (!b?.accessToken) throw new ProviderError('the gateway gave no access token');
    tokens.set(key, {
      token: b.accessToken,
      until: Date.now() + Math.max(60, (b.expiresIn ?? 600) - 60) * 1000,
    });
    return b.accessToken;
  },

  /** A gateway call; the answer comes later to the bridge address, so only acceptance (2xx) is checked here. */
  async post(
    c: AbdmCredentials,
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ): Promise<string> {
    const token = await abdm.session(c);
    const requestId = randomUUID();
    await call(`${c.base}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'REQUEST-ID': requestId,
        TIMESTAMP: new Date().toISOString(),
        'X-CM-ID': c.cmId,
        ...headers,
      },
      body: JSON.stringify(body),
    });
    return requestId;
  },

  /** Health information pushed to the requester's data-push URL (not through the gateway). */
  async push(url: string, body: unknown): Promise<void> {
    await call(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  },
};

export const abha = {
  /** ABHA's public key; login ids and OTPs are sent encrypted with RSA-OAEP (SHA-1, MGF1). */
  async encryptor(base: string, token: string) {
    const { body } = await call(`${base}${ABHA_PATHS.certificate}`, {
      headers: {
        authorization: `Bearer ${token}`,
        'REQUEST-ID': randomUUID(),
        TIMESTAMP: new Date().toISOString(),
      },
    });
    const pem = (body as { publicKey?: string })?.publicKey;
    if (!pem) throw new ProviderError('ABHA gave no public key');
    const key = createPublicKey({
      key: Buffer.from(pem.replace(/-----[^-]+-----|\s/g, ''), 'base64'),
      format: 'der',
      type: 'spki',
    });
    return (text: string) =>
      publicEncrypt(
        { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' },
        Buffer.from(text),
      ).toString('base64');
  },

  async requestOtp(
    base: string,
    token: string,
    abhaNumber: string,
  ): Promise<{ txnId: string; message: string }> {
    const enc = await abha.encryptor(base, token);
    const { body } = await call(`${base}${ABHA_PATHS.requestOtp}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'REQUEST-ID': randomUUID(),
        TIMESTAMP: new Date().toISOString(),
      },
      body: JSON.stringify({
        scope: ['abha-login', 'mobile-verify'],
        loginHint: 'abha-number',
        loginId: enc(abhaNumber.replace(/-/g, '')),
        otpSystem: 'abdm',
      }),
    });
    const b = body as { txnId?: string; message?: string };
    if (!b?.txnId) throw new ProviderError('ABHA gave no transaction id');
    return { txnId: b.txnId, message: b.message ?? 'OTP sent to the mobile number linked to the ABHA.' };
  },

  async verifyOtp(
    base: string,
    token: string,
    txnId: string,
    otp: string,
  ): Promise<{
    abhaNumber: string;
    abhaAddress: string | null;
    name: string;
    gender: string;
    yearOfBirth: string;
  }> {
    const enc = await abha.encryptor(base, token);
    const { body } = await call(`${base}${ABHA_PATHS.verifyOtp}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'REQUEST-ID': randomUUID(),
        TIMESTAMP: new Date().toISOString(),
      },
      body: JSON.stringify({
        scope: ['abha-login', 'mobile-verify'],
        authData: { authMethods: ['otp'], otp: { txnId, otpValue: enc(otp) } },
      }),
    });
    const a = (body as { accounts?: Record<string, string>[] })?.accounts?.[0];
    if (!a?.ABHANumber) throw new ProviderError('the OTP was not accepted');
    return {
      abhaNumber: a.ABHANumber,
      abhaAddress: a.preferredAbhaAddress ?? null,
      name: a.name ?? '',
      gender: a.gender ?? '',
      yearOfBirth: a.yearOfBirth ?? '',
    };
  },
};

// ------------------------------------------------------------------------------------------------ DICOMweb
export const dicomweb = {
  /** QIDO-RS: the study with this accession number (StudyInstanceUID, tag 0020000D), if the archive has it. */
  async findStudy(baseUrl: string, token: string | undefined, accession: string): Promise<string | null> {
    const url = `${baseUrl.replace(/\/$/, '')}/studies?AccessionNumber=${encodeURIComponent(accession)}&includefield=0020000D`;
    const { body } = await call(url, {
      headers: { accept: 'application/dicom+json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
    const studies = (Array.isArray(body) ? body : []) as Record<string, { Value?: string[] }>[];
    return studies[0]?.['0020000D']?.Value?.[0] ?? null;
  },
  async test(baseUrl: string, token: string | undefined): Promise<void> {
    await call(`${baseUrl.replace(/\/$/, '')}/studies?limit=1`, {
      headers: { accept: 'application/dicom+json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
  },
};

// ------------------------------------------------------------------------------------------------ NHCX (HCX protocol)
const b64url = (b: Buffer) => b.toString('base64url');

/** JWE compact serialization, RSA-OAEP-256 key wrapping and A256GCM content encryption (HCX protocol). */
export function jweEncrypt(payload: unknown, recipientPem: string, header: Record<string, unknown>): string {
  const protectedHeader = b64url(
    Buffer.from(JSON.stringify({ alg: 'RSA-OAEP-256', enc: 'A256GCM', ...header })),
  );
  const cek = randomBytes(32);
  const iv = randomBytes(12);
  const key = recipientPem.includes('CERTIFICATE')
    ? new X509Certificate(recipientPem).publicKey
    : createPublicKey(recipientPem);
  const wrapped = publicEncrypt({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, cek);
  const c = createCipheriv('aes-256-gcm', cek, iv);
  c.setAAD(Buffer.from(protectedHeader, 'ascii'));
  const ciphertext = Buffer.concat([c.update(JSON.stringify(payload), 'utf8'), c.final()]);
  return [protectedHeader, b64url(wrapped), b64url(iv), b64url(ciphertext), b64url(c.getAuthTag())].join('.');
}
export function jweDecrypt(
  jwe: string,
  privatePem: string,
): { header: Record<string, unknown>; payload: unknown } {
  const [h, k, iv, ct, tag] = jwe.split('.');
  if (!h || !k || !iv || !ct || !tag) throw new ProviderError('not a JWE');
  const cek = privateDecrypt(
    { key: privatePem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(k, 'base64url'),
  );
  const d = createDecipheriv('aes-256-gcm', cek, Buffer.from(iv, 'base64url'));
  d.setAAD(Buffer.from(h, 'ascii'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  const plain = Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
  return { header: JSON.parse(Buffer.from(h, 'base64url').toString('utf8')), payload: JSON.parse(plain) };
}

export const NHCX_PATHS = {
  token: '/participant/auth/token/generate',
  search: '/participant/search',
  claimSubmit: '/claim/submit',
  preauthSubmit: '/preauth/submit',
} as const;

export const nhcx = {
  async token(base: string, username: string, password: string): Promise<string> {
    const { body } = await call(`${base}${NHCX_PATHS.token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username, password }).toString(),
    });
    const t = (body as { access_token?: string })?.access_token;
    if (!t) throw new ProviderError('the exchange gave no access token');
    return t;
  },

  /** The recipient's encryption certificate, from the participant registry. */
  async recipientCertificate(base: string, token: string, code: string): Promise<string> {
    const { body } = await call(`${base}${NHCX_PATHS.search}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ filters: { participant_code: { eq: code } } }),
    });
    const p = (body as { participants?: { encryption_cert?: string }[] })?.participants?.[0];
    if (!p?.encryption_cert) throw new ProviderError(`the exchange has no participant ${code}`);
    if (p.encryption_cert.includes('BEGIN')) return p.encryption_cert;
    const pem = await call(p.encryption_cert, {}, 'text');
    return String(pem.body);
  },

  async submit(base: string, token: string, path: string, jwe: string): Promise<void> {
    await call(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ payload: jwe }),
    });
  },
};
