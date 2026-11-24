import { fromNodeHeaders } from 'better-auth/node';
import { lt } from 'drizzle-orm';
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { InMemoryRateLimiter } from './api-tokens.ts';
import type { Auth } from './auth.ts';
import { config } from './config.ts';
import { db } from './db/client.ts';
import { errorEvents } from './db/schema.ts';
import { jobs, type Job } from './jobs.ts';

// Errors are kept in OpenSCRUM's own database for the operator dashboard, so
// that the operator hears of them before people complain, and nothing is sent
// to anyone else. What is kept is only what helps to find the fault: never an
// IP address, a raw URL or query string, or anything from the page.

/** The commit the server was built from, which the Docker image is given; `dev` otherwise. */
export const RELEASE = process.env.RELEASE || 'dev';

/** How long errors are kept. */
export const KEPT_DAYS = 30;
const DAY_MS = 86_400_000;

/** The longest of each field that is kept. */
const LIMITS = { message: 1000, stack: 4096, route: 300, userAgent: 500 };
/** The largest report a browser may send, in bytes. */
const MAX_REPORT_BYTES = 8 * 1024;
/** How many reports one address may send in a minute. */
const REPORTS_PER_MINUTE = 10;

type ErrorEvent = Omit<typeof errorEvents.$inferInsert, 'id' | 'occurredAt' | 'release'>;

/** Recordings still being written, so that tests can wait for them. */
const pending = new Set<Promise<void>>();

/**
 * Writes an error in the background. It never throws and is never waited for:
 * a problem with it is only logged, so recording cannot fail or slow a response.
 */
function record(event: () => Promise<ErrorEvent>) {
  const writing = (async () => {
    try {
      await db.insert(errorEvents).values({ ...(await event()), release: RELEASE });
    } catch (error) {
      console.error('An error could not be recorded:', error);
    }
  })();
  pending.add(writing);
  void writing.finally(() => pending.delete(writing));
}

/** Resolves once every error recorded so far is written. For tests. */
export async function recordingsSettled() {
  while (pending.size > 0) await Promise.all(pending);
}

/** A path without its query string or fragment, which can hold secrets. */
const withoutQuery = (path: string) => path.replace(/[?#].*$/s, '');

/**
 * Whether a response of 500 or more is deliberate rather than a fault: the 503
 * that /api/health answers while a server stops (shutdown.ts), so that a proxy
 * sends it nothing new. Every deploy causes it. A health check that fails
 * because the database does not answer is a 500, and is still recorded.
 */
const deliberate = (route: string | undefined, status: number) => route === '/api/health' && status === 503;

/**
 * Records every response with a status of 500 or more, except a deliberate
 * one: its route's pattern (never the URL, whose path and query can hold
 * tokens such as invitation ids), the error and who was signed in. Call it
 * before any route is registered.
 */
export function recordServerErrors(app: FastifyInstance, auth: Auth) {
  const thrown = new WeakMap<FastifyRequest, Error>();
  app.addHook('onError', async (request, _reply, error) => {
    thrown.set(request, error);
  });
  app.addHook('onResponse', async (request, reply) => {
    const status = reply.statusCode;
    if (status < 500 || deliberate(request.routeOptions.url, status)) return;
    const error = thrown.get(request);
    record(async () => ({
      source: 'server',
      message: (error?.message || `Answered with status ${status}`).slice(0, LIMITS.message),
      stack: error?.stack?.slice(0, LIMITS.stack) ?? null,
      route: request.routeOptions.url ?? null,
      method: request.method,
      status,
      userId: request.org?.user.id ?? (await signedInUser(request, auth)),
    }));
  });
}

/** Who is signed in, if anyone; for a request whose route did not look. */
async function signedInUser(request: FastifyRequest, auth: Auth) {
  try {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    return session?.user.id ?? null;
  } catch {
    return null;
  }
}

/** A string shortened to `length`, rather than refused for being long. */
const shortened = (length: number) => z.string().transform((value) => value.slice(0, length));

/** What a browser reports, and nothing else (see apps/web/src/errors.ts). */
const clientReportSchema = z.object({
  message: shortened(LIMITS.message).pipe(z.string().min(1)),
  stack: shortened(LIMITS.stack).optional(),
  route: shortened(LIMITS.route).optional(),
  userAgent: shortened(LIMITS.userAgent).optional(),
});

/**
 * Whether a request came from a page of this instance. Browsers send `Origin`
 * with a POST; `Sec-Fetch-Site` is for one that did not.
 */
function sameOrigin(request: FastifyRequest) {
  const origin = request.headers.origin;
  if (origin) return origin === new URL(config.PUBLIC_URL).origin;
  return request.headers['sec-fetch-site'] === 'same-origin';
}

/**
 * The address a report came from, for the rate limit only: it is never stored.
 * Behind a proxy, such as Caddy in the Docker setup, every request comes from
 * the proxy, which adds the address it saw last in X-Forwarded-For.
 */
function clientAddress(request: FastifyRequest) {
  const forwarded = [request.headers['x-forwarded-for'] ?? []].flat().join(',');
  return forwarded.split(',').at(-1)?.trim() || request.ip;
}

/** Where browsers report their errors. Signed out or in, from this instance's own pages only. */
export const clientErrorRoutes: FastifyPluginAsync = async (app) => {
  const limiter = new InMemoryRateLimiter(REPORTS_PER_MINUTE);

  app.post('/api/client-errors', { bodyLimit: MAX_REPORT_BYTES }, async (request, reply) => {
    if (!sameOrigin(request)) return reply.code(403).send({ error: 'Reports are only taken from this site.' });
    if (!limiter.allow(clientAddress(request))) {
      return reply.code(429).send({ error: 'Too many error reports. Try again in a minute.' });
    }
    const parsed = clientReportSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Not an error report.' });
    const { message, stack, route, userAgent } = parsed.data;
    record(async () => ({
      source: 'browser',
      message,
      stack: stack ?? null,
      route: route ? withoutQuery(route) : null,
      userAgent: userAgent ?? null,
    }));
    return reply.code(204).send();
  });
};

/** Deletes the errors older than KEPT_DAYS. `now` is a parameter so that tests can choose the day. */
export async function deleteOldErrors(now = new Date()) {
  await db.delete(errorEvents).where(lt(errorEvents.occurredAt, new Date(now.getTime() - KEPT_DAYS * DAY_MS)));
}

/** Deletes old errors once a day. Registered below, so that it runs wherever the server does. */
export const errorCleanupJob: Job = { name: 'error-cleanup', everyMs: DAY_MS, run: () => deleteOldErrors() };
jobs.register(errorCleanupJob);
