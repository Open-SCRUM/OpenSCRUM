import {
  MAX_TIMER_MINUTES,
  SESSION_DELETED_CLOSE_CODE,
  startTimerSchema,
  TIMER_KINDS,
  type MeetingTimer,
  type TimerKind,
  type TimerState,
} from '@openscrum/shared';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { db } from './db/client.ts';
import {
  meetingTimers,
  members,
  planningSessions,
  refinements,
  retrospectives,
  sprintReviews,
  standups,
  users,
} from './db/schema.ts';
import { findGuest, findMeetingGuest, guestOf, meetingGuestOf } from './guests.ts';
import { fail } from './http.ts';
import { admitConnection } from './live-limits.ts';
import { keepAlive } from './realtime/heartbeat.ts';
import type { PubSub } from './realtime/pubsub.ts';

const isUuid = (value: string) => z.uuid().safeParse(value).success;

const MINUTE = 60_000;

/** The table each kind of meeting lives in. All five have the columns used below. */
const meetingTables = {
  planning: planningSessions,
  retrospective: retrospectives,
  refinement: refinements,
  standup: standups,
  'sprint-review': sprintReviews,
} as const;

const isKind = (value: string): value is TimerKind =>
  (TIMER_KINDS as readonly string[]).includes(value);

type Params = { kind: string; id: string };

/** The timer as stored: running if it has an end, paused if it has time left. */
type Stored = { endsAt: Date | null; remainingMs: number | null };

/**
 * The shared timer of a meeting. It has its own routes and its own WebSocket
 * rather than going through the meetings' sockets, because those answer every
 * message by reloading the whole meeting; a timer tick should not do that. The
 * rules about who may see the meeting and who may run it are the meetings' own.
 */
export const timerRoutes: FastifyPluginAsync<{ pubsub: PubSub }> = async (app, { pubsub }) => {
  // Members may do everything. A guest of a planning session, a retrospective,
  // a refinement meeting or a sprint review may see its timer (the routes marked
  // `guestsAllowed`) but never change it.
  app.decorateRequest('guest', null);
  app.decorateRequest('meetingGuest', null);
  app.addHook('preValidation', async (request, reply) => {
    request.org = await app.findOrg(request);
    if (request.org) return;
    if ((request.routeOptions.config as { guestsAllowed?: boolean }).guestsAllowed) {
      const { kind } = request.params as Params;
      request.guest = (await guestOf(request)) ?? null;
      if (!request.guest && (kind === 'retrospective' || kind === 'refinement' || kind === 'sprint-review')) {
        request.meetingGuest = (await meetingGuestOf(request, kind)) ?? null;
      }
      if (request.guest || request.meetingGuest) return;
    }
    return reply.code(401).send({ error: 'Not signed in to an organisation' });
  });

  const channelFor = (organizationId: string, kind: TimerKind, meetingId: string) =>
    `org:${organizationId}:timer:${kind}:${meetingId}`;

  /** The meeting and what the viewer may do with it, or undefined if they may not see it. */
  async function findMeeting(request: FastifyRequest, kind: TimerKind, id: string) {
    if (!isUuid(id)) return undefined;
    const table = meetingTables[kind];
    if (request.org) {
      const { user, organizationId } = request.org;
      const [meeting] = await db
        .select({
          facilitated: table.facilitated,
          facilitatorId: table.facilitatorId,
          archivedAt: table.archivedAt,
        })
        .from(table)
        .innerJoin(
          members,
          and(eq(members.organizationId, table.organizationId), eq(members.userId, user.id)),
        )
        .where(and(eq(table.id, id), eq(table.organizationId, organizationId)));
      return (
        meeting && {
          organizationId,
          archived: meeting.archivedAt !== null,
          canControl: !meeting.facilitated || meeting.facilitatorId === user.id,
        }
      );
    }
    // A guest of a retrospective or refinement meeting sees only that one's timer.
    const meetingGuest = request.meetingGuest;
    if (meetingGuest) {
      if (meetingGuest.kind !== kind || meetingGuest.meetingId !== id) return undefined;
      const still = await findMeetingGuest(meetingGuest.kind, { id: meetingGuest.id });
      return still && { organizationId: still.organizationId, archived: false, canControl: false };
    }
    // A guest sees only the timer of the one session they joined.
    const guest = request.guest;
    if (!guest || kind !== 'planning' || guest.sessionId !== id) return undefined;
    if (!(await findGuest({ id: guest.id }))) return undefined;
    const [meeting] = await db
      .select({ id: planningSessions.id })
      .from(planningSessions)
      .where(
        and(eq(planningSessions.id, id), eq(planningSessions.organizationId, guest.organizationId)),
      );
    return meeting && { organizationId: guest.organizationId, archived: false, canControl: false };
  }

  /** The meeting the request is about, or an error response. */
  async function meetingOf(request: FastifyRequest<{ Params: Params }>) {
    const { kind, id } = request.params;
    if (!isKind(kind)) fail(404, 'Meeting not found.');
    const meeting = (await findMeeting(request, kind, id)) ?? fail(404, 'Meeting not found.');
    return { ...meeting, kind, id };
  }

  const timerWhere = (organizationId: string, kind: TimerKind, id: string) =>
    and(
      eq(meetingTimers.organizationId, organizationId),
      eq(meetingTimers.kind, kind),
      eq(meetingTimers.meetingId, id),
    );

  async function stateOf(organizationId: string, kind: TimerKind, id: string): Promise<TimerState> {
    const [row] = await db
      .select({
        endsAt: meetingTimers.endsAt,
        remainingMs: meetingTimers.remainingMs,
        startedBy: users.name,
      })
      .from(meetingTimers)
      .leftJoin(users, eq(users.id, meetingTimers.startedBy))
      .where(timerWhere(organizationId, kind, id));
    const timer: MeetingTimer | null = row
      ? {
          status: row.endsAt ? 'running' : 'paused',
          endsAt: row.endsAt?.getTime() ?? null,
          remainingMs: row.remainingMs,
          startedBy: row.startedBy,
        }
      : null;
    return { timer, now: Date.now() };
  }

  /**
   * Registers a change to the timer. It is refused for anyone who may not run
   * the meeting (a guest, or anyone but the facilitator of a facilitated
   * meeting) and for an archived meeting. Afterwards everyone watching is
   * sent the new timer, and so is the caller, in the response.
   */
  function control(
    method: 'POST' | 'DELETE',
    path: string,
    change: (context: {
      current: Stored | undefined;
      body: unknown;
      userId: string;
      now: number;
      organizationId: string;
      kind: TimerKind;
      id: string;
    }) => Promise<unknown>,
  ) {
    app.route<{ Params: Params }>({
      method,
      url: `/api/timers/:kind/:id${path}`,
      async handler(request) {
        const meeting = await meetingOf(request);
        const { organizationId, kind, id } = meeting;
        if (!request.org || !meeting.canControl) fail(403, 'Only the host can do that.');
        if (meeting.archived) fail(409, 'This meeting is archived. Restore it to use the timer.');
        const [current] = await db
          .select({ endsAt: meetingTimers.endsAt, remainingMs: meetingTimers.remainingMs })
          .from(meetingTimers)
          .where(timerWhere(organizationId, kind, id));
        await change({
          current,
          body: request.body ?? {},
          userId: request.org.user.id,
          now: Date.now(),
          organizationId,
          kind,
          id,
        });
        const state = await stateOf(organizationId, kind, id);
        pubsub.publish(channelFor(organizationId, kind, id), JSON.stringify(state));
        return state;
      },
    });
  }

  app.get<{ Params: Params }>(
    '/api/timers/:kind/:id',
    { config: { guestsAllowed: true } },
    async (request) => {
      const { organizationId, kind, id } = await meetingOf(request);
      return stateOf(organizationId, kind, id);
    },
  );

  // Start, or start again from the beginning, with a number of minutes.
  control('POST', '', async ({ body, userId, now, organizationId, kind, id }) => {
    const parsed = startTimerSchema.safeParse(body);
    if (!parsed.success) fail(400, `Choose between 1 and ${MAX_TIMER_MINUTES} whole minutes.`);
    const values = {
      endsAt: new Date(now + parsed.data.minutes * MINUTE),
      remainingMs: null,
      startedBy: userId,
      updatedAt: new Date(now),
    };
    await db
      .insert(meetingTimers)
      .values({ organizationId, kind, meetingId: id, ...values })
      .onConflictDoUpdate({
        target: [meetingTimers.organizationId, meetingTimers.kind, meetingTimers.meetingId],
        set: values,
      });
  });

  // One more minute, whether it is running, paused or has just run out.
  control('POST', '/add-minute', async ({ current, now, organizationId, kind, id }) => {
    if (!current) fail(409, 'There is no timer to add a minute to.');
    const cap = MAX_TIMER_MINUTES * MINUTE;
    const set = current.endsAt
      ? { endsAt: new Date(Math.min(Math.max(current.endsAt.getTime(), now) + MINUTE, now + cap)) }
      : { remainingMs: Math.min((current.remainingMs ?? 0) + MINUTE, cap) };
    await db
      .update(meetingTimers)
      .set({ ...set, updatedAt: new Date(now) })
      .where(timerWhere(organizationId, kind, id));
  });

  control('POST', '/pause', async ({ current, now, organizationId, kind, id }) => {
    if (!current?.endsAt) fail(409, 'The timer is not running.');
    const left = current.endsAt.getTime() - now;
    if (left <= 0) fail(409, 'The timer has already ended.');
    await db
      .update(meetingTimers)
      .set({ endsAt: null, remainingMs: left, updatedAt: new Date(now) })
      .where(timerWhere(organizationId, kind, id));
  });

  control('POST', '/resume', async ({ current, now, organizationId, kind, id }) => {
    if (!current || current.endsAt) fail(409, 'The timer is not paused.');
    await db
      .update(meetingTimers)
      .set({
        endsAt: new Date(now + (current.remainingMs ?? 0)),
        remainingMs: null,
        updatedAt: new Date(now),
      })
      .where(timerWhere(organizationId, kind, id));
  });

  // Stopping removes the timer. It is fine if there was none.
  control('DELETE', '', async ({ organizationId, kind, id }) => {
    await db.delete(meetingTimers).where(timerWhere(organizationId, kind, id));
  });

  app.get<{ Params: Params }>(
    '/ws/timers/:kind/:id',
    { websocket: true, config: { guestsAllowed: true } },
    (socket, request) => {
      const { kind, id } = request.params;
      const organizationId =
        request.org?.organizationId ?? request.guest?.organizationId ?? request.meetingGuest?.organizationId;
      if (!isKind(kind) || !organizationId) {
        setImmediate(() => socket.terminate());
        return;
      }
      const channel = channelFor(organizationId, kind, id);
      const personId = request.org?.user.id ?? request.guest?.id ?? request.meetingGuest!.id;
      if (!admitConnection(socket, request, channel, personId)) return;
      // Sends are queued so that an older timer can never arrive after a newer
      // one, and access is checked again on each so that someone removed from
      // the organisation, or a meeting that is gone, closes the connection.
      let queue = Promise.resolve();
      let opened = false;
      const send = (message?: string) => {
        queue = queue
          .then(async () => {
            if (!(await findMeeting(request, kind, id))) {
              // Someone who may not see the meeting is dropped at once; someone
              // who could, and finds it gone, is told so.
              if (opened) socket.close(SESSION_DELETED_CLOSE_CODE, 'The meeting is gone.');
              else socket.terminate();
              return;
            }
            opened = true;
            socket.send(message ?? JSON.stringify(await stateOf(organizationId, kind, id)));
          })
          .catch(() => socket.terminate());
      };
      keepAlive(socket);
      const unsubscribe = pubsub.subscribe(channel, send);
      // A guest's time is up when their identity expires, even if nothing is sent.
      const until = (request.guest ?? request.meetingGuest)?.expiresAt;
      const expiry = until ? setTimeout(() => socket.terminate(), until.getTime() - Date.now()) : undefined;
      // The timer as it is now, which is also what a reconnecting page needs.
      send();
      socket.on('close', () => {
        clearTimeout(expiry);
        unsubscribe();
      });
    },
  );
};
