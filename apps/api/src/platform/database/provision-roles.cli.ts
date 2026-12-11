/* eslint-disable no-console */
import { Client } from 'pg';

/**
 * Deployed environments: gives the application roles their login passwords from secrets
 * (APP_DB_PASSWORD, PLATFORM_DB_PASSWORD). Runs as the migrator after migrations. Idempotent.
 */
async function main(): Promise<void> {
  const url = process.env.MIGRATION_DATABASE_URL;
  const app = process.env.APP_DB_PASSWORD;
  const platform = process.env.PLATFORM_DB_PASSWORD;
  if (!url || !app || !platform || app.length < 16 || platform.length < 16) {
    console.error(
      'MIGRATION_DATABASE_URL, APP_DB_PASSWORD and PLATFORM_DB_PASSWORD (≥16 characters) are required',
    );
    process.exit(1);
  }
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    // format('%L') quotes the literal safely; ALTER ROLE does not accept bind parameters.
    for (const [role, password] of [
      ['app_user', app],
      ['platform_user', platform],
    ] as const) {
      const { rows } = await client.query<{ sql: string }>(
        `SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', $1::text, $2::text) AS sql`,
        [role, password],
      );
      await client.query(rows[0]!.sql);
    }
    console.log('Application role logins provisioned');
  } finally {
    await client.end();
  }
}

main().catch((err: Error) => {
  console.error(`Failed: ${err.message}`);
  process.exit(1);
});
