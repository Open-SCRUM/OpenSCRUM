import { createHmac } from 'node:crypto';
import { GUEST_HOURS } from '@openscrum/shared';
import { getSessionCookie } from 'better-auth/cookies';
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Auth } from './auth.ts';
import { config } from './config.ts';
import { db } from './db/client.ts';
import { rateLimitCounters } from './db/schema.ts';
import { clientAddress } from './live-limits.ts';

// How often people and scripts may use the API, and how much one account or
// organisation may do in a day, so that the hosted service is hard to abuse.
// docs/self-hosting/limits.md lists them all for operators.
//
// The counts are kept in the database (rate_limit_counters), so they are
// shared by every instance and carry on through a restart or a deploy. Each
// count is a fixed window: it starts with the first request counted and starts
// again from nothing once the window is over. The keys hold a keyed hash of
// what is counted, so no address, email or id is stored.
//
// Better Auth limits its own routes (signing in, inviting) in its own table,
// rate_limits, keyed by the address and the route as it keeps them; auth.ts
// sets those up from the same settings.

/** A limit on how many times something may be done in a window of time. */
export type Rule = {
  /** Names the count in the database. */
  name: string;
  /** The most allowed in the window. 0 means no limit. */
  max: number;
  windowSeconds: number;
  /** What someone over the limit is told, before how long to wait. */
  message: string;
};

const MINUTE = 60;
const DAY = 24 * 60 * 60;

/**
 * Every rule, with its environment variable and default. `rate` rules are
 * the per-minute ones that RATE_LIMITS turns on and off; the others are daily
 * caps that always apply. `selfHosted` is the default for a single
 * organisation, where it differs from the hosted service's.
 */
const RULES = {
  perAddress: {
    variable: 'RATE_LIMIT_PER_ADDRESS',
    rate: true,
    windowSeconds: MINUTE,
    hosted: 600,
    message: 'Too many requests from your network.',
  },
  perUser: {
    variable: 'RATE_LIMIT_PER_USER',
    rate: true,
    windowSeconds: MINUTE,
    hosted: 300,
    message: 'Too many requests.',
  },
  signIn: {
    variable: 'RATE_LIMIT_SIGN_IN',
    rate: true,
    windowSeconds: MINUTE,
    hosted: 5,
    message: 'Too many sign-in attempts from your network.',
  },
  signInFailures: {
    variable: 'SIGN_IN_FAILURES_BEFORE_WAIT',
    rate: true,
    windowSeconds: DAY,
    hosted: 5,
    message: 'Too many failed sign-ins for this email address.',
  },
  signInMethod: {
    variable: 'RATE_LIMIT_SIGN_IN_METHOD',
    rate: true,
    windowSeconds: MINUTE,
    hosted: 20,
    message: 'Too many sign-in attempts from your network.',
  },
  guestJoins: {
    variable: 'RATE_LIMIT_GUEST_JOINS',
    rate: true,
    windowSeconds: 10 * MINUTE,
    hosted: 30,
    message: 'Too many guests have joined from your network.',
  },
  guestsPerAddress: {
    variable: 'GUESTS_PER_ADDRESS',
    rate: true,
    windowSeconds: GUEST_HOURS * 60 * 60,
    hosted: 20,
    message: 'Your network has taken as many guest places in this session as it can.',
  },
  trackerRequests: {
    variable: 'RATE_LIMIT_TRACKERS',
    rate: true,
    windowSeconds: MINUTE,
    hosted: 60,
    message: 'Too many requests to the tracker.',
  },
  webhookTests: {
    variable: 'RATE_LIMIT_WEBHOOK_TESTS',
    rate: true,
    windowSeconds: 10 * MINUTE,
    hosted: 10,
    message: 'Too many test deliveries for this organisation.',
  },
  invitationRequests: {
    variable: 'RATE_LIMIT_INVITATIONS',
    rate: true,
    windowSeconds: MINUTE,
    hosted: 20,
    message: 'You are sending invitations too quickly.',
  },
  invitationsPerUser: {
    variable: 'INVITATIONS_PER_USER_PER_DAY',
    rate: false,
    windowSeconds: DAY,
    hosted: 50,
    selfHosted: 0,
    message: 'You have sent as many invitations as one person can in a day.',
  },
  invitationsPerOrganisation: {
    variable: 'INVITATIONS_PER_ORGANISATION_PER_DAY',
    rate: false,
    windowSeconds: DAY,
    hosted: 200,
    selfHosted: 0,
    message: 'This organisation has sent as many invitations as it can in a day.',
  },
  organisationsPerUser: {
    variable: 'ORGANISATIONS_PER_USER_PER_DAY',
    rate: false,
    windowSeconds: DAY,
    hosted: 5,
    message: 'You have created as many organisations as one account can in a day.',
  },
} satisfies Record<
  string,
  { variable: string; rate: boolean; windowSeconds: number; hosted: number; selfHosted?: number; message: string }
>;

/** How many teams, members, meetings and stories one organisation may hold by default. 0 means no limit. */
const QUOTAS = {
  teamsPerOrganisation: { variable: 'TEAMS_PER_ORGANISATION', hosted: 0, selfHosted: 0 },
  membersPerOrganisation: { variable: 'MEMBERS_PER_ORGANISATION', hosted: 0, selfHosted: 0 },
  meetingsPerOrganisation: { variable: 'MEETINGS_PER_ORGANISATION', hosted: 5000, selfHosted: 0 },
  storiesPerOrganisation: { variable: 'STORIES_PER_ORGANISATION', hosted: 50000, selfHosted: 0 },
};

export type RuleName = keyof typeof RULES;
type QuotaName = keyof typeof QUOTAS;

/** The limits an instance runs with (see `limitsFor`). */
export type Limits = Record<RuleName, Rule> &
  Record<QuotaName, number> & {
    /** Whether the per-minute limits apply, Better Auth's included. */
    rateLimits: boolean;
  };

/** Settings to use instead of the environment's, as tests do. */
export type LimitSettings = Partial<Record<RuleName | QuotaName, number> & { rateLimits: boolean }>;

/** A whole number of 0 or more from the environment; undefined when unset or empty. */
function readCount(variable: string) {
  const value = process.env[variable]?.trim();
  if (!value) return undefined;
  if (!/^\d+$/.test(value)) {
    throw new Error(`${variable} must be a whole number of 0 or more (0 for no limit), not "${value}".`);
  }
  return Number(value);
}

/** RATE_LIMITS, read as MULTI_TENANT is: true/false, on/off, yes/no or 1/0. */
function readSwitch(variable: string) {
  const value = process.env[variable]?.trim().toLowerCase();
  if (!value) return undefined;
  if (['true', 'on', 'yes', '1'].includes(value)) return true;
  if (['false', 'off', 'no', '0'].includes(value)) return false;
  throw new Error(`${variable} must be on or off, not "${value}".`);
}

// Read once, when the server starts, so that a mistake stops it at once.
const environment = {
  rateLimits: readSwitch('RATE_LIMITS'),
  ...(Object.fromEntries(
    [...Object.entries(RULES), ...Object.entries(QUOTAS)].map(([name, { variable }]) => [
      name,
      readCount(variable),
    ]),
  ) as Partial<Record<RuleName | QuotaName, number>>),
};

/**
 * The limits for the hosted service (`multiTenant`) or a self-hosted install:
 * `settings`, then the environment, then the defaults. The per-minute limits
 * apply when RATE_LIMITS says so, and otherwise when NODE_ENV is production,
 * as it is in the Docker image (Better Auth's own default). When they are off,
 * their rules have no limit.
 */
export function limitsFor(multiTenant: boolean, settings: LimitSettings = {}): Limits {
  const rateLimits = settings.rateLimits ?? environment.rateLimits ?? process.env.NODE_ENV === 'production';
  const rules = Object.fromEntries(
    Object.entries(RULES).map(([key, spec]) => {
      const name = key as RuleName;
      const fallback = multiTenant ? spec.hosted : 'selfHosted' in spec ? spec.selfHosted : spec.hosted;
      const max = spec.rate && !rateLimits ? 0 : (settings[name] ?? environment[name] ?? fallback);
      return [name, { name, max, windowSeconds: spec.windowSeconds, message: spec.message }];
    }),
  ) as Record<RuleName, Rule>;
  const quota = (name: QuotaName) =>
    settings[name] ?? environment[name] ?? (multiTenant ? QUOTAS[name].hosted : QUOTAS[name].selfHosted);
  return {
    ...rules,
    teamsPerOrganisation: quota('teamsPerOrganisation'),
    membersPerOrganisation: quota('membersPerOrganisation'),
    meetingsPerOrganisation: quota('meetingsPerOrganisation'),
    storiesPerOrganisation: quota('storiesPerOrganisation'),
    rateLimits,
  };
}

// ── Counting ────────────────────────────────────────────────────────────────

// Keyed with AUTH_SECRET, which every instance shares, so that an address
// cannot be found again by hashing every address there is.
const keyOf = (name: string, subject: string) =>
  `${name}:${createHmac('sha256', config.AUTH_SECRET).update(subject).digest('base64url')}`;

const secondsUntil = (resetsAt: Date, now: Date) =>
  Math.max(1, Math.ceil((resetsAt.getTime() - now.getTime()) / 1000));

/** When counts that are over were last deleted, on this instance. */
let lastForgotten = 0;

/** Deletes the counts whose window is over, at most once a minute. */
async function forgetOld(now: Date) {
  if (now.getTime() - lastForgotten < MINUTE * 1000) return;
  lastForgotten = now.getTime();
  await db.delete(rateLimitCounters).where(lt(rateLimitCounters.resetsAt, now));
}

/**
 * Counts one more against `rule` for `subject` (an address, a person's id, an
 * organisation's id), in one statement, so that requests at the same moment
 * on different instances are all counted. Gives back the count so far and the
 * seconds until it starts again.
 */
export async function countOne(rule: Pick<Rule, 'name' | 'windowSeconds'>, subject: string, now = new Date()) {
  await forgetOld(now);
  const resetsAt = new Date(now.getTime() + rule.windowSeconds * 1000);
  const over = sql`${rateLimitCounters.resetsAt} <= ${now.toISOString()}::timestamptz`;
  const [row] = await db
    .insert(rateLimitCounters)
    .values({ key: keyOf(rule.name, subject), count: 1, resetsAt })
    .onConflictDoUpdate({
      target: rateLimitCounters.key,
      set: {
        count: sql`case when ${over} then 1 else ${rateLimitCounters.count} + 1 end`,
        resetsAt: sql`case when ${over} then excluded.resets_at else ${rateLimitCounters.resetsAt} end`,
      },
    })
    .returning({ count: rateLimitCounters.count, resetsAt: rateLimitCounters.resetsAt });
  return { count: row!.count, retryAfter: secondsUntil(row!.resetsAt, now) };
}

/** Takes back one counted against `rule` for `subject`, for something that was refused after all. */
export async function giveBack(rule: Pick<Rule, 'name'>, subject: string) {
  await db
    .update(rateLimitCounters)
    .set({ count: sql`${rateLimitCounters.count} - 1` })
    .where(and(eq(rateLimitCounters.key, keyOf(rule.name, subject)), gt(rateLimitCounters.count, 0)));
}

/** The count so far against `rule` for `subject`, without counting anything: 0 once its window is over. */
export async function countOf(rule: Pick<Rule, 'name'>, subject: string, now = new Date()) {
  const [row] = await db
    .select({ count: rateLimitCounters.count, resetsAt: rateLimitCounters.resetsAt })
    .from(rateLimitCounters)
    .where(and(eq(rateLimitCounters.key, keyOf(rule.name, subject)), gt(rateLimitCounters.resetsAt, now)));
  return row ? { count: row.count, retryAfter: secondsUntil(row.resetsAt, now) } : { count: 0, retryAfter: 0 };
}

/** How long to wait, in words, for a message. */
export function waitFor(seconds: number) {
  if (seconds < 60) return seconds <= 1 ? 'Wait a second and try again.' : `Wait ${seconds} seconds and try again.`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return minutes === 1 ? 'Wait a minute and try again.' : `Wait ${minutes} minutes and try again.`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1 ? 'Try again in an hour.' : `Try again in ${hours} hours.`;
}

/** The error for a request over a limit: a 429 that says how long to wait, in words and in Retry-After. */
export function tooManyRequests(message: string, retryAfter: number): never {
  throw Object.assign(new Error(`${message} ${waitFor(retryAfter)}`), {
    statusCode: 429,
    headers: { 'retry-after': String(retryAfter) },
  });
}

/** Counts one more against `rule` for `subject`, refusing with a 429 once it is over the limit. */
export async function enforce(rule: Rule, subject: string) {
  if (rule.max === 0) return;
  const { count, retryAfter } = await countOne(rule, subject);
  if (count > rule.max) tooManyRequests(rule.message, retryAfter);
}

// ── Failed sign-ins ─────────────────────────────────────────────────────────

// After `signInFailures.max` failed password sign-ins in a row for one email
// address, from anywhere, the next one has to wait: a minute, then twice as
// long after each further failure, up to FAILED_SIGN_IN_LONGEST_WAIT. A
// successful sign-in clears it. Unknown addresses are counted the same way, so
// the wait says nothing about whether an account exists.

/** The longest wait after failed sign-ins, so that someone else's guesses cannot lock a person out for long. */
export const FAILED_SIGN_IN_LONGEST_WAIT = 15 * MINUTE;

const failures = (email: string) => email.trim().toLowerCase();

/** Seconds still to wait before signing in with this address again: 0 if none. */
export const signInWait = async (email: string, now = new Date()) =>
  (await countOf({ name: 'sign-in-wait' }, failures(email), now)).retryAfter;

/** Counts a failed sign-in for this address, and starts the wait once there have been too many. */
export async function signInFailed(rule: Rule, email: string, now = new Date()) {
  if (rule.max === 0) return;
  const { count } = await countOne(rule, failures(email), now);
  if (count < rule.max) return;
  const wait = Math.min(FAILED_SIGN_IN_LONGEST_WAIT, MINUTE * 2 ** (count - rule.max));
  const resetsAt = new Date(now.getTime() + wait * 1000);
  await db
    .insert(rateLimitCounters)
    .values({ key: keyOf('sign-in-wait', failures(email)), count, resetsAt })
    .onConflictDoUpdate({ target: rateLimitCounters.key, set: { count, resetsAt } });
}

/** Forgets the failed sign-ins for this address, after one that worked. */
export async function signInSucceeded(rule: Rule, email: string) {
  await db
    .delete(rateLimitCounters)
    .where(
      inArray(rateLimitCounters.key, [
        keyOf(rule.name, failures(email)),
        keyOf('sign-in-wait', failures(email)),
      ]),
    );
}

// ── Every API route ─────────────────────────────────────────────────────────

declare module 'fastify' {
  interface FastifyInstance {
    /** The limits this app runs with, for routes with limits of their own. */
    limits: Limits;
  }
}

/**
 * The path of the request, decoded as the router decodes it, so that
 * `/%61pi/…` is seen to be the API as it is. One that cannot be decoded is
 * left as it came.
 */
function decodedPath(request: FastifyRequest) {
  const raw = request.url.split('?')[0]!;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Whether the general limits count this request: the API, but not the health
 * check a proxy keeps asking. Judged by the route the router matched, and for
 * a request that matched none (a 404) by its decoded path.
 */
const counted = (request: FastifyRequest) => {
  const path = request.routeOptions.url ?? decodedPath(request);
  return path.startsWith('/api/') && path !== '/api/health';
};

/** What Better Auth says when one of its own limits is reached. */
const BETTER_AUTH_TOO_MANY = 'Too many requests. Please try again later.';

/**
 * Makes `auth.limits` the app's, and limits every API request: per address
 * before anything else is done with it, and per signed-in person once every
 * hook that finds who they are has run. Call it before any route is
 * registered, so that the hooks reach them all.
 */
export function addRateLimits(app: FastifyInstance, auth: Pick<Auth, 'limits' | 'api'>) {
  const { limits } = auth;
  app.decorate('limits', limits);

  app.addHook('onRequest', async (request) => {
    if (counted(request)) await enforce(limits.perAddress, clientAddress(request));
  });

  /**
   * Who is asking, for the limit per person. Most routes have found them by
   * now (`request.org`, see app.ts). The rest, such as the account's routes
   * and Better Auth's own, and anyone signed in without an organisation, are
   * looked up from their session, when the request has a session cookie. A
   * request with an API token has the token's own limit (see api-tokens.ts)
   * rather than its owner's.
   */
  const signedInAs = async (request: FastifyRequest) => {
    const { org } = request;
    if (org) return org.token ? undefined : org.user.id;
    const headers = fromNodeHeaders(request.headers);
    if (!getSessionCookie(headers)) return undefined;
    // Without refreshing it: a refresh here would move the session's expiry
    // on but drop the renewed cookie, and the route's own lookup, finding it
    // already renewed, would not send one, so the browser's cookie would run out.
    return (await auth.api.getSession({ headers, query: { disableRefresh: true } }))?.user.id;
  };

  const limitPerPerson = async (request: FastifyRequest) => {
    if (limits.perUser.max === 0 || !counted(request)) return;
    const userId = await signedInAs(request);
    if (userId) await enforce(limits.perUser, userId);
  };

  // A route's own preHandler hooks run after every hook its plugins added, so
  // this one, added last to each route, comes after any that sets `request.org`.
  app.addHook('onRoute', (route) => {
    route.preHandler = [route.preHandler ?? []].flat().concat(limitPerPerson as never);
  });

  // Better Auth answers its own limits with a 429 that has X-Retry-After but
  // not the standard Retry-After, and a message that does not say what was
  // limited or for how long.
  const betterAuthMessages: Record<string, string> = {
    '/api/auth/sign-in/email': limits.signIn.message,
    '/api/auth/organization/invite-member': limits.invitationRequests.message,
  };
  app.addHook('onSend', async (request: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    const retryAfter = Number(reply.getHeader('x-retry-after'));
    if (reply.statusCode !== 429 || request.routeOptions.url !== '/api/auth/*' || !(retryAfter > 0)) {
      return payload;
    }
    reply.header('retry-after', String(retryAfter));
    let said: unknown;
    try {
      said = JSON.parse(String(payload)).message;
    } catch {
      return payload;
    }
    if (said !== BETTER_AUTH_TOO_MANY) return payload;
    const message = betterAuthMessages[decodedPath(request)] ?? 'Too many attempts.';
    return JSON.stringify({ code: 'TOO_MANY_REQUESTS', message: `${message} ${waitFor(retryAfter)}`, retryAfter });
  });
}
