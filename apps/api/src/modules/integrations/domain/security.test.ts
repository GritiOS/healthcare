import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { backoffMs, isPrivateAddress, signWebhook } from '../application/webhooks.service';
import { razorpay, sameSignature, whatsapp } from './providers';

describe('webhook security (R16-32)', () => {
  it('refuses private, loopback and link-local addresses (SSRF)', () => {
    for (const ip of [
      '10.1.2.3',
      '127.0.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:10.0.0.1',
    ])
      expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111'])
      expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it('signs "<t>.<body>" with HMAC-SHA256 and backs off 1, 2, 4 … minutes up to an hour', () => {
    expect(signWebhook('whsec_x', '{"a":1}', 1700000000)).toBe(
      `t=1700000000,v1=${createHmac('sha256', 'whsec_x').update('1700000000.{"a":1}').digest('hex')}`,
    );
    expect([1, 2, 3, 4, 7, 8, 20].map((n) => backoffMs(n) / 60_000)).toEqual([1, 2, 4, 8, 60, 60, 60]);
  });
});

describe('provider callback signatures (IN-12, R16-34)', () => {
  const body = Buffer.from('{"event":"payment_link.paid"}');
  it('checks Razorpay and WhatsApp signatures in constant time', () => {
    const rzp = createHmac('sha256', 'secret').update(body).digest('hex');
    expect(razorpay.signatureOk('secret', body, rzp)).toBe(true);
    expect(razorpay.signatureOk('other', body, rzp)).toBe(false);
    expect(razorpay.signatureOk('secret', body, undefined)).toBe(false);
    const wa = `sha256=${createHmac('sha256', 'app').update(body).digest('hex')}`;
    expect(whatsapp.signatureOk('app', body, wa)).toBe(true);
    expect(whatsapp.signatureOk('app', body, wa.slice(0, -1))).toBe(false);
    expect(sameSignature('abc', 'abcd')).toBe(false);
  });
});
