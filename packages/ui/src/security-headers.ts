/**
 * Security headers for the browser apps (R16-61). Used by each app's Vite config: served by `vite preview` and
 * written to `dist/_headers` for static hosting (Cloudflare Pages and Netlify read that file).
 *
 * The policy allows only the app's own scripts and styles, the API origin for requests, `blob:` and `data:` images
 * (patient photos, signatures) and nothing else; no page may be framed. React sets `style` props through the DOM,
 * which the policy allows, so no inline styles need `'unsafe-inline'`.
 */
export function securityHeaders(apiUrl?: string): Record<string, string> {
  const api = apiUrl ? new URL(apiUrl).origin : '';
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${api ? ` ${api}` : ''}`,
    "frame-src 'none'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  return {
    'Content-Security-Policy': csp,
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
}

/** The `_headers` file for static hosts: the headers on every path. */
export function headersFile(apiUrl?: string): string {
  const lines = Object.entries(securityHeaders(apiUrl)).map(([k, v]) => `  ${k}: ${v}`);
  return ['/*', ...lines, ''].join('\n');
}

/** Vite plugin writing `_headers` into the build output. */
export function securityHeadersPlugin(apiUrl?: string) {
  return {
    name: 'hms-security-headers',
    apply: 'build' as const,
    generateBundle(this: { emitFile(f: { type: 'asset'; fileName: string; source: string }): void }) {
      this.emitFile({ type: 'asset', fileName: '_headers', source: headersFile(apiUrl) });
    },
  };
}
