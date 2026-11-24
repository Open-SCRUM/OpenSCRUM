// A server instance reduced to what the realtime-postgres test needs to kill:
// it joins a channel through shared presence and then waits to be stopped. The
// test stops it without letting it clean up, as a crash would.
import { createPostgresRealtime } from './realtime/postgres.ts';

const [channel, userId, name] = process.argv.slice(2) as [string, string, string];
const realtime = createPostgresRealtime({
  url: process.env.DATABASE_URL!,
  refreshMs: 100,
  expiryMs: 1_000,
});
realtime.presence.join(channel, { userId, name });
setInterval(() => {}, 1 << 30);
