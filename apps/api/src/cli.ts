/* eslint-disable no-console */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { PlatformUsersService } from './modules/access';
import { DEMO_PASSWORD, DEMO_SLUG, seedDemo } from './demo-seed';
import { loadEnv } from './platform/config';

/**
 * Operational commands.
 *   create-super-admin <email> <name>   Creates the first Super Admin and prints a one-time password set-up link.
 *   seed-demo                           Local, dev and test only: demo organization and one account per role
 *                                       (docs/DEMO_ACCOUNTS.md). DEMO_PASSWORD overrides the shared password.
 */
async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'seed-demo') return demo();
  if (command !== 'create-super-admin' || args.length < 2) {
    console.error('Usage: node dist/src/cli.js create-super-admin <email> <name> | seed-demo');
    process.exit(2);
  }
  const env = loadEnv();
  const app = await NestFactory.createApplicationContext(AppModule.forRoot(env), { logger: ['error'] });
  try {
    const [email, ...name] = args;
    const result = await app
      .get(PlatformUsersService)
      .invite({ email: email!, name: name.join(' '), role: 'super_admin' }, { returnLink: true });
    console.log(`Super Admin ${result.user.email} created.`);
    console.log(
      result.link
        ? `Password set-up link (valid 72 hours, single use):\n${result.link}`
        : 'The account already had a password.',
    );
  } finally {
    await app.close();
  }
}

async function demo(): Promise<void> {
  const password = process.env.DEMO_PASSWORD || DEMO_PASSWORD;
  const accounts = await seedDemo(loadEnv(), password);
  console.log(`Demo organization "${DEMO_SLUG}" is ready. Password for every account: ${password}`);
  console.table(
    accounts.map((a) => ({ email: a.email, role: a.role, scope: a.scope, app: a.app, status: a.status })),
  );
  console.log(
    'Staff app http://localhost:5173 · Platform console http://localhost:5174 (Super Admin and Support)',
  );
  console.log(`Booking page http://localhost:5175/${DEMO_SLUG} · Mailpit http://localhost:8025`);
}

main().catch((err: Error) => {
  console.error(`Failed: ${err.message}`);
  process.exit(1);
});
