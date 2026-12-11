import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { API_ENV } from './env';
import { createSuperAdmin } from './super-admin';

/** Migrates the local database and creates a fresh Super Admin whose set-up link the tests use. */
export default function globalSetup(): void {
  const env = { ...process.env, ...API_ENV };
  const api = join(__dirname, '..', 'apps', 'api', 'dist', 'src');
  execFileSync('node', [join(api, 'platform', 'database', 'migrate.cli.js')], { env, stdio: 'inherit' });
  execFileSync('node', [join(api, 'platform', 'database', 'local-roles.cli.js')], { env, stdio: 'inherit' });
  const { email, link } = createSuperAdmin('e2e.admin');
  writeFileSync(join(__dirname, '.state.json'), JSON.stringify({ adminEmail: email, adminSetupLink: link }));
}
