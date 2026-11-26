import { buildApp } from './app.ts';
import { auth } from './auth.ts';
import { config, usesDefaultDatabasePassword } from './config.ts';
import { db } from './db/client.ts';
import { runMigrations } from './db/migrate.ts';
import { jobs } from './jobs.ts';
import { retentionJob } from './retention.ts';
import { setupGate } from './setup.ts';
import { createShutdown, shutDownOnSignals } from './shutdown.ts';

// docker-compose.yml has a default database password, which anyone can read
// there. The database is only reachable from the server, but say so anyway.
if (usesDefaultDatabasePassword(config.DATABASE_URL)) {
  console.warn(
    'Warning: the database password is the default, "openscrum". Set POSTGRES_PASSWORD in .env to a password of your own (see docs/self-hosting/configuration.md).',
  );
}

// Apply pending migrations on start so upgrading a self-hosted install is
// just a matter of running the new version.
await runMigrations();

// On an empty install, this prints the code that the first-run wizard asks for.
await setupGate.isOpen();

const app = await buildApp(auth);
// Jobs such as deleting old meetings run in the background while the server does.
jobs.register(retentionJob);
app.addHook('onClose', async () => jobs.stop());
const shutdown = createShutdown(app, {
  timeoutMs: config.SHUTDOWN_TIMEOUT * 1000,
  closeDatabase: () => db.$client.end(),
});
await app.listen({ host: config.HOST, port: config.PORT });
jobs.start();

// Stop gracefully when told to (as a deploy does): see shutdown.ts. The people
// connected here are told to reconnect and leave the shared presence at once
// rather than when their entries expire.
shutDownOnSignals(shutdown);
