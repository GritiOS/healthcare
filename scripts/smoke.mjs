// Release smoke tests (R16-65): run against a deployed environment right after a deploy.
//   API_URL=https://api.example.in WEB_URL=https://app.example.in node scripts/smoke.mjs
// PRODUCTION=1 also checks what must be off in production (API docs). Exits non-zero on the first failure list.
const API = process.env.API_URL ?? 'http://localhost:3000';
const WEB = process.env.WEB_URL;
const PRODUCTION = process.env.PRODUCTION === '1';
const results = [];

async function check(name, fn) {
  try {
    await fn();
    results.push(['pass', name]);
  } catch (e) {
    results.push(['FAIL', `${name}: ${e.message}`]);
  }
}
const expect = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

await check('API is alive', async () => {
  const r = await fetch(`${API}/health/live`);
  expect(r.status === 200, `status ${r.status}`);
});
await check('API is ready (database and Redis)', async () => {
  const r = await fetch(`${API}/health/ready`);
  expect(r.status === 200, `status ${r.status}`);
});
await check('API sends its security headers', async () => {
  const r = await fetch(`${API}/api/v1/auth/me`);
  expect(r.status === 401, `unauthenticated status ${r.status}`);
  expect(r.headers.get('content-type')?.startsWith('application/problem+json'), 'not a problem response');
  expect(/max-age=\d+/.test(r.headers.get('strict-transport-security') ?? ''), 'no HSTS');
  expect(r.headers.get('x-content-type-options') === 'nosniff', 'no nosniff');
  expect(r.headers.get('cache-control') === 'no-store', 'API response cacheable');
  expect(!!r.headers.get('x-request-id'), 'no request id');
  expect(!r.headers.get('x-powered-by'), 'x-powered-by present');
});
await check('CORS refuses an unknown origin', async () => {
  const r = await fetch(`${API}/api/v1/auth/login`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://attacker.example', 'Access-Control-Request-Method': 'POST' },
  });
  expect(r.headers.get('access-control-allow-origin') === null, 'unknown origin allowed');
});
if (WEB)
  await check('CORS allows the staff app', async () => {
    const r = await fetch(`${API}/api/v1/auth/login`, {
      method: 'OPTIONS',
      headers: { Origin: new URL(WEB).origin, 'Access-Control-Request-Method': 'POST' },
    });
    expect(
      r.headers.get('access-control-allow-origin') === new URL(WEB).origin,
      'staff app origin not allowed',
    );
  });
await check('Metrics are not public', async () => {
  const r = await fetch(`${API}/metrics`);
  expect(r.status === 401 || r.status === 404, `status ${r.status}`);
});
await check('Sign-in rejects a wrong password without saying why', async () => {
  const r = await fetch(`${API}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'nobody@example.test', password: 'wrong password 123' }),
  });
  expect(r.status === 401, `status ${r.status}`);
});
if (PRODUCTION)
  await check('API documentation is off in production', async () => {
    const r = await fetch(`${API}/api/docs`);
    expect(r.status === 404, `status ${r.status}`);
  });
if (WEB)
  await check('Staff app is served with its content security policy', async () => {
    const r = await fetch(`${WEB}/login`);
    expect(r.status === 200, `status ${r.status}`);
    const csp = r.headers.get('content-security-policy') ?? '';
    expect(csp.includes("script-src 'self'") && csp.includes("frame-ancestors 'none'"), 'no strict CSP');
  });

for (const [status, name] of results) console.log(`${status}  ${name}`);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
