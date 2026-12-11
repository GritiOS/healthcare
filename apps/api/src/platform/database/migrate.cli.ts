/* eslint-disable no-console */
import { migrate, MIGRATIONS_DIR } from './migrator';

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error('MIGRATION_DATABASE_URL is required');
  process.exit(1);
}
migrate(url, MIGRATIONS_DIR)
  .then((r) =>
    console.log(`Applied: ${r.applied.join(', ') || 'none'}; already applied: ${r.skipped.length}`),
  )
  .catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
