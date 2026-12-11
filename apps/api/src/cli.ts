/* eslint-disable no-console */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { PlatformUsersService } from './modules/access';
import { loadEnv } from './platform/config';

/**
 * Operational commands.
 *   create-super-admin <email> <name>   Creates the first Super Admin and prints a one-time password set-up link.
 */
async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command !== 'create-super-admin' || args.length < 2) {
    console.error('Usage: node dist/src/cli.js create-super-admin <email> <name>');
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

main().catch((err: Error) => {
  console.error(`Failed: ${err.message}`);
  process.exit(1);
});
