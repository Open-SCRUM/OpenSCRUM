import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { OnboardingInfo, PlanningState } from '@openscrum/shared';
import {
  activeOrganisation,
  createOrganisation,
  db,
  hosted,
  organisationWithMember,
  selfHosted,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing.ts';

const onboarding = async (call: Visitor) => {
  const response = await call('GET', '/api/onboarding');
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as OnboardingInfo;
};

/** A new hosted organisation with only its owner in it. */
async function newOrganisation(email: string) {
  const owner = visitor(hosted);
  await signUp(owner, email);
  const created = await createOrganisation(owner, email.split('@')[0]!);
  assert.equal(created.statusCode, 200, created.body);
  return { owner, organisationId: (await activeOrganisation(owner)) as string };
}

describe('onboarding checklist', () => {
  test('needs someone signed in to an organisation', async () => {
    assert.equal((await visitor(selfHosted)('GET', '/api/onboarding')).statusCode, 401);
    assert.equal((await visitor(selfHosted)('POST', '/api/onboarding/sample-session')).statusCode, 401);
  });

  test('is only for owners and admins', async () => {
    const { member } = await organisationWithMember(hosted);
    assert.equal((await member('GET', '/api/onboarding')).statusCode, 403);
    assert.equal((await member('POST', '/api/onboarding/dismiss')).statusCode, 403);
  });

  test('starts with nothing done, and follows what the organisation has', async () => {
    const { owner, organisationId } = await newOrganisation('owner@example.com');
    assert.deepEqual(await onboarding(owner), {
      done: { invite: false, tracker: false, team: false, meeting: false },
      dismissed: false,
    });

    // An invitation counts, before anyone has accepted it.
    const invited = await owner('POST', '/api/auth/organization/invite-member', {
      email: 'someone@example.com',
      role: 'admin',
    });
    assert.equal(invited.statusCode, 200, invited.body);
    assert.equal((await onboarding(owner)).done.invite, true);

    const team = await owner('POST', '/api/teams', { name: 'Web' });
    assert.equal(team.statusCode, 200, team.body);
    assert.equal((await onboarding(owner)).done.team, true);

    // Connecting a tracker talks to the tracker, so the connection is stored directly.
    await db.execute(sql`
      insert into tracker_connections (organization_id, provider, label, encrypted_token)
      values (${organisationId}::uuid, 'linear', 'Acme', 'not-a-real-token')
    `);
    assert.equal((await onboarding(owner)).done.tracker, true);

    // Any kind of meeting counts, archived or not.
    const retro = await owner('POST', '/api/retrospectives', { name: 'Sprint 1 retro' });
    assert.equal(retro.statusCode, 200, retro.body);
    await owner('POST', `/api/retrospectives/${retro.json().id}/archive`);
    assert.deepEqual(await onboarding(owner), {
      done: { invite: true, tracker: true, team: true, meeting: true },
      dismissed: false,
    });
  });

  test('counts someone who joined as invited', async () => {
    // With the accepted invitation gone, only the member shows that someone was invited.
    const { owner } = await organisationWithMember(hosted);
    const organisationId = await activeOrganisation(owner);
    await db.execute(sql`delete from invitations where organization_id = ${organisationId}::uuid`);
    assert.equal((await onboarding(owner)).done.invite, true);
  });

  test('stays put away for the whole organisation once dismissed, keeping other metadata', async () => {
    const { owner, organisationId } = await newOrganisation('owner@example.com');
    await db.execute(sql`
      update organisations set metadata = '{"kept":"yes"}' where id = ${organisationId}::uuid
    `);
    const dismissed = await owner('POST', '/api/onboarding/dismiss');
    assert.equal(dismissed.statusCode, 204, dismissed.body);
    assert.equal((await onboarding(owner)).dismissed, true);

    const [row] = (await db.execute(
      sql`select metadata from organisations where id = ${organisationId}::uuid`,
    )) as unknown as { metadata: string }[];
    assert.deepEqual(JSON.parse(row!.metadata), { kept: 'yes', onboardingDismissed: true });
    // Better Auth still reads the organisation, metadata and all.
    const full = await owner('GET', '/api/auth/organization/get-full-organization');
    assert.equal(full.statusCode, 200, full.body);
  });

  test('is not dismissed for another organisation', async () => {
    const first = await newOrganisation('first@example.com');
    const second = await newOrganisation('second@example.com');
    await first.owner('POST', '/api/onboarding/dismiss');
    assert.equal((await onboarding(second.owner)).dismissed, false);
  });
});

describe('sample planning session', () => {
  test('starts a normal planning session named as a sample, with stories to estimate', async () => {
    const { owner } = await newOrganisation('owner@example.com');
    const response = await owner('POST', '/api/onboarding/sample-session');
    assert.equal(response.statusCode, 200, response.body);
    const { id } = response.json() as { id: string };

    // It is listed with the others, and opens like any other session.
    const sessions = (await owner('GET', '/api/planning/sessions')).json() as { id: string; name: string }[];
    assert.deepEqual(
      sessions.map((session) => session.name),
      ['Sample planning session'],
    );
    assert.equal(sessions[0]!.id, id);

    const socket = await owner.connect<PlanningState>(`/ws/planning/${id}`);
    const state = await socket.waitFor(() => true);
    socket.close();
    assert.ok(state.stories.length >= 3 && state.stories.length <= 5);
    assert.ok(state.stories.every((story) => story.title.length > 0 && story.estimate === null));
    // Voting can begin on the first story straight away.
    assert.equal(state.currentStoryId, state.stories[0]!.id);
    assert.ok(state.cards.length > 0);

    // And it counts as the organisation's first meeting.
    assert.equal((await onboarding(owner)).done.meeting, true);
  });

  test('is in the language of whoever starts it', async () => {
    const { owner } = await newOrganisation('owner@example.com');
    // The account's own language wins over the browser's (see i18n/locale.ts).
    const chosen = await owner('POST', '/api/auth/update-user', { locale: 'de' });
    assert.equal(chosen.statusCode, 200, chosen.body);
    const response = await owner('POST', '/api/onboarding/sample-session');
    assert.equal(response.statusCode, 200, response.body);
    const sessions = (await owner('GET', '/api/planning/sessions')).json() as { name: string }[];
    assert.deepEqual(
      sessions.map((session) => session.name),
      ['Beispiel-Planungssitzung'],
    );
  });

  test('can be started by any member', async () => {
    const { member } = await organisationWithMember(hosted);
    const response = await member('POST', '/api/onboarding/sample-session');
    assert.equal(response.statusCode, 200, response.body);
  });
});
