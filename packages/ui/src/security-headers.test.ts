import { describe, expect, it } from 'vitest';
import { headersFile, securityHeaders } from './security-headers';

describe('security headers for the browser apps (R16-61)', () => {
  it('allows only the app itself and the API, and forbids framing', () => {
    const h = securityHeaders('https://api.example.in/v1');
    const csp = h['Content-Security-Policy']!;
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("connect-src 'self' https://api.example.in");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(h['X-Frame-Options']).toBe('DENY');
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(h['Strict-Transport-Security']).toMatch(/^max-age=31536000/);
  });

  it('keeps requests same-origin when the API is served from the same origin', () => {
    expect(securityHeaders()['Content-Security-Policy']).toContain("connect-src 'self';");
  });

  it('writes the static host headers file for every path', () => {
    const file = headersFile('https://api.example.in');
    expect(file.split('\n')[0]).toBe('/*');
    expect(file).toContain('  Content-Security-Policy: default-src');
    expect(file).toContain('  X-Frame-Options: DENY');
  });
});
