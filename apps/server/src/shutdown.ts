import type { FastifyInstance } from 'fastify';
import { closeAllSockets } from './realtime/heartbeat.ts';

// Stopping a server instance without anyone noticing: it stops asking for new
// work, tells the browsers connected to it to reconnect (to another instance
// behind the same proxy, or to this one once it is back), lets the requests
// already under way finish, and only then lets go of the database.

const draining = new WeakSet<FastifyInstance>();

/** Whether the instance has begun shutting down. `/api/health` answers 503 from then on, so a proxy sends nothing new. */
export const isDraining = (app: FastifyInstance) => draining.has(app);

export type ShutdownOptions = {
  /** How long requests in flight may take before they are cut. */
  timeoutMs: number;
  /** Closes the database pool, once nothing is using it. */
  closeDatabase?: () => Promise<unknown>;
  log?: (message: string, error?: unknown) => void;
};

/**
 * Prepares `app` to be shut down, and returns the function that does it. Call
 * this before the app starts listening, so that every request is counted.
 */
export function createShutdown(
  app: FastifyInstance,
  { timeoutMs, closeDatabase, log = (message, error) => console.error(message, error ?? '') }: ShutdownOptions,
) {
  // Counts requests until their response is done. A WebSocket is not one: it
  // is closed on its own below.
  let inFlight = 0;
  let onIdle = () => {};
  app.server.on('request', (_request, response) => {
    inFlight++;
    response.once('close', () => {
      inFlight--;
      if (inFlight === 0) onIdle();
    });
  });

  let running: Promise<void> | undefined;

  async function run() {
    draining.add(app);
    closeAllSockets();

    // Wait for the requests in flight, but not for longer than the timeout.
    let timer: NodeJS.Timeout | undefined;
    const finished = await Promise.race([
      new Promise<boolean>((resolve) => {
        onIdle = () => resolve(true);
        if (inFlight === 0) resolve(true);
      }),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    if (!finished) {
      log(`Shutting down: ${inFlight} request(s) were still running after ${timeoutMs / 1000} s, so they were cut.`);
      app.server.closeAllConnections();
    }

    // Anyone who reconnected here while waiting is sent away again. Closing the
    // app then stops the jobs and real time, and releases the port.
    closeAllSockets();
    await app.close();
    await closeDatabase?.();
  }

  /** Shuts down once, however many times it is asked. */
  return () => (running ??= run());
}

/** The parts of `process` that signal handling uses, so a test does not have to signal itself. */
export type SignalSource = {
  on(signal: 'SIGTERM' | 'SIGINT', listener: () => void): unknown;
};

/**
 * Runs `shutdown` on SIGTERM or SIGINT, then exits. A second signal while it
 * is still going exits at once, for someone who does not want to wait.
 */
export function shutDownOnSignals(
  shutdown: () => Promise<void>,
  {
    source = process,
    exit = (code: number) => process.exit(code),
    log = (message: string, error?: unknown) => console.error(message, error ?? ''),
  }: { source?: SignalSource; exit?: (code: number) => void; log?: (message: string, error?: unknown) => void } = {},
) {
  let signalled = false;
  const handle = () => {
    if (signalled) return exit(1);
    signalled = true;
    shutdown().then(
      () => exit(0),
      (error) => {
        log('Shutting down failed.', error);
        exit(1);
      },
    );
  };
  source.on('SIGTERM', handle);
  source.on('SIGINT', handle);
}
