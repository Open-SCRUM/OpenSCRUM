import assert from 'node:assert/strict';
import { after, beforeEach, describe, test } from 'node:test';
import type { GuestLinkInfo, MeetingGuestState, PlanningState } from '@openscrum/shared';
import type { FastifyInstance } from 'fastify';
import type { LimitSettings } from './rate-limits.ts';
import {
  createOrganisation,
  db,
  hosted,
  listMembers,
  organisationWithMember,
  selfHosted,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing.ts';

const { buildApp } = await import('./app.ts');
const { createAuth } = await import('./auth.ts');
const { rateLimitCounters, rateLimits } = await import('./db/schema.ts');
const { LINK_EXPIRED } = await import('./guests.ts');

const sessions = '/api/planning/sessions';

const stateFor = async (call: Visitor, id: string) =>
  (await call('GET', `${sessions}/${id}`)).json() as PlanningState;

/** Starts a session with a story that has a description, and turns its guest link on. */
async function sessionWithGuestLink(owner: Visitor) {
  const { id } = (await owner('POST', sessions, { name: 'Sprint 12' })).json();
  await owner('POST', `${sessions}/${id}/stories`, {
    title: 'Login page',
    description: 'Users sign in with their email.',
  });
  await owner('POST', `${sessions}/${id}/guest-link`);
  const link = (await stateFor(owner, id)).guestLink!;
  return { id: id as string, link };
}

const guestCount = async () =>
  (await db.execute(sql`select count(*)::int as count from planning_guests`))[0]!.count;

const joinLink = (guest: Visitor, link: string, name = 'Gwen') =>
  guest('POST', `/api/guest/links/${link}/join`, { name });

/** An owner, a member and a guest who has joined the owner's session. */
async function guestInSession(app: FastifyInstance) {
  const { owner, member } = await organisationWithMember(app);
  const { id, link } = await sessionWithGuestLink(owner);
  const guest = visitor(app);
  assert.equal((await joinLink(guest, link)).statusCode, 200);
  return { owner, member, guest, id, link };
}

for (const [edition, app] of [
  ['self-hosted', selfHosted],
  ['hosted', hosted],
] as const) {
  describe(`guests in a planning session (${edition})`, () => {
    test('a guest link is off until someone turns it on', async () => {
      const { owner } = await organisationWithMember(app);
      const { id } = (await owner('POST', sessions, { name: 'Sprint 12' })).json();
      assert.equal((await stateFor(owner, id)).guestLink, null);
      assert.equal((await visitor(app)('GET', '/api/guest/links/nothing')).statusCode, 404);
      assert.equal((await joinLink(visitor(app), 'nothing')).statusCode, 404);
    });

    test('someone with the link joins with a name and votes', async () => {
      const { owner, id, link } = await guestInSession(app);
      const stranger = visitor(app);
      const info = (await stranger('GET', `/api/guest/links/${link}`)).json() as GuestLinkInfo;
      assert.deepEqual(info, { kind: 'planning', sessionName: 'Sprint 12', organisationName: 'Acme', joined: null });
      assert.equal((await joinLink(stranger, link, '  ')).statusCode, 400);

      const guest = visitor(app);
      const joined = await joinLink(guest, link, 'Gwen');
      assert.equal(joined.json().sessionId, id);
      // Coming back to the link in the same browser goes straight in.
      assert.deepEqual(
        ((await guest('GET', `/api/guest/links/${link}`)).json() as GuestLinkInfo).joined,
        { sessionId: id },
      );

      const state = await stateFor(guest, id);
      assert.equal(state.viewerIsGuest, true);
      assert.equal(state.canFacilitate, false);
      assert.equal(state.canDelete, false);
      assert.equal(state.canManageGuests, false);
      assert.equal(state.guestLink, null);
      // Tracker details and stories are what any member sees.
      assert.equal(state.stories[0]!.title, 'Login page');
      assert.equal(state.currentStoryDetails?.description, 'Users sign in with their email.');

      assert.equal((await guest('POST', `${sessions}/${id}/vote`, { value: '5' })).statusCode, 204);
      const seen = await stateFor(owner, id);
      assert.deepEqual(
        seen.votes.map(({ name, guest, value }) => [name, guest, value]),
        [['Gwen', true, null]],
      );
      assert.equal((await stateFor(guest, id)).votes[0]!.value, '5');
      // A guest cannot vote on a card the session does not have.
      assert.equal((await guest('POST', `${sessions}/${id}/vote`, { value: '99' })).statusCode, 400);
    });

    test('guests are marked as guests among the people in the session', async () => {
      const { owner, guest, id } = await guestInSession(app);
      const ownerSocket = await owner.connect<PlanningState>(`/ws/planning/${id}`);
      const guestSocket = await guest.connect<PlanningState>(`/ws/planning/${id}`);
      const state = await ownerSocket.waitFor((state) => state.participants.length === 2);
      assert.deepEqual(
        state.participants.map(({ name, guest }) => [name, guest]),
        [
          ['Gwen', true],
          ['owner', false],
        ],
      );
      // The guest hears about the owner's changes too.
      await owner('POST', `${sessions}/${id}/stories`, { title: 'Password reset' });
      await guestSocket.waitFor((state) => state.stories.length === 2);
      ownerSocket.close();
      guestSocket.close();
    });

    test('a guest is not a member of the organisation', async () => {
      const { owner } = await guestInSession(app);
      const before = await db.execute(sql`select count(*)::int as count from users`);
      assert.deepEqual(
        (await listMembers(owner)).map((member) => member.user.email).sort(),
        ['member@example.com', 'owner@example.com'],
      );
      assert.equal(before[0]!.count, 2);
    });

    test('a guest can reach nothing but their one session', async () => {
      const { owner, guest, id } = await guestInSession(app);
      const other = (await owner('POST', sessions, { name: 'Secret planning' })).json().id;
      const story = (await stateFor(guest, id)).stories[0]!.id;

      // Another session in the same organisation does not exist for them.
      assert.equal((await guest('GET', `${sessions}/${other}`)).statusCode, 404);
      assert.equal((await guest('POST', `${sessions}/${other}/vote`, { value: '3' })).statusCode, 404);
      // The WebSocket for it is closed without any data, and they never appear in it.
      const ownerSocket = await owner.connect<PlanningState>(`/ws/planning/${other}`);
      await ownerSocket.waitFor((state) => state.participants.length === 1);
      await (await guest.connect(`/ws/planning/${other}`)).closed;
      assert.equal((await stateFor(owner, other)).participants.length, 1);
      ownerSocket.close();

      // Everything else needs a member, so it answers a guest as it answers a stranger.
      const refused: [string, string, object?][] = [
        ['GET', sessions],
        ['GET', `${sessions}?archived=true`],
        ['POST', sessions, { name: 'Mine' }],
        ['GET', '/api/planning/default-cards'],
        ['PUT', '/api/planning/default-cards', { cards: ['1', '2'] }],
        ['GET', '/api/planning/guest-links-allowed'],
        ['PUT', '/api/planning/guest-links-allowed', { allowed: false }],
        ['GET', `${sessions}/${id}/summary`],
        ['GET', `${sessions}/${id}/summary.csv`],
        ['POST', `${sessions}/${id}/name`, { name: 'Mine now' }],
        ['POST', `${sessions}/${id}/cards`, { cards: ['1', '2'] }],
        ['POST', `${sessions}/${id}/facilitated`, { facilitated: true }],
        ['POST', `${sessions}/${id}/facilitator`, { userId: crypto.randomUUID() }],
        ['POST', `${sessions}/${id}/facilitator-votes`, { votes: false }],
        ['POST', `${sessions}/${id}/archive`],
        ['POST', `${sessions}/${id}/restore`],
        ['DELETE', `${sessions}/${id}`],
        ['POST', `${sessions}/${id}/stories`, { title: 'Sneaky' }],
        ['POST', `${sessions}/${id}/import`, { provider: 'jira', issueIds: ['1'] }],
        ['POST', `${sessions}/${id}/refresh`],
        ['POST', `${sessions}/${id}/stories/${story}/refresh`],
        ['POST', `${sessions}/${id}/stories/${story}/description`, { description: 'x' }],
        ['DELETE', `${sessions}/${id}/stories/${story}`],
        ['POST', `${sessions}/${id}/current-story`, { storyId: story }],
        ['POST', `${sessions}/${id}/reveal`],
        ['POST', `${sessions}/${id}/reset`],
        ['POST', `${sessions}/${id}/estimate`, { value: '3' }],
        ['POST', `${sessions}/${id}/guest-link`],
        ['DELETE', `${sessions}/${id}/guest-link`],
        ['GET', '/api/trackers'],
        ['GET', '/api/trackers/jira/projects'],
        ['PUT', '/api/trackers/jira', { token: 'x' }],
        ['GET', '/api/sign-in-connections'],
        ['GET', '/api/auth/organization/list-members'],
        ['GET', '/api/auth/organization/get-full-organization'],
        // Retrospectives and refinement are not for guests either.
        ['GET', '/api/retrospectives'],
        ['GET', '/api/refinements'],
      ];
      for (const [method, path, body] of refused) {
        const response = await guest(method as 'GET', path, body);
        assert.ok(
          response.statusCode === 401 || response.statusCode === 404,
          `${method} ${path} answered a guest with ${response.statusCode}`,
        );
        assert.doesNotMatch(response.body, /Secret planning|member@example\.com|Acme/);
      }

      // To Better Auth a guest is nobody: there is no sign-in to find.
      assert.equal((await guest('GET', '/api/auth/get-session')).json(), null);

      // None of it changed anything.
      const state = await stateFor(owner, id);
      assert.equal(state.name, 'Sprint 12');
      assert.equal(state.stories.length, 1);
      assert.equal(state.revealed, false);
      assert.equal(state.facilitated, false);
      assert.equal(state.archived, false);
    });

    test('a guest is never the facilitator', async () => {
      const { owner, guest, id } = await guestInSession(app);
      const guestId = (await stateFor(guest, id)).viewerId;
      await owner('POST', `${sessions}/${id}/facilitated`, { facilitated: true });
      // The role cannot be handed to a guest, who is not in the organisation's people.
      assert.equal(
        (await owner('POST', `${sessions}/${id}/facilitator`, { userId: guestId })).statusCode,
        404,
      );
      const state = await stateFor(owner, id);
      assert.notEqual(state.facilitatorId, guestId);
      // And in a facilitated session they get none of the controls.
      assert.equal((await stateFor(guest, id)).canFacilitate, false);
      assert.equal((await guest('POST', `${sessions}/${id}/reveal`)).statusCode, 401);
    });

    test('only whoever started the session, an owner or an admin manages the link', async () => {
      const { owner, member } = await organisationWithMember(app);
      const { id: ownersSession } = (await owner('POST', sessions, { name: 'Owners' })).json();
      // A member cannot turn on the link of a session that is not theirs.
      assert.equal(
        (await member('POST', `${sessions}/${ownersSession}/guest-link`)).statusCode,
        403,
      );
      assert.equal(
        (await member('DELETE', `${sessions}/${ownersSession}/guest-link`)).statusCode,
        403,
      );

      // They can for their own, and nobody else is shown the secret in it.
      const { id } = (await member('POST', sessions, { name: 'Members' })).json();
      assert.equal((await member('POST', `${sessions}/${id}/guest-link`)).statusCode, 204);
      const mine = await stateFor(member, id);
      assert.equal(mine.canManageGuests, true);
      assert.ok(mine.guestLink);
      // An owner can too, and sees the link.
      assert.equal((await stateFor(owner, id)).guestLink, mine.guestLink);
    });

    test('turning the link off removes the guests and closes their connections', async () => {
      const { owner, guest, id, link } = await guestInSession(app);
      const socket = await guest.connect<PlanningState>(`/ws/planning/${id}`);
      await socket.waitFor(() => true);
      await guest('POST', `${sessions}/${id}/vote`, { value: '5' });

      assert.equal((await owner('DELETE', `${sessions}/${id}/guest-link`)).statusCode, 204);
      await socket.closed;
      assert.equal((await guest('GET', `${sessions}/${id}`)).statusCode, 401);
      assert.equal((await guest('POST', `${sessions}/${id}/vote`, { value: '3' })).statusCode, 401);
      await assert.rejects(guest.connect(`/ws/planning/${id}`));
      // The old link opens nothing, and the guest's vote went with them.
      assert.equal((await joinLink(visitor(app), link)).statusCode, 404);
      const state = await stateFor(owner, id);
      assert.deepEqual(state.votes, []);
      assert.equal(state.guestLink, null);
      assert.equal(await guestCount(), 0);
    });

    test('replacing the link removes the guests and closes their connections', async () => {
      const { owner, guest, id, link } = await guestInSession(app);
      const socket = await guest.connect<PlanningState>(`/ws/planning/${id}`);
      await socket.waitFor(() => true);

      assert.equal((await owner('POST', `${sessions}/${id}/guest-link`)).statusCode, 204);
      await socket.closed;
      assert.equal((await guest('GET', `${sessions}/${id}`)).statusCode, 401);

      const replacement = (await stateFor(owner, id)).guestLink!;
      assert.notEqual(replacement, link);
      assert.equal((await joinLink(visitor(app), link)).statusCode, 404);
      // The new link works.
      assert.equal((await joinLink(guest, replacement)).statusCode, 200);
      assert.equal((await guest('GET', `${sessions}/${id}`)).statusCode, 200);
    });

    test('a link can be made to work for 1, 7 or 30 days, and whoever manages it sees until when', async () => {
      const { owner, member } = await organisationWithMember(app);
      const { id } = (await owner('POST', sessions, { name: 'Sprint 12' })).json();
      const daysLeft = (state: PlanningState) =>
        (new Date(state.guestLinkExpiresAt!).getTime() - Date.now()) / (24 * 3_600_000);

      for (const days of [1, 7, 30]) {
        assert.equal((await owner('POST', `${sessions}/${id}/guest-link`, { expiresInDays: days })).statusCode, 204);
        const left = daysLeft(await stateFor(owner, id));
        assert.ok(left > days - 0.01 && left <= days, `${days} days: ${left} left`);
      }
      const { guestLink } = await stateFor(owner, id);
      // Nobody else is told, as nobody else is given the link.
      assert.equal((await stateFor(member, id)).guestLinkExpiresAt, null);

      // Only those lengths.
      for (const expiresInDays of [2, '7', 0, -1]) {
        assert.equal((await owner('POST', `${sessions}/${id}/guest-link`, { expiresInDays })).statusCode, 400);
      }
      assert.equal((await stateFor(owner, id)).guestLink, guestLink);

      // Replaced without a length, it works until it is turned off.
      assert.equal((await owner('POST', `${sessions}/${id}/guest-link`, {})).statusCode, 204);
      const replaced = await stateFor(owner, id);
      assert.notEqual(replaced.guestLink, guestLink);
      assert.equal(replaced.guestLinkExpiresAt, null);
      // Turned off, it has no time either.
      await owner('POST', `${sessions}/${id}/guest-link`, { expiresInDays: 7 });
      await owner('DELETE', `${sessions}/${id}/guest-link`);
      assert.equal((await stateFor(owner, id)).guestLinkExpiresAt, null);
    });

    test('a guest’s time ends when the link expires, if that is sooner than 24 hours', async () => {
      const { owner } = await organisationWithMember(app);
      const { id } = (await owner('POST', sessions, { name: 'Sprint 12' })).json();
      await owner('POST', `${sessions}/${id}/guest-link`, { expiresInDays: 1 });
      const { guestLink } = await stateFor(owner, id);
      const joined = await joinLink(visitor(app), guestLink!);
      assert.equal(joined.statusCode, 200);

      const [row] = await db.execute<{ guest: string; link: string }>(
        sql`select g.expires_at::text as guest, s.guest_link_expires_at::text as link
            from planning_guests g join planning_sessions s on s.id = g.session_id`,
      );
      assert.equal(row!.guest, row!.link);
      const maxAge = Number(String(joined.headers['set-cookie']).match(/Max-Age=(\d+)/)![1]);
      assert.ok(maxAge > 86_000 && maxAge <= 86_400, `Max-Age=${maxAge}`);
    });

    test('once a link has expired, it says so, nobody can join by it, and its guests are out', async () => {
      const { owner } = await organisationWithMember(app);
      const { id } = (await owner('POST', sessions, { name: 'Sprint 12' })).json();
      await owner('POST', `${sessions}/${id}/guest-link`, { expiresInDays: 1 });
      const { guestLink: link } = await stateFor(owner, id);
      const guest = visitor(app);
      assert.equal((await joinLink(guest, link!)).statusCode, 200);
      const socket = await guest.connect<PlanningState>(`/ws/planning/${id}`);
      await socket.waitFor(() => true);

      // A day later, for the link and for the guest who joined by it.
      await db.execute(sql`update planning_sessions set guest_link_expires_at = now() - interval '1 second'`);
      await db.execute(sql`update planning_guests set expires_at = now() - interval '1 second'`);

      for (const call of [visitor(app), guest]) {
        const opened = await call('GET', `/api/guest/links/${link}`);
        assert.equal(opened.statusCode, 410);
        assert.equal(opened.json().message, LINK_EXPIRED);
        assert.equal((await joinLink(call, link!)).statusCode, 410);
      }
      assert.equal((await guest('GET', `${sessions}/${id}`)).statusCode, 401);
      assert.equal((await guest('POST', `${sessions}/${id}/vote`, { value: '3' })).statusCode, 401);
      await assert.rejects(guest.connect(`/ws/planning/${id}`));
      socket.close();

      // Whoever manages it still sees the link and when it ran out, and can replace it.
      const state = await stateFor(owner, id);
      assert.equal(state.guestLink, link);
      assert.ok(new Date(state.guestLinkExpiresAt!) < new Date());
      await owner('POST', `${sessions}/${id}/guest-link`);
      assert.equal((await joinLink(visitor(app), (await stateFor(owner, id)).guestLink!)).statusCode, 200);
    });

    test('a guest expires after 24 hours', async () => {
      const { guest, id } = await guestInSession(app);
      const row = (await db.execute(sql`select expires_at from planning_guests`))[0]!;
      const hours = (new Date(row.expires_at as string).getTime() - Date.now()) / 3_600_000;
      assert.ok(hours > 23.9 && hours <= 24, `expires in ${hours} hours`);

      const socket = await guest.connect<PlanningState>(`/ws/planning/${id}`);
      await socket.waitFor(() => true);
      await db.execute(sql`update planning_guests set expires_at = now() - interval '1 second'`);
      assert.equal((await guest('GET', `${sessions}/${id}`)).statusCode, 401);
      assert.equal((await guest('POST', `${sessions}/${id}/vote`, { value: '3' })).statusCode, 401);
      await assert.rejects(guest.connect(`/ws/planning/${id}`));
      socket.close();
    });

    test('deleting the session removes its guests', async () => {
      const { owner, guest, id } = await guestInSession(app);
      const socket = await guest.connect<PlanningState>(`/ws/planning/${id}`);
      await socket.waitFor(() => true);
      await owner('DELETE', `${sessions}/${id}`);
      await socket.closed;
      assert.equal(await guestCount(), 0);
    });

    test('an owner or admin can turn guest links off for the organisation', async () => {
      const { owner, member, guest, id, link } = await guestInSession(app);
      const socket = await guest.connect<PlanningState>(`/ws/planning/${id}`);
      await socket.waitFor(() => true);

      assert.equal((await member('GET', '/api/planning/guest-links-allowed')).json().allowed, true);
      assert.equal(
        (await member('PUT', '/api/planning/guest-links-allowed', { allowed: false })).statusCode,
        403,
      );
      assert.equal(
        (await owner('PUT', '/api/planning/guest-links-allowed', { allowed: false })).statusCode,
        204,
      );
      await socket.closed;
      assert.equal((await guest('GET', `${sessions}/${id}`)).statusCode, 401);
      assert.equal((await joinLink(visitor(app), link)).statusCode, 404);

      const state = await stateFor(owner, id);
      assert.equal(state.guestLinksAllowed, false);
      assert.equal(state.guestLink, null);
      assert.equal((await owner('POST', `${sessions}/${id}/guest-link`)).statusCode, 409);

      // Allowing them again does not bring any link back.
      await owner('PUT', '/api/planning/guest-links-allowed', { allowed: true });
      assert.equal((await stateFor(owner, id)).guestLink, null);
      assert.equal((await owner('POST', `${sessions}/${id}/guest-link`)).statusCode, 204);
    });

    test('a guest link does not open an archived session', async () => {
      const { owner, id, link } = await guestInSession(app);
      await owner('POST', `${sessions}/${id}/archive`);
      assert.equal((await joinLink(visitor(app), link)).statusCode, 404);
    });

    test('a member who also opened a guest link is still a member', async () => {
      const { owner, member, id, link } = await guestInSession(app);
      // The same browser holds a guest cookie and a sign-in.
      await joinLink(member, link, 'Mel as guest');
      const state = await stateFor(member, id);
      assert.equal(state.viewerIsGuest, false);
      assert.equal((await member('GET', sessions)).statusCode, 200);
      assert.equal((await stateFor(owner, id)).votes.length, 0);
    });
  });
}

test('guest links of one organisation do not reach another', async () => {
  const first = visitor(hosted);
  await signUp(first, 'first@example.com');
  await createOrganisation(first, 'Acme');
  const { id } = await sessionWithGuestLink(first);

  const second = visitor(hosted);
  await signUp(second, 'second@example.com');
  await createOrganisation(second, 'Globex');
  const { id: theirs } = (await second('POST', sessions, { name: 'Theirs' })).json();
  await second('POST', `${sessions}/${theirs}/stories`, { title: 'Theirs' });

  // Turning guest links off for Globex leaves Acme's alone.
  await second('PUT', '/api/planning/guest-links-allowed', { allowed: false });
  assert.equal((await stateFor(first, id)).guestLinksAllowed, true);
  assert.ok((await stateFor(first, id)).guestLink);
});

describe('how many places guests take', () => {
  const apps: FastifyInstance[] = [];
  after(async () => {
    await Promise.all(apps.map((app) => app.close()));
  });
  // Better Auth's own limits are on too: 3 sign-ups from an address in 10 seconds.
  beforeEach(async () => {
    await db.delete(rateLimitCounters);
    await db.delete(rateLimits);
  });

  /** A hosted app with the per-minute limits on, as in production, and `limits` in place of the defaults. */
  async function limitedApp(limits: LimitSettings) {
    const app = await buildApp(createAuth({ multiTenant: true, limits: { rateLimits: true, ...limits } }), {
      logger: false,
    });
    apps.push(app);
    return app;
  }

  /** Joins from an address of its own, rather than the one the visitors share. */
  const joinFrom = (app: FastifyInstance, remoteAddress: string, link: string) =>
    app.inject({ method: 'POST', url: `/api/guest/links/${link}/join`, remoteAddress, payload: { name: 'Remy' } });

  test('a browser that joins again keeps its place, under the name it gives now', async () => {
    const { guest, link } = await guestInSession(hosted);
    assert.equal((await joinLink(guest, link, 'Gwendolyn')).statusCode, 200);
    assert.equal(await guestCount(), 1);
    const [row] = await db.execute<{ organization_id: string; name: string }>(
      sql`select organization_id, name from planning_guests`,
    );
    const { getOrgCrypto, isEncryptedValue } = await import('./org-crypto.ts');
    const { planningGuestsCodec } = await import('./org-codecs.ts');
    assert.equal(isEncryptedValue(row!.name), true);
    assert.equal(planningGuestsCodec.decrypt(await getOrgCrypto(row!.organization_id), { name: row!.name }).name, 'Gwendolyn');
  });

  test('joining is limited per address, links that do not work included', async () => {
    const app = await limitedApp({ guestJoins: 2 });
    const { owner } = await organisationWithMember(app);
    const { link } = await sessionWithGuestLink(owner);
    assert.equal((await joinLink(visitor(app), 'not-a-link')).statusCode, 404);
    assert.equal((await joinLink(visitor(app), link)).statusCode, 200);
    const refused = await joinLink(visitor(app), link);
    assert.equal(refused.statusCode, 429);
    assert.equal(
      refused.json().message,
      'Too many guests have joined from your network. Wait 10 minutes and try again.',
    );
    assert.equal(refused.headers['retry-after'], '600');
    assert.equal((await joinFrom(app, '198.51.100.7', link)).statusCode, 200);
  });

  test('one address can take only so many places in a session', async () => {
    const app = await limitedApp({ guestsPerAddress: 2 });
    const { owner } = await organisationWithMember(app);
    const { link } = await sessionWithGuestLink(owner);
    const { link: other } = await sessionWithGuestLink(owner);
    assert.equal((await joinLink(visitor(app), link, 'One')).statusCode, 200);
    assert.equal((await joinLink(visitor(app), link, 'Two')).statusCode, 200);
    const refused = await joinLink(visitor(app), link, 'Three');
    assert.equal(refused.statusCode, 429);
    assert.equal(
      refused.json().message,
      'Your network has taken as many guest places in this session as it can. Try again in 24 hours.',
    );
    assert.equal(await guestCount(), 2);
    // The real guests, elsewhere, still get in, and the same address can join another session.
    assert.equal((await joinFrom(app, '198.51.100.7', link)).statusCode, 200);
    assert.equal((await joinLink(visitor(app), other)).statusCode, 200);
  });
});

// ── Retrospectives, refinement meetings and health checks ──────────────────

/** Where each kind of meeting besides planning poker is started. */
const meetingBases = {
  retrospective: '/api/retrospectives',
  refinement: '/api/refinements',
  'health-check': '/api/health-checks',
} as const;
type MeetingKind = keyof typeof meetingBases;
const meetingKinds = Object.keys(meetingBases) as MeetingKind[];

/** Starts a meeting of `kind`, turns its guest link on, and gives back its id and link. */
async function meetingWithGuestLink(owner: Visitor, kind: MeetingKind) {
  const { id } = (await owner('POST', meetingBases[kind], { name: `A ${kind}` })).json();
  assert.equal((await owner('POST', `${meetingBases[kind]}/${id}/guest-link`)).statusCode, 204);
  const state = (await owner('GET', `${meetingBases[kind]}/${id}`)).json() as MeetingGuestState;
  return { id: id as string, link: state.guestLink! };
}

const meetingGuestCount = async () =>
  (
    await db.execute(sql`select (
      (select count(*) from retrospective_guests)
      + (select count(*) from refinement_guests)
      + (select count(*) from health_check_guests)
    )::int as count`)
  )[0]!.count as number;

describe('guests in the other meetings', () => {
  test('a guest link opens whichever kind of meeting it is for', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    for (const kind of meetingKinds) {
      const { id, link } = await meetingWithGuestLink(owner, kind);
      const guest = visitor(selfHosted);
      const info = (await guest('GET', `/api/guest/links/${link}`)).json() as GuestLinkInfo;
      assert.deepEqual(info, { kind, sessionName: `A ${kind}`, organisationName: 'Acme', joined: null });
      assert.deepEqual((await joinLink(guest, link)).json(), { sessionId: id, kind });
      assert.equal((await guest('GET', `${meetingBases[kind]}/${id}`)).statusCode, 200);
    }
    // A planning session's link says it is one.
    const { link } = await sessionWithGuestLink(owner);
    assert.equal(((await visitor(selfHosted)('GET', `/api/guest/links/${link}`)).json() as GuestLinkInfo).kind, 'planning');
  });

  test('a browser is a guest of one meeting at a time, whatever its kind', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const session = await sessionWithGuestLink(owner);
    const retrospective = await meetingWithGuestLink(owner, 'retrospective');
    const guest = visitor(selfHosted);
    await joinLink(guest, session.link);
    assert.equal((await guest('GET', `${sessions}/${session.id}`)).statusCode, 200);
    // A planning guest is nobody to a retrospective, and the other way round.
    assert.equal((await guest('GET', `/api/retrospectives/${retrospective.id}`)).statusCode, 401);
    await joinLink(guest, retrospective.link);
    assert.equal((await guest('GET', `/api/retrospectives/${retrospective.id}`)).statusCode, 200);
    assert.equal((await guest('GET', `${sessions}/${session.id}`)).statusCode, 401);
    assert.equal((await guest('GET', `/api/refinements/${retrospective.id}`)).statusCode, 401);
  });

  test('turning guest links off for the organisation turns off every meeting’s, and on again brings none back', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const linked = [];
    for (const kind of meetingKinds) {
      const { id, link } = await meetingWithGuestLink(owner, kind);
      const guest = visitor(selfHosted);
      assert.equal((await joinLink(guest, link)).statusCode, 200);
      const path = `/ws/${meetingBases[kind].slice('/api/'.length)}/${id}`;
      const socket = await guest.connect(path);
      await socket.waitFor(() => true);
      linked.push({ kind, id, link, guest, socket });
    }
    assert.equal(await meetingGuestCount(), 3);

    assert.equal((await owner('PUT', '/api/planning/guest-links-allowed', { allowed: false })).statusCode, 204);
    for (const { kind, id, link, guest, socket } of linked) {
      await socket.closed;
      assert.equal((await guest('GET', `${meetingBases[kind]}/${id}`)).statusCode, 401, kind);
      assert.equal((await joinLink(visitor(selfHosted), link)).statusCode, 404, kind);
      const state = (await owner('GET', `${meetingBases[kind]}/${id}`)).json() as MeetingGuestState;
      assert.equal(state.guestLinksAllowed, false, kind);
      assert.equal(state.guestLink, null, kind);
      assert.equal((await owner('POST', `${meetingBases[kind]}/${id}/guest-link`)).statusCode, 409, kind);
    }
    assert.equal(await meetingGuestCount(), 0);

    // Allowing them again does not bring any link back, nor anyone who joined by one.
    await owner('PUT', '/api/planning/guest-links-allowed', { allowed: true });
    for (const { kind, id, link, guest } of linked) {
      const state = (await owner('GET', `${meetingBases[kind]}/${id}`)).json() as MeetingGuestState;
      assert.equal(state.guestLink, null, kind);
      assert.equal((await joinLink(visitor(selfHosted), link)).statusCode, 404, kind);
      assert.equal((await guest('GET', `${meetingBases[kind]}/${id}`)).statusCode, 401, kind);
      assert.equal((await owner('POST', `${meetingBases[kind]}/${id}/guest-link`)).statusCode, 204, kind);
    }
  });

  test('turning guest links off for one organisation leaves another’s meetings alone', async () => {
    const first = visitor(hosted);
    await signUp(first, 'first@example.com');
    await createOrganisation(first, 'Acme');
    const kept = await meetingWithGuestLink(first, 'retrospective');

    const second = visitor(hosted);
    await signUp(second, 'second@example.com');
    await createOrganisation(second, 'Globex');
    await second('PUT', '/api/planning/guest-links-allowed', { allowed: false });
    const state = (await first('GET', `/api/retrospectives/${kept.id}`)).json() as MeetingGuestState;
    assert.equal(state.guestLink, kept.link);
  });
});

describe('how many places guests take in the other meetings', () => {
  const apps: FastifyInstance[] = [];
  after(async () => {
    await Promise.all(apps.map((app) => app.close()));
  });
  beforeEach(async () => {
    await db.delete(rateLimitCounters);
    await db.delete(rateLimits);
  });

  async function limitedApp(limits: LimitSettings) {
    const app = await buildApp(createAuth({ multiTenant: true, limits: { rateLimits: true, ...limits } }), {
      logger: false,
    });
    apps.push(app);
    return app;
  }

  const joinFrom = (app: FastifyInstance, remoteAddress: string, link: string) =>
    app.inject({ method: 'POST', url: `/api/guest/links/${link}/join`, remoteAddress, payload: { name: 'Remy' } });

  test('joining is limited per address, for every kind of meeting', async () => {
    const app = await limitedApp({ guestJoins: 2 });
    const { owner } = await organisationWithMember(app);
    const retrospective = await meetingWithGuestLink(owner, 'retrospective');
    const refinement = await meetingWithGuestLink(owner, 'refinement');
    const healthCheck = await meetingWithGuestLink(owner, 'health-check');
    assert.equal((await joinLink(visitor(app), retrospective.link)).statusCode, 200);
    assert.equal((await joinLink(visitor(app), refinement.link)).statusCode, 200);
    const refused = await joinLink(visitor(app), healthCheck.link);
    assert.equal(refused.statusCode, 429);
    assert.equal(refused.headers['retry-after'], '600');
    assert.equal((await joinFrom(app, '198.51.100.7', healthCheck.link)).statusCode, 200);
  });

  test('one address can take only so many places in a meeting', async () => {
    const app = await limitedApp({ guestsPerAddress: 2 });
    const { owner } = await organisationWithMember(app);
    const { link } = await meetingWithGuestLink(owner, 'retrospective');
    const { link: other } = await meetingWithGuestLink(owner, 'health-check');
    assert.equal((await joinLink(visitor(app), link, 'One')).statusCode, 200);
    assert.equal((await joinLink(visitor(app), link, 'Two')).statusCode, 200);
    assert.equal((await joinLink(visitor(app), link, 'Three')).statusCode, 429);
    assert.equal(await meetingGuestCount(), 2);
    assert.equal((await joinFrom(app, '198.51.100.7', link)).statusCode, 200);
    assert.equal((await joinLink(visitor(app), other)).statusCode, 200);
  });

  test('a browser that joins a meeting again keeps its place, under the name it gives now', async () => {
    const { owner } = await organisationWithMember(hosted);
    const { link } = await meetingWithGuestLink(owner, 'refinement');
    const guest = visitor(hosted);
    await joinLink(guest, link, 'Gwen');
    assert.equal((await joinLink(guest, link, 'Gwendolyn')).statusCode, 200);
    assert.equal(await meetingGuestCount(), 1);
    const [row] = await db.execute<{ organization_id: string; name: string }>(
      sql`select organization_id, name from refinement_guests`,
    );
    const { getOrgCrypto, isEncryptedValue } = await import('./org-crypto.ts');
    const { refinementGuestsCodec } = await import('./org-codecs.ts');
    assert.equal(isEncryptedValue(row!.name), true);
    assert.equal(refinementGuestsCodec.decrypt(await getOrgCrypto(row!.organization_id), { name: row!.name }).name, 'Gwendolyn');
  });
});
