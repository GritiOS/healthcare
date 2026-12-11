import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { API_ENV } from './env';

/** Migrates the local database and creates a fresh Super Admin whose set-up link the tests use. */
export default function globalSetup(): void {
  const env = { ...process.env, ...API_ENV };
  const api = join(__dirname, '..', 'apps', 'api', 'dist', 'src');
  execFileSync('node', [join(api, 'platform', 'database', 'migrate.cli.js')], { env, stdio: 'inherit' });
  execFileSync('node', [join(api, 'platform', 'database', 'local-roles.cli.js')], { env, stdio: 'inherit' });
  const email = `e2e.admin.${Date.now()}@example.test`;
  const out = execFileSync('node', [join(api, 'cli.js'), 'create-super-admin', email, 'E2E Super Admin'], {
    env,
  }).toString();
  const link = /(http\S+set-password\?token=\S+)/.exec(out)?.[1];
  if (!link) throw new Error(`No set-up link in CLI output: ${out}`);
  writeFileSync(join(__dirname, '.state.json'), JSON.stringify({ adminEmail: email, adminSetupLink: link }));
}
