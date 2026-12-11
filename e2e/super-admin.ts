import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { API_ENV } from './env';

/** Creates a Super Admin with the API's CLI and returns the password set-up link it prints. */
export function createSuperAdmin(prefix: string): { email: string; link: string } {
  const email = `${prefix}.${Date.now()}@example.test`;
  const cli = join(__dirname, '..', 'apps', 'api', 'dist', 'src', 'cli.js');
  const out = execFileSync('node', [cli, 'create-super-admin', email, 'E2E Super Admin'], {
    env: { ...process.env, ...API_ENV },
  }).toString();
  const link = /(http\S+set-password\?token=\S+)/.exec(out)?.[1];
  if (!link) throw new Error(`No set-up link in CLI output: ${out}`);
  return { email, link };
}
