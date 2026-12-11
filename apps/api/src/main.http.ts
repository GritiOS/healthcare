import 'reflect-metadata';
import { createHttpApp } from './bootstrap';
import { loadEnv } from './platform/config';

async function main(): Promise<void> {
  const env = loadEnv();
  const app = await createHttpApp(env);
  await app.listen(env.PORT);
}

main().catch((err: Error) => {
  // eslint-disable-next-line no-console
  console.error(`Start-up failed: ${err.message}`);
  process.exit(1);
});
