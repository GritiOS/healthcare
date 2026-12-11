import { Client } from 'pg';

/**
 * LOCAL AND TEST ONLY: gives the NOLOGIN application roles a login password equal to the role name.
 * In deployed environments, login users are provisioned by infrastructure with secrets.
 */
export async function enableLocalRoleLogins(adminConnectionString: string): Promise<void> {
  const client = new Client({ connectionString: adminConnectionString });
  await client.connect();
  try {
    for (const role of ['app_user', 'platform_user']) {
      await client.query(`ALTER ROLE ${role} WITH LOGIN PASSWORD '${role}'`);
    }
  } finally {
    await client.end();
  }
}
