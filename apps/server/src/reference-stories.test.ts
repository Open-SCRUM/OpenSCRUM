import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { PlanningState, ReferenceStoriesInfo, ReferenceStory } from '@openscrum/shared';
import { organisationWithMember, selfHosted, signUp, visitor, type Visitor } from './testing.ts';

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

describe('reference stories', () => {
  test('CRUD, permissions, card limits and team-to-organisation fallback', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const teamAdmin = await join(owner, 'lead@example.com', 'member');
    const teamId = await createTeam(owner, 'Web');
    await owner('PUT', `/api/teams/${teamId}/members/${await userIdOf(teamAdmin)}`, { role: 'admin' });

    // Plain member cannot create org or team reference stories.
    assert.equal(
      (await member('POST', '/api/reference-stories', { cardValue: '3', title: 'Login form' })).statusCode,
      403,
    );
    assert.equal(
      (await member('POST', '/api/reference-stories', { teamId, cardValue: '3', title: 'Login form' })).statusCode,
      403,
    );
    // Team admin cannot create org-wide reference stories, only their team's.
    assert.equal(
      (await teamAdmin('POST', '/api/reference-stories', { cardValue: '3', title: 'Org bench' })).statusCode,
      403,
    );

    // Owner creates an organisation-wide reference story.
    const orgRefRes = await owner('POST', '/api/reference-stories', {
      cardValue: '3',
      title: 'Add password reset email',
      notes: 'Touches backend + email template, no schema change.',
      issueKey: 'WEB-12',
      issueUrl: 'https://linear.app/example/issue/WEB-12',
    });
    assert.equal(orgRefRes.statusCode, 200, orgRefRes.body);
    const orgRef = orgRefRes.json() as ReferenceStory;
    assert.equal(orgRef.cardValue, '3');
    assert.equal(orgRef.issueKey, 'WEB-12');

    // Without team-specific references, fallback=true inherits the organisation's.
    const fallbackList = (
      await member('GET', `/api/reference-stories?team=${teamId}&fallback=true`)
    ).json() as ReferenceStoriesInfo;
    assert.equal(fallbackList.inherited, true);
    assert.equal(fallbackList.canManage, false);
    assert.equal(fallbackList.stories.length, 1);
    assert.equal(fallbackList.stories[0]!.id, orgRef.id);

    // Without fallback, team settings sees empty list and canManage=true for team admin.
    const directList = (
      await teamAdmin('GET', `/api/reference-stories?team=${teamId}`)
    ).json() as ReferenceStoriesInfo;
    assert.equal(directList.inherited, false);
    assert.equal(directList.canManage, true);
    assert.equal(directList.stories.length, 0);

    // Team admin pins up to 3 reference stories for card "5"; a 4th is rejected.
    const pinnedIds: string[] = [];
    for (const number of [1, 2, 3]) {
      const res = await teamAdmin('POST', '/api/reference-stories', {
        teamId,
        cardValue: '5',
        title: `Five-point benchmark ${number}`,
      });
      assert.equal(res.statusCode, 200, res.body);
      pinnedIds.push(res.json().id);
    }
    assert.equal(
      (
        await teamAdmin('POST', '/api/reference-stories', {
          teamId,
          cardValue: '5',
          title: 'Fourth five-point story',
        })
      ).statusCode,
      409,
    );

    // Once the team has its own references, fallback=true returns the team's own (inherited=false).
    const teamList = (
      await member('GET', `/api/reference-stories?team=${teamId}&fallback=true`)
    ).json() as ReferenceStoriesInfo;
    assert.equal(teamList.inherited, false);
    assert.equal(teamList.stories.length, 3);

    // Team admin edits and deletes a reference story.
    const updatedRes = await teamAdmin('PUT', `/api/reference-stories/${pinnedIds[0]}`, {
      cardValue: '8',
      notes: 'Actually closer to an 8',
    });
    assert.equal(updatedRes.statusCode, 200, updatedRes.body);
    assert.equal((updatedRes.json() as ReferenceStory).cardValue, '8');
    assert.equal((updatedRes.json() as ReferenceStory).notes, 'Actually closer to an 8');

    assert.equal((await member('DELETE', `/api/reference-stories/${pinnedIds[0]}`)).statusCode, 403);
    assert.equal((await teamAdmin('DELETE', `/api/reference-stories/${pinnedIds[0]}`)).statusCode, 204);
  });

  test('pinning an estimated story from planning poker snapshots it and stays after session deletion', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const teamId = await createTeam(owner, 'API');

    const sessionId = (
      await owner('POST', '/api/planning/sessions', { name: 'Sprint 14', teamId })
    ).json().id as string;
    await owner('POST', `/api/planning/sessions/${sessionId}/stories`, {
      title: 'Rate-limit public API endpoints',
    });
    const state = (await owner('GET', `/api/planning/sessions/${sessionId}`)).json() as PlanningState;
    const storyId = state.stories[0]!.id;

    // Cannot pin before an estimate is agreed.
    assert.equal(
      (await owner('POST', `/api/planning/sessions/${sessionId}/stories/${storyId}/pin-reference`, {})).statusCode,
      409,
    );

    // Vote, reveal, and save an agreed estimate.
    await owner('POST', `/api/planning/sessions/${sessionId}/vote`, { value: '5' });
    await owner('POST', `/api/planning/sessions/${sessionId}/reveal`, {});
    await owner('POST', `/api/planning/sessions/${sessionId}/estimate`, { value: '5' });

    // Member cannot pin; owner can.
    assert.equal(
      (await member('POST', `/api/planning/sessions/${sessionId}/stories/${storyId}/pin-reference`, {})).statusCode,
      403,
    );
    const pinRes = await owner('POST', `/api/planning/sessions/${sessionId}/stories/${storyId}/pin-reference`, {
      notes: 'Typical medium backend story with tests',
    });
    assert.equal(pinRes.statusCode, 200, pinRes.body);
    const pinned = pinRes.json() as ReferenceStory;
    assert.equal(pinned.cardValue, '5');
    assert.equal(pinned.title, 'Rate-limit public API endpoints');
    assert.equal(pinned.notes, 'Typical medium backend story with tests');

    // Guests in the session can also read reference stories while voting.
    await owner('POST', `/api/planning/sessions/${sessionId}/guest-link`, {});
    const withLink = (await owner('GET', `/api/planning/sessions/${sessionId}`)).json() as PlanningState;
    const guest = visitor(selfHosted);
    await guest('POST', `/api/guest/links/${withLink.guestLink}/join`, { name: 'Guest Voter' });
    const guestRefsRes = await guest('GET', `/api/planning/sessions/${sessionId}/reference-stories`);
    assert.equal(guestRefsRes.statusCode, 200, guestRefsRes.body);
    const guestRefs = guestRefsRes.json() as ReferenceStoriesInfo;
    assert.equal(guestRefs.stories.length, 1);
    assert.equal(guestRefs.canManage, false);

    // Deleting the planning session leaves the snapshotted reference story intact.
    assert.equal((await owner('DELETE', `/api/planning/sessions/${sessionId}`)).statusCode, 204);
    const afterDelete = (
      await owner('GET', `/api/reference-stories?team=${teamId}`)
    ).json() as ReferenceStoriesInfo;
    assert.equal(afterDelete.stories.length, 1);
    assert.equal(afterDelete.stories[0]!.title, 'Rate-limit public API endpoints');
  });
});
