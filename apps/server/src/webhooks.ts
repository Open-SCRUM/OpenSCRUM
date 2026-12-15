import { createHmac, randomBytes } from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {
  webhookSchema,
  type InstanceWebhookEvent,
  type WebhookDeliveryView,
  type WebhookEvent,
  type WebhookMeetingType,
} from '@openscrum/shared';
import { and, arrayContains, asc, desc, eq, isNull, lte, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { recordAuditEvent, sanitiseWebhookHost, type AuditActorInput } from './audit-log.ts';
import { config } from './config.ts';
import { decrypt, encrypt } from './crypto.ts';
import {
  healthCheckActionsCodec,
  healthCheckAreasCodec,
  healthChecksCodec,
  planningSessionsCodec,
  planningStoriesCodec,
  refinementsCodec,
  refinementStoriesCodec,
  retrospectiveActionsCodec,
  retrospectivesCodec,
  sprintReviewActionsCodec,
  sprintReviewsCodec,
} from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { db } from './db/client.ts';
import {
  healthChecks,
  planningSessions,
  planningStories,
  refinements,
  refinementStories,
  retrospectiveActions,
  healthCheckActions,
  healthCheckAreas,
  retrospectives,
  sprintReviewActions,
  sprintReviews,
  teamChatChannels,
  users,
  webhookDeliveries,
  webhooks,
} from './db/schema.ts';
import { fail } from './http.ts';
import { enforce } from './rate-limits.ts';
import { jobs, type Job } from './jobs.ts';

// An organisation can ask to be told when things happen. `emit` queues an
// event for every webhook that wants it; the delivery job sends what is
// queued, retrying with a longer wait each time, and the routes below let
// owners and admins manage webhooks and read what was sent. The instance's
// administrators have webhooks of their own (instance-webhooks.ts), which are
// stored, sent and managed by the same code: they are the ones without an
// organisation. A team's Slack or Teams channel (chat-notifications.ts) is
// sent its messages through the same queue, as deliveries of the channel's.

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** How long to wait before each retry. A delivery is tried once, then after each of these. */
export const RETRY_DELAYS_MS = [1, 5, 30, 120, 360, 720].map((minutes) => minutes * MINUTE_MS);
/** How many times a delivery is tried before it is given up on. */
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
/** A webhook is turned off once its deliveries have failed for this long without one succeeding. */
export const DISABLE_AFTER_MS = 3 * DAY_MS;
/** How long the receiver has to answer. */
export const SEND_TIMEOUT_MS = 10_000;
/** How many deliveries are kept for each webhook, and shown in its log. */
export const KEPT_DELIVERIES = 50;
/** The most webhooks one organisation, or the instance, has, so that it cannot fill the database. */
export const MAX_WEBHOOKS = 20;
/** How many deliveries one run of the job sends, and how many it sends at the same time. */
const RUN_LIMIT = 100;
const RUN_PARALLEL = 10;
/** The event of the test delivery, which is tried once and does not count towards turning a webhook off. */
const TEST_EVENT = 'webhook.test';
/** The event of a chat channel's test message, which is tried once and does not count towards it failing. */
export const CHAT_TEST_EVENT = 'chat.test';

// ── Addresses OpenSCRUM refuses to send to ──────────────────────────────────

/** Addresses that are not on the public internet: this machine, private networks and link-local ranges. */
const privateRanges = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // shared address space, used by carriers and some clouds
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, which includes cloud metadata services
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4], // multicast and everything reserved above it
] as const) {
  privateRanges.addSubnet(address, prefix, 'ipv4');
}
for (const [address, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
  // The ranges below carry an IPv4 address inside, which may be a private one,
  // and a gateway turns them into IPv4. They are refused whole.
  ['64:ff9b::', 96], // NAT64
  ['64:ff9b:1::', 48], // NAT64 for a network's own use
  ['2002::', 16], // 6to4
  ['2001::', 32], // Teredo
] as const) {
  privateRanges.addSubnet(address, prefix, 'ipv6');
}

/** Whether an IP address is somewhere a webhook must not be sent to in the hosted edition. */
export function isPrivateAddress(address: string) {
  const family = net.isIP(address);
  // An IPv4 address written as IPv6 (::ffff:127.0.0.1) is checked as the IPv4 one by BlockList.
  return family === 0 || privateRanges.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** Thrown for an address OpenSCRUM will not send to, with a reason fit to show. */
class Refused extends Error {}

/** How a webhook is sent, as far as it differs between the editions. */
export type SendOptions = {
  /** The hosted edition refuses private addresses. */
  multiTenant: boolean;
  timeoutMs: number;
  /** Looks a host name up. Only tests change it. */
  lookup?: (host: string) => Promise<{ address: string; family: number }[]>;
};
const defaultOptions = (): SendOptions => ({
  multiTenant: config.MULTI_TENANT,
  timeoutMs: SEND_TIMEOUT_MS,
});

/**
 * The addresses a host name stands for now. In the hosted edition this throws
 * if any of them is not public. The caller connects to the addresses returned
 * rather than looking the name up again, so the check and the connection
 * cannot disagree.
 */
async function resolveAllowed(hostname: string, multiTenant: boolean, lookup: SendOptions['lookup']) {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (multiTenant && (host === 'localhost' || host.endsWith('.localhost'))) {
    throw new Refused('That address points back at the server, which is not allowed.');
  }
  const addresses = net.isIP(host)
    ? [{ address: host, family: net.isIP(host) }]
    : await (lookup ?? ((name) => dns.lookup(name, { all: true })))(host).catch(() => {
        throw new Refused('That address could not be found.');
      });
  if (multiTenant && addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Refused('That address points to a private network, which is not allowed.');
  }
  return addresses;
}

/**
 * Checks an address a person typed in. It must be https, or http for
 * localhost on a self-hosted install, and in the hosted edition it must not
 * lead to a private address.
 */
export async function parseUrl(text: string, multiTenant: boolean) {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    fail(400, 'That is not a web address.');
  }
  const localhost = url.protocol === 'http:' && url.hostname === 'localhost' && !multiTenant;
  if (url.protocol !== 'https:' && !localhost) {
    fail(400, 'The address must start with https://.');
  }
  try {
    // A self-hosted install may reach anything, and its server may not reach the address yet.
    if (multiTenant) await resolveAllowed(url.hostname, multiTenant, undefined);
  } catch (error) {
    if (error instanceof Refused) fail(400, error.message);
    throw error;
  }
  return url;
}

// ── Sending ─────────────────────────────────────────────────────────────────

/** The signature a receiver checks: `t=<unix time>,v1=<hex HMAC-SHA-256 of "t.body">`, keyed with the secret. */
export function sign(secret: string, body: string, time = Math.floor(Date.now() / 1000)) {
  return `t=${time},v1=${createHmac('sha256', secret).update(`${time}.${body}`).digest('hex')}`;
}

/** What went wrong in words for the person reading the log. */
function describe(error: unknown, timeoutMs: number) {
  if (error instanceof Refused) return error.message;
  const code = (error as NodeJS.ErrnoException).code ?? '';
  if (code === 'ETIMEDOUT' || code === 'OPENSCRUM_TIMEOUT') {
    return `There was no answer within ${Math.round(timeoutMs / 1000)} seconds.`;
  }
  if (code === 'ECONNREFUSED') return 'The connection was refused.';
  if (code === 'ECONNRESET') return 'The connection was closed before an answer.';
  if (code === 'ENOTFOUND') return 'That address could not be found.';
  if (/CERT|SSL|TLS|SELF_SIGNED|ISSUER/i.test(code)) return 'The certificate could not be verified.';
  return `The request failed (${code || (error as Error).message}).`.slice(0, 200);
}

/**
 * Posts `body` and resolves with the status code. Never follows a redirect: it
 * is an answer like any other, and a redirect would be a way to reach an
 * address that was not checked.
 */
async function post(url: URL, headers: Record<string, string>, body: string, options: SendOptions) {
  const addresses = await resolveAllowed(url.hostname, options.multiTenant, options.lookup);
  return new Promise<number>((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).request(url, {
      method: 'POST',
      headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
      // Connect to what was just checked, and to nothing else.
      lookup: ((_host: string, lookupOptions: { all?: boolean }, callback: Function) =>
        lookupOptions.all
          ? callback(null, addresses)
          : callback(null, addresses[0]!.address, addresses[0]!.family)) as net.LookupFunction,
      // A new connection each time, so that none can be reused for another address.
      agent: false,
    });
    const timer = setTimeout(
      () => request.destroy(Object.assign(new Error('Timed out'), { code: 'OPENSCRUM_TIMEOUT' })),
      options.timeoutMs,
    );
    request.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    request.on('response', (response) => {
      clearTimeout(timer);
      // Only the status matters; whatever else comes is not read.
      response.on('error', () => {});
      response.destroy();
      resolve(response.statusCode ?? 0);
    });
    request.end(body);
  });
}

type StoredDelivery = typeof webhookDeliveries.$inferSelect;
type StoredWebhook = typeof webhooks.$inferSelect;

/** The body that is sent for a delivery. It is the same on every try. */
const bodyOf = (delivery: StoredDelivery, payload: unknown) =>
  JSON.stringify({
    id: delivery.id,
    event: delivery.event,
    createdAt: delivery.createdAt.toISOString(),
    // An instance webhook's deliveries belong to no organisation.
    ...(delivery.organizationId && { organizationId: delivery.organizationId }),
    data: payload,
  });

/**
 * Posts a delivery's body once, and says how it went: the status code the
 * receiver answered, if it did, and what went wrong in words, if anything.
 * Where to and with which headers is worked out as part of the try, so that a
 * secret that can no longer be decrypted is a failed try like any other.
 */
async function sendOnce(
  target: () => Promise<{ url: string; headers: Record<string, string>; body: string }>,
  options: SendOptions,
) {
  let responseCode: number | null = null;
  let error: string | null = null;
  try {
    const { url, headers, body } = await target();
    responseCode = await post(new URL(url), headers, body, options);
    if (responseCode < 200 || responseCode >= 300) {
      error = responseCode >= 300 && responseCode < 400
        ? `The receiver answered with a redirect (${responseCode}), which is not followed.`
        : `The receiver answered ${responseCode}.`;
    }
  } catch (failure) {
    error = describe(failure, options.timeoutMs);
  }
  return { responseCode, error };
}

const isTest = (delivery: StoredDelivery) => delivery.event === TEST_EVENT || delivery.event === CHAT_TEST_EVENT;

/**
 * Records how a try went: delivered, or failed with the next try scheduled,
 * or failed for good once it has run out of tries. A test is tried once.
 */
async function recordTry(
  delivery: StoredDelivery,
  { responseCode, error }: { responseCode: number | null; error: string | null },
  now: Date,
) {
  const attempts = delivery.attempts + 1;
  if (!error) {
    await db
      .update(webhookDeliveries)
      .set({ status: 'delivered', attempts, responseCode, error: null, lastAttemptAt: now })
      .where(eq(webhookDeliveries.id, delivery.id));
    return;
  }
  const finished = isTest(delivery) || attempts >= MAX_ATTEMPTS;
  await db
    .update(webhookDeliveries)
    .set({
      status: finished ? 'failed' : 'pending',
      attempts,
      responseCode,
      error,
      lastAttemptAt: now,
      nextAttemptAt: finished ? delivery.nextAttemptAt : new Date(now.getTime() + RETRY_DELAYS_MS[attempts - 1]!),
    })
    .where(eq(webhookDeliveries.id, delivery.id));
}

/**
 * Tries a delivery once and records what happened: delivered, or failed with
 * the next try scheduled, or failed for good once it has run out of tries. A
 * webhook whose deliveries have failed for three days without a success is
 * turned off.
 */
async function attempt(
  delivery: StoredDelivery,
  webhook: StoredWebhook,
  options: SendOptions = defaultOptions(),
) {
  const result = await sendOnce(async () => {
    const orgCrypto = webhook.organizationId ? await getOrgCrypto(webhook.organizationId) : undefined;
    const payload = orgCrypto
      ? orgCrypto.decryptJson('webhook_deliveries.payload', delivery.payload)
      : delivery.payload;
    const body = bodyOf(delivery, payload);
    const url = orgCrypto ? orgCrypto.decrypt('webhooks.url', webhook.url) : webhook.url;
    const secret = orgCrypto
      ? orgCrypto.decryptSecret('webhooks.secret', webhook.secret)
      : decrypt(webhook.secret);
    return {
      url,
      body,
      headers: {
        'content-type': 'application/json',
        'user-agent': 'OpenSCRUM-Webhooks',
        'openscrum-event': delivery.event,
        'openscrum-delivery': delivery.id,
        'openscrum-signature': sign(secret, body),
      },
    };
  }, options);
  const now = new Date();
  await recordTry(delivery, result, now);
  const { error } = result;
  if (!error) {
    if (webhook.failingSince) {
      await db.update(webhooks).set({ failingSince: null }).where(eq(webhooks.id, webhook.id));
    }
    return;
  }

  // A test is the person's own check, so it says nothing about how the webhook has been doing.
  if (isTest(delivery)) return;
  const failingSince = webhook.failingSince ?? now;
  const turnOff = now.getTime() - failingSince.getTime() >= DISABLE_AFTER_MS;
  await db
    .update(webhooks)
    .set({
      failingSince,
      ...(turnOff && {
        enabled: false,
        disabledReason: `Turned off because every delivery has failed since ${failingSince.toISOString().slice(0, 10)}. The latest error: ${error}`,
      }),
    })
    .where(eq(webhooks.id, webhook.id));
}

type StoredChatChannel = typeof teamChatChannels.$inferSelect;

/**
 * Tries a chat message once and records what happened, retrying as for a
 * webhook. Its body is already in the chat's format and is sent as it is:
 * Slack and Teams know nothing of signatures. A channel whose latest message
 * failed is marked as failing, with why, until one gets through; it is never
 * turned off.
 */
async function attemptChat(
  delivery: StoredDelivery,
  channel: StoredChatChannel,
  options: SendOptions = defaultOptions(),
) {
  const result = await sendOnce(async () => {
    const orgCrypto = await getOrgCrypto(channel.organizationId);
    const payload = orgCrypto.decryptJson('webhook_deliveries.payload', delivery.payload);
    return {
      url: orgCrypto.decryptSecret('team_chat_channels.url', channel.url),
      body: JSON.stringify(payload),
      headers: { 'content-type': 'application/json', 'user-agent': 'OpenSCRUM-Webhooks' },
    };
  }, options);
  const now = new Date();
  await recordTry(delivery, result, now);
  if (!result.error) {
    if (channel.failingSince) {
      await db
        .update(teamChatChannels)
        .set({ failingSince: null, lastError: null })
        .where(eq(teamChatChannels.id, channel.id));
    }
    return;
  }
  // As for a webhook, a test says nothing about how the channel has been doing.
  if (isTest(delivery)) return;
  await db
    .update(teamChatChannels)
    .set({ failingSince: channel.failingSince ?? now, lastError: result.error })
    .where(eq(teamChatChannels.id, channel.id));
}

/**
 * Sends what is due. Deliveries for a webhook that has been turned off since
 * are given up on. Run by the job, and by tests.
 */
export async function runDeliveries(options: SendOptions = defaultOptions()) {
  await db.execute(sql`
    update webhook_deliveries d set status = 'failed', error = 'The webhook was turned off.'
    from webhooks w
    where w.id = d.webhook_id and d.status = 'pending' and not w.enabled
  `);
  const due = await db
    .select({ delivery: webhookDeliveries, webhook: webhooks, channel: teamChatChannels })
    .from(webhookDeliveries)
    .leftJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
    .leftJoin(teamChatChannels, eq(teamChatChannels.id, webhookDeliveries.chatChannelId))
    // Due by the database's own clock, which also stamps next_attempt_at: the
    // app's clock has only milliseconds, so a delivery queued within the same
    // millisecond could otherwise look not yet due and wait a whole tick.
    .where(and(eq(webhookDeliveries.status, 'pending'), lte(webhookDeliveries.nextAttemptAt, sql`now()`)))
    .orderBy(asc(webhookDeliveries.nextAttemptAt))
    .limit(RUN_LIMIT);
  for (let start = 0; start < due.length; start += RUN_PARALLEL) {
    await Promise.all(
      due.slice(start, start + RUN_PARALLEL).map(({ delivery, webhook, channel }) =>
        // One delivery failing to be recorded must not hold back the others.
        // Each is for a webhook or a chat channel, which the database makes sure of.
        (webhook ? attempt(delivery, webhook, options) : attemptChat(delivery, channel!, options)).catch(
          (error) => console.error(`Sending webhook delivery ${delivery.id} failed:`, error),
        ),
      ),
    );
  }
  // Only the newest deliveries of each webhook and chat channel are kept, and none that is still waiting to be sent.
  await db.execute(sql`
    delete from webhook_deliveries where id in (
      select id from (
        select id, status,
          row_number() over (
            partition by coalesce(webhook_id, chat_channel_id) order by created_at desc, id desc
          ) as place
        from webhook_deliveries
      ) ranked
      where place > ${KEPT_DELIVERIES} and status <> 'pending'
    )
  `);
}

/** Deletes an organisation's deliveries older than `days`, for the retention setting. */
export async function deleteOldDeliveries(organizationId: string, days: number) {
  await db.execute(sql`
    delete from webhook_deliveries
    where organization_id = ${organizationId}::uuid and status <> 'pending'
      and created_at < ${new Date(Date.now() - days * DAY_MS).toISOString()}::timestamptz
  `);
}

/** Sends queued deliveries, every ten seconds. Registered below, so that it runs wherever the server does. */
export const webhookDeliveryJob: Job = { name: 'webhook-deliveries', everyMs: 10_000, run: () => runDeliveries() };
jobs.register(webhookDeliveryJob);

// ── Events ──────────────────────────────────────────────────────────────────

/** The webhooks of an organisation, or the instance's own with `null`. */
const ofScope = (organizationId: string | null) =>
  organizationId === null ? isNull(webhooks.organizationId) : eq(webhooks.organizationId, organizationId);

/**
 * Queues an event for each enabled webhook of the organisation that wants it.
 * `payload` says what happened; pass a function to have it worked out only if
 * a webhook is listening. It never throws: an event that cannot be queued must
 * not stop the meeting it is about.
 */
export async function emit(
  organizationId: string,
  event: WebhookEvent,
  payload: object | (() => Promise<object>),
) {
  // Worked out at most once, for the webhooks and the listeners together.
  let worked: Promise<object> | undefined;
  const once = () => (worked ??= typeof payload === 'function' ? payload() : Promise.resolve(payload));
  await queue(organizationId, event, once);
  for (const listener of emitListeners) {
    try {
      await listener(organizationId, event, once);
    } catch (error) {
      console.error(`A listener for the ${event} event failed:`, error);
    }
  }
}

/** Told about every event `emit` is given: the chat notifications listen this way. */
export type EmitListener = (
  organizationId: string,
  event: WebhookEvent,
  payload: () => Promise<object>,
) => Promise<void>;
const emitListeners = new Set<EmitListener>();

/** Calls `listener` for every event emitted from now on. Returns a function that stops it. */
export function onEmit(listener: EmitListener) {
  emitListeners.add(listener);
  return () => void emitListeners.delete(listener);
}

/** Where events are queued: the database, or a transaction to queue them along with what it records. */
type Executor = Pick<typeof db, 'select' | 'insert'>;

/**
 * Queues an event for each enabled instance webhook that wants it, as `emit`
 * does for an organisation's, but with `executor` and throwing when it cannot:
 * given a transaction, the event is queued together with what the
 * transaction records, or not at all.
 */
export const emitToInstance = (
  event: InstanceWebhookEvent,
  payload: object | (() => Promise<object>),
  executor: Executor = db,
) => queueWith(executor, null, event, payload);

async function queue(
  organizationId: string | null,
  event: WebhookEvent | InstanceWebhookEvent,
  payload: object | (() => Promise<object>),
) {
  try {
    await queueWith(db, organizationId, event, payload);
  } catch (error) {
    console.error(`Could not queue the ${event} webhook event:`, error);
  }
}

async function queueWith(
  executor: Executor,
  organizationId: string | null,
  event: WebhookEvent | InstanceWebhookEvent,
  payload: object | (() => Promise<object>),
) {
  const listening = await executor
    .select({ id: webhooks.id })
    .from(webhooks)
    .where(and(ofScope(organizationId), eq(webhooks.enabled, true), arrayContains(webhooks.events, [event])));
  if (listening.length === 0) return;
  const data = typeof payload === 'function' ? await payload() : payload;
  const storedPayload = organizationId
    ? (await getOrgCrypto(organizationId)).encryptJson('webhook_deliveries.payload', data)
    : data;
  await executor
    .insert(webhookDeliveries)
    .values(listening.map(({ id }) => ({ organizationId, webhookId: id, event, payload: storedPayload })));
}

/**
 * Queues a message for a team's chat channel, its body already in the chat's
 * format. Given a transaction, it is queued together with what that records.
 */
export async function queueChat(
  channel: Pick<StoredChatChannel, 'id' | 'organizationId'>,
  event: string,
  body: object,
  executor: Executor = db,
) {
  const orgCrypto = await getOrgCrypto(channel.organizationId);
  await executor.insert(webhookDeliveries).values({
    organizationId: channel.organizationId,
    chatChannelId: channel.id,
    event,
    payload: orgCrypto.encryptJson('webhook_deliveries.payload', body),
  });
}

/**
 * Sends a chat channel's test message now and says how it went. It is queued
 * held back for a minute meanwhile, so that the job does not send it too, and
 * is tried once.
 */
export async function sendChatTest(channel: StoredChatChannel, body: object, options: SendOptions) {
  const orgCrypto = await getOrgCrypto(channel.organizationId);
  const [delivery] = await db
    .insert(webhookDeliveries)
    .values({
      organizationId: channel.organizationId,
      chatChannelId: channel.id,
      event: CHAT_TEST_EVENT,
      payload: orgCrypto.encryptJson('webhook_deliveries.payload', body),
      nextAttemptAt: new Date(Date.now() + MINUTE_MS),
    })
    .returning();
  await attemptChat(delivery!, channel, options);
  const [done] = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, delivery!.id));
  return { delivered: done!.status === 'delivered', error: done!.error };
}

const meetingPaths: Record<WebhookMeetingType, string> = {
  planning: '/planning',
  retrospective: '/retrospectives',
  refinement: '/refinement',
  health_check: '/health-checks',
  sprint_review: '/sprint-reviews',
};

/** A link to a meeting in the app. */
const meetingLink = (type: WebhookMeetingType, id: string) =>
  `${config.PUBLIC_URL.replace(/\/$/, '')}${meetingPaths[type]}/${id}`;

/** What the events say about a meeting. */
export async function meetingPayload(organizationId: string, type: WebhookMeetingType, id: string) {
  const [meeting] = await (
    {
      planning: () =>
        db
          .select({ name: planningSessions.name, teamId: planningSessions.teamId })
          .from(planningSessions)
          .where(and(eq(planningSessions.id, id), eq(planningSessions.organizationId, organizationId))),
      retrospective: () =>
        db
          .select({ name: retrospectives.name, teamId: retrospectives.teamId })
          .from(retrospectives)
          .where(and(eq(retrospectives.id, id), eq(retrospectives.organizationId, organizationId))),
      refinement: () =>
        db
          .select({ name: refinements.name, teamId: refinements.teamId })
          .from(refinements)
          .where(and(eq(refinements.id, id), eq(refinements.organizationId, organizationId))),
      health_check: () =>
        db
          .select({ name: healthChecks.name, teamId: healthChecks.teamId })
          .from(healthChecks)
          .where(and(eq(healthChecks.id, id), eq(healthChecks.organizationId, organizationId))),
      sprint_review: () =>
        db
          .select({ name: sprintReviews.name, teamId: sprintReviews.teamId })
          .from(sprintReviews)
          .where(and(eq(sprintReviews.id, id), eq(sprintReviews.organizationId, organizationId))),
    } satisfies Record<WebhookMeetingType, () => Promise<{ name: string; teamId: string | null }[]>>
  )[type]();
  if (!meeting) throw new Error(`The ${type} meeting ${id} does not exist`);
  const orgCrypto = await getOrgCrypto(organizationId);
  const nameCodec = {
    planning: planningSessionsCodec,
    retrospective: retrospectivesCodec,
    refinement: refinementsCodec,
    health_check: healthChecksCodec,
    sprint_review: sprintReviewsCodec,
  }[type];
  const { name } = nameCodec.decrypt(orgCrypto, { name: meeting.name });
  return { meeting: { id, type, name, teamId: meeting.teamId, url: meetingLink(type, id) } };
}

/** What `estimate.agreed` says: the story and its estimate, never how anyone voted. */
export async function estimatePayload(organizationId: string, storyId: string) {
  const [rawStory] = await db
    .select({
      sessionId: planningStories.sessionId,
      title: planningStories.title,
      key: planningStories.externalKey,
      externalUrl: planningStories.externalUrl,
      estimate: planningStories.estimate,
    })
    .from(planningStories)
    .where(and(eq(planningStories.id, storyId), eq(planningStories.organizationId, organizationId)));
  if (!rawStory) throw new Error(`The story ${storyId} does not exist`);
  const orgCrypto = await getOrgCrypto(organizationId);
  const story = planningStoriesCodec.decrypt(orgCrypto, rawStory);
  return {
    ...(await meetingPayload(organizationId, 'planning', story.sessionId)),
    story: { id: storyId, title: story.title, key: story.key, url: story.externalUrl },
    estimate: story.estimate,
  };
}

/** What `action_item.created` says: the item and who it is for, never who wrote any card. */
export async function actionItemPayload(
  organizationId: string,
  type: 'retrospective' | 'health_check' | 'sprint_review',
  actionId: string,
) {
  const found =
    type === 'retrospective'
      ? await db
          .select({
            meetingId: retrospectiveActions.retrospectiveId,
            title: retrospectiveActions.title,
            ownerId: retrospectiveActions.ownerId,
            ownerName: users.name,
          })
          .from(retrospectiveActions)
          .leftJoin(users, eq(users.id, retrospectiveActions.ownerId))
          .where(
            and(
              eq(retrospectiveActions.id, actionId),
              eq(retrospectiveActions.organizationId, organizationId),
            ),
          )
      : type === 'sprint_review'
        ? await db
            .select({
              meetingId: sprintReviewActions.sprintReviewId,
              title: sprintReviewActions.title,
              ownerId: sprintReviewActions.ownerId,
              ownerName: users.name,
            })
            .from(sprintReviewActions)
            .leftJoin(users, eq(users.id, sprintReviewActions.ownerId))
            .where(
              and(
                eq(sprintReviewActions.id, actionId),
                eq(sprintReviewActions.organizationId, organizationId),
              ),
            )
        : await db
            .select({
              meetingId: healthCheckActions.healthCheckId,
              title: healthCheckActions.title,
              ownerId: healthCheckActions.ownerId,
              ownerName: users.name,
              area: healthCheckAreas.name,
            })
            .from(healthCheckActions)
            .leftJoin(users, eq(users.id, healthCheckActions.ownerId))
            .leftJoin(healthCheckAreas, eq(healthCheckAreas.id, healthCheckActions.areaId))
            .where(
              and(
                eq(healthCheckActions.id, actionId),
                eq(healthCheckActions.organizationId, organizationId),
              ),
            );
  const action = found[0];
  if (!action) throw new Error(`The action item ${actionId} does not exist`);
  const orgCrypto = await getOrgCrypto(organizationId);
  const actionCodec =
    type === 'retrospective'
      ? retrospectiveActionsCodec
      : type === 'sprint_review'
        ? sprintReviewActionsCodec
        : healthCheckActionsCodec;
  const { title } = actionCodec.decrypt(orgCrypto, { title: action.title });
  const area =
    'area' in action
      ? action.area !== null
        ? healthCheckAreasCodec.decrypt(orgCrypto, { name: action.area }).name
        : null
      : undefined;
  return {
    ...(await meetingPayload(organizationId, type, action.meetingId)),
    actionItem: {
      id: actionId,
      title,
      owner: action.ownerId ? { id: action.ownerId, name: action.ownerName } : null,
      ...('area' in action && { area }),
    },
  };
}

/** What `refinement.outcome_recorded` says: the story and the outcome it was given. */
export async function outcomePayload(organizationId: string, storyId: string) {
  const [rawStory] = await db
    .select({
      refinementId: refinementStories.refinementId,
      title: refinementStories.title,
      key: refinementStories.externalKey,
      externalUrl: refinementStories.externalUrl,
      outcome: refinementStories.outcome,
      splitTitles: refinementStories.splitTitles,
    })
    .from(refinementStories)
    .where(and(eq(refinementStories.id, storyId), eq(refinementStories.organizationId, organizationId)));
  if (!rawStory) throw new Error(`The story ${storyId} does not exist`);
  const orgCrypto = await getOrgCrypto(organizationId);
  const story = refinementStoriesCodec.decrypt(orgCrypto, rawStory);
  return {
    ...(await meetingPayload(organizationId, 'refinement', story.refinementId)),
    story: { id: storyId, title: story.title, key: story.key, url: story.externalUrl },
    outcome: story.outcome,
    ...(story.outcome === 'split' && { splitTitles: story.splitTitles }),
  };
}

// ── Managing webhooks ───────────────────────────────────────────────────────

const newSecret = () => `whsec_${randomBytes(24).toString('base64url')}`;
const hintOf = (secret: string) => secret.slice(0, 10);

/** A webhook as the people who manage it see it, without its secret. */
const view = <Event extends string = WebhookEvent>(
  row: StoredWebhook,
  decryptUrl: (value: string) => string = (value) => value,
) => ({
  id: row.id,
  url: decryptUrl(row.url),
  events: row.events as Event[],
  enabled: row.enabled,
  secretHint: row.secretHint,
  failingSince: row.failingSince?.toISOString() ?? null,
  disabledReason: row.disabledReason,
  createdAt: row.createdAt.toISOString(),
});

const deliveryView = (row: StoredDelivery): WebhookDeliveryView => ({
  id: row.id,
  event: row.event,
  status: row.status as WebhookDeliveryView['status'],
  attempts: row.attempts,
  responseCode: row.responseCode,
  error: row.error,
  at: (row.lastAttemptAt ?? row.createdAt).toISOString(),
  nextAttemptAt: row.status === 'pending' ? row.nextAttemptAt.toISOString() : null,
});

/** What one set of webhook routes manages: an organisation's webhooks, or the instance's. */
export type WebhookScope = {
  /** Where the routes are, such as `/api/webhooks`. */
  path: string;
  /** Whose webhooks the request is about: an organisation's id, or null for the instance's. */
  organizationIdOf: (request: FastifyRequest) => string | null;
  /** Who is making the change, for the audit log. */
  actorOf?: (request: FastifyRequest) => AuditActorInput | null;
  /** Checks a webhook that is made or changed, including which events it may ask for. */
  schema: z.ZodType<{ url: string; events: string[]; enabled: boolean }>;
  /** Said when there are already as many webhooks as there may be. */
  tooMany: string;
  multiTenant: boolean;
  timeoutMs: number;
};

/**
 * Adds the routes that make, change, test and delete webhooks, and read their
 * deliveries. The caller checks who may use them first, in a hook.
 */
export async function manageWebhooks(
  app: FastifyInstance,
  { path, organizationIdOf, actorOf, schema, tooMany, multiTenant, timeoutMs }: WebhookScope,
) {
  /** A webhook of the organisation, or of the instance, or a 404. */
  async function find(organizationId: string | null, id: string) {
    if (!z.uuid().safeParse(id).success) fail(404, 'Webhook not found.');
    const [row] = await db
      .select()
      .from(webhooks)
      .where(and(eq(webhooks.id, id), ofScope(organizationId)));
    return row ?? fail(404, 'Webhook not found.');
  }

  /**
   * Queues a delivery and tries it at once, so that the person sees how it went.
   * It is held back for a minute meanwhile, so that the job does not send it too.
   * These are sent whenever someone asks, so there is a limit on how many an
   * organisation (or the instance) sends, lest they be used to flood an address.
   */
  async function sendNow(webhook: StoredWebhook, event: string, payload: object) {
    await enforce(app.limits.webhookTests, webhook.organizationId ?? 'instance');
    const storedPayload = webhook.organizationId
      ? (await getOrgCrypto(webhook.organizationId)).encryptJson('webhook_deliveries.payload', payload)
      : payload;
    const [delivery] = await db
      .insert(webhookDeliveries)
      .values({
        organizationId: webhook.organizationId,
        webhookId: webhook.id,
        event,
        payload: storedPayload,
        nextAttemptAt: new Date(Date.now() + MINUTE_MS),
      })
      .returning();
    await attempt(delivery!, webhook, { multiTenant, timeoutMs });
    const [done] = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, delivery!.id));
    return deliveryView(done!);
  }

  const parse = (body: unknown) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) fail(400, 'A webhook needs an address and at least one event.');
    return parsed.data;
  };

  app.get(path, async (request) => {
    const organizationId = organizationIdOf(request);
    const rows = await db
      .select()
      .from(webhooks)
      .where(ofScope(organizationId))
      .orderBy(asc(webhooks.createdAt), asc(webhooks.id));
    const orgCrypto = organizationId ? await getOrgCrypto(organizationId) : undefined;
    const decryptUrl = orgCrypto ? (value: string) => orgCrypto.decrypt('webhooks.url', value) : undefined;
    return rows.map((row) => view(row, decryptUrl));
  });

  // The only time the whole secret is shown, apart from when it is regenerated.
  app.post(path, async (request) => {
    const body = parse(request.body);
    const organizationId = organizationIdOf(request);
    if ((await db.$count(webhooks, ofScope(organizationId))) >= MAX_WEBHOOKS) fail(409, tooMany);
    const url = await parseUrl(body.url, multiTenant);
    const secret = newSecret();
    const orgCrypto = organizationId ? await getOrgCrypto(organizationId) : undefined;
    const [created] = await db
      .insert(webhooks)
      .values({
        organizationId,
        url: orgCrypto ? orgCrypto.encrypt('webhooks.url', url.href) : url.href,
        events: [...new Set(body.events)],
        enabled: body.enabled,
        secret: orgCrypto ? orgCrypto.encryptSecret('webhooks.secret', secret) : encrypt(secret),
        secretHint: hintOf(secret),
      })
      .returning();
    await recordAuditEvent({
      organizationId,
      actor: actorOf?.(request) ?? null,
      action: organizationId ? 'webhook.added' : 'instance.webhook_added',
      targetType: 'webhook',
      targetId: created!.id,
      metadata: {
        host: sanitiseWebhookHost(url.href),
        events: created!.events,
        enabled: created!.enabled,
      },
    });
    const decryptUrl = orgCrypto ? (value: string) => orgCrypto.decrypt('webhooks.url', value) : undefined;
    return { ...view(created!, decryptUrl), secret };
  });

  app.put<{ Params: { id: string } }>(`${path}/:id`, async (request) => {
    const body = parse(request.body);
    const organizationId = organizationIdOf(request);
    const webhook = await find(organizationId, request.params.id);
    const url = await parseUrl(body.url, multiTenant);
    const orgCrypto = organizationId ? await getOrgCrypto(organizationId) : undefined;
    const [updated] = await db
      .update(webhooks)
      .set({
        url: orgCrypto ? orgCrypto.encrypt('webhooks.url', url.href) : url.href,
        events: [...new Set(body.events)],
        enabled: body.enabled,
        // Turning it on again, or off by hand, clears why it was turned off.
        ...(body.enabled !== webhook.enabled && { disabledReason: null, failingSince: null }),
        updatedAt: new Date(),
      })
      .where(eq(webhooks.id, webhook.id))
      .returning();
    const decryptUrl = orgCrypto ? (value: string) => orgCrypto.decrypt('webhooks.url', value) : undefined;
    return view(updated!, decryptUrl);
  });

  app.post<{ Params: { id: string } }>(`${path}/:id/secret`, async (request) => {
    const organizationId = organizationIdOf(request);
    const webhook = await find(organizationId, request.params.id);
    const secret = newSecret();
    const orgCrypto = organizationId ? await getOrgCrypto(organizationId) : undefined;
    await db
      .update(webhooks)
      .set({
        secret: orgCrypto ? orgCrypto.encryptSecret('webhooks.secret', secret) : encrypt(secret),
        secretHint: hintOf(secret),
        updatedAt: new Date(),
      })
      .where(eq(webhooks.id, webhook.id));
    return { secret, secretHint: hintOf(secret) };
  });

  app.delete<{ Params: { id: string } }>(`${path}/:id`, async (request, reply) => {
    const organizationId = organizationIdOf(request);
    const webhook = await find(organizationId, request.params.id);
    const orgCrypto = organizationId ? await getOrgCrypto(organizationId) : undefined;
    const rawUrl = orgCrypto ? orgCrypto.decrypt('webhooks.url', webhook.url) : webhook.url;
    await db.delete(webhooks).where(eq(webhooks.id, webhook.id));
    await recordAuditEvent({
      organizationId,
      actor: actorOf?.(request) ?? null,
      action: organizationId ? 'webhook.removed' : 'instance.webhook_removed',
      targetType: 'webhook',
      targetId: webhook.id,
      metadata: {
        host: sanitiseWebhookHost(rawUrl),
        events: webhook.events,
      },
    });
    return reply.code(204).send();
  });

  app.get<{ Params: { id: string } }>(`${path}/:id/deliveries`, async (request) => {
    const webhook = await find(organizationIdOf(request), request.params.id);
    const rows = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.webhookId, webhook.id))
      .orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
      .limit(KEPT_DELIVERIES);
    return rows.map(deliveryView);
  });

  // Sends a small event now, even if the webhook is turned off, and answers with how it went.
  app.post<{ Params: { id: string } }>(`${path}/:id/test`, async (request) => {
    const webhook = await find(organizationIdOf(request), request.params.id);
    return sendNow(webhook, TEST_EVENT, { message: 'This is a test event from OpenSCRUM.' });
  });

  // Sends a past delivery again, as a new delivery, with the same event and data.
  app.post<{ Params: { id: string; deliveryId: string } }>(
    `${path}/:id/deliveries/:deliveryId/redeliver`,
    async (request) => {
      const webhook = await find(organizationIdOf(request), request.params.id);
      if (!z.uuid().safeParse(request.params.deliveryId).success) fail(404, 'Delivery not found.');
      const [original] = await db
        .select()
        .from(webhookDeliveries)
        .where(
          and(
            eq(webhookDeliveries.id, request.params.deliveryId),
            eq(webhookDeliveries.webhookId, webhook.id),
          ),
        );
      if (!original) fail(404, 'Delivery not found.');
      const payload = webhook.organizationId
        ? (await getOrgCrypto(webhook.organizationId)).decryptJson(
            'webhook_deliveries.payload',
            original.payload as object,
          )
        : (original.payload as object);
      return sendNow(webhook, original.event, payload);
    },
  );
}

export const webhookRoutes: FastifyPluginAsync<{ multiTenant: boolean; timeoutMs?: number }> = async (
  app,
  { multiTenant, timeoutMs = SEND_TIMEOUT_MS },
) => {
  app.addHook('preHandler', app.requireOrg);
  app.addHook('preHandler', async (request) => {
    const { role } = request.org!;
    if (role !== 'owner' && role !== 'admin') fail(403, 'Only an owner or admin can manage webhooks.');
  });

  await manageWebhooks(app, {
    path: '/api/webhooks',
    organizationIdOf: (request) => request.org!.organizationId,
    actorOf: (request) => request.org?.user ?? null,
    schema: webhookSchema,
    tooMany: `An organisation can have ${MAX_WEBHOOKS} webhooks. Delete one you no longer use first.`,
    multiTenant,
    timeoutMs,
  });
};
