import { buildApp } from './app.ts';
import { auth } from './auth.ts';
import { config } from './config.ts';
import { db } from './db/client.ts';
import { runMigrations } from './db/migrate.ts';
import { jobs } from './jobs.ts';
import { retentionJob } from './retention.ts';
import { setupGate } from './setup.ts';
import { createShutdown, shutDownOnSignals } from './shutdown.ts';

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
