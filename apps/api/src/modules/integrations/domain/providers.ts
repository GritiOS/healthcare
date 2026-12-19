import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Provider calls (Phase 16C), built against each provider's published interface: Razorpay payment links and webhook
 * signatures, MSG91 flow SMS and WhatsApp Cloud API template messages. Every call times out after ten seconds.
 */

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

async function call<T>(url: string, init: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    throw new ProviderError(`could not reach the provider (${(e as Error).message})`);
  }
  const text = await res.text();
  if (!res.ok) throw new ProviderError(`the provider answered ${res.status}`, res.status);
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new ProviderError('the provider answered with something other than JSON');
  }
}

/** Equal-length, constant-time comparison of two hex or text signatures. */
export function sameSignature(expected: string, given: string | undefined): boolean {
  if (!given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ------------------------------------------------------------------------------------------------ Razorpay
export interface RazorpayKeys {
  keyId: string;
  keySecret: string;
}
const basic = (k: RazorpayKeys) => `Basic ${Buffer.from(`${k.keyId}:${k.keySecret}`).toString('base64')}`;

export const razorpay = {
  /** A read that needs valid keys and changes nothing. */
  async test(base: string, keys: RazorpayKeys) {
    await call(`${base}/v1/payment_links?count=1`, {
      headers: { authorization: basic(keys), accept: 'application/json' },
    });
  },
  async createLink(
    base: string,
    keys: RazorpayKeys,
    input: { amountMinor: number; reference: string; description: string; notes: Record<string, string> },
  ) {
    const r = await call<{ id?: string; short_url?: string }>(`${base}/v1/payment_links`, {
      method: 'POST',
      headers: { authorization: basic(keys), 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        amount: input.amountMinor,
        currency: 'INR',
        accept_partial: false,
        reference_id: input.reference,
        description: input.description,
        notify: { sms: false, email: false },
        reminder_enable: false,
        notes: input.notes,
      }),
    });
    if (!r.id || !r.short_url) throw new ProviderError('the provider did not return a link');
    return { id: r.id, shortUrl: r.short_url };
  },
  /** X-Razorpay-Signature: hex HMAC-SHA256 of the raw body with the webhook secret. */
  signatureOk(webhookSecret: string, rawBody: Buffer, signature: string | undefined) {
    return sameSignature(createHmac('sha256', webhookSecret).update(rawBody).digest('hex'), signature);
  },
};

// ------------------------------------------------------------------------------------------------ MSG91 (SMS)
export const msg91 = {
  async test(base: string, authKey: string) {
    await call(`${base}/api/balance.php?authkey=${encodeURIComponent(authKey)}&type=4`, {
      headers: { accept: 'application/json' },
    });
  },
  /** Flow API: one DLT-approved template, the rendered text as its variable. Returns the request id. */
  async send(base: string, authKey: string, input: { templateId: string; mobile: string; text: string }) {
    const r = await call<{ type?: string; message?: string }>(`${base}/api/v5/flow/`, {
      method: 'POST',
      headers: { authkey: authKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        template_id: input.templateId,
        short_url: '0',
        recipients: [{ mobiles: input.mobile.replace(/^\+/, ''), message: input.text }],
      }),
    });
    if (r.type !== 'success')
      throw new ProviderError(`the provider refused the message (${r.message ?? 'no reason'})`);
    return r.message ?? null;
  },
};

// ------------------------------------------------------------------------------------------------ WhatsApp Cloud API
export const whatsapp = {
  async test(base: string, token: string, phoneNumberId: string) {
    await call(`${base}/v20.0/${phoneNumberId}?fields=display_phone_number`, {
      headers: { authorization: `Bearer ${token}` },
    });
  },
  /** An approved template message with the rendered text as its one body parameter. Returns the message id. */
  async send(
    base: string,
    token: string,
    phoneNumberId: string,
    input: { to: string; template: { name: string; language: string }; text: string },
  ) {
    const r = await call<{ messages?: { id: string }[] }>(`${base}/v20.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: input.to.replace(/^\+/, ''),
        type: 'template',
        template: {
          name: input.template.name,
          language: { code: input.template.language },
          components: [{ type: 'body', parameters: [{ type: 'text', text: input.text.slice(0, 1024) }] }],
        },
      }),
    });
    return r.messages?.[0]?.id ?? null;
  },
  /** X-Hub-Signature-256: "sha256=" and the hex HMAC-SHA256 of the raw body with the app secret. */
  signatureOk(appSecret: string, rawBody: Buffer, signature: string | undefined) {
    return sameSignature(
      `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`,
      signature,
    );
  },
};
