import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  averageVelocity,
  calculateCapacity,
  sprintFit,
  workingDaysBetween,
  type CapacityState,
} from '@openscrum/shared';
import {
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

const { runRetention } = await import('./retention.ts');

// Monday 5 to Friday 16 January 2026: two working weeks.
const SPRINT = { kind: 'dates', startDate: '2026-01-05', endDate: '2026-01-16' } as const;

const userIdOf = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json().user.id as string;

async function createTeam(call: Visitor, name: string) {
  const response = await call('POST', '/api/teams', { name });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().id as string;
}

const addToTeam = (call: Visitor, teamId: string, userId: string, role = 'member') =>
  call('PUT', `/api/teams/${teamId}/members/${userId}`, { role });

/** Opens the plan for a team (or the whole organisation, with null) and a sprint, and gives it back. */
async function open(call: Visitor, teamId: string | null, sprint: object = SPRINT) {
  const response = await call('POST', '/api/capacity/plans', { teamId, sprint });
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as CapacityState;
}

const planOf = async (call: Visitor, id: string) =>
  (await call('GET', `/api/capacity/plans/${id}`)).json() as CapacityState;

const away = (call: Visitor, planId: string, userId: string, daysAway: number, percent = 100) =>
  call('PUT', `/api/capacity/plans/${planId}/people/${userId}`, { daysAway, percent });

const rowOf = (state: CapacityState, name: string) => state.people.find((person) => person.name === name)!;

describe('working days', () => {
  test('are Monday to Friday, counting both ends', () => {
    assert.equal(workingDaysBetween('2026-01-05', '2026-01-16'), 10);
    assert.equal(workingDaysBetween('2026-01-05', '2026-01-05'), 1);
    // Friday to the Monday after: the weekend does not count.
    assert.equal(workingDaysBetween('2026-01-09', '2026-01-12'), 2);
    // A weekend alone has none.
    assert.equal(workingDaysBetween('2026-01-10', '2026-01-11'), 0);
    // Across a month and a year, and a leap day.
    assert.equal(workingDaysBetween('2025-12-29', '2026-01-02'), 5);
    assert.equal(workingDaysBetween('2028-02-28', '2028-03-01'), 3);
    // An end before the start is nothing.
    assert.equal(workingDaysBetween('2026-01-16', '2026-01-05'), 0);
  });
});

describe('the capacity calculation', () => {
  const people = (daysAway: number[], percent = 100) => daysAway.map((days) => ({ daysAway: days, percent }));

  test('scales velocity by the person-days that are available, and says how', () => {
    // Four people for ten days is 40 person-days, and 6 of them are away.
    const result = calculateCapacity({ workingDays: 10, people: people([3, 2, 1, 0]), velocity: 30 });
    assert.equal(result.fullDays, 40);
    assert.equal(result.availableDays, 34);
    assert.equal(result.percent, 85);
    assert.equal(result.points, 25.5);
    assert.equal(result.explanation, '34 of 40 person-days available → 85% of 30 points = 25.5 points');
  });

  test('counts a part-time person for the part of their time that is on the team', () => {
    // One person full time and one at half: 10 + 5 of 20 person-days.
    const result = calculateCapacity({
      workingDays: 10,
      people: [
        { daysAway: 0, percent: 100 },
        { daysAway: 0, percent: 50 },
      ],
      velocity: 20,
    });
    assert.equal(result.availableDays, 15);
    assert.equal(result.points, 15);
    assert.equal(result.explanation, '15 of 20 person-days available → 75% of 20 points = 15 points');

    // Days away come off first, then the share: half of 6 days is 3.
    const away = calculateCapacity({ workingDays: 10, people: [{ daysAway: 4, percent: 50 }], velocity: 10 });
    assert.equal(away.availableDays, 3);
    assert.equal(away.points, 3);
  });

  test('half days count, and more days away than there are working days is just everything', () => {
    const half = calculateCapacity({ workingDays: 10, people: people([0.5, 0]), velocity: 20 });
    assert.equal(half.availableDays, 19.5);
    assert.equal(half.points, 19.5);
    assert.match(half.explanation, /^19\.5 of 20 person-days available → 97\.5% of 20 points = 19\.5 points$/);

    const gone = calculateCapacity({ workingDays: 5, people: people([30]), velocity: 20 });
    assert.equal(gone.availableDays, 0);
  });

  test('nobody being available is no capacity, not an error', () => {
    const result = calculateCapacity({ workingDays: 10, people: people([10, 12]), velocity: 30 });
    assert.equal(result.availableDays, 0);
    assert.equal(result.percent, 0);
    assert.equal(result.points, 0);
    assert.equal(result.explanation, '0 of 20 person-days available → 0% of 30 points = 0 points');
    // Nobody working on this team at all.
    assert.equal(calculateCapacity({ workingDays: 10, people: people([0, 0], 0), velocity: 30 }).points, 0);
  });

  test('without a velocity there are person-days but no points', () => {
    const result = calculateCapacity({ workingDays: 10, people: people([3, 2, 1, 0]), velocity: null });
    assert.equal(result.points, null);
    assert.equal(result.percent, 85);
    assert.equal(
      result.explanation,
      '34 of 40 person-days available (85%). Add a velocity to see what that comes to in points.',
    );
    // A velocity of nothing is a velocity, and gives no capacity.
    assert.equal(calculateCapacity({ workingDays: 10, people: people([0]), velocity: 0 }).points, 0);
  });

  test('says so when there is nobody in the team, or no working days', () => {
    const nobody = calculateCapacity({ workingDays: 10, people: [], velocity: 30 });
    assert.equal(nobody.points, null);
    assert.match(nobody.explanation, /Nobody is in this team yet/);
    const none = calculateCapacity({ workingDays: 0, people: people([0]), velocity: 30 });
    assert.equal(none.points, null);
    assert.match(none.explanation, /no working days/);
  });

  test('a single point is not points', () => {
    const result = calculateCapacity({ workingDays: 10, people: people([0]), velocity: 1 });
    assert.equal(result.explanation, '10 of 10 person-days available → 100% of 1 point = 1 point');
  });

  test('velocity is the average of the sprints that are known', () => {
    assert.equal(averageVelocity([8, 13, 2]), 7.7);
    assert.equal(averageVelocity([8, null, 2]), 5);
    assert.equal(averageVelocity([null, null]), null);
    assert.equal(averageVelocity([]), null);
    assert.equal(averageVelocity([0, 0]), 0);
  });

  test('the points in a sprint are set against capacity, as over or room', () => {
    assert.deepEqual(sprintFit(25.5, 29.5), {
      state: 'over',
      difference: 4,
      explanation: 'Over by 4 points: 29.5 in the sprint against a capacity of 25.5.',
    });
    assert.deepEqual(sprintFit(25, 19), {
      state: 'room',
      difference: 6,
      explanation: 'Room for 6 points: 19 in the sprint against a capacity of 25.',
    });
    assert.equal(sprintFit(25, 25).state, 'full');
    assert.equal(sprintFit(1, 0).explanation, 'Room for 1 point: 0 in the sprint against a capacity of 1.');
    const unknown = sprintFit(null, 12);
    assert.equal(unknown.state, 'unknown');
    assert.equal(unknown.explanation, '12 points in the sprint.');
  });
});

describe('a capacity plan with no tracker', () => {
  test('lists the team, everyone at 100% with no days away, and the working days of the dates', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, 'Web');
    await addToTeam(owner, team, await userIdOf(owner));
    await addToTeam(owner, team, await userIdOf(member));

    const plan = await open(member, team);
    assert.equal(plan.teamName, 'Web');
    assert.equal(plan.kind, 'dates');
    assert.equal(plan.name, '2026-01-05 to 2026-01-16');
    assert.equal(plan.workingDays, 10);
    assert.deepEqual(
      plan.people.map(({ name, daysAway, percent }) => ({ name, daysAway, percent })),
      [
        { name: 'member', daysAway: 0, percent: 100 },
        { name: 'owner', daysAway: 0, percent: 100 },
      ],
    );
    assert.equal(plan.manualVelocity, null);
    assert.deepEqual(plan.added, []);
    assert.equal(plan.canAddStories, false);
  });

  test('people not in the team are not listed, and a team nobody is in has an empty plan', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, 'Empty');
    assert.deepEqual((await open(owner, team)).people, []);
  });

  test('saved per team per sprint: opening it again shows the same numbers, and another sprint or team is separate', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const web = await createTeam(owner, 'Web');
    const api = await createTeam(owner, 'API');
    for (const team of [web, api]) await addToTeam(owner, team, await userIdOf(member));
    const memberId = await userIdOf(member);

    const plan = await open(member, web);
    assert.equal((await away(member, plan.id, memberId, 3, 80)).statusCode, 204);
    assert.equal(
      (await member('PUT', `/api/capacity/plans/${plan.id}/settings`, {
        startDate: SPRINT.startDate,
        endDate: SPRINT.endDate,
        velocityOverrides: [],
        manualVelocity: 27.5,
      })).statusCode,
      204,
    );

    const again = await open(owner, web);
    assert.equal(again.id, plan.id);
    assert.deepEqual(
      { daysAway: rowOf(again, 'member').daysAway, percent: rowOf(again, 'member').percent },
      { daysAway: 3, percent: 80 },
    );
    assert.equal(again.manualVelocity, 27.5);

    // The same dates for another team, and other dates for this one, are other plans.
    const other = await open(member, api);
    assert.notEqual(other.id, plan.id);
    assert.equal(rowOf(other, 'member').daysAway, 0);
    const later = await open(member, web, { kind: 'dates', startDate: '2026-01-19', endDate: '2026-01-30' });
    assert.notEqual(later.id, plan.id);
    assert.equal(rowOf(later, 'member').daysAway, 0);

    // Recent plans of the team, newest change first.
    const recent = (await member('GET', `/api/capacity/plans?team=${web}`)).json() as { id: string }[];
    assert.deepEqual(recent.map((entry) => entry.id), [later.id, plan.id]);
  });

  test('the whole organisation has a plan of its own, with everyone in it', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const plan = await open(member, null);
    assert.equal(plan.teamId, null);
    assert.equal(plan.teamName, null);
    assert.deepEqual(plan.people.map((person) => person.name), ['member', 'owner']);
    // Everyone is in it, so anyone can fill in their own row and the velocity.
    assert.equal(plan.canEditSettings, true);
    assert.equal((await away(member, plan.id, await userIdOf(member), 1)).statusCode, 204);
    assert.equal(rowOf(await planOf(owner, plan.id), 'member').daysAway, 1);
    // It is not a team's plan.
    const team = await createTeam(owner, 'Web');
    assert.notEqual((await open(owner, team)).id, plan.id);
  });

  test('people change their own row; owners, admins and team admins change anyone\'s', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, 'Web');
    const ownerId = await userIdOf(owner);
    const memberId = await userIdOf(member);
    await addToTeam(owner, team, ownerId);
    await addToTeam(owner, team, memberId);
    const plan = await open(member, team);

    // A member of the team: their own row, and no other.
    const asMember = await planOf(member, plan.id);
    assert.deepEqual(asMember.people.map((person) => [person.name, person.canEdit]), [
      ['member', true],
      ['owner', false],
    ]);
    assert.equal((await away(member, plan.id, memberId, 2)).statusCode, 204);
    const refused = await away(member, plan.id, ownerId, 2);
    assert.equal(refused.statusCode, 403);
    assert.equal(rowOf(await planOf(owner, plan.id), 'owner').daysAway, 0);

    // Owners (and admins) change every row.
    assert.deepEqual((await planOf(owner, plan.id)).people.map((person) => person.canEdit), [true, true]);
    assert.equal((await away(owner, plan.id, memberId, 4, 50)).statusCode, 204);
    assert.deepEqual(
      { daysAway: rowOf(await planOf(member, plan.id), 'member').daysAway, percent: rowOf(await planOf(member, plan.id), 'member').percent },
      { daysAway: 4, percent: 50 },
    );

    // So does a team admin, but only in their own team.
    assert.equal((await addToTeam(owner, team, memberId, 'admin')).statusCode, 204);
    assert.equal((await away(member, plan.id, ownerId, 1)).statusCode, 204);
    assert.deepEqual((await planOf(member, plan.id)).people.map((person) => person.canEdit), [true, true]);
    const elsewhere = await createTeam(owner, 'Elsewhere');
    await addToTeam(owner, elsewhere, ownerId);
    const theirs = await open(owner, elsewhere);
    assert.equal(rowOf(await planOf(member, theirs.id), 'owner').canEdit, false);
    assert.equal((await away(member, theirs.id, ownerId, 1)).statusCode, 403);
  });

  test('someone outside the team can look but not change anything', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, 'Web');
    await addToTeam(owner, team, await userIdOf(owner));
    const plan = await open(owner, team);

    const seen = await planOf(member, plan.id);
    assert.equal(seen.canEditSettings, false);
    assert.deepEqual(seen.people.map((person) => person.canEdit), [false]);
    // They have no row to change, and cannot change anyone else's.
    assert.equal((await away(member, plan.id, await userIdOf(member), 1)).statusCode, 404);
    assert.equal((await away(member, plan.id, await userIdOf(owner), 1)).statusCode, 403);
    const settings = await member('PUT', `/api/capacity/plans/${plan.id}/settings`, {
      startDate: SPRINT.startDate,
      endDate: SPRINT.endDate,
      velocityOverrides: [],
      manualVelocity: 5,
    });
    assert.equal(settings.statusCode, 403);
    assert.equal((await planOf(owner, plan.id)).manualVelocity, null);
  });

  test('refuses what makes no sense', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, 'Web');
    const ownerId = await userIdOf(owner);
    await addToTeam(owner, team, ownerId);
    const plan = await open(owner, team);

    for (const body of [
      { daysAway: 0.25, percent: 100 },
      { daysAway: -1, percent: 100 },
      { daysAway: 1000, percent: 100 },
      { daysAway: 1, percent: 101 },
      { daysAway: 1, percent: -1 },
      { daysAway: 1, percent: 50.5 },
      { daysAway: '2', percent: 100 },
      {},
    ]) {
      assert.equal((await owner('PUT', `/api/capacity/plans/${plan.id}/people/${ownerId}`, body)).statusCode, 400, JSON.stringify(body));
    }
    assert.equal((await away(owner, plan.id, 'not-an-id', 1)).statusCode, 404);
    assert.equal((await away(owner, plan.id, '00000000-0000-4000-8000-000000000009', 1)).statusCode, 404);
    assert.equal((await owner('GET', '/api/capacity/plans/not-an-id')).statusCode, 404);

    for (const sprint of [
      { kind: 'dates', startDate: '2026-01-16', endDate: '2026-01-05' },
      { kind: 'dates', startDate: '2026-02-30', endDate: '2026-03-05' },
      { kind: 'dates', startDate: '2026-01-05', endDate: '2028-01-05' },
      { kind: 'dates', startDate: '2026-01-05' },
      { kind: 'sprint' },
    ]) {
      assert.equal((await owner('POST', '/api/capacity/plans', { teamId: team, sprint })).statusCode, 400, JSON.stringify(sprint));
    }
    // A made-up team.
    assert.equal(
      (await owner('POST', '/api/capacity/plans', { teamId: '00000000-0000-4000-8000-000000000009', sprint: SPRINT })).statusCode,
      400,
    );
    // Velocities are numbers of points, and a plan for typed-in dates keeps them.
    for (const settings of [
      { manualVelocity: -1 },
      { manualVelocity: 'lots' },
      { velocityOverrides: [1, 2, 3, 4] },
      { startDate: '2026-01-06', endDate: SPRINT.endDate },
    ]) {
      const response = await owner('PUT', `/api/capacity/plans/${plan.id}/settings`, {
        startDate: SPRINT.startDate,
        endDate: SPRINT.endDate,
        velocityOverrides: [],
        manualVelocity: null,
        ...settings,
      });
      assert.equal(response.statusCode, 400, JSON.stringify(settings));
    }
  });

  test('is live: whoever has it open sees the others\' changes as they are made', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, 'Web');
    await addToTeam(owner, team, await userIdOf(owner));
    await addToTeam(owner, team, await userIdOf(member));
    const plan = await open(owner, team);

    const watching = await owner.connect<CapacityState>(`/ws/capacity/${plan.id}`);
    const first = await watching.waitFor(() => true);
    assert.equal(rowOf(first, 'member').daysAway, 0);

    await away(member, plan.id, await userIdOf(member), 2, 60);
    const seen = await watching.waitFor((state) => rowOf(state, 'member').daysAway === 2);
    assert.equal(rowOf(seen, 'member').percent, 60);
    // What they receive is what they may change.
    assert.deepEqual(seen.people.map((person) => person.canEdit), [true, true]);

    await member('PUT', `/api/capacity/plans/${plan.id}/settings`, {
      startDate: SPRINT.startDate,
      endDate: SPRINT.endDate,
      velocityOverrides: [],
      manualVelocity: 31,
    });
    assert.equal((await watching.waitFor((state) => state.manualVelocity === 31)).manualVelocity, 31);
    watching.close();
  });

  test('is not shown to another organisation', async () => {
    const first = visitor(hosted);
    await signUp(first, 'first@example.com');
    await createOrganisation(first, 'Acme');
    const firstId = await userIdOf(first);
    const team = await createTeam(first, 'Web');
    await addToTeam(first, team, firstId);
    const plan = await open(first, team);

    const second = visitor(hosted);
    await signUp(second, 'second@example.com');
    await createOrganisation(second, 'Rival');

    assert.equal((await second('GET', `/api/capacity/plans/${plan.id}`)).statusCode, 404);
    assert.equal((await away(second, plan.id, firstId, 5)).statusCode, 404);
    assert.equal((await second('GET', `/api/capacity/plans/${plan.id}/tracker`)).statusCode, 404);
    assert.equal(
      (await second('PUT', `/api/capacity/plans/${plan.id}/settings`, {
        startDate: SPRINT.startDate,
        endDate: SPRINT.endDate,
        velocityOverrides: [],
        manualVelocity: 1,
      })).statusCode,
      404,
    );
    // Nor can their team be named, or their plans listed.
    assert.equal((await second('POST', '/api/capacity/plans', { teamId: team, sprint: SPRINT })).statusCode, 400);
    assert.equal((await second('GET', `/api/capacity/plans?team=${team}`)).statusCode, 400);
    assert.equal((await second('GET', `/api/capacity/trackers?team=${team}`)).statusCode, 400);
    assert.deepEqual((await second('GET', '/api/capacity/plans')).json(), []);
    await assert.rejects(second.connect(`/ws/capacity/${plan.id}`).then((socket) => socket.waitFor(() => true)));
    // Their own plan is not the other's, even for the same dates.
    const theirs = await open(second, null);
    assert.notEqual(theirs.id, plan.id);
    assert.equal(rowOf(await planOf(first, plan.id), 'first').daysAway, 0);
  });

  test('needs someone signed in', async () => {
    const nobody = visitor(selfHosted);
    assert.equal((await nobody('GET', '/api/capacity/plans')).statusCode, 401);
    assert.equal((await nobody('POST', '/api/capacity/plans', { teamId: null, sprint: SPRINT })).statusCode, 401);
  });

  test('has no tracker to read: nothing to choose from, and nothing from the tracker', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, 'Web');
    assert.deepEqual((await owner('GET', `/api/capacity/trackers?team=${team}`)).json(), []);
    assert.deepEqual((await owner('GET', '/api/capacity/trackers?team=organisation')).json(), []);
    assert.equal((await owner('GET', `/api/capacity/sprints?team=${team}&provider=linear`)).statusCode, 400);
    const plan = await open(owner, team);
    assert.deepEqual((await owner('GET', `/api/capacity/plans/${plan.id}/tracker`)).json(), { closed: [], inSprint: null });
    assert.equal((await owner('GET', `/api/capacity/plans/${plan.id}/sessions`)).statusCode, 400);
    // A sprint cannot be named for a team that has no default in a tracker.
    const sprint = { kind: 'tracker', provider: 'linear', sprintId: 'c', name: 'Cycle 1', startDate: null, endDate: null };
    assert.equal((await owner('POST', '/api/capacity/plans', { teamId: team, sprint })).statusCode, 400);
    assert.equal((await owner('POST', '/api/capacity/plans', { teamId: null, sprint })).statusCode, 400);
  });

  test('is deleted with its team', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, 'Web');
    const plan = await open(owner, team);
    await owner('DELETE', `/api/teams/${team}`);
    assert.equal((await owner('GET', `/api/capacity/plans/${plan.id}`)).statusCode, 404);
  });
});

describe('what happens to the plans when data goes', () => {
  test('data retention deletes the plans nobody has changed for longer than meetings are kept', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, 'Web');
    const ownerId = await userIdOf(owner);
    await addToTeam(owner, team, ownerId);
    const old = await open(owner, team);
    const recent = await open(owner, team, { kind: 'dates', startDate: '2026-01-19', endDate: '2026-01-30' });
    await away(owner, old.id, ownerId, 3);
    await away(owner, recent.id, ownerId, 2);
    await db.execute(sql`update capacity_plans set updated_at = now() - interval '30 days' where id = ${old.id}::uuid`);

    // Nothing is deleted until an owner turns it on.
    await runRetention();
    assert.equal((await owner('GET', `/api/capacity/plans/${old.id}`)).statusCode, 200);

    assert.equal((await owner('PUT', '/api/retention', { enabled: true, days: 7, keepSkeleton: true })).statusCode, 204);
    await runRetention();
    assert.equal((await owner('GET', `/api/capacity/plans/${old.id}`)).statusCode, 404);
    assert.equal((await owner('GET', `/api/capacity/plans/${recent.id}`)).statusCode, 200);
    const [left] = await db.execute(sql`select count(*)::int as n from capacity_availability`);
    assert.equal(left!.n, 1);
  });

  test('the export of a person\'s data includes the days away they gave', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, 'Web');
    const memberId = await userIdOf(member);
    await addToTeam(owner, team, memberId);
    const plan = await open(member, team);
    await away(member, plan.id, memberId, 2.5, 60);

    const exported = (await member('GET', '/api/account/export')).json();
    assert.deepEqual(exported.capacityDaysAway, [
      {
        organisation: 'Acme',
        plan: '2026-01-05 to 2026-01-16',
        startDate: '2026-01-05',
        endDate: '2026-01-16',
        daysAway: 2.5,
        percentOnTeam: 60,
      },
    ]);
    // Only their own.
    assert.deepEqual((await owner('GET', '/api/account/export')).json().capacityDaysAway, []);
  });

  test('deleting an account takes the days away with it, and leaves the plan to the team', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, 'Web');
    const ownerId = await userIdOf(owner);
    const memberId = await userIdOf(member);
    await addToTeam(owner, team, ownerId);
    await addToTeam(owner, team, memberId);
    const plan = await open(owner, team);
    await away(owner, plan.id, ownerId, 1);
    await away(owner, plan.id, memberId, 5);

    const deleted = await member('POST', '/api/auth/delete-user', { password: 'correct horse battery' });
    assert.equal(deleted.statusCode, 200, deleted.body);
    const rows = await db.execute(sql`select user_id::text as id from capacity_availability`);
    assert.deepEqual(rows.map((row) => row.id), [ownerId]);
    assert.deepEqual((await planOf(owner, plan.id)).people.map((person) => person.name), ['owner']);
  });
});
