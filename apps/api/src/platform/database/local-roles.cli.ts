/* eslint-disable no-console */
import { enableLocalRoleLogins } from './local-roles';

const url = process.env.MIGRATION_DATABASE_URL;
if (!url || process.env.APP_ENV !== 'local') {
  console.error('Requires MIGRATION_DATABASE_URL and APP_ENV=local');
  process.exit(1);
}
enableLocalRoleLogins(url)
  .then(() => console.log('Local role logins enabled'))
  .catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
