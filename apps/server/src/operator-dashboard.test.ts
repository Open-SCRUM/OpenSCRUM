import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import {
  createOrganisation,
  db,
  hosted,
  organisationWithMember,
  selfHosted,
  signUp,
  sql,
  visitor,
} from './testing.ts';
import type { OperatorOrganisationSort } from '@openscrum/shared';

// Test files reach the server only through the testing module, which switches to
// the test database first. Importing these statically would read the
// configuration before that.
const schema = await import('./db/schema.ts');
const { config } = await import('./config.ts');
const {
  clearTrackerRejection,
  computeFunnel,
  computeOverview,
  computeRecentErrors,
  noteTrackerRejection,
  pageOfOrganisations,
  recordEmailOutcome,
} = await import('./operator-dashboard.ts');

const OPERATOR = '/api/instance/operator';

beforeEach(async () => {
  await db.execute(sql`delete from job_runs`);
});
afterEach(() => {
  config.INSTANCE_ADMIN_EMAILS = undefined;
});

/** Someone listed in INSTANCE_ADMIN_EMAILS, who is an instance administrator in either edition. */
async function listedAdmin(app: Parameters<typeof visitor>[0]) {
  config.INSTANCE_ADMIN_EMAILS = 'ops@example.com';
  const call = visitor(app);
  await signUp(call, 'ops@example.com');
  return call;
}

describe('who may see the dashboard', () => {
  const paths = [
    ['GET', OPERATOR],
    ['POST', `${OPERATOR}/refresh`],
    ['GET', `${OPERATOR}/funnel`],
    ['GET', `${OPERATOR}/organisations`],
    ['GET', `${OPERATOR}/errors`],
  ] as const;

  test('the owner of a self-hosted install may see it, and a member may not', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    assert.equal((await owner('GET', OPERATOR)).statusCode, 200);
    assert.equal((await owner('POST', `${OPERATOR}/refresh`)).statusCode, 204);
    assert.equal((await owner('GET', `${OPERATOR}/errors`)).statusCode, 200);
    for (const [method, path] of paths) {
      assert.equal((await member(method, path)).statusCode, 403, `${method} ${path}`);
    }
  });

  test('nobody who is not signed in may', async () => {
    for (const app of [selfHosted, hosted]) {
      for (const [method, path] of paths) {
        assert.equal((await visitor(app)(method, path)).statusCode, 401, `${method} ${path}`);
      }
    }
  });

  test('the owner of an organisation on the hosted service may not, but a listed operator may', async () => {
    const owner = visitor(hosted);
    await signUp(owner, 'owner@example.com');
    await createOrganisation(owner, 'Acme');
    for (const [method, path] of paths) {
      assert.equal((await owner(method, path)).statusCode, 403, `${method} ${path}`);
    }

    const operator = await listedAdmin(hosted);
    assert.equal((await operator('GET', OPERATOR)).statusCode, 200);
    assert.equal((await operator('GET', `${OPERATOR}/funnel`)).statusCode, 200);
    assert.equal((await operator('GET', `${OPERATOR}/organisations`)).statusCode, 200);
    assert.equal((await operator('GET', `${OPERATOR}/errors`)).statusCode, 200);
  });

  test('a listed address may see it on a self-hosted install, which has no funnel or list of organisations', async () => {
    const operator = await listedAdmin(selfHosted);
    assert.equal((await operator('GET', OPERATOR)).statusCode, 200);
    assert.equal((await operator('GET', `${OPERATOR}/funnel`)).statusCode, 404);
    assert.equal((await operator('GET', `${OPERATOR}/organisations`)).statusCode, 404);
  });
});

// A fixed day (a Wednesday), so that the windows have known edges.
const NOW = new Date('2026-03-18T12:00:00Z');
const at = (iso: string) => new Date(iso);

/** Three organisations, five people and nine meetings, spread over the windows. */
async function seed() {
  const { users, organisations, members } = schema;
  const [u1, u2, u3, u4, u5] = await db
    .insert(users)
    .values([
      { name: 'One', email: 'one@example.com', emailVerified: true, createdAt: at('2026-03-18T10:00:00Z') },
      { name: 'Two', email: 'two@example.com', emailVerified: false, createdAt: at('2026-03-13T09:00:00Z') },
      { name: 'Three', email: 'three@example.com', emailVerified: true, createdAt: at('2026-03-11T09:00:00Z') },
      { name: 'Four', email: 'four@example.com', emailVerified: true, createdAt: at('2026-01-05T09:00:00Z') },
      // On the very first moment of the 30 days.
      { name: 'Five', email: 'five@example.com', emailVerified: false, createdAt: at('2026-02-17T00:00:00Z') },
    ])
    .returning();
  const [orgA, orgB, orgC] = await db
    .insert(organisations)
    .values([
      { name: 'Alpha Org', slug: 'alpha', createdAt: at('2026-03-18T09:00:00Z') },
      { name: 'Beta Org', slug: 'beta', createdAt: at('2026-03-01T09:00:00Z') },
      { name: 'Gamma Org', slug: 'gamma', createdAt: at('2025-12-01T09:00:00Z') },
    ])
    .returning();
  await db.insert(members).values([
    { organizationId: orgA!.id, userId: u1!.id, role: 'owner', createdAt: at('2026-03-18T09:00:00Z') },
    { organizationId: orgB!.id, userId: u1!.id, role: 'member', createdAt: at('2026-03-14T09:00:00Z') },
    { organizationId: orgB!.id, userId: u3!.id, role: 'owner', createdAt: at('2026-03-01T09:00:00Z') },
    { organizationId: orgC!.id, userId: u4!.id, role: 'owner', createdAt: at('2025-12-01T09:00:00Z') },
  ]);

  const meeting = (organization: typeof orgA, createdBy: typeof u1, name: string, iso: string) => ({
    organizationId: organization!.id,
    createdBy: createdBy!.id,
    name,
    createdAt: at(iso),
  });
  await db.insert(schema.planningSessions).values([
    meeting(orgA, u1, 'SECRET planning session', '2026-03-18T11:00:00Z'),
    meeting(orgA, u1, 'Planning', '2026-03-12T08:00:00Z'), // the first moment of the 7 days
    meeting(orgA, u1, 'Planning', '2026-03-11T23:00:00Z'), // just outside them
    meeting(orgB, u3, 'Planning', '2026-03-05T10:00:00Z'),
    meeting(orgC, u4, 'Planning', '2026-01-10T10:00:00Z'),
    meeting(orgC, u4, 'Planning', '2026-01-20T10:00:00Z'),
  ]);
  await db.insert(schema.retrospectives).values([meeting(orgA, u1, 'Retro', '2026-03-17T10:00:00Z')]);
  await db.insert(schema.healthChecks).values([meeting(orgB, u3, 'Check', '2026-03-02T00:00:00Z')]);
  // A Sunday, which belongs to the week that began on the Monday before.
  await db.insert(schema.refinements).values([meeting(orgC, u4, 'Refinement', '2026-02-01T10:00:00Z')]);
  return { u1: u1!, u2: u2!, u3: u3!, u4: u4!, u5: u5!, orgA: orgA!, orgB: orgB!, orgC: orgC! };
}

describe('the figures', () => {
  test('the headline numbers are right for the last 7 days, the last 30 days and all time', async () => {
    await seed();
    const overview = await computeOverview(true, NOW);
    const figures = Object.fromEntries(
      overview.headline.map((entry) => [entry.metric, [entry.last7Days, entry.last30Days, entry.allTime]]),
    );
    assert.deepEqual(figures, {
      organisations: [1, 2, 3],
      // One person is in two organisations and counts once.
      people: [1, 2, 3],
      signUps: [2, 4, 5],
      activeOrganisations: [1, 2, 3],
      meetings: [3, 6, 9],
    });
  });

  test('the trends have one figure per day or week, oldest first', async () => {
    await seed();
    const overview = await computeOverview(true, NOW);
    const meetings = overview.headline.find((entry) => entry.metric === 'meetings')!;
    assert.deepEqual(meetings.trend.last7Days, [1, 0, 0, 0, 0, 1, 1]);
    assert.equal(meetings.trend.last30Days.length, 30);
    assert.equal(meetings.trend.last30Days.reduce((sum, count) => sum + count, 0), 6);
    assert.equal(meetings.trend.allTime.length, 12);
    assert.equal(meetings.trend.allTime.at(-1), 2);
    assert.equal(overview.weeks.length, 12);
    assert.equal(overview.weeks[0], '2025-12-29');
    assert.equal(overview.weeks.at(-1), '2026-03-16');
  });

  test('meetings are counted by type and week', async () => {
    await seed();
    const { meetingsByType } = await computeOverview(true, NOW);
    const of = (type: string) => meetingsByType.find((entry) => entry.type === type)!.counts;
    assert.deepEqual(of('planning'), [0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 2, 1]);
    assert.deepEqual(of('retrospective'), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
    assert.deepEqual(of('health-check'), [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0]);
    assert.deepEqual(of('refinement'), [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
  });

  test('the funnel counts each person once, for the period chosen', async () => {
    await seed();
    const steps = async (period: '7' | '30' | '90' | 'all') =>
      (await computeFunnel(period, NOW)).steps.map((step) => step.count);
    // Signed up, confirmed their email, in an organisation, held a first meeting, held one in a second week.
    assert.deepEqual(await steps('7'), [2, 1, 1, 1, 1]);
    assert.deepEqual(await steps('30'), [4, 2, 2, 2, 1]);
    assert.deepEqual(await steps('90'), [5, 3, 3, 3, 2]);
    assert.deepEqual(await steps('all'), [5, 3, 3, 3, 2]);
    assert.deepEqual(
      (await computeFunnel('7', NOW)).steps.map((step) => step.label),
      [
        'Signed up',
        'Confirmed their email',
        'In an organisation',
        'Held a first meeting',
        'Held a meeting in a second week',
      ],
    );
  });

  test('feature use counts organisations, not things', async () => {
    const { orgA, orgB, orgC, u1 } = await seed();
    const [session] = await db.select().from(schema.planningSessions).limit(1);
    await db.insert(schema.teams).values([
      { organizationId: orgA.id, name: 'One' },
      { organizationId: orgA.id, name: 'Two' },
    ]);
    await db.update(schema.planningSessions).set({ guestLink: 'secret-guest-link' }).where(sql`id = ${session!.id}`);
    const connection = (
      organizationId: string,
      provider: 'jira' | 'linear',
      extra: Partial<typeof schema.trackerConnections.$inferInsert> = {},
    ) => ({ organizationId, provider, label: 'Connection', encryptedToken: 'not-a-real-token', ...extra });
    const [jiraCloud] = await db
      .insert(schema.trackerConnections)
      .values([
        connection(orgA.id, 'jira', { deployment: 'cloud', estimateWriteBack: 'manual' }),
        connection(orgB.id, 'jira', { deployment: 'datacenter' }),
        connection(orgC.id, 'linear'),
        connection(orgB.id, 'linear'),
      ])
      .returning();
    await db.insert(schema.planningStories).values({
      organizationId: orgA.id,
      sessionId: session!.id,
      title: 'SECRET story title',
      estimateSentAt: at('2026-03-10T10:00:00Z'),
    });
    const [retro] = await db.select().from(schema.retrospectives).limit(1);
    await db.insert(schema.retrospectiveActions).values({
      organizationId: orgA.id,
      retrospectiveId: retro!.id,
      title: 'SECRET action',
      sentProvider: 'jira',
    });
    await db.insert(schema.apiTokens).values({
      organizationId: orgA.id,
      userId: u1.id,
      name: 'Token',
      scope: 'read',
      tokenHash: 'hash',
      hint: 'abcd',
    });
    const webhook = (organizationId: string, extra: object = {}) => ({
      organizationId,
      url: 'https://example.com/hook',
      events: ['meeting.created'],
      secret: 'encrypted',
      secretHint: 'whsec_ab',
      ...extra,
    });
    await db.insert(schema.webhooks).values([
      webhook(orgA.id, { failingSince: at('2026-03-17T10:00:00Z') }),
      webhook(orgB.id, { enabled: false, disabledReason: 'Turned off because every delivery has failed' }),
      webhook(orgB.id),
    ]);
    await noteTrackerRejection(jiraCloud!.id);

    const { features, health, organisationCount } = await computeOverview(true, NOW);
    const used = Object.fromEntries(features.map((feature) => [feature.id, feature.organisations]));
    assert.equal(organisationCount, 3);
    assert.deepEqual(used, {
      teams: 1,
      'guest-links': 1,
      'tracker-jira-cloud': 1,
      'tracker-jira-data-center': 1,
      'tracker-linear': 2,
      'write-back-on': 1,
      'estimates-written': 1,
      'actions-sent': 1,
      'api-tokens': 1,
      webhooks: 2,
    });
    assert.deepEqual(health.webhooks, { failing: 1, turnedOff: 1 });
    assert.equal(health.trackersToReconnect, 1);

    // Connecting again clears it.
    await clearTrackerRejection(jiraCloud!.id);
    assert.equal((await computeOverview(true, NOW)).health.trackersToReconnect, 0);
  });

  test('health has the latest run of every job, the database size and the realtime mode', async () => {
    const run = (job: string, startedAt: string, ok: boolean, error: string | null = null) => ({
      job,
      startedAt: at(startedAt),
      finishedAt: at(startedAt),
      ok,
      error,
    });
    await db.insert(schema.jobRuns).values([
      run('retention', '2026-03-17T01:00:00Z', false, 'The database went away'),
      run('retention', '2026-03-18T01:00:00Z', true),
      run('webhooks', '2026-03-18T02:00:00Z', false, 'It broke'),
    ]);

    const { health } = await computeOverview(false, NOW);
    assert.deepEqual(
      health.jobs.map(({ name, ok, error }) => ({ name, ok, error })),
      [
        { name: 'retention', ok: true, error: null },
        { name: 'webhooks', ok: false, error: 'It broke' },
      ],
    );
    assert.ok(health.databaseBytes > 0);
    assert.equal(health.realtime.mode, config.REALTIME);
    assert.equal(health.realtime.instances, config.REALTIME === 'postgres' ? 0 : null);
  });

  test('the last email error is the last one that happened, and sending still fails as before', async () => {
    const sent = [];
    const working = recordEmailOutcome(async (email) => void sent.push(email))!;
    const failing = recordEmailOutcome(async () => {
      throw new Error('The mail server is down');
    })!;
    assert.equal(recordEmailOutcome(undefined), undefined);

    const email = { to: 'a@example.com', subject: 'Hello', text: 'Hello', html: '<p>Hello</p>' };
    await working(email);
    assert.equal(sent.length, 1);
    await assert.rejects(failing(email), /The mail server is down/);

    const { health } = await computeOverview(false, NOW);
    assert.match(health.email.lastError?.message ?? '', /The mail server is down/);
    assert.ok(health.email.lastSentAt);
  });

  test('an organisation that never held a meeting has no last meeting date', async () => {
    await seed();
    await db.insert(schema.organisations).values({ name: 'Quiet', slug: 'quiet', createdAt: at('2026-03-01T00:00:00Z') });
    const page = await listOrganisations();
    assert.deepEqual(
      page.rows.map((row) => [row.name, row.members, row.lastMeetingAt]),
      [
        ['Alpha Org', 1, '2026-03-18T11:00:00.000Z'],
        ['Beta Org', 2, '2026-03-05T10:00:00.000Z'],
        ['Gamma Org', 1, '2026-02-01T10:00:00.000Z'],
        ['Quiet', 0, null],
      ],
    );
  });
});

/** The organisations as the operator of a hosted service sees them. */
async function listOrganisations(query = '') {
  const operator = await listedAdmin(hosted);
  await operator('POST', `${OPERATOR}/refresh`);
  return (await operator('GET', `${OPERATOR}/organisations${query}`)).json() as Awaited<
    ReturnType<typeof pageOfOrganisations>
  >;
}

describe('the organisations list', () => {
  const all = Array.from({ length: 60 }, (_, index) => ({
    name: `Org ${String(index).padStart(2, '0')}${index % 10 === 0 ? ' Special' : ''}`,
    createdAt: new Date(Date.UTC(2026, 0, 1 + index)).toISOString(),
    members: index % 7,
    lastMeetingAt: index % 3 === 0 ? null : new Date(Date.UTC(2026, 1, 1 + index)).toISOString(),
  }));
  const options = { search: '', sort: 'name' as OperatorOrganisationSort, descending: false, page: 1 };

  test('is paged, and can be searched', () => {
    const first = pageOfOrganisations(all, options);
    assert.equal(first.total, 60);
    assert.equal(first.rows.length, 25);
    assert.equal(pageOfOrganisations(all, { ...options, page: 3 }).rows.length, 10);
    // A page past the end is the last page.
    assert.equal(pageOfOrganisations(all, { ...options, page: 99 }).page, 3);

    const found = pageOfOrganisations(all, { ...options, search: ' special ' });
    assert.equal(found.total, 6);
    assert.equal(pageOfOrganisations(all, { ...options, search: 'nothing like it' }).total, 0);
  });

  test('is sorted by each column, either way', () => {
    const names = (sort: typeof options.sort, descending: boolean) =>
      pageOfOrganisations(all, { ...options, sort, descending }).rows.map((row) => row.name);
    assert.equal(names('name', false)[0], 'Org 00 Special');
    assert.equal(names('name', true)[0], 'Org 59');
    assert.equal(names('createdAt', true)[0], 'Org 59');
    assert.equal(names('createdAt', false)[0], 'Org 00 Special');
    const byMembers = pageOfOrganisations(all, { ...options, sort: 'members', descending: true }).rows;
    assert.equal(byMembers[0]!.members, 6);
    // Those that never held a meeting come first, oldest first, when sorting by it upwards.
    const byMeeting = pageOfOrganisations(all, { ...options, sort: 'lastMeetingAt' }).rows;
    assert.equal(byMeeting[0]!.lastMeetingAt, null);
    assert.equal(
      pageOfOrganisations(all, { ...options, sort: 'lastMeetingAt', descending: true }).rows[0]!.lastMeetingAt,
      all[59]!.lastMeetingAt,
    );
  });

  test('is asked for over the API with a search, a sort and a page', async () => {
    await seed();
    const found = await listOrganisations('?search=a%20org&sort=members&direction=desc');
    assert.deepEqual(
      found.rows.map((row) => row.name),
      ['Beta Org', 'Alpha Org', 'Gamma Org'].filter((name) => /a org/i.test(name)),
    );
    assert.equal(found.total, found.rows.length);
  });
});

describe('what the responses leave out', () => {
  test('no meeting content, and no one by name, in anything but the list of organisations', async () => {
    const { orgA, u1 } = await seed();
    const [session] = await db.select().from(schema.planningSessions).limit(1);
    const [story] = await db
      .insert(schema.planningStories)
      .values({ organizationId: orgA.id, sessionId: session!.id, title: 'SECRET story title', description: 'SECRET notes' })
      .returning();
    await db.insert(schema.planningVotes).values({
      organizationId: orgA.id,
      storyId: story!.id,
      userId: u1.id,
      value: '13',
    });
    const [retro] = await db.select().from(schema.retrospectives).limit(1);
    await db.insert(schema.retrospectiveCards).values({
      organizationId: orgA.id,
      retrospectiveId: retro!.id,
      column: 'went-well',
      text: 'SECRET card text',
      authorId: u1.id,
    });
    await db.insert(schema.retrospectiveActions).values({
      organizationId: orgA.id,
      retrospectiveId: retro!.id,
      title: 'SECRET action',
    });

    const hostedOperator = await listedAdmin(hosted);
    const selfHostedOperator = visitor(selfHosted);
    await selfHostedOperator('POST', '/api/auth/sign-in/email', {
      email: 'ops@example.com',
      password: 'correct horse battery',
    });
    for (const app of [hosted, selfHosted]) {
      const operator = app === hosted ? hostedOperator : selfHostedOperator;
      await operator('POST', `${OPERATOR}/refresh`);
      const bodies = [(await operator('GET', OPERATOR)).payload];
      if (app === hosted) {
        for (const period of ['7', '30', '90', 'all']) {
          bodies.push((await operator('GET', `${OPERATOR}/funnel?period=${period}`)).payload);
        }
      }
      for (const body of bodies) {
        assert.doesNotMatch(body, /SECRET/);
        assert.doesNotMatch(body, /Alpha Org|Beta Org|Gamma Org|alpha|one@example\.com|ops@example\.com/);
      }
    }

    const list = (await hostedOperator('GET', `${OPERATOR}/organisations`)).payload;
    assert.match(list, /Alpha Org/);
    assert.doesNotMatch(list, /SECRET|one@example\.com|ops@example\.com|"userId"|"id"/);
  });
});

describe('keeping the figures', () => {
  test('are kept for a few minutes, and counted again when asked', async () => {
    const operator = await listedAdmin(hosted);
    await operator('POST', `${OPERATOR}/refresh`);
    const organisations = async () =>
      ((await operator('GET', OPERATOR)).json().headline as { metric: string; allTime: number }[]).find(
        (entry) => entry.metric === 'organisations',
      )!.allTime;
    assert.equal(await organisations(), 0);

    await db.insert(schema.organisations).values({ name: 'New', slug: 'new', createdAt: new Date() });
    assert.equal(await organisations(), 0, 'it was counted a moment ago');

    await operator('POST', `${OPERATOR}/refresh`);
    assert.equal(await organisations(), 1);
  });
});

describe('recent errors', () => {
  beforeEach(async () => {
    await db.execute(sql`delete from error_events`);
  });

  const event = (occurredAt: string, values: Partial<typeof schema.errorEvents.$inferInsert> = {}) => ({
    occurredAt: at(occurredAt),
    source: 'server',
    message: 'Kaboom',
    release: 'abc123',
    ...values,
  });

  test('are grouped by source and message over the last 7 days, newest first, with the latest details', async () => {
    await db.insert(schema.errorEvents).values([
      // Too old to count.
      event('2026-03-11T11:00:00Z', { route: '/api/old', stack: 'old stack' }),
      event('2026-03-12T09:00:00Z', { route: '/api/teams/:id', method: 'GET', stack: 'first stack', release: 'old111' }),
      event('2026-03-17T09:00:00Z', { route: '/api/teams/:id/members', method: 'POST', stack: 'latest stack' }),
      // The same message from browsers is a group of its own.
      event('2026-03-16T09:00:00Z', { source: 'browser', route: '/team', userAgent: 'Firefox', stack: 'browser stack' }),
      event('2026-03-18T11:00:00Z', { message: 'Another', route: '/api/standups/:id', status: 502 }),
    ]);

    const groups = await computeRecentErrors(NOW);

    assert.deepEqual(groups, [
      {
        source: 'server',
        message: 'Another',
        count: 1,
        firstSeen: '2026-03-18T11:00:00.000Z',
        lastSeen: '2026-03-18T11:00:00.000Z',
        route: '/api/standups/:id',
        method: null,
        release: 'abc123',
        stack: null,
      },
      {
        source: 'server',
        message: 'Kaboom',
        count: 2,
        firstSeen: '2026-03-12T09:00:00.000Z',
        lastSeen: '2026-03-17T09:00:00.000Z',
        route: '/api/teams/:id/members',
        method: 'POST',
        release: 'abc123',
        stack: 'latest stack',
      },
      {
        source: 'browser',
        message: 'Kaboom',
        count: 1,
        firstSeen: '2026-03-16T09:00:00.000Z',
        lastSeen: '2026-03-16T09:00:00.000Z',
        route: '/team',
        method: null,
        release: 'abc123',
        stack: 'browser stack',
      },
    ]);
  });

  test('are asked for over the API, at once rather than kept, and are empty when there are none', async () => {
    const operator = await listedAdmin(hosted);
    assert.deepEqual((await operator('GET', `${OPERATOR}/errors`)).json(), []);

    await db.insert(schema.errorEvents).values(event(new Date().toISOString()));
    const [group] = (await operator('GET', `${OPERATOR}/errors`)).json();
    assert.equal(group.message, 'Kaboom');
    assert.equal(group.count, 1);
  });
});
