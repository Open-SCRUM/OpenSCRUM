// Runs on a real PostgreSQL server (testing-postgres.ts): servers running the
// retention job at once take its advisory lock on database connections of their
// own. PGlite has only the one connection.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  activeOrganisation,
  createOrganisation,
  db,
  hosted,
  organisationWithMember,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing-postgres.ts';

// Test files reach the server only through the testing module, which switches to
// the test database first. Importing these statically would read the
// configuration before that.
const { createJobs } = await import('./jobs.ts');
const { retentionJob, runRetention } = await import('./retention.ts');

const retention = '/api/retention';

/** The columns holding when something happened, for each table that meetings are made of. */
const times: Record<string, string[]> = {
  planning_sessions: ['created_at', 'archived_at'],
  planning_stories: ['created_at', 'revealed_at', 'refreshed_at', 'estimate_sent_at'],
  planning_guests: ['created_at'],
  retrospectives: ['created_at'],
  retrospective_cards: ['created_at'],
  retrospective_groups: ['created_at'],
  retrospective_actions: ['created_at', 'done_at'],
  refinements: ['created_at'],
  refinement_stories: ['created_at', 'revealed_at', 'refreshed_at', 'planned_at'],
  refinement_criteria: ['created_at'],
  health_checks: ['created_at', 'revealed_at'],
  health_check_actions: ['created_at', 'done_at'],
  retrospective_guests: ['created_at'],
  refinement_guests: ['created_at'],
  health_check_guests: ['created_at'],
};

/** Makes everything that exists now `days` days older. */
async function ageEverything(days: number) {
  for (const [table, columns] of Object.entries(times)) {
    for (const column of columns) {
      await db.execute(
        sql.raw(`update ${table} set ${column} = ${column} - interval '${days} days'`),
      );
    }
  }
}

const count = async (table: string, organizationId: string) =>
  (
    await db.execute(
      sql.raw(`select count(*)::int as count from ${table} where organization_id = '${organizationId}'`),
    )
  )[0]!.count as number;

/** Turns the setting on for whoever `call` is signed in as. */
const turnOn = (call: Visitor, days: number, keepSkeleton: boolean) =>
  call('PUT', retention, { enabled: true, days, keepSkeleton });

/** An organisation with an owner, each of the three kinds of meeting and a vote on each. */
async function organisationWithMeetings(email: string, name: string) {
  const owner = visitor(hosted);
  await signUp(owner, email);
  await createOrganisation(owner, name);
  const organizationId = await activeOrganisation(owner);
  const userId = (await owner('GET', '/api/auth/get-session')).json().user.id as string;

  const planning = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json().id;
  const planned = `/api/planning/sessions/${planning}`;
  await owner('POST', `${planned}/stories`, { title: 'Estimated story', description: 'Secret detail' });
  await owner('POST', `${planned}/vote`, { value: '5' });
  await owner('POST', `${planned}/reveal`);
  await owner('POST', `${planned}/estimate`, { value: '5' });
  await owner('POST', `${planned}/stories`, { title: 'Story with no estimate' });

  const retro = (await owner('POST', '/api/retrospectives', { name: 'Retro 12' })).json().id;
  await owner('POST', `/api/retrospectives/${retro}/cards`, { column: 'went-well', text: 'Candid' });
  // Action items can only be added in the last step, so they are put straight in.
  // It is done: an open one would be kept for the team's action list.
  await db.execute(sql`insert into retrospective_actions (organization_id, retrospective_id, title, done_at)
    values (${organizationId}, ${retro}, 'Done thing', now())`);
  await db.execute(sql`insert into retrospective_votes
    (organization_id, retrospective_id, user_id, target_id, count)
    values (${organizationId}, ${retro}, ${userId}, gen_random_uuid(), 1)`);

  const refinement = (await owner('POST', '/api/refinements', { name: 'Refine 12' })).json().id;
  await owner('POST', `/api/refinements/${refinement}/stories`, {
    title: 'Needs detail',
    description: 'Copied from the tracker',
  });

  return { owner, organizationId: organizationId as string, retro: retro as string };
}

const meetings = (organizationId: string) =>
  Promise.all(
    ['planning_sessions', 'retrospectives', 'refinements'].map((table) => count(table, organizationId)),
  );

describe('retention setting', () => {
  test('is off by default, and owners and admins can change it', async () => {
    const { owner } = await organisationWithMeetings('owner@example.com', 'Acme');

    const initial = (await owner('GET', retention)).json();
    assert.equal(initial.enabled, false);
    assert.equal(initial.days, 90);
    assert.equal(initial.keepSkeleton, false);

    assert.equal((await turnOn(owner, 30, true)).statusCode, 204);
    const saved = (await owner('GET', retention)).json();
    assert.deepEqual([saved.enabled, saved.days, saved.keepSkeleton], [true, 30, true]);
  });

  test('cannot be less than 7 days, or anything but a whole number', async () => {
    const { owner } = await organisationWithMeetings('owner@example.com', 'Acme');
    for (const days of [6, 0, -1, 30.5]) {
      assert.equal((await turnOn(owner, days, false)).statusCode, 400);
    }
    assert.equal((await turnOn(owner, 7, false)).statusCode, 204);
  });

  test('is closed to members, and to anyone not signed in', async () => {
    const { member } = await organisationWithMember(hosted);
    assert.equal((await member('GET', retention)).statusCode, 403);
    assert.equal((await member('GET', `${retention}/preview?days=30&keepSkeleton=false`)).statusCode, 403);
    assert.equal((await turnOn(member, 30, false)).statusCode, 403);
    assert.equal((await visitor(hosted)('GET', retention)).statusCode, 401);
  });

  test('says how many meetings a setting would delete before it is saved', async () => {
    const { owner } = await organisationWithMeetings('owner@example.com', 'Acme');
    await ageEverything(40);

    const preview = async (days: number) =>
      (await owner('GET', `${retention}/preview?days=${days}&keepSkeleton=false`)).json().count;
    assert.equal(await preview(30), 3);
    assert.equal(await preview(90), 0);
    assert.equal((await owner('GET', `${retention}/preview?days=3&keepSkeleton=false`)).statusCode, 400);
    // Asking changes nothing.
    assert.equal((await owner('GET', retention)).json().enabled, false);
  });
});

describe('deleting old meetings', () => {
  test('deletes meetings not changed for longer than the period, with everything in them', async () => {
    const { owner, organizationId } = await organisationWithMeetings('owner@example.com', 'Acme');
    await ageEverything(100);
    // Something newer, which must stay.
    await owner('POST', '/api/planning/sessions', { name: 'Sprint 13' });
    await turnOn(owner, 90, false);

    await runRetention();

    assert.deepEqual(await meetings(organizationId), [1, 0, 0]);
    for (const table of [
      'planning_stories',
      'planning_votes',
      'retrospective_cards',
      'retrospective_actions',
      'retrospective_votes',
      'refinement_stories',
    ]) {
      assert.equal(await count(table, organizationId), 0, table);
    }
  });

  test('keeps a meeting that is old but was changed recently', async () => {
    const { owner, organizationId, retro } = await organisationWithMeetings('owner@example.com', 'Acme');
    await ageEverything(100);
    // A card added today makes the retrospective a recent one.
    await owner('POST', `/api/retrospectives/${retro}/cards`, { column: 'to-improve', text: 'New' });
    await turnOn(owner, 90, false);

    await runRetention();

    assert.deepEqual(await meetings(organizationId), [0, 1, 0]);
    assert.equal(await count('retrospective_cards', organizationId), 2);
  });

  test('keeps everything while the setting is off', async () => {
    const { owner, organizationId } = await organisationWithMeetings('owner@example.com', 'Acme');
    await ageEverything(1000);
    await owner('PUT', retention, { enabled: false, days: 30, keepSkeleton: false });

    await runRetention();

    assert.deepEqual(await meetings(organizationId), [1, 1, 1]);
  });

  test("one organisation's setting never touches another's meetings", async () => {
    const first = await organisationWithMeetings('first@example.com', 'First');
    const second = await organisationWithMeetings('second@example.com', 'Second');
    await ageEverything(100);
    await turnOn(first.owner, 30, false);

    await runRetention();

    assert.deepEqual(await meetings(first.organizationId), [0, 0, 0]);
    assert.deepEqual(await meetings(second.organizationId), [1, 1, 1]);
    assert.equal(await count('planning_stories', second.organizationId), 2);
    assert.equal(await count('retrospective_cards', second.organizationId), 1);
  });

  test("a setting in one organisation does not read as another's", async () => {
    const first = await organisationWithMeetings('first@example.com', 'First');
    const second = await organisationWithMeetings('second@example.com', 'Second');
    await turnOn(first.owner, 30, true);

    const other = (await second.owner('GET', retention)).json();
    assert.deepEqual([other.enabled, other.days, other.keepSkeleton], [false, 90, false]);
  });

  test('runs as the retention job, and only once when two servers try at once', async () => {
    const { owner, organizationId } = await organisationWithMeetings('owner@example.com', 'Acme');
    await ageEverything(100);
    await turnOn(owner, 30, false);
    const servers = [createJobs(), createJobs()];
    for (const server of servers) server.register(retentionJob);

    const results = await Promise.all(servers.map((server) => server.runNow('retention')));

    assert.ok(results.includes('ran'));
    assert.deepEqual(await meetings(organizationId), [0, 0, 0]);
  });
});

describe('scheduled meetings', () => {
  for (const keepSkeleton of [false, true]) {
    test(`one that is over goes after the period, one still to come or paused stays${keepSkeleton ? ', keeping a skeleton' : ''}`, async () => {
      const { owner, organizationId } = await organisationWithMeetings('owner@example.com', 'Acme');
      const series = async (name: string, next: string | null, paused: boolean) =>
        (
          await db.execute<{ id: string }>(sql`insert into recurring_meetings
            (organization_id, kind, name, settings, starts_at, next_at, time_zone, repeat_weeks, paused_at)
            values (${organizationId}, 'retrospective', ${name},
              ${JSON.stringify({ kind: 'retrospective', columns: [], votesPerPerson: 3, facilitated: false, icebreaker: false })}::jsonb,
              now() - interval '100 days', ${next}::timestamptz, 'UTC', ${next ? 2 : null},
              ${paused ? sql`now()` : null})
            returning id`)
        )[0]!.id;
      const over = await series('Once, long ago', null, false);
      const coming = await series('Every two weeks', new Date(Date.now() + 86_400_000).toISOString(), false);
      const paused = await series('Paused', new Date(Date.now() - 86_400_000).toISOString(), true);
      // One that is over, but recently: within the period.
      const recent = (
        await db.execute<{ id: string }>(sql`insert into recurring_meetings
          (organization_id, kind, name, settings, starts_at, time_zone)
          values (${organizationId}, 'retrospective', 'Once, last week',
            ${JSON.stringify({ kind: 'retrospective', columns: [], votesPerPerson: 3, facilitated: false, icebreaker: false })}::jsonb,
            now() - interval '7 days', 'UTC')
          returning id`)
      )[0]!.id;
      await turnOn(owner, 90, keepSkeleton);

      await runRetention();

      const left = (await db.execute<{ id: string }>(
        sql`select id::text as id from recurring_meetings where organization_id = ${organizationId}`,
      )).map((row) => row.id);
      assert.deepEqual(left.sort(), [coming, paused, recent].sort());
      assert.equal(left.includes(over), false);
    });
  }
});

describe('keeping a skeleton', () => {
  test("keeps each meeting's name and date, and the agreed estimates, and nothing else", async () => {
    const { owner, organizationId } = await organisationWithMeetings('owner@example.com', 'Acme');
    // Watching without voting says who took part too.
    const [planning] = await db.execute(sql`select id from planning_sessions`);
    await owner('POST', `/api/planning/sessions/${planning!.id}/role`, { role: 'observer' });
    assert.equal(await count('planning_observers', organizationId), 1);
    await ageEverything(100);
    await turnOn(owner, 90, true);

    await runRetention();

    assert.deepEqual(await meetings(organizationId), [1, 1, 1]);
    assert.equal(await count('planning_observers', organizationId), 0);
    const { getOrgCrypto } = await import('./org-crypto.ts');
    const { planningSessionsCodec, refinementsCodec, retrospectivesCodec } = await import('./org-codecs.ts');
    const orgCrypto = await getOrgCrypto(organizationId);
    const [session] = await db.execute<{
      name: string;
      created_at: Date;
      guest_link: string | null;
      created_by: string | null;
    }>(sql`select name, created_at, guest_link, created_by from planning_sessions`);
    assert.equal(planningSessionsCodec.decrypt(orgCrypto, { name: session!.name }).name, 'Sprint 12');
    assert.ok(session!.created_at);
    assert.equal(session!.created_by, null);
    // The story with an estimate stays, without its words; the other goes.
    const stories = await db.execute(
      sql`select title, estimate, description from planning_stories`,
    );
    assert.deepEqual(stories.map((story) => [story.title, story.estimate, story.description]), [
      ['', '5', null],
    ]);
    assert.equal(await count('planning_votes', organizationId), 0);
    // Cards, votes and actions of the retrospective, and the refinement's stories, are gone.
    for (const table of [
      'retrospective_cards',
      'retrospective_actions',
      'retrospective_votes',
      'refinement_stories',
    ]) {
      assert.equal(await count(table, organizationId), 0, table);
    }
    const [retro] = await db.execute<{ name: string }>(sql`select name from retrospectives`);
    assert.equal(retrospectivesCodec.decrypt(orgCrypto, { name: retro!.name }).name, 'Retro 12');
    const [refinement] = await db.execute<{ name: string }>(sql`select name from refinements`);
    assert.equal(refinementsCodec.decrypt(orgCrypto, { name: refinement!.name }).name, 'Refine 12');
  });

  test('does the same again harmlessly, and deleting later removes the skeletons', async () => {
    const { owner, organizationId } = await organisationWithMeetings('owner@example.com', 'Acme');
    await ageEverything(100);
    await turnOn(owner, 90, true);
    await runRetention();

    const preview = `${retention}/preview?days=90&keepSkeleton=true`;
    assert.equal((await owner('GET', preview)).json().count, 0);
    await runRetention();
    assert.deepEqual(await meetings(organizationId), [1, 1, 1]);

    await turnOn(owner, 90, false);
    await runRetention();
    assert.deepEqual(await meetings(organizationId), [0, 0, 0]);
  });

  test("keeps another organisation's meetings whole", async () => {
    const first = await organisationWithMeetings('first@example.com', 'First');
    const second = await organisationWithMeetings('second@example.com', 'Second');
    await ageEverything(100);
    await turnOn(first.owner, 30, true);

    await runRetention();

    assert.equal(await count('planning_stories', second.organizationId), 2);
    assert.equal(await count('retrospective_cards', second.organizationId), 1);
    assert.equal(await count('refinement_stories', second.organizationId), 1);
  });
});

describe('open action items', () => {
  // An open item is on its team's action list until it is done or dropped,
  // however many meetings pass, so retention keeps it, and its meeting with it.

  /** An old retrospective with one open, one done and one dropped action item. */
  async function oldRetrospective() {
    const { owner, organizationId, retro } = await organisationWithMeetings('owner@example.com', 'Acme');
    await db.execute(sql`insert into retrospective_actions (organization_id, retrospective_id, title)
      values (${organizationId}, ${retro}, 'Open thing')`);
    await db.execute(sql`insert into retrospective_actions
      (organization_id, retrospective_id, title, done_at, dropped_at)
      values (${organizationId}, ${retro}, 'Dropped thing', now(), now())`);
    await ageEverything(100);
    return { owner, organizationId, retro };
  }

  for (const keepSkeleton of [false, true]) {
    test(`are kept however old, without the rest of the retrospective (skeleton: ${keepSkeleton})`, async () => {
      const { owner, organizationId, retro } = await oldRetrospective();
      await turnOn(owner, 90, keepSkeleton);

      await runRetention();
      // A later run, with nothing newer in the team, keeps it just the same.
      await ageEverything(100);
      await runRetention();

      const [kept] = await db.execute(sql`select id::text from retrospectives where id = ${retro}`);
      assert.ok(kept, 'the old retrospective is kept for its open action item');
      const titles = await db.execute(sql`select title from retrospective_actions`);
      assert.deepEqual(titles.map((row) => row.title), ['Open thing']);
      assert.equal(await count('retrospective_cards', organizationId), 0);
      assert.equal(await count('retrospective_votes', organizationId), 0);
    });
  }

  test('go with the retrospective once they are done or dropped', async () => {
    const { owner, organizationId } = await oldRetrospective();
    await turnOn(owner, 90, false);
    await runRetention();
    await db.execute(sql`update retrospective_actions set done_at = now(), dropped_at = now()`);
    await ageEverything(100);

    await runRetention();

    assert.equal(await count('retrospectives', organizationId), 0);
    assert.equal(await count('retrospective_actions', organizationId), 0);
  });

  test("a health check's are kept the same way, without its areas, votes and guests", async () => {
    const { owner, organizationId } = await organisationWithMeetings('owner@example.com', 'Acme');
    const id = (await owner('POST', '/api/health-checks', { name: 'Old check' })).json().id as string;
    const [area] = await db.execute(sql`select id::text from health_check_areas where health_check_id = ${id} limit 1`);
    await db.execute(sql`insert into health_check_actions (organization_id, health_check_id, area_id, title, done_at)
      values (${organizationId}, ${id}, ${area!.id}, 'Open check item', null),
        (${organizationId}, ${id}, ${area!.id}, 'Done check item', now())`);
    await ageEverything(100);
    await turnOn(owner, 90, false);

    await runRetention();

    assert.equal(await count('health_checks', organizationId), 1);
    assert.equal(await count('health_check_areas', organizationId), 0);
    const items = await db.execute(sql`select title, area_id from health_check_actions`);
    assert.deepEqual(items.map((row) => [row.title, row.area_id]), [['Open check item', null]]);

    // Once it is done, the health check goes with it.
    await db.execute(sql`update health_check_actions set done_at = now()`);
    await ageEverything(100);
    await runRetention();
    assert.equal(await count('health_checks', organizationId), 0);
  });
});

describe('guests of retrospectives, refinement meetings and health checks', () => {
  const bases = {
    retrospective: '/api/retrospectives',
    refinement: '/api/refinements',
    'health-check': '/api/health-checks',
  } as const;
  type Kind = keyof typeof bases;
  /** Each kind's meetings and its guests. */
  const tables: Record<Kind, [string, string]> = {
    retrospective: ['retrospectives', 'retrospective_guests'],
    refinement: ['refinements', 'refinement_guests'],
    'health-check': ['health_checks', 'health_check_guests'],
  };

  /** Starts a meeting of `kind` and turns its guest link on: with no end, or for `expiresInDays`. */
  async function linked(owner: Visitor, kind: Kind, expiresInDays?: number) {
    const id = (await owner('POST', bases[kind], { name: `Old ${kind}` })).json().id as string;
    await owner('POST', `${bases[kind]}/${id}/guest-link`, expiresInDays ? { expiresInDays } : {});
    const link = (await owner('GET', `${bases[kind]}/${id}`)).json().guestLink as string;
    return { kind, id, link };
  }

  /** Joins by `link` as a guest of its own. */
  async function join(link: string) {
    const guest = visitor(hosted);
    assert.equal((await guest('POST', `/api/guest/links/${link}/join`, { name: 'Gwen' })).statusCode, 200);
    return guest;
  }

  const kinds = Object.keys(bases) as Kind[];

  test('a meeting kept as a skeleton keeps no guests, and no link anyone can join by', async () => {
    const { owner, organizationId } = await organisationWithMeetings('owner@example.com', 'Acme');
    const joined = [];
    for (const kind of kinds) {
      // One link that would work for a month, and two that would never end.
      const meeting = await linked(owner, kind, kind === 'health-check' ? 30 : undefined);
      joined.push({ ...meeting, guest: await join(meeting.link) });
    }
    await ageEverything(100);
    await turnOn(owner, 90, true);

    await runRetention();

    const { getOrgCrypto } = await import('./org-crypto.ts');
    const { healthChecksCodec, refinementsCodec, retrospectivesCodec } = await import('./org-codecs.ts');
    const orgCrypto = await getOrgCrypto(organizationId);
    const codecs = {
      retrospective: retrospectivesCodec,
      refinement: refinementsCodec,
      'health-check': healthChecksCodec,
    } as const;
    for (const { kind, id, link, guest } of joined) {
      const [meetingTable, guestTable] = tables[kind];
      assert.equal(await count(guestTable, organizationId), 0, guestTable);
      const [row] = await db.execute<{
        name: string;
        guest_link: string | null;
        guest_link_expires_at: Date | null;
      }>(sql.raw(`select name, guest_link, guest_link_expires_at from ${meetingTable} where id = '${id}'`));
      assert.deepEqual(
        { ...row, name: codecs[kind].decrypt(orgCrypto, { name: row!.name }).name },
        { name: `Old ${kind}`, guest_link: null, guest_link_expires_at: null },
        kind,
      );
      assert.equal((await visitor(hosted)('POST', `/api/guest/links/${link}/join`, { name: 'Late' })).statusCode, 404);
      assert.equal((await guest('GET', `${bases[kind]}/${id}`)).statusCode, 401, kind);
    }
  });

  test('deleting an old meeting takes its guests with it', async () => {
    const { owner, organizationId } = await organisationWithMeetings('owner@example.com', 'Acme');
    for (const kind of kinds) await join((await linked(owner, kind)).link);
    await ageEverything(100);
    await turnOn(owner, 90, false);

    await runRetention();

    for (const kind of kinds) {
      const [meetingTable, guestTable] = tables[kind];
      assert.equal(await count(meetingTable, organizationId), 0, meetingTable);
      assert.equal(await count(guestTable, organizationId), 0, guestTable);
    }
  });

  test('a guest joining counts as a change', async () => {
    const { owner, organizationId } = await organisationWithMeetings('owner@example.com', 'Acme');
    const meetings = [];
    for (const kind of kinds) meetings.push(await linked(owner, kind));
    await ageEverything(100);
    // Old meetings, which a guest joins today.
    for (const { link } of meetings) await join(link);
    await turnOn(owner, 90, false);

    await runRetention();

    for (const { kind, id } of meetings) {
      const [meetingTable, guestTable] = tables[kind];
      const [kept] = await db.execute(sql.raw(`select id from ${meetingTable} where id = '${id}'`));
      assert.ok(kept, `the ${kind} a guest just joined is kept`);
      assert.equal(await count(guestTable, organizationId), 1, guestTable);
    }
  });

  test('a retrospective kept for its open action items loses its guests and its link', async () => {
    const { owner, organizationId, retro } = await organisationWithMeetings('owner@example.com', 'Acme');
    await db.execute(sql`insert into retrospective_actions (organization_id, retrospective_id, title)
      values (${organizationId}, ${retro}, 'Open thing')`);
    await owner('POST', `/api/retrospectives/${retro}/guest-link`);
    const link = (await owner('GET', `/api/retrospectives/${retro}`)).json().guestLink as string;
    const guest = await join(link);
    await ageEverything(100);
    await owner('POST', '/api/retrospectives', { name: 'Retro 13' });
    await turnOn(owner, 90, false);

    await runRetention();

    const [kept] = await db.execute(
      sql`select guest_link, guest_link_expires_at from retrospectives where id = ${retro}`,
    );
    assert.deepEqual(kept, { guest_link: null, guest_link_expires_at: null });
    assert.equal(await count('retrospective_guests', organizationId), 0);
    assert.equal((await visitor(hosted)('POST', `/api/guest/links/${link}/join`, { name: 'Late' })).statusCode, 404);
    assert.equal((await guest('GET', `/api/retrospectives/${retro}`)).statusCode, 401);
  });
});
