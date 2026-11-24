// Applies the pending database migrations and exits, without starting the
// server: `pnpm --filter @openscrum/server migrate`, or in the Docker image
// `docker compose run --rm app node apps/server/src/migrate-cli.ts`.
// The server does the same when it starts, so this is only needed to migrate
// ahead of a deploy. It exits 0 on success and 1, with the error, on failure.
import { db } from './db/client.ts';
import { runMigrations } from './db/migrate.ts';

try {
  await runMigrations();
  console.log('The database is up to date.');
} catch (error) {
  console.error('Migrating the database failed:', error);
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
