import {
  cardNumber,
  chatChannelSchema,
  isNumeric,
  LOCALES,
  type ChatChannelView,
  type ChatProvider,
  type ChatTestResult,
  type Locale,
  type WebhookEvent,
  type WebhookMeetingType,
} from '@openscrum/shared';
import { and, count, eq, gt, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { recordAuditEvent } from './audit-log.ts';
import { config } from './config.ts';
import { teamsCodec } from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { db } from './db/client.ts';
import {
  chatAnnouncements,
  healthCheckActions,
  healthCheckAreas,
  healthChecks,
  healthCheckVotes,
  planningSessions,
  planningStories,
  refinements,
  refinementStories,
  retrospectiveActions,
  retrospectiveCards,
  retrospectives,
  sprintReviewActions,
  sprintReviewFeedback,
  sprintReviewItems,
  sprintReviews,
  teamChatChannels,
  teamMembers,
  teams,
  webhookDeliveries,
} from './db/schema.ts';
import { fail } from './http.ts';
import { summaryTemplates, type SummaryTemplates } from './i18n/index.ts';
import { enforce } from './rate-limits.ts';
import {
  meetingPayload,
  onEmit,
  parseUrl,
  queueChat,
  SEND_TIMEOUT_MS,
  sendChatTest,
} from './webhooks.ts';

// A team can have its meetings announced in a Slack or Microsoft Teams channel
// by pasting the channel's incoming-webhook address. The messages are built
// here, in the chat's own format and the language the team chose, and sent
// through the webhook delivery queue (webhooks.ts), which retries them and
// refuses private addresses. They are about a meeting starting, an async
// meeting closing soon and a meeting ending, each turned on or off per team,
// and never say who voted what or who wrote a card.

/** How long before an async meeting's end time the channel is told it is closing soon. */
export const CLOSING_SOON_HOURS = 1;
const HOUR_MS = 3_600_000;

/** The event a closing-soon message is queued and claimed under. */
const CLOSING_SOON_EVENT = 'meeting.closing_soon';

type StoredChannel = typeof teamChatChannels.$inferSelect;

const isLocale = (value: string): value is Locale => LOCALES.some((locale) => locale === value);
const templatesOf = (channel: Pick<StoredChannel, 'locale'>) =>
  summaryTemplates(isLocale(channel.locale) ? channel.locale : 'en-GB');

// ── Addresses ───────────────────────────────────────────────────────────────

/**
 * Whether an address is one Microsoft Teams gives out for posting to a
 * channel: a Workflows (Power Automate) trigger, or one of the older Office
 * 365 connectors.
 */
function isTeamsAddress(url: URL) {
  const host = url.hostname.toLowerCase();
  const path = url.pathname;
  return (
    // Workflows: https://prod-00.westeurope.logic.azure.com:443/workflows/…/triggers/manual/paths/invoke?…
    (host.endsWith('.logic.azure.com') && path.startsWith('/workflows/')) ||
    // Workflows made since 2025: https://….environment.api.powerplatform.com:443/powerautomate/automations/direct/workflows/…
    (host.endsWith('.api.powerplatform.com') && path.includes('/workflows/')) ||
    // Office 365 connectors: https://<tenant>.webhook.office.com/webhookb2/…
    (host.endsWith('.webhook.office.com') && path.startsWith('/webhookb2/')) ||
    // The oldest connectors: https://outlook.office.com/webhook/…
    ((host === 'outlook.office.com' || host === 'outlook.office365.com') && path.startsWith('/webhook/'))
  );
}

/**
 * Checks an incoming-webhook address someone pasted for `provider`: it must be
 * one that Slack or Teams gives out, over https on the usual port, and in the
 * hosted service it must not lead to a private address (as for any webhook).
 */
export async function parseChatUrl(provider: ChatProvider, text: string, multiTenant: boolean) {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    fail(400, 'That is not a web address.');
  }
  const fits =
    url.protocol === 'https:' &&
    url.port === '' &&
    !url.username &&
    !url.password &&
    (provider === 'slack'
      ? url.hostname.toLowerCase() === 'hooks.slack.com' && url.pathname.startsWith('/services/')
      : isTeamsAddress(url));
  if (!fits) {
    fail(
      400,
      provider === 'slack'
        ? 'That is not a Slack incoming webhook address. It starts with https://hooks.slack.com/services/.'
        : 'That is not a Microsoft Teams workflow or connector address.',
    );
  }
  return parseUrl(url.href, multiTenant);
}

/** Enough of an address to recognise it, without what lets anyone post with it. */
export const hintOf = (url: URL) => `${url.hostname} …${url.href.slice(-4)}`;

// ── Messages ────────────────────────────────────────────────────────────────

/** One message, before it is put in a chat's format. */
export type ChatMessage = {
  title: string;
  lines: string[];
  link: { label: string; url: string };
};

/** Slack's mrkdwn treats &, < and > as markup, so text from people has them escaped. */
const slackText = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * A message in Slack's Block Kit: the title as a header, which is plain text,
 * then the lines and the link. The link is in the text rather than a button,
 * which an incoming webhook cannot answer the clicks of. `text` is what
 * notifications show, and Slack reads it as mrkdwn, so the title is escaped
 * there: a meeting named `<!channel>` must not become a mention.
 */
export function slackBody(message: ChatMessage) {
  const text = [
    ...message.lines.map(slackText),
    `<${message.link.url}|${slackText(message.link.label)}>`,
  ].join('\n');
  return {
    text: slackText(message.title),
    blocks: [
      // Slack's limits: 150 characters for a header, 3000 for a section.
      { type: 'header', text: { type: 'plain_text', text: message.title.slice(0, 150), emoji: false } },
      { type: 'section', text: { type: 'mrkdwn', text: text.slice(0, 3000) } },
    ],
  };
}

/**
 * A message as an Adaptive Card, in the message format that both Teams
 * Workflows and the older Office 365 connectors take.
 */
export function teamsBody(message: ChatMessage) {
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            { type: 'TextBlock', text: message.title, weight: 'Bolder', size: 'Medium', wrap: true },
            ...message.lines.map((line) => ({ type: 'TextBlock', text: line, wrap: true, spacing: 'Small' })),
          ],
          actions: [{ type: 'Action.OpenUrl', title: message.link.label, url: message.link.url }],
        },
      },
    ],
  };
}

/** A message in the format of the channel's chat. */
export const chatBody = (provider: string, message: ChatMessage) =>
  provider === 'slack' ? slackBody(message) : teamsBody(message);

/** A meeting as the meeting events describe it (`meetingPayload` in webhooks.ts). */
type Meeting = { id: string; type: WebhookMeetingType; name: string; teamId: string | null; url: string };

export function startedMessage(meeting: Meeting, t: SummaryTemplates): ChatMessage {
  return {
    title: t.chat.started(t.chat.meetingTypes[meeting.type], meeting.name),
    lines: [],
    link: { label: t.chat.join, url: meeting.url },
  };
}

export function closingSoonMessage(meeting: Meeting, endsAt: Date, t: SummaryTemplates): ChatMessage {
  const time = endsAt.toLocaleTimeString(t.intlLocale, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  return {
    title: t.chat.closingSoon(t.chat.meetingTypes[meeting.type], meeting.name),
    lines: [t.chat.closesAt(time)],
    link: { label: t.chat.takePart, url: meeting.url },
  };
}

export function endedMessage(
  meeting: Meeting,
  how: 'archived' | 'revealed',
  summary: string[],
  t: SummaryTemplates,
): ChatMessage {
  return {
    title: t.chat[how](t.chat.meetingTypes[meeting.type], meeting.name),
    lines: summary,
    link: { label: t.chat.openMeeting, url: meeting.url },
  };
}

export function testMessage(team: string, url: string, t: SummaryTemplates): ChatMessage {
  return { title: t.chat.test(team), lines: [], link: { label: t.chat.openApp, url } };
}

/**
 * The short version of a meeting's summary, for its message when it ends: how
 * many stories were estimated or decided, how many cards and action items. The
 * whole summary is a click away.
 */
export async function shortSummary(type: WebhookMeetingType, id: string, t: SummaryTemplates) {
  if (type === 'planning') {
    const [session] = await db
      .select({ cards: planningSessions.cards })
      .from(planningSessions)
      .where(eq(planningSessions.id, id));
    const stories = await db
      .select({ estimate: planningStories.estimate })
      .from(planningStories)
      .where(eq(planningStories.sessionId, id));
    const estimates = stories.flatMap((story) => (story.estimate === null ? [] : [story.estimate]));
    const lines = [t.planning.estimated(estimates.length, stories.length)];
    if (session && isNumeric(session.cards) && estimates.length > 0) {
      lines.push(t.planning.total(t.number(estimates.reduce((sum, value) => sum + (cardNumber(value) ?? 0), 0))));
    }
    return lines;
  }
  if (type === 'retrospective') {
    const cards = await db.$count(retrospectiveCards, eq(retrospectiveCards.retrospectiveId, id));
    const actionItems = await db.$count(retrospectiveActions, eq(retrospectiveActions.retrospectiveId, id));
    return [t.chat.retrospective({ cards, actionItems })];
  }
  if (type === 'refinement') {
    const outcomes = await db
      .select({ outcome: refinementStories.outcome, stories: count() })
      .from(refinementStories)
      .where(eq(refinementStories.refinementId, id))
      .groupBy(refinementStories.outcome);
    const of = (outcome: string) => outcomes.find((row) => row.outcome === outcome)?.stories ?? 0;
    const stories = outcomes.reduce((sum, row) => sum + row.stories, 0);
    const [ready, needsWork, split] = [of('ready'), of('needs-work'), of('split')];
    return [t.refinement.decided({ decided: ready + needsWork + split, stories, ready, needsWork, split })];
  }
  if (type === 'sprint_review') {
    const [review] = await db
      .select({ goalOutcome: sprintReviews.goalOutcome })
      .from(sprintReviews)
      .where(eq(sprintReviews.id, id));
    const items = await db.$count(sprintReviewItems, eq(sprintReviewItems.sprintReviewId, id));
    const demoed = await db.$count(
      sprintReviewItems,
      and(eq(sprintReviewItems.sprintReviewId, id), isNotNull(sprintReviewItems.demoedAt)),
    );
    const feedback = await db.$count(sprintReviewFeedback, eq(sprintReviewFeedback.sprintReviewId, id));
    const actionItems = await db.$count(sprintReviewActions, eq(sprintReviewActions.sprintReviewId, id));
    return [
      t.chat.sprintReview({
        demoed,
        items,
        feedback,
        actionItems,
        outcome: review?.goalOutcome ?? null,
      }),
    ];
  }
  const areas = await db.$count(healthCheckAreas, eq(healthCheckAreas.healthCheckId, id));
  const [voters] = await db
    .select({
      people: sql<number>`(count(distinct ${healthCheckVotes.userId}) + count(distinct ${healthCheckVotes.guestId}))::int`,
    })
    .from(healthCheckVotes)
    .where(eq(healthCheckVotes.healthCheckId, id));
  const actionItems = await db.$count(healthCheckActions, eq(healthCheckActions.healthCheckId, id));
  return [t.chat.healthCheck({ areas, people: voters?.people ?? 0, actionItems })];
}

// ── Meetings starting and ending ────────────────────────────────────────────

/** The events that become a chat message, and the switch that turns each off. */
const messageFor = {
  'meeting.created': { kind: 'started', on: teamChatChannels.notifyStarted },
  'meeting.archived': { kind: 'archived', on: teamChatChannels.notifyEnded },
  'meeting.revealed': { kind: 'revealed', on: teamChatChannels.notifyEnded },
} as const satisfies Partial<Record<WebhookEvent, unknown>>;

/**
 * Queues the message for a meeting event, if the meeting's team has a channel
 * that wants it. Meetings of the whole organisation have no channel.
 */
export async function announce(organizationId: string, event: WebhookEvent, payload: () => Promise<object>) {
  if (!(event in messageFor)) return;
  const { kind, on } = messageFor[event as keyof typeof messageFor];
  // Most organisations have no channel: they cost one query, and the meeting is never looked up.
  const listening = await db
    .select()
    .from(teamChatChannels)
    .where(and(eq(teamChatChannels.organizationId, organizationId), eq(on, true)));
  if (listening.length === 0) return;
  const { meeting } = (await payload()) as { meeting: Meeting };
  const channel = listening.find((entry) => entry.teamId === meeting.teamId);
  if (!channel) return;
  const t = templatesOf(channel);
  const message =
    kind === 'started'
      ? startedMessage(meeting, t)
      : endedMessage(meeting, kind, await shortSummary(meeting.type, meeting.id, t), t);
  await queueChat(channel, event, chatBody(channel.provider, message));
}

onEmit(announce);

// ── Async meetings closing soon ─────────────────────────────────────────────

/**
 * Tells a team's channel, once, when one of its async meetings has about an
 * hour to go, if the channel wants it. A meeting started with less time than
 * that has had its "started" message only just now, so it has none. Claiming
 * the announcement and queueing the message happen together, so two servers
 * never both send it and a failure sends it on the next run. Run every minute
 * by the async meetings job.
 */
export async function announceClosingSoon(now = new Date()) {
  const until = new Date(now.getTime() + CLOSING_SOON_HOURS * HOUR_MS);
  const due = (
    table: typeof planningSessions | typeof retrospectives | typeof healthChecks | typeof refinements,
  ) =>
    db
      .select({ meeting: { id: table.id, organizationId: table.organizationId, endsAt: table.asyncEndsAt }, channel: teamChatChannels })
      .from(table)
      .innerJoin(teamChatChannels, eq(teamChatChannels.teamId, table.teamId))
      .where(
        and(
          eq(teamChatChannels.notifyClosingSoon, true),
          ...(table === retrospectives ? [eq(retrospectives.isPrivate, false)] : []),
          ...(table === healthChecks ? [eq(healthChecks.isPrivate, false)] : []),
          isNotNull(table.asyncEndsAt),
          isNull(table.asyncRevealedAt),
          isNull(table.archivedAt),
          gt(table.asyncEndsAt, now),
          lte(table.asyncEndsAt, until),
          lt(table.createdAt, sql`${table.asyncEndsAt} - make_interval(hours => ${CLOSING_SOON_HOURS})`),
          // Not one already announced.
          sql`not exists (select 1 from ${chatAnnouncements} where ${chatAnnouncements.event} = ${CLOSING_SOON_EVENT} and ${chatAnnouncements.meetingId} = ${table.id})`,
        ),
      );
  const found = [
    ...(await due(planningSessions)).map((row) => ({ ...row, type: 'planning' as const })),
    ...(await due(retrospectives)).map((row) => ({ ...row, type: 'retrospective' as const })),
    ...(await due(healthChecks)).map((row) => ({ ...row, type: 'health_check' as const })),
    ...(await due(refinements)).map((row) => ({ ...row, type: 'refinement' as const })),
  ];
  for (const { meeting, channel, type } of found) {
    try {
      const { meeting: described } = await meetingPayload(meeting.organizationId, type, meeting.id);
      const body = chatBody(channel.provider, closingSoonMessage(described, meeting.endsAt!, templatesOf(channel)));
      await db.transaction(async (tx) => {
        const [claimed] = await tx
          .insert(chatAnnouncements)
          .values({ event: CLOSING_SOON_EVENT, meetingId: meeting.id })
          .onConflictDoNothing()
          .returning({ meetingId: chatAnnouncements.meetingId });
        if (claimed) await queueChat(channel, CLOSING_SOON_EVENT, body, tx);
      });
    } catch (error) {
      // One meeting that cannot be announced must not hold back the others.
      console.error(`Could not announce that the ${type} meeting ${meeting.id} closes soon:`, error);
    }
  }
}

// ── Managing a team's channel ───────────────────────────────────────────────

const view = (row: StoredChannel): ChatChannelView => ({
  provider: row.provider as ChatProvider,
  urlHint: row.urlHint,
  locale: isLocale(row.locale) ? row.locale : 'en-GB',
  messages: { started: row.notifyStarted, closingSoon: row.notifyClosingSoon, ended: row.notifyEnded },
  failingSince: row.failingSince?.toISOString() ?? null,
  lastError: row.lastError,
});

/**
 * The team's name, once it is sure that whoever asks may manage its channel:
 * an owner, an admin or one of the team's admins, as for its other settings.
 */
async function requireRights(request: FastifyRequest<{ Params: { id: string } }>) {
  const { organizationId, role, user } = request.org!;
  const teamId = request.params.id;
  const [team] = z.uuid().safeParse(teamId).success
    ? await db
        .select({ name: teams.name })
        .from(teams)
        .where(and(eq(teams.id, teamId), eq(teams.organizationId, organizationId)))
    : [];
  if (!team) fail(400, 'That team does not exist.');
  const decrypted = teamsCodec.decrypt(await getOrgCrypto(organizationId), team);
  if (role === 'owner' || role === 'admin') return decrypted;
  const [own] = await db
    .select({ role: teamMembers.role })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, user.id)));
  if (own?.role !== 'admin') fail(403, 'Only an owner, an admin or a team admin can do that.');
  return decrypted;
}

const channelOf = async (teamId: string) =>
  (await db.select().from(teamChatChannels).where(eq(teamChatChannels.teamId, teamId)))[0];

export const chatNotificationRoutes: FastifyPluginAsync<{ multiTenant: boolean; timeoutMs?: number }> = async (
  app,
  { multiTenant, timeoutMs = SEND_TIMEOUT_MS },
) => {
  app.addHook('preHandler', app.requireOrg);

  // The team's channel, or null when it has none.
  app.get<{ Params: { id: string } }>('/api/teams/:id/chat', async (request): Promise<ChatChannelView | null> => {
    await requireRights(request);
    const channel = await channelOf(request.params.id);
    return channel ? view(channel) : null;
  });

  // Connects a channel, or changes it. The address is kept encrypted, and is
  // never shown again: only its hint is.
  app.put<{ Params: { id: string } }>('/api/teams/:id/chat', async (request) => {
    const team = await requireRights(request);
    const parsed = chatChannelSchema.safeParse(request.body);
    if (!parsed.success) fail(400, 'Those settings cannot be used.');
    const { provider, url: pasted, locale, messages } = parsed.data;
    const existing = await channelOf(request.params.id);
    if (!pasted && (!existing || existing.provider !== provider)) {
      fail(400, 'Paste the channel’s incoming webhook address.');
    }
    const orgCrypto = await getOrgCrypto(request.org!.organizationId);
    const url = pasted ? await parseChatUrl(provider, pasted, multiTenant) : undefined;
    const encryptedUrl = url ? orgCrypto.encryptSecret('team_chat_channels.url', url.href) : undefined;
    const values = {
      provider,
      locale,
      notifyStarted: messages.started,
      notifyClosingSoon: messages.closingSoon,
      notifyEnded: messages.ended,
      updatedAt: new Date(),
      // A new address starts afresh: how the old one was doing says nothing about it.
      ...(url && { url: encryptedUrl!, urlHint: hintOf(url), failingSince: null, lastError: null }),
    };
    // Messages still waiting are in the old chat's format, which the new one cannot read.
    if (existing && existing.provider !== provider) {
      await db
        .delete(webhookDeliveries)
        .where(and(eq(webhookDeliveries.chatChannelId, existing.id), eq(webhookDeliveries.status, 'pending')));
    }
    const [saved] = existing
      ? await db.update(teamChatChannels).set(values).where(eq(teamChatChannels.id, existing.id)).returning()
      : await db
          .insert(teamChatChannels)
          .values({
            ...values,
            teamId: request.params.id,
            organizationId: request.org!.organizationId,
            url: encryptedUrl!,
            urlHint: hintOf(url!),
          })
          .returning();
    await recordAuditEvent({
      organizationId: request.org!.organizationId,
      actor: request.org!.user,
      action: 'chat_channel.added',
      targetType: 'chat_channel',
      targetId: saved!.id,
      metadata: {
        teamId: request.params.id,
        teamName: team.name,
        provider: saved!.provider,
        urlHint: saved!.urlHint,
        updated: Boolean(existing),
      },
    });
    return view(saved!);
  });

  app.delete<{ Params: { id: string } }>('/api/teams/:id/chat', async (request, reply) => {
    const team = await requireRights(request);
    const existing = await channelOf(request.params.id);
    await db.delete(teamChatChannels).where(eq(teamChatChannels.teamId, request.params.id));
    if (existing) {
      await recordAuditEvent({
        organizationId: request.org!.organizationId,
        actor: request.org!.user,
        action: 'chat_channel.removed',
        targetType: 'chat_channel',
        targetId: existing.id,
        metadata: {
          teamId: request.params.id,
          teamName: team.name,
          provider: existing.provider,
          urlHint: existing.urlHint,
        },
      });
    }
    return reply.code(204).send();
  });

  // Posts a test message now and answers with how it went. Limited as webhook
  // tests are, and counted with them, lest it be used to flood a channel.
  app.post<{ Params: { id: string } }>('/api/teams/:id/chat/test', async (request): Promise<ChatTestResult> => {
    const team = await requireRights(request);
    const channel = (await channelOf(request.params.id)) ?? fail(404, 'Connect a channel first.');
    await enforce(app.limits.webhookTests, request.org!.organizationId);
    const body = chatBody(channel.provider, testMessage(team.name, config.PUBLIC_URL, templatesOf(channel)));
    return sendChatTest(channel, body, { multiTenant, timeoutMs });
  });
};

