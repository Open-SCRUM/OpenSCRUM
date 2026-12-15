// Runs on a real PostgreSQL server (testing-postgres.ts): the job that ends
// meetings takes its advisory lock on a database connection of its own, and the
// tests hold that lock from another. PGlite has only the one connection.
import assert from 'node:assert/strict';
import { afterEach, describe, mock, test } from 'node:test';
import {
  ASYNC_DEFAULT_HOURS,
  DEFAULT_HEALTH_AREAS,
  type AsyncRetrospectiveState,
  type HealthCheckState,
  type PlanningState,
  type RefinementState,
} from '@openscrum/shared';
import { eq } from 'drizzle-orm';
import { webhookDeliveries } from './db/schema.ts';
import {
  db,
  organisationWithMember,
  outbox,
  selfHosted,
  sql,
  type Visitor,
} from './testing-postgres.ts';

// Test files reach the server only through the testing module, which switches to
// the test database first. Importing these statically would read the
// configuration before that.
const { asyncMeetingsJob, runAsyncMeetings } = await import('./async-meetings.ts');
const { createJobs, lockName } = await import('./jobs.ts');

const sessions = '/api/planning/sessions';
const retros = '/api/retrospectives';
const HOUR_MS = 3_600_000;

const hoursFromNow = (hours: number) => new Date(Date.now() + hours * HOUR_MS).toISOString();
const userIdOf = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json().user.id as string;

/** What the server sends instead of email, so that a test can read what would have been sent. */
const sendEmail = async (email: (typeof outbox)[number]) => void outbox.push(email);

afterEach(() => mock.restoreAll());

// ── Planning poker ──────────────────────────────────────────────────────────

/** Starts an async session with the given stories and returns its id and their ids. */
async function asyncSession(call: Visitor, titles: string[], body: object = {}) {
  const started = await call('POST', sessions, { name: 'Sprint 12', async: {}, ...body });
  assert.equal(started.statusCode, 200, started.body);
  const id = started.json().id as string;
  for (const title of titles) await call('POST', `${sessions}/${id}/stories`, { title });
  return { id, stories: (await planning(call, id)).stories.map((story) => story.id) };
}

const planning = async (call: Visitor, id: string) =>
  (await call('GET', `${sessions}/${id}`)).json() as PlanningState;
const vote = (call: Visitor, id: string, storyId: string, value: string) =>
  call('POST', `${sessions}/${id}/async/vote`, { storyId, value });
const planningAct = (call: Visitor, id: string, action: string, body?: object) =>
  call('POST', `${sessions}/${id}/${action}`, body);
const endPlanning = (id: string) =>
  db.execute(sql`update planning_sessions set async_ends_at = now() - interval '1 minute' where id = ${id}`);

/** A webhook for the owner that listens for everything async meetings say. */
async function listenForReveals(call: Visitor) {
  const made = await call('POST', '/api/webhooks', {
    url: 'https://hooks.example.com/hook',
    events: ['meeting.revealed', 'estimate.agreed'],
  });
  assert.equal(made.statusCode, 200, made.body);
  const webhookId = made.json().id as string;
  const { getOrgCrypto } = await import('./org-crypto.ts');
  return async (event: string) => {
    const rows = (
      await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, webhookId))
    ).filter((delivery) => delivery.event === event);
    return Promise.all(
      rows.map(async (delivery) => ({
        ...delivery,
        payload: delivery.organizationId
          ? (await getOrgCrypto(delivery.organizationId)).decryptJson<unknown>(
              'webhook_deliveries.payload',
              delivery.payload,
            )
          : delivery.payload,
      })),
    );
  };
}

describe('starting an async planning poker session', () => {
  test('a session is live unless it is started as async', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const live = (await owner('POST', sessions, { name: 'Live' })).json().id;
    assert.equal((await planning(owner, live)).async, null);
  });

  test('it ends in 24 hours unless an end time is chosen, and the end time is an instant', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const { id } = await asyncSession(owner, []);
    const endsAt = new Date((await planning(owner, id)).async!.endsAt).getTime();
    const wanted = Date.now() + ASYNC_DEFAULT_HOURS * HOUR_MS;
    assert.ok(Math.abs(endsAt - wanted) < 60_000, 'not about 24 hours from now');

    // Whatever offset it was written with, it is stored, and sent, in UTC.
    const soon = new Date(Date.now() + 5 * HOUR_MS);
    const offset = `${new Date(soon.getTime() - 2 * HOUR_MS).toISOString().slice(0, 19)}-02:00`;
    const next = await asyncSession(owner, [], { async: { endsAt: offset } });
    assert.equal(
      (await planning(owner, next.id)).async!.endsAt,
      new Date(Math.floor(soon.getTime() / 1000) * 1000).toISOString(),
    );
  });

  test('an end time in the past, too far ahead or not a time is refused', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    for (const endsAt of [hoursFromNow(-1), hoursFromNow(24 * 31), 'tomorrow']) {
      const response = await owner('POST', sessions, { name: 'Sprint 12', async: { endsAt } });
      assert.equal(response.statusCode, 400, endsAt);
    }
    assert.deepEqual((await owner('GET', sessions)).json(), []);
  });

  test('the list says which sessions are async', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    await owner('POST', sessions, { name: 'Live' });
    await asyncSession(owner, []);
    const listed = (await owner('GET', sessions)).json() as { name: string; asyncEndsAt: string | null }[];
    assert.equal(listed.filter((session) => session.asyncEndsAt !== null).length, 1);
  });

  test('an async session belongs to a team like any other', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = (await owner('POST', '/api/teams', { name: 'Web' })).json().id as string;
    const { id } = await asyncSession(owner, [], { teamId: team });
    const listed = (await owner('GET', `${sessions}?team=${team}`)).json() as { id: string }[];
    assert.deepEqual(
      listed.map((session) => session.id),
      [id],
    );
  });
});

describe('votes in an async planning poker session', () => {
  test('stay secret until the end time, in everything the server sends', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const { id, stories } = await asyncSession(owner, ['Login page', 'Password reset']);
    assert.equal((await vote(owner, id, stories[0]!, '13')).statusCode, 204);
    assert.equal((await vote(owner, id, stories[1]!, '21')).statusCode, 204);
    assert.equal((await vote(member, id, stories[0]!, '2')).statusCode, 204);

    // The other person sees only their own vote, and nothing says who has voted.
    const seen = await planning(member, id);
    assert.deepEqual(seen.async!.myVotes, { [stories[0]!]: '2' });
    assert.deepEqual(seen.votes, []);
    assert.equal(seen.revealed, false);
    assert.deepEqual(seen.async!.results, {});
    assert.equal(seen.async!.people, null);

    // The facilitator sees how far each person has got, and never a vote.
    const running = await planning(owner, id);
    assert.deepEqual(
      running.async!.people!.map((person) => [person.name, person.done, person.total, person.finished]),
      [
        ['member', 1, 2, false],
        ['owner', 2, 2, true],
      ],
    );
    for (const person of running.async!.people!) {
      assert.deepEqual(Object.keys(person).toSorted(), ['done', 'finished', 'name', 'total', 'userId']);
    }
    assert.deepEqual(running.votes, []);
    assert.deepEqual(running.async!.results, {});

    // The summary and its download have no votes yet either.
    const summary = (await member('GET', `${sessions}/${id}/summary`)).json();
    assert.ok(!JSON.stringify(summary).includes('13'));
    assert.ok(!(await member('GET', `${sessions}/${id}/summary.csv`)).body.includes('21'));

    // Nor can anyone read them out of the live actions.
    for (const action of ['reveal', 'reset']) {
      assert.equal((await planningAct(owner, id, action)).statusCode, 409, action);
    }
    assert.equal((await planningAct(owner, id, 'vote', { value: '3' })).statusCode, 409);
    assert.equal((await planningAct(owner, id, 'estimate', { value: '3' })).statusCode, 409);
  });

  test('each person goes through the stories at their own pace, and sees their own progress', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const { id, stories } = await asyncSession(owner, ['A', 'B', 'C']);

    let mine = await planning(member, id);
    assert.deepEqual(mine.async!.mine, { done: 0, total: 3, finished: false });
    assert.equal(mine.async!.nextStoryId, stories[0]);

    await vote(member, id, stories[1]!, '5');
    await vote(member, id, stories[0]!, '3');
    mine = await planning(member, id);
    assert.deepEqual(mine.async!.mine, { done: 2, total: 3, finished: false });
    assert.equal(mine.async!.nextStoryId, stories[2]);

    // Changing your mind replaces the vote rather than counting twice.
    await vote(member, id, stories[2]!, '8');
    await vote(member, id, stories[2]!, '13');
    mine = await planning(member, id);
    assert.deepEqual(mine.async!.mine, { done: 3, total: 3, finished: true });
    assert.equal(mine.async!.myVotes[stories[2]!], '13');
    assert.equal(mine.async!.nextStoryId, null);
  });

  test('can only be cast on a card of the deck, on a story of the session, before the end time', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const { id, stories } = await asyncSession(owner, ['A']);
    const other = await asyncSession(owner, ['Other']);
    assert.equal((await vote(member, id, stories[0]!, '4')).statusCode, 400);
    assert.equal((await vote(member, id, other.stories[0]!, '5')).statusCode, 404);
    assert.equal((await vote(member, id, '00000000-0000-4000-8000-000000000000', '5')).statusCode, 404);
    assert.equal((await vote(member, id, stories[0]!, '?')).statusCode, 204);

    await endPlanning(id);
    assert.equal((await vote(member, id, stories[0]!, '5')).statusCode, 409);
  });

  test('a facilitator who does not vote is not waited for, and the cards are fixed once anyone votes', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const { id, stories } = await asyncSession(owner, ['A']);
    await planningAct(owner, id, 'facilitated', { facilitated: true });
    await planningAct(owner, id, 'facilitator-votes', { votes: false });
    assert.equal((await vote(owner, id, stories[0]!, '5')).statusCode, 409);
    await vote(member, id, stories[0]!, '5');
    assert.deepEqual(
      (await planning(owner, id)).async!.people!.map((person) => person.name),
      ['member'],
    );
    assert.equal((await planningAct(owner, id, 'cards', { cards: ['1', '2'] })).statusCode, 409);
  });

  test('guests cannot join while it is async', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const { id } = await asyncSession(owner, ['A']);
    assert.equal((await planningAct(owner, id, 'guest-link')).statusCode, 409);
  });
});

describe('the end of an async planning poker session', () => {
  test('the job reveals every story at the end time, once, and the session carries on live', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const deliveries = await listenForReveals(owner);
    const { id, stories } = await asyncSession(owner, ['A', 'B']);
    await vote(owner, id, stories[0]!, '5');
    await vote(member, id, stories[0]!, '8');

    // Before the end time the job leaves it alone.
    await runAsyncMeetings(undefined);
    assert.equal((await planning(member, id)).async!.open, true);
    assert.deepEqual(await deliveries('meeting.revealed'), []);

    await endPlanning(id);
    await runAsyncMeetings(undefined);
    const after = await planning(member, id);
    assert.equal(after.async!.open, false);
    assert.ok(after.async!.revealedAt);
    assert.deepEqual(
      after.async!.results[stories[0]!]!.map((entry) => [entry.name, entry.value]),
      [
        ['member', '8'],
        ['owner', '5'],
      ],
    );
    assert.deepEqual(after.async!.results[stories[1]!] ?? [], []);
    // The current story is revealed, as in a live session.
    assert.equal(after.revealed, true);
    assert.deepEqual(
      after.votes.map((entry) => entry.value),
      ['8', '5'],
    );
    assert.equal((await planningAct(owner, id, 'reset')).statusCode, 204);
    assert.equal((await vote(member, id, stories[0]!, '5')).statusCode, 409);

    const queuedReveals = await deliveries('meeting.revealed');
    assert.equal(queuedReveals.length, 1);
    // The event says which meeting it is, and nothing of anyone's votes.
    assert.deepEqual(Object.keys(queuedReveals[0]!.payload as object), ['meeting']);
    assert.equal((queuedReveals[0]!.payload as { meeting: { type: string } }).meeting.type, 'planning');

    // Running it again changes nothing.
    const [before] = await db.execute(sql`select async_revealed_at from planning_sessions where id = ${id}`);
    await runAsyncMeetings(undefined);
    await runAsyncMeetings(undefined);
    const [same] = await db.execute(sql`select async_revealed_at from planning_sessions where id = ${id}`);
    assert.deepEqual(same, before);
    assert.equal((await deliveries('meeting.revealed')).length, 1);
  });

  test('two servers running the job reveal it once, and a held lock skips the run', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const deliveries = await listenForReveals(owner);
    const { id, stories } = await asyncSession(owner, ['A']);
    await vote(owner, id, stories[0]!, '5');
    await endPlanning(id);

    // Another server holds the job's lock, so this one waits for its turn.
    const first = createJobs();
    first.register(asyncMeetingsJob);
    const holder = await db.$client.reserve();
    try {
      await holder`select pg_advisory_lock(hashtext(${lockName(asyncMeetingsJob.name)}))`;
      assert.equal(await first.runNow(asyncMeetingsJob.name), 'skipped');
      assert.equal((await planning(owner, id)).async!.open, true);
    } finally {
      await holder`select pg_advisory_unlock_all()`;
      holder.release();
    }

    const second = createJobs();
    second.register(asyncMeetingsJob);
    const results = await Promise.all([
      first.runNow(asyncMeetingsJob.name),
      second.runNow(asyncMeetingsJob.name),
    ]);
    assert.ok(results.includes('ran'));
    assert.equal((await planning(owner, id)).async!.open, false);
    assert.equal((await deliveries('meeting.revealed')).length, 1);
  });

  test('even runs that do not share the lock reveal it once', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const deliveries = await listenForReveals(owner);
    const { id } = await asyncSession(owner, ['A']);
    await endPlanning(id);
    await Promise.all([runAsyncMeetings(undefined), runAsyncMeetings(undefined), runAsyncMeetings(undefined)]);
    assert.equal((await deliveries('meeting.revealed')).length, 1);
  });

  test('the job tells everyone who has the session open', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const { id, stories } = await asyncSession(owner, ['A']);
    await vote(owner, id, stories[0]!, '5');
    await vote(member, id, stories[0]!, '5');
    const connection = await member.connect<PlanningState>(`/ws/planning/${id}`);
    try {
      await connection.waitFor((state) => state.async?.open === true);
      await endPlanning(id);
      await runAsyncMeetings(undefined);
      const state = await connection.waitFor((entry) => entry.async?.open === false);
      assert.equal(state.async!.results[stories[0]!]!.length, 2);
    } finally {
      connection.close();
    }
  });

  test('anyone can reveal now in an unfacilitated session, and only the facilitator in a facilitated one', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const deliveries = await listenForReveals(owner);
    const facilitated = await asyncSession(owner, ['A']);
    await planningAct(owner, facilitated.id, 'facilitated', { facilitated: true });
    assert.equal((await planningAct(member, facilitated.id, 'mode', { mode: 'live' })).statusCode, 403);
    assert.equal((await planning(member, facilitated.id)).async!.canSwitchToLive, false);
    assert.equal((await planning(owner, facilitated.id)).async!.canSwitchToLive, true);
    assert.equal((await planningAct(owner, facilitated.id, 'mode', { mode: 'live' })).statusCode, 204);
    assert.equal((await planning(member, facilitated.id)).async!.open, false);

    const open = await asyncSession(owner, ['A']);
    assert.equal((await planning(member, open.id)).async!.canSwitchToLive, true);
    assert.equal((await planningAct(member, open.id, 'mode', { mode: 'live' })).statusCode, 204);
    assert.equal((await planning(owner, open.id)).async!.open, false);
    assert.equal((await deliveries('meeting.revealed')).length, 2);
  });

  test('an async session can be switched to live, but a live one cannot be made async', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const deliveries = await listenForReveals(owner);
    const { id, stories } = await asyncSession(owner, ['A']);
    await vote(owner, id, stories[0]!, '5');

    // Not back to async, while it is async or after.
    assert.equal((await planningAct(owner, id, 'mode', { mode: 'async' })).statusCode, 409);
    assert.equal((await planningAct(owner, id, 'mode', { mode: 'live' })).statusCode, 204);
    assert.deepEqual((await planning(owner, id)).async!.results[stories[0]!]!.map((entry) => entry.value), ['5']);
    assert.equal((await planningAct(owner, id, 'mode', { mode: 'async' })).statusCode, 409);
    // Asking for live again does nothing, and tells the webhooks nothing more.
    assert.equal((await planningAct(owner, id, 'mode', { mode: 'live' })).statusCode, 204);
    assert.equal((await deliveries('meeting.revealed')).length, 1);

    const live = (await owner('POST', sessions, { name: 'Live' })).json().id as string;
    assert.equal((await planningAct(owner, live, 'mode', { mode: 'async' })).statusCode, 409);
    assert.equal((await planningAct(owner, live, 'mode', { mode: 'live' })).statusCode, 204);
    assert.equal((await planning(owner, live)).async, null);
    assert.equal((await deliveries('meeting.revealed')).length, 1);
  });
});

describe('accepting the agreed stories', () => {
  /** Four stories: two people agree on the first, differ on the second, agree on ? and one votes alone on the fourth. */
  async function revealedSession(owner: Visitor, member: Visitor) {
    const { id, stories } = await asyncSession(owner, ['Agreed', 'Apart', 'Unsure', 'Alone']);
    await vote(owner, id, stories[0]!, '5');
    await vote(member, id, stories[0]!, '5');
    await vote(owner, id, stories[1]!, '5');
    await vote(member, id, stories[1]!, '8');
    await vote(owner, id, stories[2]!, '?');
    await vote(member, id, stories[2]!, '?');
    await vote(owner, id, stories[3]!, '3');
    return { id, stories };
  }

  test('saves the agreed card of every story where everyone chose the same one, in one step', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const deliveries = await listenForReveals(owner);
    const { id, stories } = await revealedSession(owner, member);

    // Not while the votes are secret.
    assert.equal((await planningAct(owner, id, 'async/accept-agreed')).statusCode, 409);
    await planningAct(owner, id, 'mode', { mode: 'live' });
    assert.equal((await planning(owner, id)).async!.agreed, 1);

    const accepted = await planningAct(owner, id, 'async/accept-agreed');
    assert.equal(accepted.statusCode, 200);
    assert.deepEqual(accepted.json(), { saved: 1 });
    const state = await planning(owner, id);
    assert.deepEqual(
      state.stories.map((story) => [story.estimate]),
      [['5'], [null], [null], [null]],
    );
    // The rest are discussed live, starting with the first without an estimate.
    assert.equal(state.currentStoryId, stories[1]);
    assert.equal(state.async!.agreed, 0);
    assert.equal((await deliveries('estimate.agreed')).length, 1);

    // Doing it again saves nothing more.
    assert.deepEqual((await planningAct(owner, id, 'async/accept-agreed')).json(), { saved: 0 });
    assert.equal((await deliveries('estimate.agreed')).length, 1);
  });

  test('is for the facilitator of a facilitated session, and anyone in another', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const { id } = await revealedSession(owner, member);
    await planningAct(owner, id, 'mode', { mode: 'live' });

    assert.equal((await planning(member, id)).async!.agreed, 1);
    await planningAct(owner, id, 'facilitated', { facilitated: true });
    assert.equal((await planning(member, id)).async!.agreed, 0);
    assert.equal((await planningAct(member, id, 'async/accept-agreed')).statusCode, 403);
    assert.equal((await planning(owner, id)).stories[0]!.estimate, null);
    assert.equal((await planningAct(owner, id, 'async/accept-agreed')).statusCode, 200);
    assert.equal((await planning(owner, id)).stories[0]!.estimate, '5');
  });

  test('is only for sessions that started as async', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const live = (await owner('POST', sessions, { name: 'Live' })).json().id as string;
    assert.equal((await planningAct(owner, live, 'async/accept-agreed')).statusCode, 409);
  });

  /** A pretend Linear that takes connections and estimates, and returns what it was sent. */
  function pretendLinear() {
    const stored = new Map<string, unknown>();
    const issues = [
      { id: '11111111-1111-4111-8111-111111111111', identifier: 'ENG-1', title: 'Dark mode' },
      { id: '22222222-2222-4222-8222-222222222222', identifier: 'ENG-2', title: 'Light mode' },
    ];
    mock.method(globalThis, 'fetch', (async (input: URL | string, init: RequestInit = {}) => {
      const url = new URL(input);
      if (url.hostname !== 'api.linear.app') return new Response('', { status: 404 });
      const body = JSON.parse(String(init.body));
      const operation = /(?:query|mutation) (\w+)/.exec(body.query)?.[1];
      if (operation === 'organization') {
        return Response.json({ data: { organization: { id: 'org', name: 'Acme', projectStatuses: [] } } });
      }
      if (operation === 'issueDetails') {
        const nodes = issues
          .filter((issue) => body.variables.filter.id.in.includes(issue.id))
          .map((issue) => ({
            ...issue,
            url: `https://linear.app/acme/issue/${issue.identifier}`,
            description: null,
            state: { name: 'Todo' },
            labels: { nodes: [] },
            assignee: null,
          }));
        return Response.json({ data: { issues: { nodes } } });
      }
      if (operation === 'issueEstimateScale') {
        const team = {
          name: 'Engineering',
          issueEstimationType: 'fibonacci',
          issueEstimationAllowZero: false,
          issueEstimationExtended: false,
        };
        return Response.json({ data: { issue: { id: body.variables.id, team } } });
      }
      if (operation === 'updateIssue') {
        stored.set(body.variables.id, body.variables.input.estimate);
        return Response.json({
          data: { issueUpdate: { success: true, lastSyncId: 1, issue: { id: body.variables.id } } },
        });
      }
      return new Response('', { status: 404 });
    }) as typeof fetch);
    return { stored, issues };
  }

  /** An async session of two imported Linear issues that both people agree on, once revealed. */
  async function importedSession(owner: Visitor, member: Visitor, issueIds: string[]) {
    const { id } = await asyncSession(owner, []);
    const imported = await planningAct(owner, id, 'import', { provider: 'linear', issueIds });
    assert.equal(imported.statusCode, 204, imported.body);
    for (const story of (await planning(owner, id)).stories) {
      await vote(owner, id, story.id, '5');
      await vote(member, id, story.id, '5');
    }
    await planningAct(owner, id, 'mode', { mode: 'live' });
    return id;
  }

  test('sends the estimates to the tracker when the organisation chose automatic, and not otherwise', async () => {
    const { stored, issues } = pretendLinear();
    const { owner, member } = await organisationWithMember(selfHosted);
    assert.equal((await owner('PUT', '/api/trackers/linear', { token: 'good-linear-key' })).statusCode, 200);
    const ids = issues.map((issue) => issue.id);

    for (const mode of ['off', 'manual'] as const) {
      await owner('PUT', '/api/trackers/linear/write-back', { mode });
      const id = await importedSession(owner, member, ids);
      assert.deepEqual((await planningAct(owner, id, 'async/accept-agreed')).json(), { saved: 2 });
      const state = await planning(owner, id);
      assert.deepEqual(
        state.stories.map((story) => [story.estimate, story.estimateSentAt]),
        [
          ['5', null],
          ['5', null],
        ],
      );
      assert.equal(stored.size, 0, `${mode}: something was sent`);
    }

    await owner('PUT', '/api/trackers/linear/write-back', { mode: 'automatic' });
    const id = await importedSession(owner, member, ids);
    assert.deepEqual((await planningAct(owner, id, 'async/accept-agreed')).json(), { saved: 2 });
    assert.deepEqual([...stored.entries()].toSorted(), ids.map((issue) => [issue, 5]).toSorted());
    assert.ok((await planning(owner, id)).stories.every((story) => story.estimateSentAt));
  });
});

describe('reminders for an async planning poker session', () => {
  /** Makes the session 22 hours old, with 2 hours to go, as a day-long one would be. */
  const nearlyOver = (id: string) =>
    db.execute(sql`
      update planning_sessions
      set created_at = now() - interval '22 hours', async_ends_at = now() + interval '2 hours'
      where id = ${id}
    `);

  test('go once to the people who have not finished, and to nobody else', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const { id, stories } = await asyncSession(owner, ['A', 'B']);
    await vote(owner, id, stories[0]!, '5');
    await vote(owner, id, stories[1]!, '5');
    await vote(member, id, stories[0]!, '3');
    await nearlyOver(id);

    await runAsyncMeetings(sendEmail);
    assert.deepEqual(
      outbox.map((email) => email.to),
      ['member@example.com'],
    );
    const [email] = outbox;
    assert.match(email!.subject, /Sprint 12/);
    assert.match(email!.text, /voted on 1 of 2 stories/);
    assert.match(email!.text, new RegExp(`/planning/${id}`));

    // Once: not by another run, and not for someone who has still not finished.
    await runAsyncMeetings(sendEmail);
    assert.equal(outbox.length, 1);
  });

  test('are not sent without email, and are not used up by that', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const { id } = await asyncSession(owner, ['A']);
    await nearlyOver(id);
    await runAsyncMeetings(undefined);
    assert.equal(outbox.length, 0);

    // Email set up later still sends it, while there is time.
    await runAsyncMeetings(sendEmail);
    assert.deepEqual(outbox.map((email) => email.to).toSorted(), ['member@example.com', 'owner@example.com']);
  });

  test('wait until about 3 hours before the end, and are not sent for a session started later than that', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const early = await asyncSession(owner, ['A']);
    await runAsyncMeetings(sendEmail);
    assert.equal(outbox.length, 0, 'sent a day ahead');

    const short = await asyncSession(owner, ['A'], { async: { endsAt: hoursFromNow(2) } });
    await runAsyncMeetings(sendEmail);
    assert.equal(outbox.length, 0, 'sent for a session that was only just started');
    assert.ok(early.id && short.id);
  });

  test('are not sent for a session that is archived or already revealed', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const archived = await asyncSession(owner, ['A']);
    await planningAct(owner, archived.id, 'archive');
    await nearlyOver(archived.id);
    const revealed = await asyncSession(owner, ['A']);
    await nearlyOver(revealed.id);
    await planningAct(owner, revealed.id, 'mode', { mode: 'live' });
    await runAsyncMeetings(sendEmail);
    assert.equal(outbox.length, 0);
  });

  test('go only to the members of the session’s team', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const team = (await owner('POST', '/api/teams', { name: 'Web' })).json().id as string;
    await owner('PUT', `/api/teams/${team}/members/${await userIdOf(member)}`, {});
    const { id } = await asyncSession(owner, ['A'], { teamId: team });
    await nearlyOver(id);
    await runAsyncMeetings(sendEmail);
    assert.deepEqual(outbox.map((email) => email.to), ['member@example.com']);
  });

  test('are not delayed or lost by an email that cannot be sent', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const { id } = await asyncSession(owner, ['A']);
    await nearlyOver(id);
    mock.method(console, 'error', () => {});
    const tried: string[] = [];
    await runAsyncMeetings(async (email) => {
      tried.push(email.to);
      throw new Error('The mail server is down');
    });
    assert.equal(tried.length, 2);
  });
});

// ── Retrospectives ──────────────────────────────────────────────────────────

async function asyncRetrospective(call: Visitor, body: object = {}) {
  const started = await call('POST', retros, { name: 'Sprint 12', async: {}, ...body });
  assert.equal(started.statusCode, 200, started.body);
  return started.json().id as string;
}
const retro = async (call: Visitor, id: string) =>
  (await call('GET', `${retros}/${id}`)).json() as AsyncRetrospectiveState;
const retroAct = (call: Visitor, id: string, path: string, body?: object) =>
  call('POST', `${retros}/${id}/${path}`, body);
const write = (call: Visitor, id: string, text: string) =>
  retroAct(call, id, 'cards', { column: 'went-well', text });
const endRetro = (id: string) =>
  db.execute(sql`update retrospectives set async_ends_at = now() - interval '1 minute' where id = ${id}`);

describe('async retrospectives', () => {
  test('are live unless started as async, and end in 24 hours unless an end time is chosen', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const live = (await owner('POST', retros, { name: 'Live' })).json().id as string;
    assert.equal((await retro(owner, live)).async, null);

    const id = await asyncRetrospective(owner);
    const endsAt = new Date((await retro(owner, id)).async!.endsAt).getTime();
    assert.ok(Math.abs(endsAt - (Date.now() + ASYNC_DEFAULT_HOURS * HOUR_MS)) < 60_000);

    for (const bad of [hoursFromNow(-1), hoursFromNow(24 * 31), 'tomorrow']) {
      assert.equal((await owner('POST', retros, { name: 'Sprint 12', async: { endsAt: bad } })).statusCode, 400);
    }
    const listed = (await owner('GET', retros)).json() as { asyncEndsAt: string | null }[];
    assert.equal(listed.filter((entry) => entry.asyncEndsAt !== null).length, 1);
  });

  test('keep the cards hidden until the end time, then the board moves on to grouping', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const deliveries = await listenForReveals(owner);
    const id = await asyncRetrospective(owner);
    await write(owner, id, 'Shipped the login page');
    await write(member, id, 'Pairing worked');
    await write(member, id, 'Retro was async');

    // While writing, you see only your own cards, and only counts of how far people are.
    const seen = await retro(member, id);
    assert.equal(seen.phase, 'write');
    assert.deepEqual(seen.cards.map((card) => card.text).toSorted(), ['Pairing worked', 'Retro was async']);
    assert.equal(seen.hiddenCards, 1);
    assert.ok(!JSON.stringify(seen).includes('login page'));
    assert.equal(seen.async!.people, null);
    assert.deepEqual(seen.async!.mine, { done: 2, total: null, finished: false });
    const running = await retro(owner, id);
    assert.deepEqual(
      running.async!.people!.map((person) => [person.name, person.done, person.finished]),
      [
        ['member', 2, false],
        ['owner', 1, false],
      ],
    );
    assert.ok(!JSON.stringify(running.async!.people).includes('Pairing'));

    await runAsyncMeetings(undefined);
    assert.equal((await retro(member, id)).phase, 'write');

    await endRetro(id);
    // Writing stops at the end time, even in the moments before the job runs.
    assert.equal((await write(member, id, 'Too late')).statusCode, 409);
    await runAsyncMeetings(undefined);
    const after = await retro(member, id);
    assert.equal(after.phase, 'group');
    assert.equal(after.cards.length, 3);
    assert.equal(after.hiddenCards, 0);
    assert.equal(after.async!.open, false);
    assert.equal(after.async!.people, null);
    assert.equal((await deliveries('meeting.revealed')).length, 1);

    // After that it is live, with the usual steps.
    await runAsyncMeetings(undefined);
    assert.equal((await retro(owner, id)).phase, 'group');
    assert.equal((await deliveries('meeting.revealed')).length, 1);
    assert.equal((await retroAct(owner, id, 'next', { from: 'group' })).statusCode, 204);
    assert.equal((await retro(owner, id)).phase, 'vote');
  });

  test('two servers running the job move it on once', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const deliveries = await listenForReveals(owner);
    const id = await asyncRetrospective(owner);
    await endRetro(id);
    const first = createJobs();
    const second = createJobs();
    first.register(asyncMeetingsJob);
    second.register(asyncMeetingsJob);
    await Promise.all([first.runNow(asyncMeetingsJob.name), second.runNow(asyncMeetingsJob.name)]);
    await Promise.all([runAsyncMeetings(undefined), runAsyncMeetings(undefined)]);
    assert.equal((await retro(owner, id)).phase, 'group');
    assert.equal((await deliveries('meeting.revealed')).length, 1);
  });

  test('the job tells everyone who has it open', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await asyncRetrospective(owner);
    const connection = await member.connect<AsyncRetrospectiveState>(`/ws/retrospectives/${id}`);
    try {
      await connection.waitFor((state) => state.async?.open === true);
      await endRetro(id);
      await runAsyncMeetings(undefined);
      await connection.waitFor((state) => state.phase === 'group');
    } finally {
      connection.close();
    }
  });

  test('can be switched to live early by whoever may move on, but a live one cannot be made async', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const deliveries = await listenForReveals(owner);
    const id = await asyncRetrospective(owner);
    await write(owner, id, 'One card');
    await retroAct(owner, id, 'facilitated', { facilitated: true });

    assert.equal((await retro(member, id)).async!.canSwitchToLive, false);
    assert.equal((await retroAct(member, id, 'mode', { mode: 'live' })).statusCode, 403);
    assert.equal((await retroAct(owner, id, 'mode', { mode: 'async' })).statusCode, 409);
    assert.equal((await retro(owner, id)).async!.canSwitchToLive, true);
    assert.equal((await retroAct(owner, id, 'mode', { mode: 'live' })).statusCode, 204);
    assert.equal((await retro(member, id)).phase, 'group');
    assert.equal((await retroAct(owner, id, 'mode', { mode: 'async' })).statusCode, 409);
    assert.equal((await retroAct(owner, id, 'mode', { mode: 'live' })).statusCode, 204);
    assert.equal((await deliveries('meeting.revealed')).length, 1);

    const live = (await owner('POST', retros, { name: 'Live' })).json().id as string;
    assert.equal((await retroAct(owner, live, 'mode', { mode: 'async' })).statusCode, 409);
  });

  test('moving on from writing is the early end of an async retrospective', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const deliveries = await listenForReveals(owner);
    const id = await asyncRetrospective(owner);
    assert.equal((await retroAct(owner, id, 'next', { from: 'write' })).statusCode, 204);
    const state = await retro(owner, id);
    assert.equal(state.phase, 'group');
    assert.equal(state.async!.open, false);
    assert.equal((await deliveries('meeting.revealed')).length, 1);
  });

  test('people say when they have finished, and the facilitator sees who has', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await asyncRetrospective(owner);
    assert.equal((await retroAct(member, id, 'async/finished', { finished: true })).statusCode, 204);
    // Twice is the same as once.
    await retroAct(member, id, 'async/finished', { finished: true });

    assert.deepEqual((await retro(member, id)).async!.mine, { done: 0, total: null, finished: true });
    assert.deepEqual(
      (await retro(owner, id)).async!.people!.map((person) => [person.name, person.finished]),
      [
        ['member', true],
        ['owner', false],
      ],
    );
    await retroAct(member, id, 'async/finished', { finished: false });
    assert.equal((await retro(member, id)).async!.mine!.finished, false);

    await retroAct(owner, id, 'next', { from: 'write' });
    assert.equal((await retroAct(member, id, 'async/finished', { finished: true })).statusCode, 409);
  });

  test('send reminders once, only to people who have not finished, and only with email', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = await asyncRetrospective(owner);
    await retroAct(owner, id, 'async/finished', { finished: true });
    await db.execute(sql`
      update retrospectives
      set created_at = now() - interval '22 hours', async_ends_at = now() + interval '2 hours'
      where id = ${id}
    `);

    await runAsyncMeetings(undefined);
    assert.equal(outbox.length, 0);
    await runAsyncMeetings(sendEmail);
    assert.deepEqual(outbox.map((email) => email.to), ['member@example.com']);
    assert.match(outbox[0]!.text, new RegExp(`/retrospectives/${id}`));
    await runAsyncMeetings(sendEmail);
    assert.equal(outbox.length, 1);
    assert.ok(member);
  });

  test('belong to a team like any other', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = (await owner('POST', '/api/teams', { name: 'Web' })).json().id as string;
    const id = await asyncRetrospective(owner, { teamId: team });
    const listed = (await owner('GET', `${retros}?team=${team}`)).json() as { id: string }[];
    assert.deepEqual(
      listed.map((entry) => entry.id),
      [id],
    );
  });
});

// ── Health checks ───────────────────────────────────────────────────────────

const healthChecksPath = '/api/health-checks';
const healthCheck = async (call: Visitor, id: string) =>
  (await call('GET', `${healthChecksPath}/${id}`)).json() as HealthCheckState;
const endHealthCheck = (id: string) =>
  db.execute(sql`update health_checks set async_ends_at = now() - interval '1 minute' where id = ${id}`);

describe('async health checks job', () => {
  test('auto-reveals at deadline, pushes over WebSocket, emits webhook once without votes, and skips private', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const deliveries = await listenForReveals(owner);
    const started = await owner('POST', healthChecksPath, { name: 'Q4 Health', async: {} });
    assert.equal(started.statusCode, 200, started.body);
    const id = started.json().id as string;

    const initial = await healthCheck(owner, id);
    const speed = initial.areas.find((area) => area.name === 'Speed')!;
    assert.equal(
      (await member('POST', `${healthChecksPath}/${id}/votes`, { areaId: speed.id, rating: 'red', trend: 'worse' }))
        .statusCode,
      204,
    );

    const connection = await member.connect<HealthCheckState>(`/ws/health-checks/${id}`);
    try {
      await connection.waitFor((state) => state.async?.open === true && state.phase === 'voting');
      await endHealthCheck(id);
      await runAsyncMeetings(undefined);
      const revealed = await connection.waitFor((state) => state.phase === 'discuss');
      assert.equal(revealed.async!.open, false);
      assert.equal(revealed.async!.people, null);
      assert.equal(revealed.areas[0]!.name, 'Speed');
      assert.equal(revealed.currentAreaId, speed.id);
      assert.deepEqual(revealed.areas[0]!.result!.ratings, { green: 0, amber: 0, red: 1 });
    } finally {
      connection.close();
    }

    // Webhook sent once and contains no votes or user identities.
    await runAsyncMeetings(undefined);
    const events = await deliveries('meeting.revealed');
    assert.equal(events.length, 1);
    const payload = events[0]!.payload as { meeting: { id: string; type: string; name: string } };
    assert.equal(payload.meeting.id, id);
    assert.equal(payload.meeting.type, 'health_check');
    assert.ok(!JSON.stringify(payload).includes('red'));

    // Private async health check auto-reveals without emitting a webhook.
    const team = (await owner('POST', '/api/teams', { name: 'Core' })).json().id as string;
    assert.equal((await owner('PUT', `/api/teams/${team}/members/${await userIdOf(owner)}`, {})).statusCode, 204);
    const priv = (
      await owner('POST', healthChecksPath, { name: 'Private Health', teamId: team, isPrivate: true, async: {} })
    ).json().id as string;
    await endHealthCheck(priv);
    await runAsyncMeetings(undefined);
    assert.equal((await healthCheck(owner, priv)).phase, 'discuss');
    assert.equal((await deliveries('meeting.revealed')).length, 1);
  });

  test('sends anonymous reminder emails once only to unfinished people in their locale', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    assert.equal((await member('POST', '/api/auth/update-user', { locale: 'de' })).statusCode, 200);
    const id = (await owner('POST', healthChecksPath, { name: 'Q4 Health', async: {} })).json().id as string;
    const state = await healthCheck(owner, id);
    // Owner finishes all areas; member finishes none.
    for (const area of state.areas) {
      await owner('POST', `${healthChecksPath}/${id}/votes`, { areaId: area.id, rating: 'green' });
    }
    await db.execute(sql`
      update health_checks
      set created_at = now() - interval '22 hours', async_ends_at = now() + interval '2 hours'
      where id = ${id}
    `);

    await runAsyncMeetings(undefined);
    assert.equal(outbox.length, 0);
    await runAsyncMeetings(sendEmail);
    assert.deepEqual(outbox.map((email) => email.to), ['member@example.com']);
    assert.match(outbox[0]!.text, new RegExp(`/health-checks/${id}`));
    assert.match(outbox[0]!.text, /Der asynchrone Health-Check/);
    assert.ok(!outbox[0]!.text.includes('owner'), 'reminder must never mention anyone else');
    assert.ok(!outbox[0]!.text.includes('green'), 'reminder must never leak votes');
    await runAsyncMeetings(sendEmail);
    assert.equal(outbox.length, 1);
    assert.equal(DEFAULT_HEALTH_AREAS.length, 11);
  });
});

// ── Pre-meeting async refinement ────────────────────────────────────────────

const refinementsPath = '/api/refinements';
const refinement = async (call: Visitor, id: string) =>
  (await call('GET', `${refinementsPath}/${id}`)).json() as RefinementState;
const endRefinement = (id: string) =>
  db.execute(sql`update refinements set async_ends_at = now() - interval '1 minute' where id = ${id}`);

describe('async refinement job', () => {
  test('auto-reveals at deadline, prioritizes low-understanding stories, pushes over WebSocket, and emits webhook once', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const deliveries = await listenForReveals(owner);
    const id = (await owner('POST', refinementsPath, { name: 'Sprint 14 Prep', async: {} })).json().id as string;
    await owner('POST', `${refinementsPath}/${id}/stories`, { title: 'Easy copy change' });
    await owner('POST', `${refinementsPath}/${id}/stories`, { title: 'Billing migration' });
    const [easy, hard] = (await refinement(owner, id)).stories.map((story) => story.id);

    await owner('POST', `${refinementsPath}/${id}/async/understanding`, { storyId: easy, value: 'up' });
    await member('POST', `${refinementsPath}/${id}/async/understanding`, { storyId: easy, value: 'up' });
    await owner('POST', `${refinementsPath}/${id}/async/understanding`, { storyId: hard, value: 'down' });

    const connection = await member.connect<RefinementState>(`/ws/refinements/${id}`);
    try {
      await connection.waitFor((state) => state.async?.open === true);
      await endRefinement(id);
      await runAsyncMeetings(undefined);
      const revealed = await connection.waitFor((state) => state.async?.open === false);
      assert.equal(revealed.revealed, true);
      assert.equal(revealed.currentStoryId, hard);
      assert.deepEqual(
        revealed.stories.map((story) => story.id),
        [hard, easy],
      );
    } finally {
      connection.close();
    }

    await runAsyncMeetings(undefined);
    const events = await deliveries('meeting.revealed');
    assert.equal(events.length, 1);
    const payload = events[0]!.payload as { meeting: { id: string; type: string } };
    assert.equal(payload.meeting.id, id);
    assert.equal(payload.meeting.type, 'refinement');
  });

  test('sends reminder emails once only to people who have not checked every story', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = (await owner('POST', refinementsPath, { name: 'Sprint 14 Prep', async: {} })).json().id as string;
    await owner('POST', `${refinementsPath}/${id}/stories`, { title: 'Story A' });
    await owner('POST', `${refinementsPath}/${id}/stories`, { title: 'Story B' });
    const [first, second] = (await refinement(owner, id)).stories.map((story) => story.id);

    await owner('POST', `${refinementsPath}/${id}/async/understanding`, { storyId: first, value: 'up' });
    await owner('POST', `${refinementsPath}/${id}/async/understanding`, { storyId: second, value: 'up' });
    await member('POST', `${refinementsPath}/${id}/async/understanding`, { storyId: first, value: 'sideways' });
    await db.execute(sql`
      update refinements
      set created_at = now() - interval '22 hours', async_ends_at = now() + interval '2 hours'
      where id = ${id}
    `);

    await runAsyncMeetings(undefined);
    assert.equal(outbox.length, 0);
    await runAsyncMeetings(sendEmail);
    assert.deepEqual(outbox.map((email) => email.to), ['member@example.com']);
    assert.match(outbox[0]!.text, new RegExp(`/refinement/${id}`));
    assert.match(outbox[0]!.text, /You have checked 1 of 2 stories/);
    await runAsyncMeetings(sendEmail);
    assert.equal(outbox.length, 1);
  });
});
