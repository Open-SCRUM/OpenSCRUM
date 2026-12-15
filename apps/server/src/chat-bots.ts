import {
  createHmac,
  createPublicKey,
  timingSafeEqual,
  verify as cryptoVerify,
} from 'node:crypto';
import {
  chatBotSchema,
  DEFAULT_HEALTH_AREAS,
  DEFAULT_STANDUP_QUESTIONS,
  LOCALES,
  RETRO_TEMPLATES,
  type ChatBotCeremony,
  type ChatBotPromptResult,
  type ChatBotStatusView,
  type ChatBotView,
  type ChatProvider,
  type Locale,
} from '@openscrum/shared';
import { and, desc, eq, gt, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  planningProgress,
  refinementProgress,
  retrospectiveProgress,
} from './async-meetings.ts';
import type { Auth } from './auth.ts';
import { isTimeZone, wallTime } from './calendar.ts';
import { CLOSING_SOON_HOURS } from './chat-notifications.ts';
import { config } from './config.ts';
import { db } from './db/client.ts';
import {
  chatAnnouncements,
  healthChecks,
  members,
  planningSessions,
  refinements,
  retrospectives,
  standupAnswers,
  standups,
  teamChatBots,
  teamMembers,
  teams,
  users,
} from './db/schema.ts';
import { insertHealthCheck } from './health-checks.ts';
import { fail } from './http.ts';
import { dayLabel, questionText, summaryTemplates, type SummaryTemplates } from './i18n/index.ts';
import { slackBotSettings, teamsBotSettings } from './instance-settings.ts';
import { jobs, type Job } from './jobs.ts';
import {
  healthChecksCodec,
  planningSessionsCodec,
  refinementsCodec,
  retrospectivesCodec,
  standupAnswersCodec,
  standupsCodec,
  teamsCodec,
} from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { checkMeetingQuota } from './quotas.ts';
import { enforce, limitsFor } from './rate-limits.ts';
import type { PubSub } from './realtime/pubsub.ts';
import { insertRetrospective } from './retrospectives.ts';
import {
  ensureTodaysStandupDay,
  loadStandupDaySummary,
  saveStandupAnswersForUser,
  standupSummaryText,
  standupToday,
} from './standups.ts';
import { meetingDefaults } from './team-settings.ts';
import { isTeamMember } from './teams.ts';
import { emit, meetingPayload, parseUrl } from './webhooks.ts';

// Two-way Slack and Microsoft Teams bot integrations. Teams can optionally
// link a channel to a Slack or Teams bot app for:
//   1. Daily stand-ups submitted directly in chat (Slack modal / Teams Adaptive
//      Card) with live sync into OpenSCRUM and an updated channel summary.
//   2. Quick ceremony launch via `/openscrum start <kind> [name]`.
//   3. Targeted closing-soon nudges for unfinished async planning,
//      retrospective and refinement participants — without ever exposing
//      votes, cards or checks — plus strictly anonymous channel-level
//      reminders for async health checks.
//
// Existing incoming-webhook notifications (chat-notifications.ts) are left
// untouched for teams that do not register a full bot app.

type StoredBot = typeof teamChatBots.$inferSelect;
type StandupRow = typeof standups.$inferSelect;

const HOUR_MS = 3_600_000;
const SLACK_REPLAY_WINDOW_SECONDS = 300;
const STANDUP_PROMPT_WINDOW_MINUTES = 15;
const ASYNC_NUDGE_EVENT = 'meeting.async_nudge';
const BOT_FRAMEWORK_OPENID_URL = 'https://login.botframework.com/v1/.well-known/openidconfiguration';
const BOT_FRAMEWORK_ISSUERS = new Set(['https://api.botframework.com']);
const JWKS_CACHE_TTL_MS = 24 * HOUR_MS;
const TEAMS_TOKEN_MARGIN_MS = 5 * 60_000;
const API_TIMEOUT_MS = 10_000;

const isLocale = (value: string): value is Locale => LOCALES.some((locale) => locale === value);
const templatesOf = (bot: Pick<StoredBot, 'locale'>): SummaryTemplates =>
  summaryTemplates(isLocale(bot.locale) ? bot.locale : 'en-GB');

/** Escapes Slack mrkdwn special characters so user text cannot forge mentions or links. */
const escapeSlack = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const publicBase = () => config.PUBLIC_URL.replace(/\/+$/, '');

// ── Security: Slack signatures ──────────────────────────────────────────────

/**
 * Verifies a Slack request signature (`X-Slack-Signature` +
 * `X-Slack-Request-Timestamp`) against the exact raw body string using
 * constant-time comparison and a 5-minute replay window.
 */
export function verifySlackSignature({
  rawBody,
  signature,
  timestamp,
  signingSecret,
  nowSeconds = Math.floor(Date.now() / 1000),
}: {
  rawBody: string;
  signature: string | undefined;
  timestamp: string | undefined;
  signingSecret: string;
  nowSeconds?: number;
}): boolean {
  if (!signature || !timestamp || !signingSecret) return false;
  if (!/^\d+$/.test(timestamp.trim())) return false;
  const ts = Number.parseInt(timestamp.trim(), 10);
  if (!Number.isSafeInteger(ts) || Math.abs(nowSeconds - ts) > SLACK_REPLAY_WINDOW_SECONDS) {
    return false;
  }
  const expected = `v0=${createHmac('sha256', signingSecret).update(`v0:${ts}:${rawBody}`).digest('hex')}`;
  const sigBuf = Buffer.from(signature, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return false;
  return timingSafeEqual(sigBuf, expBuf);
}

// ── Security: Microsoft Teams Bot Framework JWT & serviceUrl ────────────────

/** Whether a hostname belongs to Microsoft's official Bot Framework Connector infrastructure. */
export function isTeamsServiceHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'smba.trafficmanager.net' ||
    host.endsWith('.smba.trafficmanager.net') ||
    host.endsWith('.botframework.com') ||
    host.endsWith('.botframework.azure.us') ||
    host.endsWith('.botframework.azure.cn')
  );
}

/**
 * Validates a Microsoft Teams Bot Framework `serviceUrl`: must be HTTPS on
 * the default port with no embedded credentials, hosted on Microsoft's Bot
 * Framework Connector domains, and pass SSRF private-address checks.
 */
export async function validateTeamsServiceUrl(raw: string, multiTenant: boolean): Promise<string> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    fail(400, 'That is not a valid Microsoft Teams service URL.');
  }
  const fits =
    url.protocol === 'https:' &&
    url.port === '' &&
    !url.username &&
    !url.password &&
    isTeamsServiceHost(url.hostname);
  if (!fits) {
    fail(400, 'That is not a Microsoft Teams Bot Framework service URL.');
  }
  const checked = await parseUrl(url.href, multiTenant);
  return checked.href.replace(/\/+$/, '');
}

export type JwkWithKid = JsonWebKey & { kid?: string; kty?: string; use?: string };

type JwksCache = { keys: JwkWithKid[]; fetchedAt: number };
let cachedBotFrameworkJwks: JwksCache | null = null;

/** Fetches Microsoft Bot Framework's current OpenID JWKS signing keys. */
async function fetchBotFrameworkJwks(): Promise<JwkWithKid[]> {
  const openIdRes = await fetch(BOT_FRAMEWORK_OPENID_URL, {
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (!openIdRes.ok) throw new Error(`Bot Framework OpenID metadata returned ${openIdRes.status}`);
  const openId = (await openIdRes.json()) as { jwks_uri?: string };
  if (!openId.jwks_uri || !openId.jwks_uri.startsWith('https://')) {
    throw new Error('Bot Framework OpenID metadata is missing a valid jwks_uri');
  }
  const jwksRes = await fetch(openId.jwks_uri, {
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (!jwksRes.ok) throw new Error(`Bot Framework JWKS returned ${jwksRes.status}`);
  const jwks = (await jwksRes.json()) as { keys?: JwkWithKid[] };
  return Array.isArray(jwks.keys) ? jwks.keys : [];
}

async function resolveJwkByKid(
  kid: string,
  fetchJwks?: () => Promise<JwkWithKid[]>,
): Promise<JwkWithKid | undefined> {
  if (fetchJwks) {
    const keys = await fetchJwks();
    return keys.find((key) => key.kid === kid);
  }
  const now = Date.now();
  if (cachedBotFrameworkJwks && now - cachedBotFrameworkJwks.fetchedAt < JWKS_CACHE_TTL_MS) {
    const found = cachedBotFrameworkJwks.keys.find((key) => key.kid === kid);
    if (found) return found;
  }
  // Cache miss or expired: refresh once from Microsoft's JWKS endpoint.
  const keys = await fetchBotFrameworkJwks();
  cachedBotFrameworkJwks = { keys, fetchedAt: now };
  return keys.find((key) => key.kid === kid);
}

const normaliseServiceUrlForClaim = (url: string) => {
  try {
    return new URL(url).href.replace(/\/+$/, '').toLowerCase();
  } catch {
    return '';
  }
};

/**
 * Strictly verifies a Microsoft Bot Framework JWT (`Authorization: Bearer <jwt>`):
 * - RS256 signature verified against the matching JWK (`kid`)
 * - `iss` matches Bot Framework (`https://api.botframework.com`)
 * - `aud` strictly equals `expectedAppId` (`TEAMS_BOT_APP_ID`)
 * - `exp` and `nbf` checked with a 60-second clock skew allowance
 * - If the token carries a `serviceurl` claim and the activity has a `serviceUrl`,
 *   both must match.
 */
export async function verifyTeamsJwt(
  authHeader: string | undefined,
  expectedAppId: string,
  {
    serviceUrl,
    nowSeconds = Math.floor(Date.now() / 1000),
    fetchJwks,
  }: {
    serviceUrl?: string;
    nowSeconds?: number;
    fetchJwks?: () => Promise<JwkWithKid[]>;
  } = {},
): Promise<boolean> {
  if (!authHeader || !expectedAppId) return false;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const parts = match[1]!.split('.');
  if (parts.length !== 3) return false;
  const [headerB64, payloadB64, signatureB64] = parts as [string, string, string];

  let header: { alg?: unknown; kid?: unknown };
  let payload: {
    iss?: unknown;
    aud?: unknown;
    exp?: unknown;
    nbf?: unknown;
    serviceurl?: unknown;
  };
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as typeof header;
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as typeof payload;
  } catch {
    return false;
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || header.kid.length === 0) {
    return false;
  }
  if (typeof payload.iss !== 'string' || !BOT_FRAMEWORK_ISSUERS.has(payload.iss)) {
    return false;
  }
  if (payload.aud !== expectedAppId) return false;
  if (typeof payload.exp !== 'number' || nowSeconds >= payload.exp + 60) return false;
  if (typeof payload.nbf === 'number' && nowSeconds + 60 < payload.nbf) return false;
  if (typeof payload.serviceurl === 'string' && serviceUrl) {
    if (normaliseServiceUrlForClaim(payload.serviceurl) !== normaliseServiceUrlForClaim(serviceUrl)) {
      return false;
    }
  }

  try {
    const jwk = await resolveJwkByKid(header.kid, fetchJwks);
    if (!jwk) return false;
    const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
    const verified = cryptoVerify(
      'RSA-SHA256',
      Buffer.from(`${headerB64}.${payloadB64}`, 'utf8'),
      publicKey,
      Buffer.from(signatureB64, 'base64url'),
    );
    return verified;
  } catch {
    return false;
  }
}

// ── Outbound Slack & Teams API transport (injectable for tests) ─────────────

export type SlackApiResponse = {
  ok: boolean;
  error?: string;
  ts?: string;
  channel?: { id?: string };
  user?: { id?: string; profile?: { email?: string }; deleted?: boolean; is_bot?: boolean };
  [key: string]: unknown;
};

export type TeamsMember = {
  id: string;
  name?: string;
  email?: string;
  userPrincipalName?: string;
  aadObjectId?: string;
};

export type ChatBotTransport = {
  slackApi: (botToken: string, method: string, body: Record<string, unknown>) => Promise<SlackApiResponse>;
  teamsGetToken: (appId: string, appPassword: string, tenantId: string) => Promise<string>;
  teamsApi: (
    serviceUrl: string,
    token: string,
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
  ) => Promise<unknown>;
  verifyTeamsToken: (
    authHeader: string | undefined,
    expectedAppId: string,
    serviceUrl?: string,
  ) => Promise<boolean>;
};

const teamsTokenCache = new Map<string, { token: string; expiresAt: number }>();

async function defaultSlackApi(
  botToken: string,
  method: string,
  body: Record<string, unknown>,
): Promise<SlackApiResponse> {
  const isGet = method === 'users.info' || method === 'users.lookupByEmail';
  const url = new URL(`https://slack.com/api/${method}`);
  if (isGet) {
    for (const [key, value] of Object.entries(body)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
  }
  const response = await fetch(url, {
    method: isGet ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${botToken}`,
      ...(isGet ? {} : { 'content-type': 'application/json; charset=utf-8' }),
    },
    ...(isGet ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Slack API ${method} returned HTTP ${response.status}`);
  }
  return (await response.json()) as SlackApiResponse;
}

async function defaultTeamsGetToken(
  appId: string,
  appPassword: string,
  tenantId: string,
): Promise<string> {
  const cacheKey = `${appId}:${tenantId}`;
  const cached = teamsTokenCache.get(cacheKey);
  if (cached && cached.expiresAt - TEAMS_TOKEN_MARGIN_MS > Date.now()) {
    return cached.token;
  }
  const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;
  const params = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: appId,
    client_secret: appPassword,
    scope: 'https://api.botframework.com/.default',
  });
  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Microsoft Bot Framework token request failed (${response.status})`);
  }
  const data = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) throw new Error('Microsoft Bot Framework token response had no access_token');
  const expiresAt = Date.now() + (data.expires_in ?? 3600) * 1000;
  teamsTokenCache.set(cacheKey, { token: data.access_token, expiresAt });
  return data.access_token;
}

async function defaultTeamsApi(
  serviceUrl: string,
  token: string,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown,
): Promise<unknown> {
  const safeBase = await validateTeamsServiceUrl(serviceUrl, config.MULTI_TENANT);
  const url = `${safeBase}${path.startsWith('/') ? path : `/${path}`}`;
  const response = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    redirect: 'manual',
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Microsoft Teams API ${method} ${path} returned HTTP ${response.status}`);
  }
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

export const defaultChatBotTransport: ChatBotTransport = {
  slackApi: defaultSlackApi,
  teamsGetToken: defaultTeamsGetToken,
  teamsApi: defaultTeamsApi,
  verifyTeamsToken: (authHeader, expectedAppId, serviceUrl) =>
    verifyTeamsJwt(authHeader, expectedAppId, { serviceUrl }),
};

// ── Bot token & user resolution ─────────────────────────────────────────────

/** Resolves the Slack bot token for `bot`: per-team encrypted override, or instance setting. */
async function slackTokenFor(bot: StoredBot): Promise<string | undefined> {
  if (bot.botToken) {
    const orgCrypto = await getOrgCrypto(bot.organizationId);
    return orgCrypto.decryptSecret('team_chat_bots.bot_token', bot.botToken);
  }
  return slackBotSettings()?.botToken;
}

/**
 * Maps a chat email address to an OpenSCRUM user who is a verified member of
 * both the bot's organisation and the linked team.
 */
async function matchVerifiedTeamMember(
  bot: Pick<StoredBot, 'organizationId' | 'teamId'>,
  email: string | undefined,
  requireEmailVerified: boolean,
): Promise<{ id: string; name: string; email: string } | null> {
  const cleaned = email?.trim().toLowerCase();
  if (!cleaned || !cleaned.includes('@')) return null;
  const [row] = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      emailVerified: users.emailVerified,
    })
    .from(users)
    .innerJoin(members, and(eq(members.userId, users.id), eq(members.organizationId, bot.organizationId)))
    .where(eq(sql`lower(${users.email})`, cleaned))
    .limit(1);
  if (!row) return null;
  if (requireEmailVerified && !row.emailVerified) return null;
  if (!(await isTeamMember(bot.organizationId, bot.teamId, row.id))) return null;
  return { id: row.id, name: row.name, email: row.email };
}

/** Looks up a Slack user's email via `users.info` and verifies org + team membership. */
async function resolveSlackTeamMember(
  bot: StoredBot,
  slackUserId: string,
  requireEmailVerified: boolean,
  transport: ChatBotTransport,
) {
  const token = await slackTokenFor(bot);
  if (!token) return null;
  const info = await transport.slackApi(token, 'users.info', { user: slackUserId });
  if (!info.ok || !info.user || info.user.deleted || info.user.is_bot) return null;
  return matchVerifiedTeamMember(bot, info.user.profile?.email, requireEmailVerified);
}

/** Looks up a Teams user's email from the conversation member endpoint and verifies org + team membership. */
async function resolveTeamsTeamMember(
  bot: StoredBot,
  serviceUrl: string,
  conversationId: string,
  teamsUserId: string,
  requireEmailVerified: boolean,
  transport: ChatBotTransport,
) {
  const settings = teamsBotSettings();
  if (!settings) return null;
  const token = await transport.teamsGetToken(settings.appId, settings.appPassword, settings.tenantId);
  const member = (await transport.teamsApi(
    serviceUrl,
    token,
    'GET',
    `/v3/conversations/${encodeURIComponent(conversationId)}/members/${encodeURIComponent(teamsUserId)}`,
  )) as TeamsMember | undefined;
  const email = member?.email || member?.userPrincipalName;
  return matchVerifiedTeamMember(bot, email, requireEmailVerified);
}

// ── Command parsing ─────────────────────────────────────────────────────────

export type ParsedBotCommand =
  | { kind: 'help' }
  | { kind: 'standup' }
  | { kind: 'start'; ceremony: ChatBotCeremony; name?: string }
  | { kind: 'unknown' };

const CEREMONY_ALIASES: Record<string, ChatBotCeremony> = {
  planning: 'planning',
  poker: 'planning',
  'planning-poker': 'planning',
  retro: 'retro',
  retrospective: 'retro',
  refinement: 'refinement',
  standup: 'standup',
  'stand-up': 'standup',
  'health-check': 'health-check',
  healthcheck: 'health-check',
  health_check: 'health-check',
  health: 'health-check',
};

/**
 * Parses `/openscrum …` text (or Teams `@Bot …` message text) into a typed
 * command. Strips Teams `<at>…</at>` mentions and optional `/openscrum` prefix.
 */
export function parseBotCommand(rawText: string): ParsedBotCommand {
  const cleaned = rawText
    .replace(/<at>[^<]*<\/at>/gi, ' ')
    .trim()
    .replace(/^\/?openscrum\b/i, '')
    .trim();
  if (!cleaned || /^help$/i.test(cleaned)) return { kind: 'help' };

  const tokens = cleaned.split(/\s+/);
  const first = tokens[0]!.toLowerCase();
  if (first === 'standup' || first === 'stand-up' || first === 'daily') {
    return { kind: 'standup' };
  }
  if (first === 'start') {
    const rawKind = tokens[1]?.toLowerCase();
    const ceremony = rawKind ? CEREMONY_ALIASES[rawKind] : undefined;
    if (!ceremony) return { kind: 'unknown' };
    const name = tokens.slice(2).join(' ').trim();
    return { kind: 'start', ceremony, ...(name ? { name: name.slice(0, 100) } : {}) };
  }
  return { kind: 'unknown' };
}

// ── Stand-up resolution, cards/modals & summaries ───────────────────────────

async function teamNameOf(organizationId: string, teamId: string): Promise<string> {
  const [team] = await db
    .select({ name: teams.name })
    .from(teams)
    .where(and(eq(teams.id, teamId), eq(teams.organizationId, organizationId)));
  if (!team) return 'Team';
  return teamsCodec.decrypt(await getOrgCrypto(organizationId), team).name;
}

/** Finds the stand-up linked to `bot`, or the team's latest active stand-up, creating one if none exists. */
async function resolveBotStandup(bot: StoredBot, createdBy: string | null = null): Promise<StandupRow> {
  const orgCrypto = await getOrgCrypto(bot.organizationId);
  if (bot.standupId) {
    const [linked] = await db
      .select()
      .from(standups)
      .where(
        and(
          eq(standups.id, bot.standupId),
          eq(standups.organizationId, bot.organizationId),
          isNull(standups.archivedAt),
        ),
      );
    if (linked) return standupsCodec.decrypt(orgCrypto, linked);
  }
  const [latest] = await db
    .select()
    .from(standups)
    .where(
      and(
        eq(standups.organizationId, bot.organizationId),
        eq(standups.teamId, bot.teamId),
        isNull(standups.archivedAt),
      ),
    )
    .orderBy(desc(standups.createdAt), desc(standups.id))
    .limit(1);
  if (latest) return standupsCodec.decrypt(orgCrypto, latest);

  const t = templatesOf(bot);
  const teamName = await teamNameOf(bot.organizationId, bot.teamId);
  const [created] = await db
    .insert(standups)
    .values(
      standupsCodec.encrypt(orgCrypto, {
        organizationId: bot.organizationId,
        name: t.chatBot.standupDefaultName(teamName),
        questions: [...DEFAULT_STANDUP_QUESTIONS],
        teamId: bot.teamId,
        createdBy,
        facilitatorId: createdBy,
      }),
    )
    .returning();
  return standupsCodec.decrypt(orgCrypto, created!);
}

const standupUrl = (standupId: string) => `${publicBase()}/standups/${standupId}`;

/** Builds a Slack Block Kit stand-up prompt message with an interactive button. */
export function slackStandupPromptMessage(
  bot: Pick<StoredBot, 'id' | 'locale'>,
  standup: Pick<StandupRow, 'id' | 'name'>,
  day: string,
) {
  const t = templatesOf(bot);
  const title = t.chatBot.standupPromptTitle(standup.name);
  const url = standupUrl(standup.id);
  const label = dayLabel(day, t);
  return {
    text: escapeSlack(title),
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: title.slice(0, 150), emoji: false } },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `${escapeSlack(t.chatBot.standupPromptBody(label))}\n<${url}|${escapeSlack(t.chatBot.standupOpenInApp)}>`,
        },
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            style: 'primary',
            action_id: 'openscrum_open_standup',
            text: { type: 'plain_text', text: t.chatBot.standupOpenButton.slice(0, 75), emoji: false },
            value: JSON.stringify({ botId: bot.id, standupId: standup.id, day }),
          },
        ],
      },
    ],
  };
}

/** Builds a Slack Block Kit modal for answering today's stand-up questions. */
export function slackStandupModal(
  bot: Pick<StoredBot, 'id' | 'channelId' | 'locale'>,
  standup: Pick<StandupRow, 'id' | 'name'>,
  day: string,
  questions: readonly string[],
  existingAnswers: readonly string[] | null,
) {
  const t = templatesOf(bot);
  return {
    type: 'modal',
    callback_id: 'openscrum_standup_submit',
    private_metadata: JSON.stringify({ botId: bot.id, standupId: standup.id, day, channelId: bot.channelId }),
    title: { type: 'plain_text', text: t.chatBot.standupModalTitle.slice(0, 24), emoji: false },
    submit: { type: 'plain_text', text: t.chatBot.standupSubmit.slice(0, 24), emoji: false },
    close: { type: 'plain_text', text: t.chatBot.standupCancel.slice(0, 24), emoji: false },
    blocks: questions.map((question, index) => ({
      type: 'input',
      block_id: `q_${index}`,
      optional: true,
      label: { type: 'plain_text', text: questionText(question, t).slice(0, 2000), emoji: false },
      element: {
        type: 'plain_text_input',
        action_id: 'answer',
        multiline: true,
        placeholder: { type: 'plain_text', text: t.chatBot.standupPlaceholder.slice(0, 150), emoji: false },
        ...(existingAnswers?.[index] ? { initial_value: existingAnswers[index] } : {}),
      },
    })),
  };
}

/** Builds a Microsoft Teams Adaptive Card for answering today's stand-up directly in Teams. */
export function teamsStandupPromptCard(
  bot: Pick<StoredBot, 'id' | 'locale'>,
  standup: Pick<StandupRow, 'id' | 'name'>,
  day: string,
  questions: readonly string[],
) {
  const t = templatesOf(bot);
  const title = t.chatBot.standupPromptTitle(standup.name);
  const url = standupUrl(standup.id);
  const label = dayLabel(day, t);
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            { type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium', wrap: true },
            { type: 'TextBlock', text: t.chatBot.standupPromptBody(label), wrap: true, spacing: 'Small' },
            ...questions.map((question, index) => ({
              type: 'Input.Text',
              id: `q_${index}`,
              label: questionText(question, t),
              placeholder: t.chatBot.standupPlaceholder,
              isMultiline: true,
            })),
          ],
          actions: [
            {
              type: 'Action.Submit',
              title: t.chatBot.standupOpenButton,
              data: {
                openscrumAction: 'standup_submit',
                botId: bot.id,
                standupId: standup.id,
                day,
              },
            },
            {
              type: 'Action.OpenUrl',
              title: t.chatBot.standupOpenInApp,
              url,
            },
          ],
        },
      },
    ],
  };
}

/** Builds the combined stand-up summary payload for Slack or Teams. */
function standupSummaryPayload(
  bot: Pick<StoredBot, 'provider' | 'locale'>,
  standup: Pick<StandupRow, 'id' | 'name'>,
  day: string,
  summaryText: string,
) {
  const t = templatesOf(bot);
  const title = t.chatBot.standupSummaryTitle(standup.name, dayLabel(day, t));
  const url = standupUrl(standup.id);
  if (bot.provider === 'slack') {
    const body = `${escapeSlack(summaryText.slice(0, 2800))}\n<${url}|${escapeSlack(t.chatBot.standupOpenInApp)}>`;
    return {
      text: escapeSlack(title),
      blocks: [
        { type: 'header', text: { type: 'plain_text', text: title.slice(0, 150), emoji: false } },
        { type: 'section', text: { type: 'mrkdwn', text: body.slice(0, 3000) } },
      ],
    };
  }
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            { type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium', wrap: true },
            { type: 'TextBlock', text: summaryText.slice(0, 4000), wrap: true, spacing: 'Small' },
          ],
          actions: [{ type: 'Action.OpenUrl', title: t.chatBot.standupOpenInApp, url }],
        },
      },
    ],
  };
}

/** Posts or updates today's combined stand-up summary in the bot's channel. */
async function postOrUpdateStandupSummary(
  bot: StoredBot,
  standup: StandupRow,
  day: string,
  transport: ChatBotTransport,
  overrideServiceUrl?: string,
) {
  if (!bot.standupPostSummary) return;
  const loaded = await loadStandupDaySummary(standup, day);
  if (!loaded) return;
  const t = templatesOf(bot);
  const summaryText = standupSummaryText(loaded.input, t);
  const payload = standupSummaryPayload(bot, standup, day, summaryText);

  if (bot.provider === 'slack') {
    const token = await slackTokenFor(bot);
    if (!token) return;
    let messageTs: string | undefined;
    if (bot.lastSummaryDay === day && bot.lastSummaryMessageId) {
      const updated = await transport.slackApi(token, 'chat.update', {
        channel: bot.channelId,
        ts: bot.lastSummaryMessageId,
        ...payload,
      });
      if (updated.ok) messageTs = updated.ts ?? bot.lastSummaryMessageId;
    }
    if (!messageTs) {
      const posted = await transport.slackApi(token, 'chat.postMessage', {
        channel: bot.channelId,
        ...payload,
      });
      if (posted.ok && posted.ts) messageTs = posted.ts;
    }
    if (messageTs) {
      await db
        .update(teamChatBots)
        .set({ lastSummaryDay: day, lastSummaryMessageId: messageTs, updatedAt: new Date() })
        .where(eq(teamChatBots.id, bot.id));
    }
    return;
  }

  const serviceUrl = overrideServiceUrl || bot.serviceUrl;
  const settings = teamsBotSettings();
  if (!serviceUrl || !settings) return;
  const token = await transport.teamsGetToken(settings.appId, settings.appPassword, settings.tenantId);
  let activityId: string | undefined;
  if (bot.lastSummaryDay === day && bot.lastSummaryMessageId) {
    try {
      await transport.teamsApi(
        serviceUrl,
        token,
        'PUT',
        `/v3/conversations/${encodeURIComponent(bot.channelId)}/activities/${encodeURIComponent(bot.lastSummaryMessageId)}`,
        payload,
      );
      activityId = bot.lastSummaryMessageId;
    } catch {
      // Fall through and post a fresh summary card.
    }
  }
  if (!activityId) {
    const posted = (await transport.teamsApi(
      serviceUrl,
      token,
      'POST',
      `/v3/conversations/${encodeURIComponent(bot.channelId)}/activities`,
      payload,
    )) as { id?: string } | undefined;
    activityId = posted?.id;
  }
  if (activityId) {
    await db
      .update(teamChatBots)
      .set({ lastSummaryDay: day, lastSummaryMessageId: activityId, updatedAt: new Date() })
      .where(eq(teamChatBots.id, bot.id));
  }
}

/** Sends today's stand-up prompt into the bot's channel. */
export async function sendStandupPromptForBot(
  bot: StoredBot,
  transport: ChatBotTransport = defaultChatBotTransport,
): Promise<ChatBotPromptResult> {
  const standup = await resolveBotStandup(bot);
  const day = await ensureTodaysStandupDay(standup);

  try {
    if (bot.provider === 'slack') {
      const token = await slackTokenFor(bot);
      if (!token) return { sent: false, error: 'No Slack bot token is configured.' };
      const message = slackStandupPromptMessage(bot, standup, day.day);
      const response = await transport.slackApi(token, 'chat.postMessage', {
        channel: bot.channelId,
        ...message,
      });
      if (!response.ok) return { sent: false, error: response.error ?? 'Slack rejected the message.' };
      return { sent: true, error: null };
    }

    const settings = teamsBotSettings();
    if (!settings) return { sent: false, error: 'Microsoft Teams bot is not configured on this instance.' };
    if (!bot.serviceUrl) {
      return {
        sent: false,
        error: 'Microsoft Teams service URL is not set yet. Mention the bot in the channel once, or paste the service URL.',
      };
    }
    const token = await transport.teamsGetToken(settings.appId, settings.appPassword, settings.tenantId);
    const card = teamsStandupPromptCard(bot, standup, day.day, day.questions);
    await transport.teamsApi(
      bot.serviceUrl,
      token,
      'POST',
      `/v3/conversations/${encodeURIComponent(bot.channelId)}/activities`,
      card,
    );
    return { sent: true, error: null };
  } catch (error) {
    return { sent: false, error: error instanceof Error ? error.message : String(error) };
  }
}

// ── Quick ceremony launcher ─────────────────────────────────────────────────

const CEREMONY_PATHS: Record<ChatBotCeremony, string> = {
  planning: '/planning',
  retro: '/retrospectives',
  refinement: '/refinement',
  standup: '/standups',
  'health-check': '/health-checks',
};

/** Launches a new meeting for the bot's linked team on behalf of `user`. */
async function startCeremonyFromBot(
  bot: StoredBot,
  ceremony: ChatBotCeremony,
  customName: string | undefined,
  user: { id: string; name: string },
  meetingsQuota: number,
) {
  await checkMeetingQuota(bot.organizationId, meetingsQuota);
  const t = templatesOf(bot);
  const teamName = await teamNameOf(bot.organizationId, bot.teamId);
  const defaultName = `${teamName} – ${t.chatBot.ceremonyNames[ceremony]} (${standupToday()})`;
  const name = (customName?.trim() || defaultName).slice(0, 100);
  const orgCrypto = await getOrgCrypto(bot.organizationId);
  const defaults = await meetingDefaults(bot.organizationId, bot.teamId);

  let id: string;
  if (ceremony === 'planning') {
    const [session] = await db
      .insert(planningSessions)
      .values(
        planningSessionsCodec.encrypt(orgCrypto, {
          organizationId: bot.organizationId,
          name,
          cards: defaults.cards,
          teamId: bot.teamId,
          createdBy: user.id,
          facilitatorId: user.id,
        }),
      )
      .returning({ id: planningSessions.id });
    id = session!.id;
    await emit(bot.organizationId, 'meeting.created', () =>
      meetingPayload(bot.organizationId, 'planning', id),
    );
  } else if (ceremony === 'retro') {
    const template =
      RETRO_TEMPLATES.find((entry) => entry.id === defaults.retroTemplate) ?? RETRO_TEMPLATES[0]!;
    const createdId = await insertRetrospective({
      organizationId: bot.organizationId,
      name,
      columns: [...template.columns],
      votesPerPerson: defaults.retroVotes,
      teamId: bot.teamId,
      isPrivate: defaults.privateRetrospectives,
      createdBy: user.id,
      facilitated: false,
      icebreaker: false,
    });
    id = createdId!;
    if (!defaults.privateRetrospectives) {
      await emit(bot.organizationId, 'meeting.created', () =>
        meetingPayload(bot.organizationId, 'retrospective', id),
      );
    }
  } else if (ceremony === 'refinement') {
    const [meeting] = await db
      .insert(refinements)
      .values(
        refinementsCodec.encrypt(orgCrypto, {
          organizationId: bot.organizationId,
          name,
          teamId: bot.teamId,
          createdBy: user.id,
          facilitatorId: user.id,
        }),
      )
      .returning({ id: refinements.id });
    id = meeting!.id;
    await emit(bot.organizationId, 'meeting.created', () =>
      meetingPayload(bot.organizationId, 'refinement', id),
    );
  } else if (ceremony === 'standup') {
    const [standup] = await db
      .insert(standups)
      .values(
        standupsCodec.encrypt(orgCrypto, {
          organizationId: bot.organizationId,
          name,
          questions: [...DEFAULT_STANDUP_QUESTIONS],
          teamId: bot.teamId,
          createdBy: user.id,
          facilitatorId: user.id,
        }),
      )
      .returning({ id: standups.id });
    id = standup!.id;
  } else {
    const createdId = await db.transaction((tx) =>
      insertHealthCheck(
        {
          organizationId: bot.organizationId,
          name,
          teamId: bot.teamId,
          isPrivate: defaults.privateHealthChecks,
          createdBy: user.id,
          facilitated: false,
          areas: DEFAULT_HEALTH_AREAS,
        },
        tx,
      ),
    );
    id = createdId!;
    if (!defaults.privateHealthChecks) {
      await emit(bot.organizationId, 'meeting.created', () =>
        meetingPayload(bot.organizationId, 'health_check', id),
      );
    }
  }

  const url = `${publicBase()}${CEREMONY_PATHS[ceremony]}/${id}`;
  return { id, name, url, ceremony };
}

function ceremonyStartedMessage(
  bot: Pick<StoredBot, 'provider' | 'locale'>,
  ceremony: ChatBotCeremony,
  name: string,
  startedBy: string,
  url: string,
) {
  const t = templatesOf(bot);
  const headline = t.chatBot.ceremonyStarted(t.chatBot.ceremonyNames[ceremony], name, startedBy);
  if (bot.provider === 'slack') {
    return {
      response_type: 'in_channel',
      text: escapeSlack(headline),
      blocks: [
        { type: 'header', text: { type: 'plain_text', text: headline.slice(0, 150), emoji: false } },
        {
          type: 'section',
          text: { type: 'mrkdwn', text: `<${url}|${escapeSlack(t.chatBot.ceremonyJoin)}>` },
        },
      ],
    };
  }
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [{ type: 'TextBlock', text: headline, weight: 'Bolder', size: 'Medium', wrap: true }],
          actions: [{ type: 'Action.OpenUrl', title: t.chatBot.ceremonyJoin, url }],
        },
      },
    ],
  };
}

// ── Scheduled daily stand-up prompts ────────────────────────────────────────

const pad2 = (value: number) => String(value).padStart(2, '0');

/**
 * Posts scheduled daily stand-up prompts for every team chat bot whose local
 * wall-clock time is within the prompt window and that has not prompted today.
 * Deduplicated per day in the database so restarts and multiple server
 * instances never double-post.
 */
export async function runStandupPrompts(
  now = new Date(),
  transport: ChatBotTransport = defaultChatBotTransport,
) {
  const bots = await db
    .select()
    .from(teamChatBots)
    .where(isNotNull(teamChatBots.standupPromptTime));

  for (const bot of bots) {
    if (!bot.standupPromptTime || !isTimeZone(bot.standupPromptTimeZone)) continue;
    const match = /^(\d{2}):(\d{2})$/.exec(bot.standupPromptTime);
    if (!match) continue;
    const targetMinutes = Number(match[1]) * 60 + Number(match[2]);
    const local = wallTime(now, bot.standupPromptTimeZone);
    const localDate = `${String(local.year).padStart(4, '0')}-${pad2(local.month)}-${pad2(local.day)}`;
    if (bot.lastStandupPromptDay === localDate) continue;

    if (bot.standupPromptWeekdaysOnly) {
      const weekday = new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay();
      if (weekday === 0 || weekday === 6) continue;
    }

    const currentMinutes = local.hour * 60 + local.minute;
    if (currentMinutes < targetMinutes || currentMinutes >= targetMinutes + STANDUP_PROMPT_WINDOW_MINUTES) {
      continue;
    }

    const [claimed] = await db
      .update(teamChatBots)
      .set({ lastStandupPromptDay: localDate, updatedAt: new Date() })
      .where(
        and(
          eq(teamChatBots.id, bot.id),
          or(
            isNull(teamChatBots.lastStandupPromptDay),
            ne(teamChatBots.lastStandupPromptDay, localDate),
          ),
        ),
      )
      .returning({ id: teamChatBots.id });
    if (!claimed) continue;

    try {
      const result = await sendStandupPromptForBot(bot, transport);
      if (!result.sent) {
        console.error(`Stand-up prompt for team ${bot.teamId} failed: ${result.error}`);
      }
    } catch (error) {
      console.error(`Stand-up prompt for team ${bot.teamId} failed:`, error);
    }
  }
}

/** Sends scheduled stand-up prompts every minute. */
export const chatBotStandupJob: Job = {
  name: 'chat-bot-standups',
  everyMs: 60_000,
  run: () => runStandupPrompts(),
};
jobs.register(chatBotStandupJob);

// ── Targeted async closing-soon nudges ──────────────────────────────────────

const ASYNC_PATHS = {
  planning: '/planning',
  retrospective: '/retrospectives',
  refinement: '/refinement',
  health_check: '/health-checks',
} as const;

type AsyncNudgeKind = keyof typeof ASYNC_PATHS;

function formatUtcTime(date: Date, t: SummaryTemplates) {
  return date.toLocaleTimeString(t.intlLocale, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
}

function slackSimpleCard(title: string, body: string, linkLabel: string, url: string) {
  return {
    text: escapeSlack(title),
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: title.slice(0, 150), emoji: false } },
      {
        type: 'section',
        text: { type: 'mrkdwn', text: `${body}\n<${url}|${escapeSlack(linkLabel)}>`.slice(0, 3000) },
      },
    ],
  };
}

function teamsSimpleCard(
  title: string,
  body: string,
  linkLabel: string,
  url: string,
  entities?: Array<{ type: 'mention'; text: string; mentioned: { id: string; name: string } }>,
) {
  return {
    type: 'message',
    ...(entities && entities.length > 0 ? { entities } : {}),
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            { type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium', wrap: true },
            { type: 'TextBlock', text: body, wrap: true, spacing: 'Small' },
          ],
          actions: [{ type: 'Action.OpenUrl', title: linkLabel, url }],
        },
      },
    ],
  };
}

/**
 * Sends targeted closing-soon reminders via Slack/Teams bots for async
 * planning, retrospective and refinement sessions to members who have not
 * finished yet — without ever exposing any votes, cards or checks.
 *
 * For async health checks, preserves strict anonymity: NEVER looks up or DMs
 * specific non-voters and NEVER mentions individuals; posts only a generic
 * channel-level anonymous reminder.
 */
export async function sendAsyncChatNudges(
  now = new Date(),
  transport: ChatBotTransport = defaultChatBotTransport,
) {
  const until = new Date(now.getTime() + CLOSING_SOON_HOURS * HOUR_MS);

  const dueWhere = (
    table:
      | typeof planningSessions
      | typeof retrospectives
      | typeof refinements
      | typeof healthChecks,
    extra: ReturnType<typeof eq>[] = [],
  ) =>
    and(
      eq(teamChatBots.asyncNudges, true),
      ...extra,
      isNotNull(table.asyncEndsAt),
      isNull(table.asyncRevealedAt),
      isNull(table.archivedAt),
      gt(table.asyncEndsAt, now),
      lte(table.asyncEndsAt, until),
      lt(table.createdAt, sql`${table.asyncEndsAt} - make_interval(hours => ${CLOSING_SOON_HOURS})`),
      sql`not exists (select 1 from ${chatAnnouncements} where ${chatAnnouncements.event} = ${ASYNC_NUDGE_EVENT} and ${chatAnnouncements.meetingId} = ${table.id})`,
    );

  const [duePlanning, dueRetros, dueRefinements, dueHealthChecks] = await Promise.all([
    db
      .select({ meeting: planningSessions, bot: teamChatBots })
      .from(planningSessions)
      .innerJoin(teamChatBots, eq(teamChatBots.teamId, planningSessions.teamId))
      .where(dueWhere(planningSessions)),
    db
      .select({ meeting: retrospectives, bot: teamChatBots })
      .from(retrospectives)
      .innerJoin(teamChatBots, eq(teamChatBots.teamId, retrospectives.teamId))
      .where(dueWhere(retrospectives, [eq(retrospectives.isPrivate, false)])),
    db
      .select({ meeting: refinements, bot: teamChatBots })
      .from(refinements)
      .innerJoin(teamChatBots, eq(teamChatBots.teamId, refinements.teamId))
      .where(dueWhere(refinements)),
    db
      .select({ meeting: healthChecks, bot: teamChatBots })
      .from(healthChecks)
      .innerJoin(teamChatBots, eq(teamChatBots.teamId, healthChecks.teamId))
      .where(dueWhere(healthChecks, [eq(healthChecks.isPrivate, false)])),
  ]);

  const items: Array<{
    kind: AsyncNudgeKind;
    id: string;
    organizationId: string;
    encryptedName: string;
    endsAt: Date;
    bot: StoredBot;
    unfinished: () => Promise<{ email: string; name: string }[]>;
  }> = [
    ...duePlanning.map(({ meeting, bot }) => ({
      kind: 'planning' as const,
      id: meeting.id,
      organizationId: meeting.organizationId,
      encryptedName: meeting.name,
      endsAt: meeting.asyncEndsAt!,
      bot,
      unfinished: async () =>
        (await planningProgress(meeting))
          .filter((person) => !person.finished && (person.total ?? 0) > 0)
          .map(({ email, name }) => ({ email, name })),
    })),
    ...dueRetros.map(({ meeting, bot }) => ({
      kind: 'retrospective' as const,
      id: meeting.id,
      organizationId: meeting.organizationId,
      encryptedName: meeting.name,
      endsAt: meeting.asyncEndsAt!,
      bot,
      unfinished: async () =>
        (await retrospectiveProgress(meeting))
          .filter((person) => !person.finished)
          .map(({ email, name }) => ({ email, name })),
    })),
    ...dueRefinements.map(({ meeting, bot }) => ({
      kind: 'refinement' as const,
      id: meeting.id,
      organizationId: meeting.organizationId,
      encryptedName: meeting.name,
      endsAt: meeting.asyncEndsAt!,
      bot,
      unfinished: async () =>
        (await refinementProgress(meeting))
          .filter((person) => !person.finished && (person.total ?? 0) > 0)
          .map(({ email, name }) => ({ email, name })),
    })),
    ...dueHealthChecks.map(({ meeting, bot }) => ({
      kind: 'health_check' as const,
      id: meeting.id,
      organizationId: meeting.organizationId,
      encryptedName: meeting.name,
      endsAt: meeting.asyncEndsAt!,
      bot,
      // Health checks NEVER resolve or name individual non-voters.
      unfinished: async () => [],
    })),
  ];

  const codecs = {
    planning: planningSessionsCodec,
    retrospective: retrospectivesCodec,
    refinement: refinementsCodec,
    health_check: healthChecksCodec,
  } as const;

  for (const item of items) {
    try {
      const [claimed] = await db
        .insert(chatAnnouncements)
        .values({ event: ASYNC_NUDGE_EVENT, meetingId: item.id })
        .onConflictDoNothing()
        .returning({ meetingId: chatAnnouncements.meetingId });
      if (!claimed) continue;

      const orgCrypto = await getOrgCrypto(item.organizationId);
      const meetingName = codecs[item.kind].decrypt(orgCrypto, { name: item.encryptedName }).name;
      const t = templatesOf(item.bot);
      const time = formatUtcTime(item.endsAt, t);
      const url = `${publicBase()}${ASYNC_PATHS[item.kind]}/${item.id}`;

      // Health checks: channel-level anonymous reminder ONLY — never look up, DM or mention individuals.
      if (item.kind === 'health_check') {
        const title = t.chatBot.asyncHealthCheckAnonymousTitle(meetingName);
        const body = t.chatBot.asyncHealthCheckAnonymousBody(time);
        if (item.bot.provider === 'slack') {
          const token = await slackTokenFor(item.bot);
          if (!token) continue;
          await transport.slackApi(token, 'chat.postMessage', {
            channel: item.bot.channelId,
            ...slackSimpleCard(title, escapeSlack(body), t.chat.takePart, url),
          });
        } else {
          const settings = teamsBotSettings();
          if (!settings || !item.bot.serviceUrl) continue;
          const token = await transport.teamsGetToken(
            settings.appId,
            settings.appPassword,
            settings.tenantId,
          );
          await transport.teamsApi(
            item.bot.serviceUrl,
            token,
            'POST',
            `/v3/conversations/${encodeURIComponent(item.bot.channelId)}/activities`,
            teamsSimpleCard(title, body, t.chat.takePart, url),
          );
        }
        continue;
      }

      const unfinished = await item.unfinished();
      if (unfinished.length === 0) continue;

      const typeLabel = t.chat.meetingTypes[item.kind];
      const dmTitle = t.chatBot.asyncNudgeDmTitle(typeLabel, meetingName);
      const dmBody = t.chatBot.asyncNudgeDmBody(time);

      if (item.bot.provider === 'slack') {
        const token = await slackTokenFor(item.bot);
        if (!token) continue;
        const fallbackMentionIds: string[] = [];

        for (const person of unfinished) {
          try {
            const lookup = await transport.slackApi(token, 'users.lookupByEmail', {
              email: person.email,
            });
            const slackUserId = lookup.ok ? lookup.user?.id : undefined;
            if (!slackUserId) continue;

            const opened = await transport.slackApi(token, 'conversations.open', {
              users: slackUserId,
            });
            const dmChannelId = opened.ok ? opened.channel?.id : undefined;
            if (dmChannelId) {
              const sent = await transport.slackApi(token, 'chat.postMessage', {
                channel: dmChannelId,
                ...slackSimpleCard(dmTitle, escapeSlack(dmBody), t.chat.takePart, url),
              });
              if (sent.ok) continue;
            }
            fallbackMentionIds.push(slackUserId);
          } catch {
            // One user lookup or DM failure must not block the rest of the team.
          }
        }

        if (fallbackMentionIds.length > 0) {
          const mentions = fallbackMentionIds.map((id) => `<@${id}>`).join(' ');
          await transport.slackApi(token, 'chat.postMessage', {
            channel: item.bot.channelId,
            ...slackSimpleCard(
              t.chatBot.asyncNudgeChannelTitle(typeLabel, meetingName),
              t.chatBot.asyncNudgeChannelBody(mentions, time),
              t.chat.takePart,
              url,
            ),
          });
        }
      } else {
        const settings = teamsBotSettings();
        if (!settings || !item.bot.serviceUrl) continue;
        const token = await transport.teamsGetToken(
          settings.appId,
          settings.appPassword,
          settings.tenantId,
        );
        const roster = (await transport.teamsApi(
          item.bot.serviceUrl,
          token,
          'GET',
          `/v3/conversations/${encodeURIComponent(item.bot.channelId)}/members`,
        )) as TeamsMember[];
        const byEmail = new Map<string, TeamsMember>();
        for (const member of Array.isArray(roster) ? roster : []) {
          const addr = (member.email || member.userPrincipalName)?.trim().toLowerCase();
          if (addr) byEmail.set(addr, member);
        }

        const fallbackMentions: TeamsMember[] = [];
        for (const person of unfinished) {
          const teamsMember = byEmail.get(person.email.toLowerCase());
          if (!teamsMember?.id) continue;
          try {
            const created = (await transport.teamsApi(
              item.bot.serviceUrl,
              token,
              'POST',
              '/v3/conversations',
              {
                bot: { id: settings.appId },
                isGroup: false,
                members: [{ id: teamsMember.id, name: teamsMember.name ?? person.name }],
                ...(item.bot.externalTeamId
                  ? { channelData: { tenant: { id: item.bot.externalTeamId } } }
                  : {}),
              },
            )) as { id?: string } | undefined;
            if (created?.id) {
              await transport.teamsApi(
                item.bot.serviceUrl,
                token,
                'POST',
                `/v3/conversations/${encodeURIComponent(created.id)}/activities`,
                teamsSimpleCard(dmTitle, dmBody, t.chat.takePart, url),
              );
              continue;
            }
          } catch {
            // Fall back to channel mention if proactive 1:1 DM is blocked by tenant policy.
          }
          fallbackMentions.push(teamsMember);
        }

        if (fallbackMentions.length > 0) {
          const entities = fallbackMentions.map((member) => ({
            type: 'mention' as const,
            text: `<at>${member.name ?? 'member'}</at>`,
            mentioned: { id: member.id, name: member.name ?? 'member' },
          }));
          const mentionsText = entities.map((entity) => entity.text).join(' ');
          await transport.teamsApi(
            item.bot.serviceUrl,
            token,
            'POST',
            `/v3/conversations/${encodeURIComponent(item.bot.channelId)}/activities`,
            teamsSimpleCard(
              t.chatBot.asyncNudgeChannelTitle(typeLabel, meetingName),
              t.chatBot.asyncNudgeChannelBody(mentionsText, time),
              t.chat.takePart,
              url,
              entities,
            ),
          );
        }
      }
    } catch (error) {
      console.error(`Could not send async chat nudges for ${item.kind} ${item.id}:`, error);
    }
  }
}

// ── Team management helpers & view ──────────────────────────────────────────

const isConfiguredOnInstance = (provider: ChatProvider) =>
  provider === 'slack' ? Boolean(slackBotSettings()) : Boolean(teamsBotSettings());

const botViewOf = (row: StoredBot): ChatBotView => ({
  provider: row.provider as ChatProvider,
  channelId: row.channelId,
  externalTeamId: row.externalTeamId,
  serviceUrl: row.serviceUrl,
  hasCustomBotToken: Boolean(row.botToken),
  botTokenHint: row.botTokenHint,
  locale: isLocale(row.locale) ? row.locale : 'en-GB',
  standupId: row.standupId,
  standupPromptTime: row.standupPromptTime,
  standupPromptTimeZone: row.standupPromptTimeZone,
  standupPromptWeekdaysOnly: row.standupPromptWeekdaysOnly,
  standupPostSummary: row.standupPostSummary,
  asyncNudges: row.asyncNudges,
  configuredOnInstance: isConfiguredOnInstance(row.provider as ChatProvider),
});

async function requireTeamBotRights(request: FastifyRequest<{ Params: { id: string } }>) {
  const { organizationId, role, user } = request.org!;
  const teamId = request.params.id;
  const [team] = z.uuid().safeParse(teamId).success
    ? await db
        .select({ name: teams.name })
        .from(teams)
        .where(and(eq(teams.id, teamId), eq(teams.organizationId, organizationId)))
    : [];
  if (!team) fail(400, 'That team does not exist.');
  if (role === 'owner' || role === 'admin') return;
  const [own] = await db
    .select({ role: teamMembers.role })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, user.id)));
  if (own?.role !== 'admin') fail(403, 'Only an owner, an admin or a team admin can do that.');
}

async function listTeamStandups(organizationId: string, teamId: string) {
  const rows = await db
    .select({ id: standups.id, name: standups.name })
    .from(standups)
    .where(
      and(
        eq(standups.organizationId, organizationId),
        eq(standups.teamId, teamId),
        isNull(standups.archivedAt),
      ),
    )
    .orderBy(desc(standups.createdAt), desc(standups.id));
  const orgCrypto = await getOrgCrypto(organizationId);
  return standupsCodec.decryptAll(orgCrypto, rows);
}

const botOfTeam = async (teamId: string) =>
  (await db.select().from(teamChatBots).where(eq(teamChatBots.teamId, teamId)))[0];

const botByChannel = async (provider: ChatProvider, channelId: string) =>
  (
    await db
      .select()
      .from(teamChatBots)
      .where(and(eq(teamChatBots.provider, provider), eq(teamChatBots.channelId, channelId)))
  )[0];

// ── Fastify routes ──────────────────────────────────────────────────────────

export type ChatBotPluginOptions = {
  auth: Pick<Auth, 'sendsEmail' | 'multiTenant'>;
  pubsub: PubSub;
  transport?: ChatBotTransport;
  /** Optional clock override for deterministic signature/JWT replay tests. */
  nowSeconds?: () => number;
};

export const chatBotRoutes: FastifyPluginAsync<ChatBotPluginOptions> = async (
  app,
  { auth, pubsub, transport = defaultChatBotTransport, nowSeconds },
) => {
  // ── Authenticated team settings routes ──────────────────────────────────
  await app.register(async (teamRoutes) => {
    teamRoutes.addHook('preHandler', app.requireOrg);

    teamRoutes.get<{ Params: { id: string } }>(
      '/api/teams/:id/chat-bot',
      async (request): Promise<ChatBotStatusView> => {
        await requireTeamBotRights(request);
        const [bot, teamStandups] = await Promise.all([
          botOfTeam(request.params.id),
          listTeamStandups(request.org!.organizationId, request.params.id),
        ]);
        return {
          bot: bot ? botViewOf(bot) : null,
          available: {
            slack: isConfiguredOnInstance('slack'),
            teams: isConfiguredOnInstance('teams'),
          },
          standups: teamStandups,
        };
      },
    );

    teamRoutes.put<{ Params: { id: string } }>(
      '/api/teams/:id/chat-bot',
      async (request): Promise<ChatBotView> => {
        await requireTeamBotRights(request);
        const parsed = chatBotSchema.safeParse(request.body);
        if (!parsed.success) fail(400, 'Those chat bot settings cannot be used.');
        const data = parsed.data;
        if (!isTimeZone(data.standupPromptTimeZone)) {
          fail(400, 'That time zone is not known.');
        }

        const organizationId = request.org!.organizationId;
        const teamId = request.params.id;
        if (data.standupId) {
          const [found] = await db
            .select({ id: standups.id })
            .from(standups)
            .where(
              and(
                eq(standups.id, data.standupId),
                eq(standups.organizationId, organizationId),
                eq(standups.teamId, teamId),
                isNull(standups.archivedAt),
              ),
            );
          if (!found) fail(400, 'That stand-up does not belong to this team.');
        }

        const serviceUrl =
          data.provider === 'teams' && data.serviceUrl?.trim()
            ? await validateTeamsServiceUrl(data.serviceUrl, auth.multiTenant)
            : null;

        // Check channel uniqueness across teams before insert/update for a clear 409 message.
        const [conflict] = await db
          .select({ teamId: teamChatBots.teamId })
          .from(teamChatBots)
          .where(
            and(
              eq(teamChatBots.provider, data.provider),
              eq(teamChatBots.channelId, data.channelId),
              ne(teamChatBots.teamId, teamId),
            ),
          );
        if (conflict) fail(409, 'That channel is already linked to another team.');

        const existing = await botOfTeam(teamId);
        const orgCrypto = await getOrgCrypto(organizationId);
        let encryptedToken: string | null | undefined;
        let tokenHint: string | null | undefined;
        if (data.provider !== 'slack' || data.clearBotToken) {
          encryptedToken = null;
          tokenHint = null;
        } else if (data.botToken) {
          encryptedToken = orgCrypto.encryptSecret('team_chat_bots.bot_token', data.botToken);
          tokenHint = data.botToken.length >= 12 ? `…${data.botToken.slice(-4)}` : null;
        }

        const values = {
          provider: data.provider,
          channelId: data.channelId,
          externalTeamId: data.externalTeamId?.trim() || null,
          serviceUrl:
            data.provider === 'teams'
              ? (serviceUrl ?? (existing?.provider === 'teams' ? existing.serviceUrl : null))
              : null,
          locale: data.locale,
          standupId: data.standupId ?? null,
          standupPromptTime: data.standupPromptTime ?? null,
          standupPromptTimeZone: data.standupPromptTimeZone,
          standupPromptWeekdaysOnly: data.standupPromptWeekdaysOnly,
          standupPostSummary: data.standupPostSummary,
          asyncNudges: data.asyncNudges,
          ...(encryptedToken !== undefined && { botToken: encryptedToken, botTokenHint: tokenHint }),
          updatedAt: new Date(),
        };

        const [saved] = existing
          ? await db
              .update(teamChatBots)
              .set(values)
              .where(eq(teamChatBots.id, existing.id))
              .returning()
          : await db
              .insert(teamChatBots)
              .values({
                ...values,
                teamId,
                organizationId,
                botToken: encryptedToken ?? null,
                botTokenHint: tokenHint ?? null,
              })
              .returning();
        return botViewOf(saved!);
      },
    );

    teamRoutes.delete<{ Params: { id: string } }>('/api/teams/:id/chat-bot', async (request, reply) => {
      await requireTeamBotRights(request);
      await db.delete(teamChatBots).where(eq(teamChatBots.teamId, request.params.id));
      return reply.code(204).send();
    });

    teamRoutes.post<{ Params: { id: string } }>(
      '/api/teams/:id/chat-bot/standup-prompt',
      async (request): Promise<ChatBotPromptResult> => {
        await requireTeamBotRights(request);
        const bot = (await botOfTeam(request.params.id)) ?? fail(404, 'Connect a chat bot first.');
        await enforce(app.limits.webhookTests, request.org!.organizationId);
        return sendStandupPromptForBot(bot, transport);
      },
    );
  });

  // ── External Slack bot routes (form-urlencoded + HMAC-SHA256 verification) ─
  await app.register(async (slackApp) => {
    // Capture the exact raw wire body for Slack's HMAC signature check.
    slackApp.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string' },
      (_request, body, done) => done(null, body),
    );

    function verifySlackRequest(request: FastifyRequest): URLSearchParams {
      const settings = slackBotSettings();
      if (!settings) fail(503, 'Slack bot is not configured on this instance.');
      const rawBody = typeof request.body === 'string' ? request.body : '';
      const signature = request.headers['x-slack-signature'];
      const timestamp = request.headers['x-slack-request-timestamp'];
      const ok = verifySlackSignature({
        rawBody,
        signature: typeof signature === 'string' ? signature : undefined,
        timestamp: typeof timestamp === 'string' ? timestamp : undefined,
        signingSecret: settings.signingSecret,
        ...(nowSeconds ? { nowSeconds: nowSeconds() } : {}),
      });
      if (!ok) fail(401, 'Invalid Slack request signature.');
      return new URLSearchParams(rawBody);
    }

    const slackEphemeral = (text: string) => ({ response_type: 'ephemeral', text });

    /** Opens the stand-up modal for `bot` and `member` using Slack's `trigger_id`. */
    async function openSlackStandupModal(
      bot: StoredBot,
      member: { id: string; name: string },
      triggerId: string,
    ) {
      const token = await slackTokenFor(bot);
      if (!token) fail(503, 'Slack bot token is not configured.');
      const standup = await resolveBotStandup(bot, member.id);
      const day = await ensureTodaysStandupDay(standup);
      const [existingRow] = await db
        .select({ answers: standupAnswers.answers })
        .from(standupAnswers)
        .where(and(eq(standupAnswers.dayId, day.id), eq(standupAnswers.userId, member.id)));
      const orgCrypto = await getOrgCrypto(bot.organizationId);
      const existingAnswers = existingRow
        ? standupAnswersCodec.decrypt(orgCrypto, existingRow).answers
        : null;
      const modal = slackStandupModal(bot, standup, day.day, day.questions, existingAnswers);
      const opened = await transport.slackApi(token, 'views.open', {
        trigger_id: triggerId,
        view: modal,
      });
      if (!opened.ok) {
        throw new Error(`Slack views.open failed: ${opened.error ?? 'unknown_error'}`);
      }
    }

    // Slash command: `/openscrum standup`, `/openscrum start <kind> [name]`, `/openscrum help`
    slackApp.post('/api/chat-bots/slack/commands', async (request, reply) => {
      const form = verifySlackRequest(request);
      const channelId = form.get('channel_id') ?? '';
      const slackUserId = form.get('user_id') ?? '';
      const triggerId = form.get('trigger_id') ?? '';
      const text = form.get('text') ?? '';

      const bot = channelId ? await botByChannel('slack', channelId) : undefined;
      const t = bot ? templatesOf(bot) : summaryTemplates('en-GB');
      if (!bot) return slackEphemeral(t.chatBot.channelNotLinked);

      const command = parseBotCommand(text);
      if (command.kind === 'help') return slackEphemeral(t.chatBot.helpText);
      if (command.kind === 'unknown') return slackEphemeral(t.chatBot.unknownCommand);

      const member = await resolveSlackTeamMember(bot, slackUserId, auth.sendsEmail, transport);
      if (!member) return slackEphemeral(t.chatBot.memberNotMatched);

      if (command.kind === 'standup') {
        if (!triggerId) return slackEphemeral(t.chatBot.unknownCommand);
        await openSlackStandupModal(bot, member, triggerId);
        return reply.code(200).send('');
      }

      try {
        const created = await startCeremonyFromBot(
          bot,
          command.ceremony,
          command.name,
          member,
          limitsFor(auth.multiTenant).meetingsPerOrganisation,
        );
        return ceremonyStartedMessage(bot, created.ceremony, created.name, member.name, created.url);
      } catch (error) {
        if ((error as { statusCode?: number }).statusCode === 409) {
          return slackEphemeral(t.chatBot.quotaReached);
        }
        throw error;
      }
    });

    // Interactivity endpoint: `block_actions` (open stand-up modal) & `view_submission` (save answers)
    slackApp.post('/api/chat-bots/slack/interactions', async (request, reply) => {
      const form = verifySlackRequest(request);
      const rawPayload = form.get('payload');
      if (!rawPayload) fail(400, 'Missing Slack interaction payload.');
      let payload: {
        type?: string;
        trigger_id?: string;
        user?: { id?: string };
        channel?: { id?: string };
        actions?: Array<{ action_id?: string; value?: string }>;
        view?: {
          callback_id?: string;
          private_metadata?: string;
          state?: { values?: Record<string, Record<string, { value?: string | null }>> };
        };
      };
      try {
        payload = JSON.parse(rawPayload) as typeof payload;
      } catch {
        fail(400, 'Malformed Slack interaction payload.');
      }

      const slackUserId = payload.user?.id ?? '';

      if (payload.type === 'block_actions') {
        const action = payload.actions?.[0];
        if (action?.action_id !== 'openscrum_open_standup') {
          return reply.code(200).send('');
        }
        let bot: StoredBot | undefined;
        if (action.value) {
          try {
            const parsedValue = JSON.parse(action.value) as { botId?: string };
            if (parsedValue.botId && z.uuid().safeParse(parsedValue.botId).success) {
              bot = (
                await db.select().from(teamChatBots).where(eq(teamChatBots.id, parsedValue.botId))
              )[0];
            }
          } catch {
            // Fall back to channel lookup below.
          }
        }
        if (!bot && payload.channel?.id) {
          bot = await botByChannel('slack', payload.channel.id);
        }
        if (!bot) return reply.code(200).send('');
        const member = await resolveSlackTeamMember(bot, slackUserId, auth.sendsEmail, transport);
        if (!member) {
          const token = await slackTokenFor(bot);
          if (token && slackUserId) {
            await transport
              .slackApi(token, 'chat.postEphemeral', {
                channel: bot.channelId,
                user: slackUserId,
                text: templatesOf(bot).chatBot.memberNotMatched,
              })
              .catch(() => {});
          }
          return reply.code(200).send('');
        }
        if (payload.trigger_id) {
          await openSlackStandupModal(bot, member, payload.trigger_id);
        }
        return reply.code(200).send('');
      }

      if (payload.type === 'view_submission' && payload.view?.callback_id === 'openscrum_standup_submit') {
        let meta: { botId?: string; standupId?: string; day?: string };
        try {
          meta = JSON.parse(payload.view.private_metadata ?? '{}') as typeof meta;
        } catch {
          fail(400, 'Malformed stand-up modal metadata.');
        }
        if (!meta.botId || !z.uuid().safeParse(meta.botId).success) {
          fail(400, 'Unknown stand-up bot.');
        }
        const [bot] = await db.select().from(teamChatBots).where(eq(teamChatBots.id, meta.botId));
        if (!bot) fail(404, 'Team chat bot not found.');
        const t = templatesOf(bot);

        const member = await resolveSlackTeamMember(bot, slackUserId, auth.sendsEmail, transport);
        if (!member) {
          return { response_action: 'errors', errors: { q_0: t.chatBot.memberNotMatched } };
        }

        const standup = await resolveBotStandup(bot, member.id);
        const day = await ensureTodaysStandupDay(standup);
        const stateValues = payload.view.state?.values ?? {};
        const answers = day.questions.map((_, index) => stateValues[`q_${index}`]?.answer?.value ?? '');
        if (answers.every((answer) => !answer.trim())) {
          return { response_action: 'errors', errors: { q_0: t.chatBot.standupEmptyError } };
        }

        await saveStandupAnswersForUser(standup, member.id, answers, pubsub);
        await postOrUpdateStandupSummary(bot, standup, day.day, transport);
        return { response_action: 'clear' };
      }

      return reply.code(200).send('');
    });
  });

  // ── External Microsoft Teams Bot Framework messaging endpoint ───────────
  app.post('/api/chat-bots/teams/messages', async (request, reply) => {
    const settings = teamsBotSettings();
    if (!settings) fail(503, 'Microsoft Teams bot is not configured on this instance.');

    const activity = (request.body ?? {}) as {
      type?: string;
      id?: string;
      serviceUrl?: string;
      channelId?: string;
      text?: string;
      value?: Record<string, unknown>;
      from?: { id?: string; name?: string; aadObjectId?: string };
      conversation?: { id?: string; tenantId?: string };
      channelData?: {
        channel?: { id?: string };
        team?: { id?: string };
        tenant?: { id?: string };
      };
    };

    const verified = await transport.verifyTeamsToken(
      typeof request.headers.authorization === 'string' ? request.headers.authorization : undefined,
      settings.appId,
      typeof activity.serviceUrl === 'string' ? activity.serviceUrl : undefined,
    );
    if (!verified) fail(401, 'Invalid Microsoft Teams Bot Framework token.');

    if (!activity.serviceUrl) fail(400, 'Missing serviceUrl.');
    const safeServiceUrl = await validateTeamsServiceUrl(activity.serviceUrl, auth.multiTenant);
    if (activity.type !== 'message') return reply.code(200).send({ ok: true });

    // Teams channel conversations include `;messageid=...` on threaded replies; match base channel ID too.
    const rawConversationId = activity.conversation?.id ?? '';
    const baseChannelId =
      activity.channelData?.channel?.id || rawConversationId.split(';')[0] || rawConversationId;
    const bot =
      (baseChannelId ? await botByChannel('teams', baseChannelId) : undefined) ??
      (rawConversationId && rawConversationId !== baseChannelId
        ? await botByChannel('teams', rawConversationId)
        : undefined);

    const token = await transport.teamsGetToken(settings.appId, settings.appPassword, settings.tenantId);
    const replyToConversation = async (payload: object) => {
      if (!rawConversationId) return;
      await transport.teamsApi(
        safeServiceUrl,
        token,
        'POST',
        `/v3/conversations/${encodeURIComponent(rawConversationId)}/activities`,
        { ...(activity.id ? { replyToId: activity.id } : {}), ...payload },
      );
    };

    const t = bot ? templatesOf(bot) : summaryTemplates('en-GB');
    if (!bot) {
      await replyToConversation({ type: 'message', text: t.chatBot.channelNotLinked });
      return reply.code(200).send({ ok: true });
    }

    // Automatically learn/refresh the Teams serviceUrl and tenantId on verified bot activity.
    const tenantId = activity.conversation?.tenantId || activity.channelData?.tenant?.id || null;
    if (bot.serviceUrl !== safeServiceUrl || (tenantId && bot.externalTeamId !== tenantId)) {
      await db
        .update(teamChatBots)
        .set({
          serviceUrl: safeServiceUrl,
          ...(tenantId ? { externalTeamId: tenantId } : {}),
          updatedAt: new Date(),
        })
        .where(eq(teamChatBots.id, bot.id));
    }

    const teamsUserId = activity.from?.id ?? '';

    // Adaptive Card stand-up submission
    if (activity.value && activity.value.openscrumAction === 'standup_submit') {
      const member = await resolveTeamsTeamMember(
        bot,
        safeServiceUrl,
        rawConversationId || bot.channelId,
        teamsUserId,
        auth.sendsEmail,
        transport,
      );
      if (!member) {
        await replyToConversation({ type: 'message', text: t.chatBot.memberNotMatched });
        return reply.code(200).send({ ok: true });
      }
      const standup = await resolveBotStandup(bot, member.id);
      const day = await ensureTodaysStandupDay(standup);
      const answers = day.questions.map((_, index) => {
        const val = activity.value?.[`q_${index}`];
        return typeof val === 'string' ? val : '';
      });
      if (answers.every((answer) => !answer.trim())) {
        await replyToConversation({ type: 'message', text: t.chatBot.standupEmptyError });
        return reply.code(200).send({ ok: true });
      }
      await saveStandupAnswersForUser(standup, member.id, answers, pubsub);
      await postOrUpdateStandupSummary(bot, standup, day.day, transport, safeServiceUrl);
      await replyToConversation({
        type: 'message',
        text: t.chatBot.standupSavedReply(standup.name),
      });
      return reply.code(200).send({ ok: true });
    }

    // Text command: `/openscrum standup`, `/openscrum start <kind> [name]`, `/openscrum help`
    const command = parseBotCommand(activity.text ?? '');
    if (command.kind === 'help') {
      await replyToConversation({ type: 'message', text: t.chatBot.helpText });
      return reply.code(200).send({ ok: true });
    }
    if (command.kind === 'unknown') {
      await replyToConversation({ type: 'message', text: t.chatBot.unknownCommand });
      return reply.code(200).send({ ok: true });
    }

    const member = await resolveTeamsTeamMember(
      bot,
      safeServiceUrl,
      rawConversationId || bot.channelId,
      teamsUserId,
      auth.sendsEmail,
      transport,
    );
    if (!member) {
      await replyToConversation({ type: 'message', text: t.chatBot.memberNotMatched });
      return reply.code(200).send({ ok: true });
    }

    if (command.kind === 'standup') {
      const standup = await resolveBotStandup(bot, member.id);
      const day = await ensureTodaysStandupDay(standup);
      await replyToConversation(teamsStandupPromptCard(bot, standup, day.day, day.questions));
      return reply.code(200).send({ ok: true });
    }

    try {
      const created = await startCeremonyFromBot(
        bot,
        command.ceremony,
        command.name,
        member,
        limitsFor(auth.multiTenant).meetingsPerOrganisation,
      );
      await replyToConversation(
        ceremonyStartedMessage(bot, created.ceremony, created.name, member.name, created.url),
      );
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 409) {
        await replyToConversation({ type: 'message', text: t.chatBot.quotaReached });
        return reply.code(200).send({ ok: true });
      }
      throw error;
    }
    return reply.code(200).send({ ok: true });
  });
};
