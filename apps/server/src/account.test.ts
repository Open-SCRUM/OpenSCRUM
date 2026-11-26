import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import type { PlanningState, RefinementState, RetrospectiveState } from '@openscrum/shared';
import {
  organisations,
  planningSessions,
  planningStories,
  planningVotes,
  refinementChecks,
  refinements,
  refinementStories,
  retrospectiveActions,
  retrospectiveCards,
  retrospectives,
  retrospectiveVotes,
  users,
} from './db/schema.ts';
import {
  activeOrganisation,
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

const password = 'correct horse battery';

const theOrganisation = async () => (await db.select({ id: organisations.id }).from(organisations))[0]!.id;

const leave = (call: Visitor, organizationId: string) =>
  call('POST', '/api/auth/organization/leave', { organizationId });
const setRole = (call: Visitor, memberId: string, role: string) =>
  call('POST', '/api/auth/organization/update-member-role', { memberId, role });
const deleteAccount = (call: Visitor, body: object = { password }) =>
  call('POST', '/api/auth/delete-user', body);

/** Every row of every table, as text, so a name or email can be searched for anywhere. */
async function everything() {
  const tables = await db.execute<{ table_name: string }>(
    sql`select table_name from information_schema.tables where table_schema = 'public'`,
  );
  const rows: string[] = [];
  for (const { table_name } of tables) {
    const found = await db.execute<{ row: string }>(
      sql`select t::text as row from ${sql.identifier(table_name)} t`,
    );
    rows.push(...found.map(({ row }) => row));
  }
  return rows.join('\n');
}

/** Every column that points at a user, as [table, column]. */
async function userReferences() {
  const found = await db.execute<{ table_name: string; column_name: string }>(sql`
    select tc.table_name, kcu.column_name
    from information_schema.table_constraints tc
    join information_schema.key_column_usage kcu using (constraint_name, table_schema)
    join information_schema.constraint_column_usage ccu using (constraint_name, table_schema)
    where tc.constraint_type = 'FOREIGN KEY' and ccu.table_name = 'users' and tc.table_schema = 'public'
  `);
  return found.map(({ table_name, column_name }) => [table_name, column_name] as const);
}

/**
 * An organisation with an owner and a member called Zelda Quill, who has voted
 * in planning and refinement, written and voted in a retrospective and been
 * given an action item. Returns what is needed to look at those afterwards.
 */
async function withContributions(app: FastifyInstance) {
  const { owner, member, ownerId, memberId } = await organisationWithMember(app);
  await db.update(users).set({ name: 'Zelda Quill' }).where(eq(users.email, 'member@example.com'));
  const [{ id: organizationId = '' } = {}] = await db.select({ id: organisations.id }).from(organisations);
  const [zelda] = await db.select({ id: users.id }).from(users).where(eq(users.email, 'member@example.com'));
  const [boss] = await db.select({ id: users.id }).from(users).where(eq(users.email, 'owner@example.com'));
  const memberUserId = zelda!.id;
  const ownerUserId = boss!.id;

  const [session] = await db
    .insert(planningSessions)
    .values({ organizationId, name: 'Sprint 1', createdBy: ownerUserId })
    .returning();
  const [story] = await db
    .insert(planningStories)
    .values({ organizationId, sessionId: session!.id, title: 'Login', revealedAt: new Date() })
    .returning();
  await db.update(planningSessions).set({ currentStoryId: story!.id }).where(eq(planningSessions.id, session!.id));
  await db.insert(planningVotes).values([
    { organizationId, storyId: story!.id, userId: ownerUserId, value: '5' },
    { organizationId, storyId: story!.id, userId: memberUserId, value: '8' },
  ]);

  const [refinement] = await db
    .insert(refinements)
    .values({ organizationId, name: 'Refine', createdBy: ownerUserId })
    .returning();
  const [refined] = await db
    .insert(refinementStories)
    .values({ organizationId, refinementId: refinement!.id, title: 'Reset', revealedAt: new Date() })
    .returning();
  await db.update(refinements).set({ currentStoryId: refined!.id }).where(eq(refinements.id, refinement!.id));
  await db.insert(refinementChecks).values([
    { organizationId, storyId: refined!.id, userId: ownerUserId, value: 'yes' },
    { organizationId, storyId: refined!.id, userId: memberUserId, value: 'no' },
  ]);

  const [retro] = await db
    .insert(retrospectives)
    .values({ organizationId, name: 'Retro', phase: 'discuss', createdBy: ownerUserId })
    .returning();
  const [card] = await db
    .insert(retrospectiveCards)
    .values([
      { organizationId, retrospectiveId: retro!.id, column: 'went-well', text: 'Zelda wrote this', authorId: memberUserId },
      { organizationId, retrospectiveId: retro!.id, column: 'went-well', text: 'Owner wrote this', authorId: ownerUserId },
    ])
    .returning();
  await db.insert(retrospectiveVotes).values([
    { organizationId, retrospectiveId: retro!.id, userId: memberUserId, targetId: card!.id, count: 2 },
    { organizationId, retrospectiveId: retro!.id, userId: ownerUserId, targetId: card!.id, count: 1 },
  ]);
  await db
    .insert(retrospectiveActions)
    .values({ organizationId, retrospectiveId: retro!.id, title: 'Fix CI', ownerId: memberUserId });

  const results = async () => ({
    planning: ((await owner('GET', `/api/planning/sessions/${session!.id}`)).json() as PlanningState).votes
      .map((vote) => vote.value)
      .sort(),
    refinement: ((await owner('GET', `/api/refinements/${refinement!.id}`)).json() as RefinementState)
      .understanding.map((answer) => answer.value)
      .sort(),
    retrospective: ((await owner('GET', `/api/retrospectives/${retro!.id}`)).json() as RetrospectiveState),
  });
  return { owner, member, ownerId, memberId, organizationId, memberUserId, results };
}

describe('leaving an organisation', () => {
  for (const [edition, app] of [['self-hosted', selfHosted], ['hosted', hosted]] as const) {
    test(`a member can leave, and the last owner cannot (${edition})`, async () => {
      const { owner, member } = await organisationWithMember(app);
      const organizationId = await theOrganisation();

      assert.equal((await leave(owner, organizationId)).statusCode, 400);
      assert.equal((await leave(member, organizationId)).statusCode, 200);
      assert.deepEqual((await listMembers(owner)).map((entry) => entry.role), ['owner']);
      // They are no longer in the organisation, but still have an account.
      assert.equal((await member('GET', '/api/planning/sessions')).statusCode, 401);
      assert.equal((await member('GET', '/api/account')).statusCode, 200);
    });
  }
});

describe('transferring ownership', () => {
  test('an owner makes someone else owner and stays on as an admin', async () => {
    const { owner, member, ownerId, memberId } = await organisationWithMember(selfHosted);

    // The organisation cannot be left without an owner.
    assert.equal((await setRole(owner, ownerId, 'admin')).statusCode, 400);

    assert.equal((await setRole(owner, memberId, 'owner')).statusCode, 200);
    assert.equal((await setRole(owner, ownerId, 'admin')).statusCode, 200);
    assert.deepEqual(
      Object.fromEntries((await listMembers(member)).map((entry) => [entry.user.email, entry.role])),
      { 'owner@example.com': 'admin', 'member@example.com': 'owner' },
    );
  });

  test('only an owner can make someone an owner', async () => {
    const { member, ownerId, memberId } = await organisationWithMember(selfHosted);
    assert.equal((await setRole(member, memberId, 'owner')).statusCode, 403);
    assert.equal((await setRole(member, ownerId, 'member')).statusCode, 403);
  });
});

describe('deleting an account', () => {
  for (const [edition, app] of [['self-hosted', selfHosted], ['hosted', hosted]] as const) {
    test(`removes the person but keeps what they contributed (${edition})`, async () => {
      const { member, memberUserId, results } = await withContributions(app);
      const before = await results();
      assert.deepEqual(before.planning, ['5', '8']);

      assert.equal((await deleteAccount(member, { password: 'wrong password' })).statusCode, 400);
      assert.equal((await deleteAccount(member)).statusCode, 200);

      // Signed out everywhere, and the account is gone.
      assert.equal((await member('GET', '/api/account')).statusCode, 401);
      assert.equal((await visitor(app)('POST', '/api/auth/sign-in/email', { email: 'member@example.com', password })).statusCode, 401);

      // Nothing points at them, and neither their name nor their address is anywhere.
      for (const [table, column] of await userReferences()) {
        const [{ count = 0 } = {}] = await db.execute<{ count: number }>(
          sql`select count(*)::int as count from ${sql.identifier(table)} where ${sql.identifier(column)} = ${memberUserId}`,
        );
        assert.equal(count, 0, `${table}.${column} still points at the deleted user`);
      }
      const left = await everything();
      assert.ok(!left.includes('member@example.com'), 'the email address remains');
      assert.ok(!left.includes('Zelda Quill'), 'the name remains');
      assert.ok(!left.includes(memberUserId), 'the user id remains');

      // Past results are the same, with the votes now from a former member.
      const after = await results();
      assert.deepEqual(after.planning, before.planning);
      assert.deepEqual(after.refinement, before.refinement);
      assert.deepEqual(after.retrospective.totals, before.retrospective.totals);
      assert.equal(after.retrospective.actions.find((action) => action.title === 'Fix CI')?.owner, null);
    });
  }

  test('the meetings they scheduled are in their export, and carry on without them', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const retro = (await member('POST', '/api/retrospectives', { name: 'Sprint 5' })).json().id as string;
    const startsAt = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 1, 4, 9, 30)).toISOString();
    const scheduled = await member('POST', '/api/recurring', {
      kind: 'retrospective',
      meetingId: retro,
      name: 'Zelda’s retro',
      startsAt,
      timeZone: 'Europe/London',
      repeatWeeks: 2,
    });
    assert.equal(scheduled.statusCode, 200);
    const seriesId = scheduled.json().id as string;

    const exported = (await member('GET', '/api/account/export')).json();
    assert.deepEqual(
      exported.scheduledMeetings.map((entry: { name: string; repeatWeeks: number }) => [entry.name, entry.repeatWeeks]),
      [['Zelda’s retro', 2]],
    );
    assert.deepEqual((await owner('GET', '/api/account/export')).json().scheduledMeetings, []);

    assert.equal((await deleteAccount(member)).statusCode, 200);
    // The series is the team's: it stays, scheduled by nobody, and an owner can still stop it.
    const [series] = await db.execute<{ created_by: string | null }>(
      sql`select created_by from recurring_meetings where id = ${seriesId}`,
    );
    assert.equal(series?.created_by, null);
    assert.equal((await owner('DELETE', `/api/recurring/${seriesId}`)).statusCode, 204);
  });

  test('their votes are listed as a former member', async () => {
    const { owner, organizationId, memberUserId } = await withContributions(hosted);
    const member = visitor(hosted);
    await member('POST', '/api/auth/sign-in/email', { email: 'member@example.com', password });
    assert.equal((await deleteAccount(member)).statusCode, 200);

    const [session] = await db.select().from(planningSessions).where(eq(planningSessions.organizationId, organizationId));
    const state = (await owner('GET', `/api/planning/sessions/${session!.id}`)).json() as PlanningState;
    assert.deepEqual(state.votes.map((vote) => [vote.name, vote.value]).sort(), [
      ['Former member', '8'],
      ['owner', '5'],
    ]);
    assert.equal(memberUserId.length > 0, true);
  });

  test('the last owner of an organisation with other members must hand it on first', async () => {
    const { owner, memberId } = await organisationWithMember(selfHosted);

    assert.equal((await deleteAccount(owner)).statusCode, 400);
    assert.equal((await listMembers(owner)).length, 2);

    assert.equal((await setRole(owner, memberId, 'owner')).statusCode, 200);
    assert.equal((await deleteAccount(owner)).statusCode, 200);
    assert.equal(await db.$count(organisations), 1);
  });

  test('someone alone in their organisation takes it with them', async () => {
    const owner = visitor(hosted);
    await signUp(owner, 'solo@example.com');
    await owner('POST', '/api/auth/organization/create', { name: 'Solo', slug: 'solo' });

    assert.equal((await deleteAccount(owner)).statusCode, 200);
    assert.equal(await db.$count(organisations), 0);
    assert.equal(await db.$count(users), 0);
  });

  test('people who sign in with Microsoft or Google can delete with a recent sign-in', async () => {
    const { member } = await organisationWithMember(selfHosted);
    await db.execute(sql`delete from accounts where provider_id = 'credential'`);

    assert.equal((await deleteAccount(member, {})).statusCode, 200);
    assert.equal(await db.$count(users), 1);
  });

  test('an old sign-in is not enough without a password', async () => {
    const { member } = await organisationWithMember(selfHosted);
    await db.execute(sql`delete from accounts where provider_id = 'credential'`);
    await db.execute(sql`update sessions set created_at = now() - interval '3 days'`);

    assert.equal((await deleteAccount(member, {})).statusCode, 400);
    assert.equal(await db.$count(users), 2);
  });

  test('invitations sent to their address are removed too', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    await owner('POST', '/api/auth/organization/invite-member', { email: 'Member@Example.com', role: 'member' });

    assert.equal((await deleteAccount(member)).statusCode, 200);
    assert.ok(!(await everything()).toLowerCase().includes('member@example.com'));
  });
});

describe('deleting an organisation', () => {
  test('an owner of a hosted organisation deletes it and everything in it', async () => {
    const { owner, organizationId } = await withContributions(hosted);

    assert.equal(
      (await owner('POST', '/api/auth/organization/delete', { organizationId })).statusCode,
      200,
    );
    for (const table of [organisations, planningSessions, retrospectives, refinements]) {
      assert.equal(await db.$count(table), 0);
    }
    assert.equal(await db.$count(users), 2);
  });

  test('a member cannot delete it', async () => {
    const { member, organizationId } = await withContributions(hosted);
    assert.equal(
      (await member('POST', '/api/auth/organization/delete', { organizationId })).statusCode,
      403,
    );
    assert.equal(await db.$count(organisations), 1);
  });

  test('a self-hosted install cannot delete its organisation', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const organizationId = await theOrganisation();
    assert.equal(
      (await owner('POST', '/api/auth/organization/delete', { organizationId })).statusCode,
      404,
    );
    assert.equal(await db.$count(organisations), 1);
  });
});

describe('what the account page is told', () => {
  test('shows where they belong and what they may do there', async () => {
    const { owner, member } = await organisationWithMember(hosted);
    const organizationId = await theOrganisation();

    assert.deepEqual((await owner('GET', '/api/account')).json(), {
      hasPassword: true,
      organisations: [
        {
          organizationId,
          name: 'Acme',
          role: 'owner',
          canLeave: false,
          blocksDeletion: true,
          canDelete: true,
        },
      ],
    });
    const [membership] = (await member('GET', '/api/account')).json().organisations;
    assert.deepEqual(
      [membership.role, membership.canLeave, membership.blocksDeletion, membership.canDelete],
      ['member', true, false, false],
    );
  });

  test('self-hosted installs are never offered organisation deletion', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    assert.equal((await owner('GET', '/api/account')).json().organisations[0].canDelete, false);
  });

  test('someone who is not signed in is turned away', async () => {
    assert.equal((await visitor(hosted)('GET', '/api/account')).statusCode, 401);
    assert.equal((await visitor(hosted)('GET', '/api/account/export')).statusCode, 401);
  });
});

describe('someone with no organisation', () => {
  test('can see their account, export their data and delete it', async () => {
    const person = visitor(hosted);
    assert.equal((await signUp(person, 'nobody@example.com')).statusCode, 200);
    assert.equal(await activeOrganisation(person), null);

    const account = (await person('GET', '/api/account')).json();
    assert.equal(account.hasPassword, true);
    assert.deepEqual(account.organisations, []);

    const exported = await person('GET', '/api/account/export');
    assert.equal(exported.statusCode, 200);
    assert.equal(exported.json().account.email, 'nobody@example.com');
    assert.deepEqual(exported.json().memberships, []);

    assert.equal((await deleteAccount(person)).statusCode, 200);
    assert.equal((await person('GET', '/api/account')).statusCode, 401);
    assert.ok(!(await everything()).includes('nobody@example.com'));
  });
});

describe('exporting my data', () => {
  test('is a JSON download of what they wrote and voted, and nobody else’s', async () => {
    const { member } = await withContributions(selfHosted);

    const response = await member('GET', '/api/account/export');
    assert.equal(response.statusCode, 200);
    assert.match(String(response.headers['content-disposition']), /attachment/);
    const data = response.json();

    assert.equal(data.account.email, 'member@example.com');
    assert.equal(data.account.name, 'Zelda Quill');
    assert.deepEqual(data.memberships.map((entry: { organisation: string; role: string }) => [entry.organisation, entry.role]), [['Acme', 'member']]);
    assert.deepEqual(data.signInMethods.map((entry: { method: string }) => entry.method), ['credential']);
    assert.deepEqual(data.planningVotes.map((vote: { vote: string }) => vote.vote), ['8']);
    assert.deepEqual(data.refinementAnswers.map((answer: { answer: string }) => answer.answer), ['no']);
    assert.deepEqual(data.retrospectiveCards.map((card: { text: string }) => card.text), ['Zelda wrote this']);
    assert.deepEqual(data.retrospectiveVotes.map((vote: { votes: number }) => vote.votes), [2]);
    assert.deepEqual(data.actionItems.map((item: { title: string }) => item.title), ['Fix CI']);
    // Never the password hash, and nothing of the owner's.
    const text = response.body;
    assert.ok(!text.includes('Owner wrote this'));
    assert.ok(!text.includes('owner@example.com'));
    assert.ok(!/scrypt|\$argon|password/i.test(text.replace(/"method": "credential"/, '')));
  });
});
