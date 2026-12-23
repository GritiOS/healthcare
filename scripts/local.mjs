#!/usr/bin/env node
/**
 * Runs the whole product on your own computer with the demo accounts (docs/DEMO_ACCOUNTS.md).
 * Needs Node.js 22.12 or later, pnpm 10 and Docker (Docker Desktop on macOS or Windows).
 *
 *   pnpm local:setup   database, Redis and Mailpit in Docker; build; migrations; demo organization and accounts
 *   pnpm local:start   API, worker and the three web apps; stop with Ctrl+C
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const api = join(root, 'apps', 'api');
const envFile = join(api, '.env');
const compose = ['compose', '-f', join(root, 'infra', 'docker', 'compose.yaml')];
const windows = process.platform === 'win32';

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: windows, ...opts });
  if (r.status !== 0) {
    console.error(`\n✗ ${cmd} ${args.join(' ')} failed${r.error ? `: ${r.error.message}` : ''}`);
    if (cmd === 'docker')
      console.error(
        '  Is Docker Desktop installed and running? See docs/DEMO_ACCOUNTS.md, section "Problems".',
      );
    process.exit(r.status ?? 1);
  }
}

/** apps/api/.env from the example, with fresh random secrets the first time. */
function ensureEnv() {
  if (!existsSync(envFile)) {
    copyFileSync(join(api, '.env.example'), envFile);
    const text = readFileSync(envFile, 'utf8')
      .replace(/^JWT_SECRET=.*$/m, `JWT_SECRET=${randomBytes(32).toString('hex')}`)
      .replace(/^DATA_ENCRYPTION_KEY=.*$/m, `DATA_ENCRYPTION_KEY=${randomBytes(32).toString('base64')}`);
    writeFileSync(envFile, text);
    console.log('Created apps/api/.env with new local secrets.');
  }
  process.loadEnvFile(envFile);
}

async function waitForPostgres() {
  for (let i = 0; i < 60; i++) {
    const r = spawnSync('docker', [...compose, 'exec', '-T', 'postgres', 'pg_isready', '-U', 'postgres'], {
      stdio: 'ignore',
      shell: windows,
    });
    if (r.status === 0) return;
    await new Promise((ok) => setTimeout(ok, 1000));
  }
  console.error('✗ PostgreSQL did not become ready in 60 seconds.');
  process.exit(1);
}

/** The Docker services have no restart policy, so both commands start them (after a reboot they are stopped). */
async function startServices() {
  console.log('\n▶ Starting PostgreSQL, Redis and Mailpit in Docker');
  run('docker', [...compose, 'up', '-d', 'postgres', 'redis', 'mailpit']);
  await waitForPostgres();
}

async function setup() {
  ensureEnv();
  await startServices();
  console.log('\n▶ Building');
  run('pnpm', ['build'], { cwd: root });
  console.log('\n▶ Database migrations and local database roles');
  run('node', ['dist/src/platform/database/migrate.cli.js'], { cwd: api });
  run('node', ['dist/src/platform/database/local-roles.cli.js'], { cwd: api });
  console.log('\n▶ Demo organization and accounts');
  run('node', ['dist/src/cli.js', 'seed-demo'], { cwd: api });
  console.log('\n✓ Ready. Now run: pnpm local:start');
}

async function start() {
  ensureEnv();
  if (!existsSync(join(api, 'dist', 'src', 'main.http.js'))) {
    console.error('✗ Run pnpm local:setup first.');
    process.exit(1);
  }
  await startServices();
  const procs = [
    { name: 'api', cmd: 'node', args: ['dist/src/main.http.js'], cwd: api },
    { name: 'worker', cmd: 'node', args: ['dist/src/main.worker.js'], cwd: api },
    { name: 'staff', cmd: 'pnpm', args: ['--filter', '@hms/web', 'dev'], cwd: root },
    { name: 'admin', cmd: 'pnpm', args: ['--filter', '@hms/admin', 'dev'], cwd: root },
    { name: 'booking', cmd: 'pnpm', args: ['--filter', '@hms/booking', 'dev'], cwd: root },
  ];
  const children = procs.map((p) => {
    const child = spawn(p.cmd, p.args, { cwd: p.cwd, env: process.env, shell: windows });
    const prefix = `[${p.name}]`.padEnd(10);
    const print = (stream) => (chunk) => {
      for (const line of chunk.toString().split('\n')) if (line.trim()) stream.write(`${prefix}${line}\n`);
    };
    child.stdout.on('data', print(process.stdout));
    child.stderr.on('data', print(process.stderr));
    child.on('exit', (code) => console.log(`${prefix}stopped (${code ?? 'signal'})`));
    return child;
  });
  const stop = () => {
    for (const c of children) c.kill('SIGTERM');
    setTimeout(() => process.exit(0), 1500);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  setTimeout(() => {
    console.log(`
  Staff app          http://localhost:5173
  Platform console   http://localhost:5174
  Booking page       http://localhost:5175/demo-hospital
  API health         http://localhost:3000/health/ready
  API reference      http://localhost:3000/api/docs
  Emails (Mailpit)   http://localhost:8025
  Accounts and password: docs/DEMO_ACCOUNTS.md · Stop with Ctrl+C
`);
  }, 8000);
}

const command = process.argv[2];
if (command === 'setup') await setup();
else if (command === 'start') await start();
else {
  console.error('Usage: node scripts/local.mjs setup | start');
  process.exit(2);
}
