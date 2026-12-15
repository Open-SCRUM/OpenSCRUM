import { createHash, randomBytes } from 'node:crypto';
import {
  GUEST_HOURS,
  joinAsGuestSchema,
  type GuestLinkInfo,
  type GuestMeetingKind,
  type MeetingGuestState,
} from '@openscrum/shared';
import { and, eq, gt, inArray, isNotNull, isNull, lt, ne } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from './config.ts';
import { db } from './db/client.ts';
import {
  confidenceVoteBallots,
  confidenceVoteGuests,
  confidenceVotes,
  healthCheckGuests,
  healthChecks,
  healthCheckVotes,
  organisations,
  planningGuests,
  planningSessions,
  refinementGuests,
  refinements,
  retrospectiveGuests,
  retrospectives,
  retrospectiveVotes,
  sprintReviewGuests,
  sprintReviews,
} from './db/schema.ts';
import { fail } from './http.ts';
import { clientAddress } from './live-limits.ts';
import {
  confidenceVoteGuestsCodec,
  confidenceVotesCodec,
  healthCheckGuestsCodec,
  healthChecksCodec,
  planningGuestsCodec,
  planningSessionsCodec,
  refinementGuestsCodec,
  refinementsCodec,
  retrospectiveGuestsCodec,
  retrospectivesCodec,
  sprintReviewGuestsCodec,
  sprintReviewsCodec,
} from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { enforce } from './rate-limits.ts';
import type { PubSub } from './realtime/pubsub.ts';

// Someone who opens a meeting's guest link and gives a name becomes a guest of
// that one meeting: a planning poker session, a retrospective, a refinement
// meeting or a health check. A guest is not a user and not a member: they have
// no Better Auth session, so every route that needs a member refuses them. The
// few routes a guest may use ask for the guest cookie on purpose (see
// `planning.ts`, and `admitGuests` for the other meetings). The cookie holds a
// random secret; only its hash is stored, so the guest can be removed at any
// time by deleting their row. A browser is a guest of one meeting at a time:
// joining another replaces the cookie.

export const GUEST_COOKIE = 'openscrum_guest';

/** The most guests one meeting takes, so that a link cannot be used to fill the database. */
const MAX_GUESTS = 200;

const hash = (secret: string) => createHash('sha256').update(secret).digest('hex');

/** A new secret for a guest link or a guest's cookie. */
export const newSecret = () => randomBytes(24).toString('base64url');

const isUuid = (value: string) => z.uuid().safeParse(value).success;

/** A guest who may still use the session they joined. */
export type Guest = { id: string; name: string; organizationId: string; sessionId: string; expiresAt: Date };

/**
 * The guest with this cookie secret or id, if they may still use their
 * session: they have not expired, the session still has a guest link, and the
 * organisation still allows guest links.
 */
export async function findGuest(by: { secret: string } | { id: string }): Promise<Guest | undefined> {
  const [guest] = await db
    .select({
      id: planningGuests.id,
      name: planningGuests.name,
      organizationId: planningGuests.organizationId,
      sessionId: planningGuests.sessionId,
      expiresAt: planningGuests.expiresAt,
    })
    .from(planningGuests)
    .innerJoin(planningSessions, eq(planningSessions.id, planningGuests.sessionId))
    .innerJoin(organisations, eq(organisations.id, planningGuests.organizationId))
    .where(
      and(
        'secret' in by
          ? eq(planningGuests.tokenHash, hash(by.secret))
          : eq(planningGuests.id, by.id),
        gt(planningGuests.expiresAt, new Date()),
        isNotNull(planningSessions.guestLink),
        eq(organisations.guestLinksAllowed, true),
      ),
    );
  if (!guest) return undefined;
  const orgCrypto = await getOrgCrypto(guest.organizationId);
  return planningGuestsCodec.decrypt(orgCrypto, guest);
}

/** The secret in the request's guest cookie, if it has one. */
function cookieSecret(request: FastifyRequest) {
  const cookie = request.headers.cookie
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${GUEST_COOKIE}=`));
  return cookie?.slice(GUEST_COOKIE.length + 1) || undefined;
}

/** The guest making this request, from their cookie. */
export async function guestOf(request: FastifyRequest) {
  const secret = cookieSecret(request);
  return secret ? findGuest({ secret }) : undefined;
}

/** Removes everyone who joined the session by its guest link, and their votes. */
export const removeGuests = (sessionId: string) =>
  db.delete(planningGuests).where(eq(planningGuests.sessionId, sessionId));

/** What someone opening a guest link that has expired is told, with a 410. */
export const LINK_EXPIRED = 'This guest link has expired. Ask whoever sent it for a new one.';

/**
 * The session a guest link opens, if the link is on and its organisation
 * allows it. Refuses a link that has expired, so that the page can say so.
 */
async function findLinkedSession(link: string) {
  const [found] = await db
    .select({
      id: planningSessions.id,
      name: planningSessions.name,
      organizationId: planningSessions.organizationId,
      organisationName: organisations.name,
      expiresAt: planningSessions.guestLinkExpiresAt,
    })
    .from(planningSessions)
    .innerJoin(organisations, eq(organisations.id, planningSessions.organizationId))
    .where(
      and(
        eq(planningSessions.guestLink, link),
        eq(organisations.guestLinksAllowed, true),
        // An archived session is read-only, so there is nothing for a guest to do.
        isNull(planningSessions.archivedAt),
      ),
    );
  if (found?.expiresAt && found.expiresAt <= new Date()) fail(410, LINK_EXPIRED);
  if (!found) return undefined;
  const orgCrypto = await getOrgCrypto(found.organizationId);
  return planningSessionsCodec.decrypt(orgCrypto, found);
}

// ── Retrospectives, refinement meetings and health checks ──────────────────

/** The meetings besides planning poker that take guests. */
export type MeetingKind = Exclude<GuestMeetingKind, 'planning'>;

const MEETING_KINDS = [
  'retrospective',
  'refinement',
  'health-check',
  'sprint-review',
  'confidence-vote',
] as const satisfies readonly MeetingKind[];

/** Each kind's meetings and the guests who joined them. */
const tablesOf = {
  retrospective: {
    meetings: retrospectives,
    guests: retrospectiveGuests,
    meetingCodec: retrospectivesCodec,
    guestCodec: retrospectiveGuestsCodec,
  },
  refinement: {
    meetings: refinements,
    guests: refinementGuests,
    meetingCodec: refinementsCodec,
    guestCodec: refinementGuestsCodec,
  },
  'health-check': {
    meetings: healthChecks,
    guests: healthCheckGuests,
    meetingCodec: healthChecksCodec,
    guestCodec: healthCheckGuestsCodec,
  },
  'sprint-review': {
    meetings: sprintReviews,
    guests: sprintReviewGuests,
    meetingCodec: sprintReviewsCodec,
    guestCodec: sprintReviewGuestsCodec,
  },
  'confidence-vote': {
    meetings: confidenceVotes,
    guests: confidenceVoteGuests,
    meetingCodec: confidenceVotesCodec,
    guestCodec: confidenceVoteGuestsCodec,
  },
} as const;

/** The channel a meeting's changes are published on, which its page listens to. */
export const meetingChannel = (kind: MeetingKind, organizationId: string, meetingId: string) =>
  `org:${organizationId}:${kind}:${meetingId}`;

/** A guest who may still use the retrospective, refinement meeting or health check they joined. */
export type MeetingGuest = {
  id: string;
  name: string;
  organizationId: string;
  kind: MeetingKind;
  meetingId: string;
  expiresAt: Date;
};

declare module 'fastify' {
  interface FastifyRequest {
    /** Set instead of `org` when a guest of a retrospective, refinement meeting or health check is making the request. */
    meetingGuest: MeetingGuest | null;
  }
}

/**
 * The guest of a `kind` meeting with this cookie secret or id, if they may
 * still use it: they have not expired, the meeting still has a guest link and
 * is not archived, and the organisation still allows guest links.
 */
export async function findMeetingGuest(
  kind: MeetingKind,
  by: { secret: string } | { id: string },
): Promise<MeetingGuest | undefined> {
  const { meetings, guests } = tablesOf[kind];
  if ('id' in by && !isUuid(by.id)) return undefined;
  const [guest] = await db
    .select({
      id: guests.id,
      name: guests.name,
      organizationId: guests.organizationId,
      meetingId: guests.meetingId,
      expiresAt: guests.expiresAt,
    })
    .from(guests)
    .innerJoin(meetings, eq(meetings.id, guests.meetingId))
    .innerJoin(organisations, eq(organisations.id, guests.organizationId))
    .where(
      and(
        'secret' in by ? eq(guests.tokenHash, hash(by.secret)) : eq(guests.id, by.id),
        gt(guests.expiresAt, new Date()),
        isNotNull(meetings.guestLink),
        isNull(meetings.archivedAt),
        eq(organisations.guestLinksAllowed, true),
      ),
    );
  if (!guest) return undefined;
  const orgCrypto = await getOrgCrypto(guest.organizationId);
  return { ...tablesOf[kind].guestCodec.decrypt(orgCrypto, guest), kind };
}

/** The guest of a `kind` meeting making this request, from their cookie. */
export async function meetingGuestOf(request: FastifyRequest, kind: MeetingKind) {
  const secret = cookieSecret(request);
  return secret ? findMeetingGuest(kind, { secret }) : undefined;
}

/** Marks a route that a guest of the meeting may use as well as a member. */
export type GuestsConfig = { guestsAllowed?: boolean };

/**
 * Everything in `app` needs a signed-in member of an organisation, except the
 * routes marked `config: { guestsAllowed: true }`, which a guest of a `kind`
 * meeting may use too. A guest has no sign-in, so every route that is not
 * marked refuses them without any further check. Which meeting a guest may
 * reach is for the routes to check, with `viewerOf` and `guestReaches`.
 */
export function admitGuests(app: FastifyInstance, kind: MeetingKind) {
  app.decorateRequest('meetingGuest', null);
  app.addHook('preValidation', async (request, reply) => {
    if (!(request.routeOptions.config as GuestsConfig).guestsAllowed) {
      return app.requireOrg(request, reply);
    }
    request.org = await app.findOrg(request);
    if (request.org) return;
    request.meetingGuest = (await meetingGuestOf(request, kind)) ?? null;
    if (!request.meetingGuest) return reply.code(401).send({ error: 'Not signed in to an organisation' });
  });
}

/** Who is making a request in a meeting: a member of the organisation, or a guest of one meeting. */
export type Viewer = {
  /** The member's user id, or the guest's id. */
  id: string;
  name: string;
  organizationId: string;
  /** For a guest, the one meeting they may reach; null for a member. */
  guestOf: string | null;
};

/** The viewer of a request that `admitGuests` let through. */
export const viewerOf = (request: FastifyRequest): Viewer =>
  request.org
    ? {
        id: request.org.user.id,
        name: request.org.user.name,
        organizationId: request.org.organizationId,
        guestOf: null,
      }
    : {
        id: request.meetingGuest!.id,
        name: request.meetingGuest!.name,
        organizationId: request.meetingGuest!.organizationId,
        guestOf: request.meetingGuest!.meetingId,
      };

/** Whether a guest may still reach this one meeting: the one they joined, while they are still in it. */
export async function guestReaches(kind: MeetingKind, viewer: Viewer, meetingId: string) {
  return viewer.guestOf === meetingId && (await findMeetingGuest(kind, { id: viewer.id })) !== undefined;
}

/**
 * Takes away guests' votes while the votes are still secret: a
 * retrospective's until it is time to discuss, a health check's until they are
 * revealed. Done whenever guests are removed, as planning poker's guests'
 * votes go with them, so that someone removed mid-vote cannot join again and
 * vote twice: the guests of one meeting, those of every meeting of an
 * organisation, or those whose time ran out before `expiredBefore`, in any
 * meeting of the kind, before they are tidied away. Once the votes are shown
 * they are part of the result, and stay, with no one's name on them. A
 * refinement meeting's answers always go with the guest.
 */
async function dropSecretGuestVotes(
  kind: MeetingKind,
  of: { meetingId: string } | { organizationId: string } | { expiredBefore: Date },
) {
  const still = (table: typeof retrospectives | typeof healthChecks) =>
    db
      .select({ id: table.id })
      .from(table)
      .where(
        and(
          'meetingId' in of
            ? eq(table.id, of.meetingId)
            : 'organizationId' in of
              ? eq(table.organizationId, of.organizationId)
              : undefined,
          ne(table.phase, 'discuss'),
        ),
      );
  /** The votes of the guests in question: every guest's, or only those whose time has run out. */
  const whose = (
    column: AnyPgColumn,
    guests: typeof retrospectiveGuests | typeof healthCheckGuests | typeof confidenceVoteGuests,
  ) =>
    'expiredBefore' in of
      ? inArray(column, db.select({ id: guests.id }).from(guests).where(lt(guests.expiresAt, of.expiredBefore)))
      : isNotNull(column);
  if (kind === 'retrospective') {
    await db
      .delete(retrospectiveVotes)
      .where(
        and(
          whose(retrospectiveVotes.guestId, retrospectiveGuests),
          inArray(retrospectiveVotes.retrospectiveId, still(retrospectives)),
        ),
      );
  } else if (kind === 'health-check') {
    await db
      .delete(healthCheckVotes)
      .where(
        and(
          whose(healthCheckVotes.guestId, healthCheckGuests),
          inArray(healthCheckVotes.healthCheckId, still(healthChecks)),
        ),
      );
  } else if (kind === 'confidence-vote') {
    const unrevealed = db
      .select({ id: confidenceVotes.id })
      .from(confidenceVotes)
      .where(
        and(
          'meetingId' in of
            ? eq(confidenceVotes.id, of.meetingId)
            : 'organizationId' in of
              ? eq(confidenceVotes.organizationId, of.organizationId)
              : undefined,
          isNull(confidenceVotes.revealedAt),
        ),
      );
    await db
      .delete(confidenceVoteBallots)
      .where(
        and(
          whose(confidenceVoteBallots.guestId, confidenceVoteGuests),
          inArray(confidenceVoteBallots.confidenceVoteId, unrevealed),
        ),
      );
  }
}

/**
 * Removes everyone who joined the meeting by its guest link, with their votes
 * while those are still secret (see dropSecretGuestVotes).
 */
export async function removeMeetingGuests(kind: MeetingKind, meetingId: string) {
  const { guests } = tablesOf[kind];
  await dropSecretGuestVotes(kind, { meetingId });
  await db.delete(guests).where(eq(guests.meetingId, meetingId));
}

/**
 * Turns a meeting's guest link on, or replaces it, which removes the guests
 * who joined by the old one. It may be given a number of days to work for;
 * when they are over, nobody can join by it and its guests are out too.
 */
export async function turnOnGuestLink(
  kind: MeetingKind,
  meeting: { id: string; organizationId: string },
  expiresInDays: number | undefined,
) {
  const [organisation] = await db
    .select({ allowed: organisations.guestLinksAllowed })
    .from(organisations)
    .where(eq(organisations.id, meeting.organizationId));
  if (!organisation?.allowed) fail(409, 'Guest links are turned off for this organisation.');
  await removeMeetingGuests(kind, meeting.id);
  const { meetings } = tablesOf[kind];
  await db
    .update(meetings)
    .set({
      guestLink: newSecret(),
      guestLinkExpiresAt: expiresInDays ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000) : null,
    })
    .where(eq(meetings.id, meeting.id));
}

/** Turns a meeting's guest link off and removes the guests who joined by it, with their secret votes. */
export async function turnOffGuestLink(kind: MeetingKind, meetingId: string) {
  const { meetings } = tablesOf[kind];
  await db.update(meetings).set({ guestLink: null, guestLinkExpiresAt: null }).where(eq(meetings.id, meetingId));
  await removeMeetingGuests(kind, meetingId);
}

/**
 * Turns off every retrospective, refinement and health-check guest link of an
 * organisation and removes their guests, as turning guest links off for the
 * organisation does planning poker's (see planning.ts), so that turning them
 * on again starts from none. Each meeting that had a link is told, which
 * closes its guests' connections.
 */
export async function turnOffMeetingGuestLinks(organizationId: string, pubsub: PubSub) {
  for (const kind of MEETING_KINDS) {
    const { meetings, guests } = tablesOf[kind];
    const linked = await db
      .update(meetings)
      .set({ guestLink: null, guestLinkExpiresAt: null })
      .where(and(eq(meetings.organizationId, organizationId), isNotNull(meetings.guestLink)))
      .returning({ id: meetings.id });
    await dropSecretGuestVotes(kind, { organizationId });
    await db.delete(guests).where(eq(guests.organizationId, organizationId));
    for (const { id } of linked) pubsub.publish(meetingChannel(kind, organizationId, id), 'changed');
  }
}

/**
 * What a meeting's state says about guests, for `viewer` (see
 * MeetingGuestState). Only those who may manage the link (`canManage`) are
 * given its secret. `people` are the ids the state names people by, of whom
 * the meeting's guests are picked out.
 */
export async function guestStateOf(
  kind: MeetingKind,
  meeting: { id: string; organizationId: string; guestLink: string | null; guestLinkExpiresAt: Date | null },
  viewer: Viewer,
  canManage: boolean,
  people: readonly string[],
): Promise<MeetingGuestState> {
  const { guests } = tablesOf[kind];
  const [organisation] = await db
    .select({ allowed: organisations.guestLinksAllowed })
    .from(organisations)
    .where(eq(organisations.id, meeting.organizationId));
  const ids = [...new Set(people)].filter(isUuid);
  const guestIds =
    ids.length === 0
      ? []
      : (
          await db
            .select({ id: guests.id })
            .from(guests)
            .where(and(eq(guests.meetingId, meeting.id), inArray(guests.id, ids)))
        ).map((row) => row.id);
  return {
    guestId: viewer.guestOf !== null ? viewer.id : null,
    viewerIsGuest: viewer.guestOf !== null,
    canManageGuests: canManage,
    guestLinksAllowed: organisation?.allowed ?? true,
    guestLink: canManage ? meeting.guestLink : null,
    guestLinkExpiresAt:
      canManage && meeting.guestLink ? (meeting.guestLinkExpiresAt?.toISOString() ?? null) : null,
    guestIds,
  };
}

/**
 * The retrospective, refinement meeting or health check a guest link opens,
 * if the link is on, the meeting is not archived and its organisation allows
 * guest links. Refuses a link that has expired, so that the page can say so.
 */
async function findLinkedMeeting(kind: MeetingKind, link: string) {
  const { meetings } = tablesOf[kind];
  const [found] = await db
    .select({
      id: meetings.id,
      name: meetings.name,
      organizationId: meetings.organizationId,
      organisationName: organisations.name,
      expiresAt: meetings.guestLinkExpiresAt,
    })
    .from(meetings)
    .innerJoin(organisations, eq(organisations.id, meetings.organizationId))
    .where(
      and(
        eq(meetings.guestLink, link),
        eq(organisations.guestLinksAllowed, true),
        // An archived meeting is read-only, so there is nothing for a guest to do.
        isNull(meetings.archivedAt),
      ),
    );
  if (found?.expiresAt && found.expiresAt <= new Date()) fail(410, LINK_EXPIRED);
  if (!found) return undefined;
  const orgCrypto = await getOrgCrypto(found.organizationId);
  return tablesOf[kind].meetingCodec.decrypt(orgCrypto, found);
}

// ── Opening a link ──────────────────────────────────────────────────────────

/** The meeting a guest link opens, of any kind. */
async function findLinked(link: string) {
  const session = await findLinkedSession(link);
  if (session) return { kind: 'planning' as GuestMeetingKind, ...session };
  for (const kind of MEETING_KINDS) {
    const meeting = await findLinkedMeeting(kind, link);
    if (meeting) return { kind: kind as GuestMeetingKind, ...meeting };
  }
  return undefined;
}

/** The guest this browser already is of the meeting, if it is one. */
async function alreadyJoined(request: FastifyRequest, kind: GuestMeetingKind, meetingId: string) {
  if (kind === 'planning') {
    const guest = await guestOf(request);
    return guest?.sessionId === meetingId ? guest.id : undefined;
  }
  const guest = await meetingGuestOf(request, kind);
  return guest?.meetingId === meetingId ? guest.id : undefined;
}

/** The pages for opening a guest link. Nobody needs to be signed in. */
export const guestRoutes: FastifyPluginAsync = async (app) => {
  // Lets the page say which meeting a link is for. The secret in the link is
  // what grants access.
  app.get<{ Params: { link: string } }>('/api/guest/links/:link', async (request) => {
    const found = (await findLinked(request.params.link)) ?? fail(404, 'Link not found.');
    return {
      kind: found.kind,
      sessionName: found.name,
      organisationName: found.organisationName,
      joined: (await alreadyJoined(request, found.kind, found.id)) ? { sessionId: found.id } : null,
    } satisfies GuestLinkInfo;
  });

  app.post<{ Params: { link: string } }>('/api/guest/links/:link/join', async (request, reply) => {
    const body = joinAsGuestSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Enter the name to join with.');
    // Counted before the link is looked up, so that guessing links is limited too.
    const address = clientAddress(request);
    await enforce(app.limits.guestJoins, address);
    const found = (await findLinked(request.params.link)) ?? fail(404, 'Link not found.');
    const { kind } = found;
    const guests = kind === 'planning' ? planningGuests : tablesOf[kind].guests;
    const meetingOf = kind === 'planning' ? planningGuests.sessionId : tablesOf[kind].guests.meetingId;

    // A browser that has already joined this meeting keeps its place, under
    // the name it gives now, rather than taking another.
    const orgCrypto = await getOrgCrypto(found.organizationId);
    const guestCodec = kind === 'planning' ? planningGuestsCodec : tablesOf[kind].guestCodec;
    const encryptedName = guestCodec.encrypt(orgCrypto, { name: body.data.name }).name;
    const already = await alreadyJoined(request, kind, found.id);
    if (already) {
      await db.update(guests).set({ name: encryptedName }).where(eq(guests.id, already));
      return { sessionId: found.id, kind };
    }

    // Guests that have expired are of no use to anyone, so tidy up as we go,
    // with their votes while those are secret: one coming back after their
    // time ran out joins again as someone new.
    const expired = new Date();
    if (kind !== 'planning') await dropSecretGuestVotes(kind, { expiredBefore: expired });
    await db.delete(guests).where(lt(guests.expiresAt, expired));
    if ((await db.$count(guests, eq(meetingOf, found.id))) >= MAX_GUESTS) {
      fail(409, `This ${kind === 'planning' ? 'session' : 'meeting'} has as many guests as it can take.`);
    }
    // So that one person cannot take every place and lock the real guests out.
    await enforce(app.limits.guestsPerAddress, `${found.id}\n${address}`);

    const secret = newSecret();
    // A guest's time is up after GUEST_HOURS, or when the link expires, if that is sooner.
    const now = Date.now();
    const expiresAt = new Date(Math.min(now + GUEST_HOURS * 60 * 60 * 1000, found.expiresAt?.getTime() ?? Infinity));
    const guest = {
      organizationId: found.organizationId,
      name: encryptedName,
      tokenHash: hash(secret),
      expiresAt,
    };
    if (kind === 'planning') await db.insert(planningGuests).values({ ...guest, sessionId: found.id });
    else await db.insert(tablesOf[kind].guests).values({ ...guest, meetingId: found.id });
    const secure = config.PUBLIC_URL.startsWith('https://') ? '; Secure' : '';
    const maxAge = Math.ceil((expiresAt.getTime() - now) / 1000);
    return reply
      .header('set-cookie', `${GUEST_COOKIE}=${secret}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`)
      .send({ sessionId: found.id, kind });
  });
};
