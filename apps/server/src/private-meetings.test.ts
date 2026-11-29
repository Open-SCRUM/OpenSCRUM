import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type {
  ActionItemList,
  HealthCheckState,
  HealthHistory,
  HomeInfo,
  RecurringSeries,
  RetrospectiveState,
  TeamSettings,
} from '@openscrum/shared';
import { db, organisationWithMember, selfHosted, signUp, visitor, type Visitor } from './testing.ts';
import { eq } from 'drizzle-orm';
import { webhookDeliveries } from './db/schema.ts';
import { createNextMeeting } from './recurring-meetings.ts';

const userIdOf = async (call: Visitor) => (await call('GET', '/api/auth/get-session')).json().user.id as string;

async function join(owner: Visitor, email: string, role: 'member' | 'admin' = 'member') {
  const invitation = (await owner('POST', '/api/auth/organization/invite-member', { email, role })).json();
  const person = visitor(selfHosted);
  await signUp(person, email, { invitationId: invitation.id });
  await person('POST', '/api/auth/organization/accept-invitation', { invitationId: invitation.id });
  return person;
}

async function createTeam(owner: Visitor, name: string) {
  const response = await owner('POST', '/api/teams', { name });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().id as string;
}

const addToTeam = (owner: Visitor, teamId: string, userId: string, role: 'member' | 'admin' = 'member') =>
  owner('PUT', `/api/teams/${teamId}/members/${userId}`, { role });

describe('team-private meetings', () => {
  test('only team members can create or access private retrospectives and health checks', async () => {
    const { owner, member: alice } = await organisationWithMember(selfHosted);
    const bob = await join(owner, 'bob@example.com', 'member');
    const outsider = await join(owner, 'outsider@example.com', 'member');
    const orgAdmin = await join(owner, 'admin@example.com', 'admin');

    const teamId = await createTeam(owner, 'Core');
    const aliceId = await userIdOf(alice);
    const bobId = await userIdOf(bob);
    await addToTeam(owner, teamId, aliceId, 'member');
    await addToTeam(owner, teamId, bobId, 'member');

    // Cannot create a private meeting without a team.
    assert.equal((await alice('POST', '/api/retrospectives', { name: 'Org', isPrivate: true })).statusCode, 400);
    assert.equal((await alice('POST', '/api/health-checks', { name: 'Org', isPrivate: true })).statusCode, 400);

    // Non-members (even org owners/admins) cannot start a private meeting for a team they are not in.
    assert.equal(
      (await owner('POST', '/api/retrospectives', { name: 'Nope', teamId, isPrivate: true })).statusCode,
      403,
    );
    assert.equal(
      (await orgAdmin('POST', '/api/health-checks', { name: 'Nope', teamId, isPrivate: true })).statusCode,
      403,
    );

    // Team member starts a private retrospective and a private health check.
    const retroRes = await alice('POST', '/api/retrospectives', {
      name: 'Secret retro',
      teamId,
      isPrivate: true,
    });
    assert.equal(retroRes.statusCode, 200, retroRes.body);
    const retroId = retroRes.json().id as string;

    const healthRes = await alice('POST', '/api/health-checks', {
      name: 'Secret health',
      teamId,
      isPrivate: true,
    });
    assert.equal(healthRes.statusCode, 200, healthRes.body);
    const healthId = healthRes.json().id as string;

    // Fellow team member Bob sees both in lists, Home, and directly.
    const bobRetros = (await bob('GET', '/api/retrospectives')).json() as { id: string; isPrivate: boolean }[];
    assert.equal(bobRetros.length, 1);
    assert.equal(bobRetros[0]!.id, retroId);
    assert.equal(bobRetros[0]!.isPrivate, true);

    const bobHealths = (await bob('GET', '/api/health-checks')).json() as { id: string; isPrivate: boolean }[];
    assert.equal(bobHealths.length, 1);
    assert.equal(bobHealths[0]!.id, healthId);
    assert.equal(bobHealths[0]!.isPrivate, true);

    const bobState = (await bob('GET', `/api/retrospectives/${retroId}`)).json() as RetrospectiveState;
    assert.equal(bobState.isPrivate, true);
    assert.equal(bobState.canChangePrivacy, false);

    const aliceState = (await alice('GET', `/api/retrospectives/${retroId}`)).json() as RetrospectiveState;
    assert.equal(aliceState.isPrivate, true);
    assert.equal(aliceState.canChangePrivacy, true);

    // Outsider (in no team) and orgAdmin (not in Core) cannot see them anywhere.
    for (const nonMember of [outsider, orgAdmin, owner]) {
      assert.deepEqual((await nonMember('GET', '/api/retrospectives')).json(), []);
      assert.deepEqual((await nonMember('GET', '/api/health-checks')).json(), []);
      assert.equal((await nonMember('GET', `/api/retrospectives/${retroId}`)).statusCode, 404);
      assert.equal((await nonMember('GET', `/api/health-checks/${healthId}`)).statusCode, 404);
      const home = (await nonMember('GET', '/api/home')).json() as HomeInfo;
      assert.equal(
        home.recent.some((entry) => entry.id === retroId || entry.id === healthId),
        false,
      );
    }

    // Move retro to discuss and health check to discuss to verify summary, history, and action items privacy.
    await alice('POST', `/api/retrospectives/${retroId}/next`, { from: 'write' });
    await alice('POST', `/api/retrospectives/${retroId}/next`, { from: 'group' });
    await alice('POST', `/api/retrospectives/${retroId}/next`, { from: 'vote' });
    await alice('POST', `/api/retrospectives/${retroId}/actions`, { title: 'Private retro action' });

    await alice('POST', `/api/health-checks/${healthId}/start`);
    const hcState = (await alice('GET', `/api/health-checks/${healthId}`)).json() as HealthCheckState;
    await alice('POST', `/api/health-checks/${healthId}/votes`, {
      areaId: hcState.areas[0]!.id,
      rating: 'red',
    });
    await alice('POST', `/api/health-checks/${healthId}/reveal`);
    await alice('POST', `/api/health-checks/${healthId}/areas/${hcState.areas[0]!.id}/actions`, {
      title: 'Private health action',
    });

    // Team member sees summary, PDF, history, and team action items.
    assert.equal((await bob('GET', `/api/retrospectives/${retroId}/summary`)).statusCode, 200);
    assert.equal((await bob('GET', `/api/retrospectives/${retroId}/summary.pdf`)).statusCode, 200);
    assert.equal((await bob('GET', `/api/health-checks/${healthId}/summary`)).statusCode, 200);
    assert.equal((await bob('GET', `/api/health-checks/${healthId}/summary.pdf`)).statusCode, 200);
    const bobHistory = (await bob('GET', `/api/health-checks/history?team=${teamId}`)).json() as HealthHistory;
    assert.equal(bobHistory.checks.length, 1);

    const bobActions = (await bob('GET', `/api/action-items?team=${teamId}`)).json() as ActionItemList;
    assert.equal(bobActions.items.length, 2);

    // Non-members cannot read summaries, PDFs, history, or private action items.
    assert.equal((await outsider('GET', `/api/retrospectives/${retroId}/summary`)).statusCode, 404);
    assert.equal((await outsider('GET', `/api/retrospectives/${retroId}/summary.pdf`)).statusCode, 404);
    assert.equal((await outsider('GET', `/api/health-checks/${healthId}/summary`)).statusCode, 404);
    assert.equal((await outsider('GET', `/api/health-checks/${healthId}/summary.pdf`)).statusCode, 404);
    const outsiderHistory = (
      await outsider('GET', `/api/health-checks/history?team=${teamId}`)
    ).json() as HealthHistory;
    assert.equal(outsiderHistory.checks.length, 0);

    const outsiderActions = (await outsider('GET', `/api/action-items?team=${teamId}`)).json() as ActionItemList;
    assert.equal(outsiderActions.items.length, 0);
    assert.equal(
      (await outsider('GET', `/api/action-items?kind=retrospective&meeting=${retroId}`)).statusCode,
      404,
    );
    assert.equal(
      (
        await outsider('POST', `/api/action-items/retrospective/${bobActions.items[0]!.id}`, {
          status: 'done',
        })
      ).statusCode,
      404,
    );
  });

  test('team settings default privacy applies to new meetings and existing meetings stay unchanged', async () => {
    const { owner, member: alice } = await organisationWithMember(selfHosted);
    const teamId = await createTeam(owner, 'Platform');
    await addToTeam(owner, teamId, await userIdOf(alice), 'admin');

    const saveRes = await alice('PUT', `/api/teams/${teamId}/settings`, {
      cards: null,
      retroTemplate: null,
      retroVotes: null,
      privateRetrospectives: true,
      privateHealthChecks: true,
      linear: null,
      jira: null,
      github: null,
      azure: null,
    });
    assert.equal(saveRes.statusCode, 204, saveRes.body);

    const loaded = (await alice('GET', `/api/teams/${teamId}/settings`)).json() as TeamSettings;
    assert.equal(loaded.privateRetrospectives, true);
    assert.equal(loaded.privateHealthChecks, true);

    const retroDefaults = (await alice('GET', `/api/retrospectives/start-defaults?team=${teamId}`)).json();
    assert.equal(retroDefaults.isPrivate, true);
    const healthDefaults = (await alice('GET', `/api/health-checks/start-defaults?team=${teamId}`)).json();
    assert.equal(healthDefaults.isPrivate, true);

    // Starting without explicit isPrivate picks up the team default.
    const retroId = (await alice('POST', '/api/retrospectives', { name: 'Default private', teamId })).json().id;
    const healthId = (await alice('POST', '/api/health-checks', { name: 'Default private', teamId })).json().id;

    assert.equal((await owner('GET', `/api/retrospectives/${retroId}`)).statusCode, 404);
    assert.equal((await owner('GET', `/api/health-checks/${healthId}`)).statusCode, 404);

    // Explicitly starting a public one overrides the default.
    const publicRetroId = (
      await alice('POST', '/api/retrospectives', { name: 'Open retro', teamId, isPrivate: false })
    ).json().id;
    assert.equal((await owner('GET', `/api/retrospectives/${publicRetroId}`)).statusCode, 200);
  });

  test('toggling privacy, team moves, guest links, recurring series and webhooks respect privacy', async () => {
    const { owner, member: alice } = await organisationWithMember(selfHosted);
    const bob = await join(owner, 'bob@example.com', 'member');
    const outsider = await join(owner, 'outsider@example.com', 'member');
    const teamA = await createTeam(owner, 'Alpha');
    const teamB = await createTeam(owner, 'Beta');
    const aliceId = await userIdOf(alice);
    const bobId = await userIdOf(bob);
    await addToTeam(owner, teamA, aliceId, 'member');
    await addToTeam(owner, teamA, bobId, 'admin');

    // Add an org webhook listening to all events.
    const webhookRes = await owner('POST', '/api/webhooks', {
      url: 'https://example.com/hook',
      events: ['meeting.created', 'meeting.archived', 'action_item.created'],
    });
    assert.equal(webhookRes.statusCode, 200, webhookRes.body);

    // Start a private retro: no org webhook deliveries should be queued.
    const retroId = (
      await alice('POST', '/api/retrospectives', { name: 'Alpha private', teamId: teamA, isPrivate: true })
    ).json().id as string;

    // Guest link works on a private meeting.
    assert.equal((await alice('POST', `/api/retrospectives/${retroId}/guest-link`, {})).statusCode, 204);
    const stateWithLink = (await alice('GET', `/api/retrospectives/${retroId}`)).json() as RetrospectiveState & {
      guestLink: string | null;
    };
    assert.ok(stateWithLink.guestLink);
    const guest = visitor(selfHosted);
    const joinRes = await guest('POST', `/api/guest/links/${stateWithLink.guestLink}/join`, { name: 'Stakeholder' });
    assert.equal(joinRes.statusCode, 200, joinRes.body);
    assert.equal((await guest('GET', `/api/retrospectives/${retroId}`)).statusCode, 200);

    // Team admin Bob can toggle privacy off -> outsider can now see it.
    assert.equal((await bob('POST', `/api/retrospectives/${retroId}/privacy`, { isPrivate: false })).statusCode, 204);
    assert.equal((await outsider('GET', `/api/retrospectives/${retroId}`)).statusCode, 200);

    // Creator Alice turns privacy back on -> outsider loses access.
    assert.equal((await alice('POST', `/api/retrospectives/${retroId}/privacy`, { isPrivate: true })).statusCode, 204);
    assert.equal((await outsider('GET', `/api/retrospectives/${retroId}`)).statusCode, 404);

    // Moving a private meeting to a team the user isn't in is refused.
    assert.equal((await alice('POST', `/api/retrospectives/${retroId}/team`, { teamId: teamB })).statusCode, 403);

    // Scheduling a recurring series from a private meeting preserves privacy and hides the series from non-members.
    const startsAt = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
    const seriesRes = await alice('POST', '/api/recurring', {
      kind: 'retrospective',
      meetingId: retroId,
      name: 'Alpha private weekly',
      startsAt,
      timeZone: 'Europe/London',
      repeatWeeks: 1,
    });
    assert.equal(seriesRes.statusCode, 200, seriesRes.body);
    const series = seriesRes.json() as RecurringSeries;

    assert.equal(((await outsider('GET', '/api/recurring')).json() as RecurringSeries[]).length, 0);
    assert.equal((await outsider('GET', `/api/recurring/${series.id}`)).statusCode, 404);
    assert.equal((await bob('GET', `/api/recurring/${series.id}`)).statusCode, 200);

    const created = await createNextMeeting(series.id, new Date());
    assert.ok(created);
    assert.equal((await outsider('GET', `/api/retrospectives/${created.id}`)).statusCode, 404);
    assert.equal((await bob('GET', `/api/retrospectives/${created.id}`)).statusCode, 200);

    // Archiving a private meeting queues no org webhook delivery either.
    assert.equal((await alice('POST', `/api/retrospectives/${retroId}/archive`, {})).statusCode, 204);
    const deliveries = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.event, 'meeting.created'));
    assert.equal(deliveries.length, 0);
    const archivedDeliveries = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.event, 'meeting.archived'));
    assert.equal(archivedDeliveries.length, 0);
  });
});
