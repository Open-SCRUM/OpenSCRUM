import { createHash, randomBytes } from 'node:crypto';
import { GUEST_HOURS, joinAsGuestSchema, type GuestLinkInfo } from '@openscrum/shared';
import { and, eq, gt, isNotNull, isNull, lt } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { config } from './config.ts';
import { db } from './db/client.ts';
import { organisations, planningGuests, planningSessions } from './db/schema.ts';
import { fail } from './http.ts';
import { clientAddress } from './live-limits.ts';
import { enforce } from './rate-limits.ts';

// Someone who opens a session's guest link and gives a name becomes a guest of
// that one session. A guest is not a user and not a member: they have no
// Better Auth session, so every route that needs a member refuses them. The
// few routes a guest may use ask for the guest cookie on purpose (see
// `planning.ts`). The cookie holds a random secret; only its hash is stored,
// so the guest can be removed at any time by deleting their row.

export const GUEST_COOKIE = 'openscrum_guest';

/** The most guests one session takes, so that a link cannot be used to fill the database. */
const MAX_GUESTS = 200;

const hash = (secret: string) => createHash('sha256').update(secret).digest('hex');

/** A new secret for a guest link or a guest's cookie. */
export const newSecret = () => randomBytes(24).toString('base64url');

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
  return guest;
}

/** The guest making this request, from their cookie. */
export async function guestOf(request: FastifyRequest) {
  const cookie = request.headers.cookie
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${GUEST_COOKIE}=`));
  const secret = cookie?.slice(GUEST_COOKIE.length + 1);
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
  return found;
}

/** The pages for opening a guest link. Nobody needs to be signed in. */
export const guestRoutes: FastifyPluginAsync = async (app) => {
  // Lets the page say which session a link is for. The secret in the link is
  // what grants access.
  app.get<{ Params: { link: string } }>('/api/guest/links/:link', async (request) => {
    const found = (await findLinkedSession(request.params.link)) ?? fail(404, 'Link not found.');
    const guest = await guestOf(request);
    return {
      sessionName: found.name,
      organisationName: found.organisationName,
      joined: guest?.sessionId === found.id ? { sessionId: found.id } : null,
    } satisfies GuestLinkInfo;
  });

  app.post<{ Params: { link: string } }>('/api/guest/links/:link/join', async (request, reply) => {
    const body = joinAsGuestSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Enter the name to join with.');
    // Counted before the link is looked up, so that guessing links is limited too.
    const address = clientAddress(request);
    await enforce(app.limits.guestJoins, address);
    const found = (await findLinkedSession(request.params.link)) ?? fail(404, 'Link not found.');

    // A browser that has already joined this session keeps its place, under
    // the name it gives now, rather than taking another.
    const already = await guestOf(request);
    if (already?.sessionId === found.id) {
      await db.update(planningGuests).set({ name: body.data.name }).where(eq(planningGuests.id, already.id));
      return { sessionId: found.id };
    }

    // Guests that have expired are of no use to anyone, so tidy up as we go.
    await db.delete(planningGuests).where(lt(planningGuests.expiresAt, new Date()));
    if ((await db.$count(planningGuests, eq(planningGuests.sessionId, found.id))) >= MAX_GUESTS) {
      fail(409, 'This session has as many guests as it can take.');
    }
    // So that one person cannot take every place and lock the real guests out.
    await enforce(app.limits.guestsPerAddress, `${found.id}\n${address}`);

    const secret = newSecret();
    // A guest's time is up after GUEST_HOURS, or when the link expires, if that is sooner.
    const now = Date.now();
    const expiresAt = new Date(Math.min(now + GUEST_HOURS * 60 * 60 * 1000, found.expiresAt?.getTime() ?? Infinity));
    await db.insert(planningGuests).values({
      organizationId: found.organizationId,
      sessionId: found.id,
      name: body.data.name,
      tokenHash: hash(secret),
      expiresAt,
    });
    const secure = config.PUBLIC_URL.startsWith('https://') ? '; Secure' : '';
    const maxAge = Math.ceil((expiresAt.getTime() - now) / 1000);
    return reply
      .header('set-cookie', `${GUEST_COOKIE}=${secret}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`)
      .send({ sessionId: found.id });
  });
};
