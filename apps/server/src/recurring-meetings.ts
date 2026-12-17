// Scheduled retrospectives and health checks. When a meeting ends, the next
// one can be scheduled: a date and time, and optionally again every 1 to 4
// weeks. A job creates each meeting the day before its date, with the team and
// settings of the one it was scheduled from, and a calendar invite keeps the
// dates in people's calendars (see calendar.ts).

import {
  MAX_REPEAT_WEEKS,
  pauseSeriesSchema,
  RECURRING_KINDS,
  SCHEDULED_MEETING_MINUTES,
  scheduleNextSchema,
  type RecurringKind,
  type RecurringSeries,
  type SeriesCurrent,
} from '@openscrum/shared';
import { and, asc, desc, eq, isNotNull, isNull, lte } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { addWeeks, googleCalendarLink, inviteIcs, isTimeZone, outlookLink, type Invite } from './calendar.ts';
import { config } from './config.ts';
import { effectiveMeetingCap } from './org-quotas.ts';
import { db } from './db/client.ts';
import {
  healthCheckAreas,
  healthChecks,
  members,
  recurringMeetings,
  retrospectives,
  type RecurringSettings,
} from './db/schema.ts';
import { meetingChannel } from './guests.ts';
import { insertHealthCheck } from './health-checks.ts';
import { fail } from './http.ts';
import { jobs, type Job } from './jobs.ts';
import { meetingCount } from './quotas.ts';
import { healthCheckAreasCodec, recurringMeetingsCodec, retrospectivesCodec } from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { limitsFor } from './rate-limits.ts';
import type { PubSub } from './realtime/pubsub.ts';
import { insertRetrospective, seriesShownFor } from './retrospectives.ts';
import { canAccessPrivateMeeting, teamFilter } from './teams.ts';
import { emit, meetingPayload } from './webhooks.ts';

type Series = typeof recurringMeetings.$inferSelect;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** How long before its date a meeting is created, so people can open it and add to it ahead. */
export const CREATE_AHEAD_MS = DAY_MS;

const isUuid = (value: string) => z.uuid().safeParse(value).success;
const isAdmin = (role: string) => role === 'owner' || role === 'admin';

/** Each kind's meetings table. */
const tableOf = { retrospective: retrospectives, 'health-check': healthChecks } as const;

/** The link that opens a series' latest meeting. It stays the same, so it can go in a calendar. */
export const seriesLink = (id: string) => new URL(`/scheduled/${id}`, config.PUBLIC_URL).href;

/** What a series' calendar invite is made from. */
export const inviteOf = (series: Series): Invite => ({
  uid: `${series.id}@${new URL(config.PUBLIC_URL).host}`,
  title: series.name,
  startsAt: series.startsAt,
  minutes: SCHEDULED_MEETING_MINUTES,
  timeZone: series.timeZone,
  repeatWeeks: series.repeatWeeks,
  link: seriesLink(series.id),
});

/** A series as someone in its organisation sees it. */
function stateOf(series: Series, userId: string, role: string): RecurringSeries {
  const invite = inviteOf(series);
  return {
    id: series.id,
    kind: series.kind,
    name: series.name,
    teamId: series.teamId,
    startsAt: series.startsAt.toISOString(),
    nextAt: series.nextAt?.toISOString() ?? null,
    timeZone: series.timeZone,
    repeatWeeks: series.repeatWeeks,
    paused: series.pausedAt !== null,
    canChange: series.createdBy === userId || isAdmin(role),
    calendar: {
      ics: `/api/recurring/${series.id}/invite.ics`,
      google: googleCalendarLink(invite),
      outlook: outlookLink(invite),
    },
    link: invite.link,
  };
}

/** What the next meetings copy from this one: its board or areas, and how it is run. */
async function settingsOf(kind: RecurringKind, organizationId: string, meetingId: string, userId: string) {
  const orgCrypto = await getOrgCrypto(organizationId);
  if (kind === 'retrospective') {
    const [rawMeeting] = await db
      .select()
      .from(retrospectives)
      .where(and(eq(retrospectives.id, meetingId), eq(retrospectives.organizationId, organizationId)));
    if (!rawMeeting || !(await canAccessPrivateMeeting(organizationId, rawMeeting, userId))) return undefined;
    const meeting = retrospectivesCodec.decrypt(orgCrypto, rawMeeting);
    const settings: RecurringSettings = {
      kind,
      columns: meeting.columns,
      votesPerPerson: meeting.votesPerPerson,
      facilitated: meeting.facilitated,
      icebreaker: meeting.icebreaker !== null,
      isPrivate: Boolean(meeting.isPrivate && meeting.teamId),
    };
    return { teamId: meeting.teamId, seriesId: meeting.seriesId, settings };
  }
  const [meeting] = await db
    .select()
    .from(healthChecks)
    .where(and(eq(healthChecks.id, meetingId), eq(healthChecks.organizationId, organizationId)));
  if (!meeting || !(await canAccessPrivateMeeting(organizationId, meeting, userId))) return undefined;
  const rawAreas = await db
    .select({ name: healthCheckAreas.name, greenText: healthCheckAreas.greenText, redText: healthCheckAreas.redText })
    .from(healthCheckAreas)
    .where(eq(healthCheckAreas.healthCheckId, meeting.id))
    .orderBy(asc(healthCheckAreas.position), asc(healthCheckAreas.id));
  const areas = rawAreas.map((area) => {
    const plain = healthCheckAreasCodec.decrypt(orgCrypto, area);
    return { name: plain.name, green: plain.greenText, red: plain.redText };
  });
  const settings: RecurringSettings = {
    kind,
    areas,
    facilitated: meeting.facilitated,
    isPrivate: Boolean(meeting.isPrivate && meeting.teamId),
  };
  return { teamId: meeting.teamId, seriesId: meeting.seriesId, settings };
}

/**
 * The first date of a repeating series that is still to come, at `from` or
 * after it, skipping any whose meeting would be over by `now`.
 */
function upcoming(series: Pick<Series, 'repeatWeeks' | 'timeZone'>, from: Date, now: Date) {
  let at = from;
  if (!series.repeatWeeks) return at;
  while (at.getTime() + SCHEDULED_MEETING_MINUTES * MINUTE_MS <= now.getTime()) {
    at = addWeeks(at, series.repeatWeeks, series.timeZone);
  }
  return at;
}

/**
 * Creates the series' next meeting if it is due, once: the row is locked
 * while it is done, and each meeting is unique for its series and date. A
 * date that was missed while the server was down is skipped, not made up for.
 * Resolves with the meeting created, if one was.
 */
export async function createNextMeeting(seriesId: string, now = new Date()) {
  const created = await db.transaction(async (tx) => {
    const [rawSeries] = await tx
      .select()
      .from(recurringMeetings)
      .where(eq(recurringMeetings.id, seriesId))
      .for('update');
    if (!rawSeries?.nextAt || rawSeries.pausedAt) return undefined;
    const orgCrypto = await getOrgCrypto(rawSeries.organizationId);
    const series = recurringMeetingsCodec.decrypt(orgCrypto, rawSeries);
    const at = upcoming(series, rawSeries.nextAt, now);
    if (at.getTime() - CREATE_AHEAD_MS > now.getTime()) {
      if (at.getTime() !== rawSeries.nextAt.getTime()) {
        await tx.update(recurringMeetings).set({ nextAt: at }).where(eq(recurringMeetings.id, series.id));
      }
      return undefined;
    }
    const nextAt = series.repeatWeeks ? addWeeks(at, series.repeatWeeks, series.timeZone) : null;
    await tx.update(recurringMeetings).set({ nextAt }).where(eq(recurringMeetings.id, series.id));

    // A quota that is full skips this date; the next one is tried in its turn.
    const max = await effectiveMeetingCap(
      series.organizationId,
      limitsFor(config.MULTI_TENANT).meetingsPerOrganisation,
      tx,
    );
    if (max > 0 && (await meetingCount(series.organizationId, tx)) >= max) {
      console.warn(`A scheduled meeting was not created: organisation ${series.organizationId} is at its quota.`);
      return undefined;
    }
    // Whoever scheduled it facilitates, while they are still in the organisation.
    const [scheduler] = series.createdBy
      ? await tx
          .select({ userId: members.userId })
          .from(members)
          .where(and(eq(members.organizationId, series.organizationId), eq(members.userId, series.createdBy)))
      : [];
    const isPrivate = Boolean(series.settings.isPrivate && series.teamId);
    const common = {
      organizationId: series.organizationId,
      name: series.name,
      teamId: series.teamId,
      isPrivate,
      createdBy: scheduler?.userId ?? null,
      seriesId: series.id,
      scheduledFor: at,
    };
    const { settings } = series;
    const id =
      settings.kind === 'retrospective'
        ? await insertRetrospective(
            {
              ...common,
              columns: settings.columns,
              votesPerPerson: settings.votesPerPerson,
              facilitated: settings.facilitated && scheduler !== undefined,
              icebreaker: settings.icebreaker,
            },
            tx,
          )
        : await insertHealthCheck(
            { ...common, areas: settings.areas, facilitated: settings.facilitated && scheduler !== undefined },
            tx,
          );
    return id ? { id, kind: series.kind, organizationId: series.organizationId, isPrivate } : undefined;
  });
  if (created && !created.isPrivate) {
    await emit(created.organizationId, 'meeting.created', () =>
      meetingPayload(
        created.organizationId,
        created.kind === 'retrospective' ? 'retrospective' : 'health_check',
        created.id,
      ),
    );
  }
  return created;
}

/** Creates every meeting that is due. One series failing does not hold back the others. */
export async function runRecurringMeetings(now = new Date()) {
  const due = await db
    .select({ id: recurringMeetings.id })
    .from(recurringMeetings)
    .where(
      and(
        isNull(recurringMeetings.pausedAt),
        isNotNull(recurringMeetings.nextAt),
        lte(recurringMeetings.nextAt, new Date(now.getTime() + CREATE_AHEAD_MS)),
      ),
    );
  for (const { id } of due) {
    await createNextMeeting(id, now).catch((error) =>
      console.error(`The scheduled meeting of series ${id} could not be created:`, error),
    );
  }
}

/** Checks for meetings to create every quarter of an hour. Registered with the server's jobs below. */
export const recurringMeetingsJob: Job = {
  name: 'recurring-meetings',
  everyMs: 15 * MINUTE_MS,
  run: () => runRecurringMeetings(),
};

jobs.register(recurringMeetingsJob);

export const recurringRoutes: FastifyPluginAsync<{ pubsub: PubSub }> = async (app, { pubsub }) => {
  app.addHook('preValidation', app.requireOrg);

  /** The ids of the series' meetings, and of the one it was scheduled from. */
  async function meetingsOf(series: Pick<Series, 'id' | 'kind' | 'scheduledFrom'>) {
    const table = tableOf[series.kind];
    const rows = await db.select({ id: table.id }).from(table).where(eq(table.seriesId, series.id));
    return [...rows.map((row) => row.id), ...(series.scheduledFrom ? [series.scheduledFrom] : [])];
  }

  /** Tells everyone who has one of these meetings open that the series changed. */
  async function announce(series: Pick<Series, 'id' | 'kind' | 'organizationId' | 'scheduledFrom'>, ids?: string[]) {
    for (const id of ids ?? (await meetingsOf(series))) {
      pubsub.publish(meetingChannel(series.kind, series.organizationId, id), 'changed');
    }
  }

  async function findSeries(request: FastifyRequest<{ Params: { id: string } }>) {
    const { organizationId, user } = request.org!;
    if (!isUuid(request.params.id)) fail(404, 'Scheduled meeting not found.');
    const [rawSeries] = await db
      .select()
      .from(recurringMeetings)
      .where(and(eq(recurringMeetings.id, request.params.id), eq(recurringMeetings.organizationId, organizationId)));
    if (!rawSeries) fail(404, 'Scheduled meeting not found.');
    const orgCrypto = await getOrgCrypto(organizationId);
    const series = recurringMeetingsCodec.decrypt(orgCrypto, rawSeries);
    if (
      !(await canAccessPrivateMeeting(
        organizationId,
        { teamId: series.teamId, isPrivate: Boolean(series.settings.isPrivate) },
        user.id,
      ))
    ) {
      fail(404, 'Scheduled meeting not found.');
    }
    return series;
  }

  /** Only whoever scheduled it, an owner or an admin can pause or stop it. */
  function requireChange(request: FastifyRequest, series: Series) {
    const { user, role } = request.org!;
    if (series.createdBy !== user.id && !isAdmin(role)) {
      fail(403, 'Only whoever scheduled it, an owner or an admin can change it.');
    }
  }

  // The series still to come, soonest first: `?kind=` one kind, and `?team=` as the meeting lists.
  app.get<{ Querystring: { kind?: string; team?: string } }>('/api/recurring', async (request) => {
    const { organizationId, user, role } = request.org!;
    const kind = z.enum(RECURRING_KINDS).optional().safeParse(request.query.kind);
    if (!kind.success) fail(400, 'Unknown kind of meeting.');
    const rows = await db
      .select()
      .from(recurringMeetings)
      .where(
        and(
          eq(recurringMeetings.organizationId, organizationId),
          isNotNull(recurringMeetings.nextAt),
          kind.data ? eq(recurringMeetings.kind, kind.data) : undefined,
          teamFilter(recurringMeetings.teamId, organizationId, user.id, request.query.team),
        ),
      )
      .orderBy(asc(recurringMeetings.nextAt), asc(recurringMeetings.id));
    const orgCrypto = await getOrgCrypto(organizationId);
    const visible: Series[] = [];
    for (const rawSeries of rows) {
      const series = recurringMeetingsCodec.decrypt(orgCrypto, rawSeries);
      if (
        await canAccessPrivateMeeting(
          organizationId,
          { teamId: series.teamId, isPrivate: Boolean(series.settings.isPrivate) },
          user.id,
        )
      ) {
        visible.push(series);
      }
    }
    return visible.map((series) => stateOf(series, user.id, role));
  });

  // Schedules the next meeting like this one.
  app.post('/api/recurring', async (request) => {
    const body = scheduleNextSchema.safeParse(request.body);
    if (!body.success) {
      fail(400, `Choose a date and time, and repeat every 1 to ${MAX_REPEAT_WEEKS} weeks or not at all.`);
    }
    const { organizationId, user, role } = request.org!;
    const { kind, meetingId, name, timeZone, repeatWeeks } = body.data;
    if (!isTimeZone(timeZone)) fail(400, 'That time zone is not known.');
    const startsAt = new Date(body.data.startsAt);
    if (startsAt.getTime() <= Date.now()) fail(400, 'Choose a time in the future.');
    const from = isUuid(meetingId) ? await settingsOf(kind, organizationId, meetingId, user.id) : undefined;
    if (!from) fail(404, 'Meeting not found.');
    // One of a repeating series already has its next one; so does one that
    // has been scheduled from. One created by a series that is over has not.
    const scheduled = 'The next one is already scheduled.';
    if (await seriesShownFor({ id: meetingId, seriesId: from.seriesId })) fail(409, scheduled);

    const orgCrypto = await getOrgCrypto(organizationId);
    // The meeting keeps the series that created it, so that series' link still
    // opens it. The new one names it instead, once: two requests at once make one.
    const [rawSeries] = await db
      .insert(recurringMeetings)
      .values({
        organizationId,
        kind,
        teamId: from.teamId,
        ...recurringMeetingsCodec.encrypt(orgCrypto, { name, settings: from.settings }),
        startsAt,
        nextAt: startsAt,
        timeZone,
        repeatWeeks,
        createdBy: user.id,
        scheduledFrom: meetingId,
      })
      .onConflictDoNothing()
      .returning();
    if (!rawSeries) fail(409, scheduled);
    const series = recurringMeetingsCodec.decrypt(orgCrypto, rawSeries);
    await announce(series);
    return stateOf(series, user.id, role);
  });

  app.get<{ Params: { id: string } }>('/api/recurring/:id', async (request) => {
    const { user, role } = request.org!;
    return stateOf(await findSeries(request), user.id, role);
  });

  // Where the series' link leads: its latest meeting, once there is one.
  app.get<{ Params: { id: string } }>('/api/recurring/:id/current', async (request): Promise<SeriesCurrent> => {
    const series = await findSeries(request);
    const table = tableOf[series.kind];
    const [latest] = await db
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.seriesId, series.id), isNotNull(table.scheduledFor)))
      .orderBy(desc(table.scheduledFor))
      .limit(1);
    return { kind: series.kind, meetingId: latest?.id ?? null, nextAt: series.nextAt?.toISOString() ?? null };
  });

  // Pauses the series, or carries it on. A repeating one carried on after a
  // date has passed moves on to the next date still to come.
  app.post<{ Params: { id: string } }>('/api/recurring/:id/pause', async (request) => {
    const series = await findSeries(request);
    requireChange(request, series);
    const body = pauseSeriesSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Invalid request.');
    const { paused } = body.data;
    const [updated] = await db
      .update(recurringMeetings)
      .set({
        pausedAt: paused ? (series.pausedAt ?? new Date()) : null,
        ...(!paused && series.nextAt && { nextAt: upcoming(series, series.nextAt, new Date()) }),
      })
      .where(eq(recurringMeetings.id, series.id))
      .returning();
    const orgCrypto = await getOrgCrypto(series.organizationId);
    await announce(series);
    return stateOf(recurringMeetingsCodec.decrypt(orgCrypto, updated!), request.org!.user.id, request.org!.role);
  });

  // Stops the series. The meetings it created stay, without it.
  app.delete<{ Params: { id: string } }>('/api/recurring/:id', async (request, reply) => {
    const series = await findSeries(request);
    requireChange(request, series);
    const ids = await meetingsOf(series);
    await db.delete(recurringMeetings).where(eq(recurringMeetings.id, series.id));
    await announce(series, ids);
    return reply.code(204).send();
  });

  // The calendar invite, for Apple Calendar, Outlook and any other calendar that opens .ics files.
  app.get<{ Params: { id: string } }>('/api/recurring/:id/invite.ics', async (request, reply) => {
    const series = await findSeries(request);
    reply.header('content-type', 'text/calendar; charset=utf-8');
    reply.header('content-disposition', 'attachment; filename="invite.ics"');
    return inviteIcs(inviteOf(series));
  });
};
