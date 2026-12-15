import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { HealthCheckState, RecurringSeries, RetrospectiveState, SeriesCurrent } from '@openscrum/shared';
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

// Loaded after testing.ts, which switches to the test database first.
const { CREATE_AHEAD_MS, createNextMeeting, runRecurringMeetings } = await import('./recurring-meetings.ts');
const { healthChecksCodec, retrospectivesCodec } = await import('./org-codecs.ts');
const { getOrgCrypto, isEncryptedValue } = await import('./org-crypto.ts');

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

/** A date and time to schedule for: next year, so that it is always in the future. */
const startsAt = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 0, 14, 10, 0));

const schedule = (call: Visitor, body: object) => call('POST', '/api/recurring', body);

/** Starts a retrospective with settings of its own, and schedules the next one from it. */
async function scheduledRetro(call: Visitor, repeatWeeks: number | null = 2) {
  const team = (await call('POST', '/api/teams', { name: 'Web' })).json().id as string;
  const id = (
    await call('POST', '/api/retrospectives', {
      name: 'Sprint 12',
      template: 'starfish',
      votesPerPerson: 5,
      icebreaker: true,
      teamId: team,
    })
  ).json().id as string;
  await call('POST', `/api/retrospectives/${id}/facilitated`, { facilitated: true });
  // A guest link on this one is not carried over to the next ones.
  assert.equal((await call('POST', `/api/retrospectives/${id}/guest-link`, {})).statusCode, 204);
  const response = await schedule(call, {
    kind: 'retrospective',
    meetingId: id,
    name: 'Web retro',
    startsAt: startsAt.toISOString(),
    timeZone: 'Europe/London',
    repeatWeeks,
  });
  assert.equal(response.statusCode, 200, response.body);
  return { id, team, series: response.json() as RecurringSeries };
}

const meetingsOf = async (table: 'retrospectives' | 'health_checks', seriesId: string) => {
  const rows = await db.execute<{
    id: string;
    organization_id: string;
    name: string;
    team_id: string | null;
    scheduled_for: string | null;
    guest_link: string | null;
    created_by: string | null;
    facilitated: boolean;
  }>(sql`select * from ${sql.raw(table)} where series_id = ${seriesId} and scheduled_for is not null
    order by scheduled_for`);
  const codec = table === 'retrospectives' ? retrospectivesCodec : healthChecksCodec;
  return Promise.all(
    rows.map(async (row) => {
      assert.equal(isEncryptedValue(row.name), true);
      const orgCrypto = await getOrgCrypto(row.organization_id);
      return { ...row, name: codec.decrypt(orgCrypto, { name: row.name }).name };
    }),
  );
};

const seriesRow = async (id: string) =>
  (await db.execute<{ next_at: string | null; paused_at: string | null }>(
    sql`select next_at, paused_at from recurring_meetings where id = ${id}`,
  ))[0];

describe('scheduling the next meeting', () => {
  test('records the series, and the meeting it was scheduled from points at it', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const { id, team, series } = await scheduledRetro(owner);
    assert.equal(series.kind, 'retrospective');
    assert.equal(series.name, 'Web retro');
    assert.equal(series.teamId, team);
    assert.equal(series.startsAt, startsAt.toISOString());
    assert.equal(series.nextAt, startsAt.toISOString());
    assert.equal(series.repeatWeeks, 2);
    assert.equal(series.paused, false);
    assert.equal(series.canChange, true);
    assert.match(series.link, new RegExp(`/scheduled/${series.id}$`));
    const state = (await owner('GET', `/api/retrospectives/${id}`)).json() as RetrospectiveState;
    assert.equal(state.seriesId, series.id);
    // It is listed with what is still to come, and only once.
    const listed = (await owner('GET', '/api/recurring?kind=retrospective')).json() as RecurringSeries[];
    assert.deepEqual(listed.map((entry) => entry.id), [series.id]);
    assert.deepEqual((await owner('GET', '/api/recurring?kind=health-check')).json(), []);
    // A meeting is scheduled once: the series is changed, not added to.
    const again = await schedule(owner, {
      kind: 'retrospective',
      meetingId: id,
      name: 'Again',
      startsAt: startsAt.toISOString(),
      timeZone: 'Europe/London',
      repeatWeeks: null,
    });
    assert.equal(again.statusCode, 409);
  });

  test('a meeting made by a series that is over can schedule the next one, and the old link still opens it', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const { id: first, series: once } = await scheduledRetro(owner, null);
    await runRecurringMeetings(new Date(startsAt.getTime() - HOUR_MS));
    const [made] = await meetingsOf('retrospectives', once.id);
    // The series is over, so the meeting it made offers to schedule the next one.
    const madeState = (await owner('GET', `/api/retrospectives/${made!.id}`)).json() as RetrospectiveState;
    assert.equal(madeState.seriesId, null);
    // The one it was scheduled from still shows it, now that its next one exists.
    assert.equal(((await owner('GET', `/api/retrospectives/${first}`)).json() as RetrospectiveState).seriesId, once.id);

    const later = new Date(startsAt.getTime() + 4 * WEEK_MS);
    const next = await schedule(owner, {
      kind: 'retrospective',
      meetingId: made!.id,
      name: 'Web retro',
      startsAt: later.toISOString(),
      timeZone: 'Europe/London',
      repeatWeeks: null,
    });
    assert.equal(next.statusCode, 200, next.body);
    const nextSeries = next.json() as RecurringSeries;
    assert.notEqual(nextSeries.id, once.id);
    assert.equal(((await owner('GET', `/api/retrospectives/${made!.id}`)).json() as RetrospectiveState).seriesId, nextSeries.id);

    // The first series' link still opens the meeting it made; the new one's has none yet.
    const old = (await owner('GET', `/api/recurring/${once.id}/current`)).json() as SeriesCurrent;
    assert.equal(old.meetingId, made!.id);
    const fresh = (await owner('GET', `/api/recurring/${nextSeries.id}/current`)).json() as SeriesCurrent;
    assert.equal(fresh.meetingId, null);
    assert.equal(fresh.nextAt, later.toISOString());

    // The job makes the new one, with the same settings, once.
    await runRecurringMeetings(new Date(later.getTime() - HOUR_MS));
    await runRecurringMeetings(new Date(later.getTime() - HOUR_MS));
    const again = await meetingsOf('retrospectives', nextSeries.id);
    assert.equal(again.length, 1);
    const state = (await owner('GET', `/api/retrospectives/${again[0]!.id}`)).json() as RetrospectiveState;
    assert.equal(state.columns[0]?.key, 'keep-doing');
    assert.equal(state.votesPerPerson, 5);
    assert.equal((await meetingsOf('retrospectives', once.id)).length, 1, 'the first series keeps its meeting');
  });

  test('two requests at once schedule one series', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = (await owner('POST', '/api/retrospectives', { name: 'Sprint 2' })).json().id as string;
    const body = {
      kind: 'retrospective',
      meetingId: id,
      name: 'Retro',
      startsAt: startsAt.toISOString(),
      timeZone: 'UTC',
      repeatWeeks: 1,
    };
    const codes = (await Promise.all([schedule(owner, body), schedule(owner, body)])).map((r) => r.statusCode);
    assert.deepEqual(codes.sort(), [200, 409]);
    const rows = await db.execute<{ count: number }>(
      sql`select count(*)::int as count from recurring_meetings where scheduled_from = ${id}`,
    );
    assert.equal(rows[0]!.count, 1);
  });

  test('refuses a time in the past, an unknown time zone and a repeat of more than 4 weeks', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = (await owner('POST', '/api/retrospectives', { name: 'Sprint 1' })).json().id as string;
    const body = {
      kind: 'retrospective',
      meetingId: id,
      name: 'Retro',
      startsAt: startsAt.toISOString(),
      timeZone: 'Europe/London',
      repeatWeeks: 1,
    };
    assert.equal((await schedule(owner, { ...body, startsAt: '2020-01-01T10:00:00Z' })).statusCode, 400);
    assert.equal((await schedule(owner, { ...body, timeZone: 'Mars/Olympus_Mons' })).statusCode, 400);
    assert.equal((await schedule(owner, { ...body, repeatWeeks: 5 })).statusCode, 400);
    assert.equal((await schedule(owner, { ...body, repeatWeeks: 0 })).statusCode, 400);
    assert.equal(
      (await schedule(owner, { ...body, meetingId: '00000000-0000-4000-8000-000000000000' })).statusCode,
      404,
    );
  });

  test('cannot reach another organisation’s meetings or series', async () => {
    const { owner } = await organisationWithMember(hosted);
    const { id, series } = await scheduledRetro(owner);
    const other = visitor(hosted);
    await signUp(other, 'other@example.com');
    await createOrganisation(other, 'Other');
    assert.equal((await other('GET', `/api/recurring/${series.id}`)).statusCode, 404);
    assert.equal((await other('GET', `/api/recurring/${series.id}/invite.ics`)).statusCode, 404);
    assert.equal((await other('GET', `/api/recurring/${series.id}/current`)).statusCode, 404);
    assert.equal((await other('DELETE', `/api/recurring/${series.id}`)).statusCode, 404);
    assert.deepEqual((await other('GET', '/api/recurring')).json(), []);
    const theirs = await schedule(other, {
      kind: 'retrospective',
      meetingId: id,
      name: 'Not theirs',
      startsAt: startsAt.toISOString(),
      timeZone: 'UTC',
      repeatWeeks: null,
    });
    assert.equal(theirs.statusCode, 404);
  });
});

describe('the job that creates the meetings', () => {
  test('creates the next retrospective once, the day before, with the same settings', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const { team, series } = await scheduledRetro(owner);

    // Two days ahead it is too early.
    await runRecurringMeetings(new Date(startsAt.getTime() - 2 * DAY_MS));
    assert.equal((await meetingsOf('retrospectives', series.id)).length, 0);

    // The day before, it is created; running again, even at once, creates no other.
    const dayBefore = new Date(startsAt.getTime() - CREATE_AHEAD_MS + HOUR_MS);
    await Promise.all([runRecurringMeetings(dayBefore), runRecurringMeetings(dayBefore)]);
    await runRecurringMeetings(dayBefore);
    const created = await meetingsOf('retrospectives', series.id);
    assert.equal(created.length, 1);
    const [meeting] = created;
    assert.equal(meeting!.name, 'Web retro');
    assert.equal(meeting!.team_id, team);
    assert.equal(new Date(meeting!.scheduled_for!).toISOString(), startsAt.toISOString());
    assert.equal(meeting!.guest_link, null, 'no guest link by default');
    assert.equal(meeting!.facilitated, true);

    const state = (await owner('GET', `/api/retrospectives/${meeting!.id}`)).json() as RetrospectiveState;
    assert.deepEqual(
      state.columns.map((column) => column.key),
      ['keep-doing', 'less-of', 'more-of', 'stop-doing', 'start-doing'],
    );
    assert.equal(state.votesPerPerson, 5);
    assert.equal(state.phase, 'write');
    assert.equal(typeof state.icebreaker, 'number', 'it opens with an icebreaker, as the first did');
    assert.equal(state.seriesId, series.id);
    assert.equal(state.canFacilitate, true, 'whoever scheduled it hosts');

    // The next date is two weeks on.
    const next = await seriesRow(series.id);
    assert.equal(new Date(next!.next_at!).getTime(), startsAt.getTime() + 2 * WEEK_MS);
    // The series' link leads to the meeting.
    const current = (await owner('GET', `/api/recurring/${series.id}/current`)).json() as SeriesCurrent;
    assert.deepEqual(current, {
      kind: 'retrospective',
      meetingId: meeting!.id,
      nextAt: new Date(next!.next_at!).toISOString(),
    });
  });

  test('creates one meeting for a date when two runs reach it at once', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const { series } = await scheduledRetro(owner);
    const dayBefore = new Date(startsAt.getTime() - HOUR_MS);
    const results = await Promise.all([createNextMeeting(series.id, dayBefore), createNextMeeting(series.id, dayBefore)]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal((await meetingsOf('retrospectives', series.id)).length, 1);
  });

  test('stops after a meeting that does not repeat', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const { series } = await scheduledRetro(owner, null);
    await runRecurringMeetings(new Date(startsAt.getTime() - HOUR_MS));
    await runRecurringMeetings(new Date(startsAt.getTime() + 10 * WEEK_MS));
    assert.equal((await meetingsOf('retrospectives', series.id)).length, 1);
    assert.equal((await seriesRow(series.id))!.next_at, null);
    // It is no longer listed with what is to come.
    assert.deepEqual((await owner('GET', '/api/recurring?kind=retrospective')).json(), []);
  });

  test('skips the dates it missed rather than making up for them', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const { series } = await scheduledRetro(owner, 1);
    // Five weeks later, as after the server was down: one meeting, for the next date still to come.
    const later = new Date(startsAt.getTime() + 5 * WEEK_MS - HOUR_MS);
    await runRecurringMeetings(later);
    const created = await meetingsOf('retrospectives', series.id);
    assert.equal(created.length, 1);
    assert.equal(new Date(created[0]!.scheduled_for!).getTime(), startsAt.getTime() + 5 * WEEK_MS);
  });

  test('creates a health check with the areas of the one it was scheduled from', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const id = (await owner('POST', '/api/health-checks', { name: 'Q1 health' })).json().id as string;
    const before = (await owner('GET', `/api/health-checks/${id}`)).json() as HealthCheckState;
    // One area fewer, and one of the team's own.
    await owner('DELETE', `/api/health-checks/${id}/areas/${before.areas[0]!.id}`);
    await owner('POST', `/api/health-checks/${id}/areas`, { name: 'On-call', green: 'Quiet', red: 'Pager storms' });
    const areas = ((await owner('GET', `/api/health-checks/${id}`)).json() as HealthCheckState).areas.map(
      (area) => [area.name, area.green, area.red],
    );
    const response = await schedule(owner, {
      kind: 'health-check',
      meetingId: id,
      name: 'Monthly health',
      startsAt: startsAt.toISOString(),
      timeZone: 'Europe/Berlin',
      repeatWeeks: 4,
    });
    assert.equal(response.statusCode, 200, response.body);
    const series = response.json() as RecurringSeries;
    assert.equal(((await owner('GET', `/api/health-checks/${id}`)).json() as HealthCheckState).seriesId, series.id);

    await runRecurringMeetings(new Date(startsAt.getTime() - HOUR_MS));
    const created = await meetingsOf('health_checks', series.id);
    assert.equal(created.length, 1);
    const state = (await owner('GET', `/api/health-checks/${created[0]!.id}`)).json() as HealthCheckState;
    assert.equal(state.name, 'Monthly health');
    assert.equal(state.phase, 'setup');
    assert.deepEqual(state.areas.map((area) => [area.name, area.green, area.red]), areas);
    assert.equal(created[0]!.guest_link, null);
  });
});

describe('pausing and stopping a series', () => {
  test('a paused series creates nothing, and carries on from the next date to come', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const { series } = await scheduledRetro(owner, 1);
    const paused = await owner('POST', `/api/recurring/${series.id}/pause`, { paused: true });
    assert.equal((paused.json() as RecurringSeries).paused, true);
    await runRecurringMeetings(new Date(startsAt.getTime() - HOUR_MS));
    assert.equal((await meetingsOf('retrospectives', series.id)).length, 0);

    const resumed = await owner('POST', `/api/recurring/${series.id}/pause`, { paused: false });
    assert.equal((resumed.json() as RecurringSeries).paused, false);
    await runRecurringMeetings(new Date(startsAt.getTime() - HOUR_MS));
    assert.equal((await meetingsOf('retrospectives', series.id)).length, 1);
  });

  test('stopping keeps the meetings it created, without the series', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const { id, series } = await scheduledRetro(owner);
    await runRecurringMeetings(new Date(startsAt.getTime() - HOUR_MS));
    assert.equal((await owner('DELETE', `/api/recurring/${series.id}`)).statusCode, 204);
    assert.equal((await owner('GET', `/api/recurring/${series.id}`)).statusCode, 404);
    const left = await db.execute<{ count: number }>(
      sql`select count(*)::int as count from retrospectives where organization_id =
        (select organization_id from retrospectives where id = ${id})`,
    );
    assert.equal(left[0]!.count, 2);
    const state = (await owner('GET', `/api/retrospectives/${id}`)).json() as RetrospectiveState;
    assert.equal(state.seriesId, null);
  });

  test('only whoever scheduled it, an owner or an admin can pause or stop it', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const id = (await member('POST', '/api/retrospectives', { name: 'Sprint 3' })).json().id as string;
    const series = (
      await schedule(member, {
        kind: 'retrospective',
        meetingId: id,
        name: 'Retro',
        startsAt: startsAt.toISOString(),
        timeZone: 'UTC',
        repeatWeeks: 1,
      })
    ).json() as RecurringSeries;
    const { series: owners } = await scheduledRetro(owner);
    // A member sees the owner's series, but cannot change it.
    assert.equal(((await member('GET', `/api/recurring/${owners.id}`)).json() as RecurringSeries).canChange, false);
    assert.equal((await member('POST', `/api/recurring/${owners.id}/pause`, { paused: true })).statusCode, 403);
    assert.equal((await member('DELETE', `/api/recurring/${owners.id}`)).statusCode, 403);
    // Their own they can, and the owner can too.
    assert.equal((await member('POST', `/api/recurring/${series.id}/pause`, { paused: true })).statusCode, 200);
    assert.equal((await owner('DELETE', `/api/recurring/${series.id}`)).statusCode, 204);
  });
});

describe('the calendar invite', () => {
  test('is an .ics download with the series’ UID, its rule and the meeting link', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const { series } = await scheduledRetro(owner);
    const response = await owner('GET', series.calendar.ics);
    assert.equal(response.statusCode, 200);
    assert.match(String(response.headers['content-type']), /^text\/calendar/);
    assert.match(String(response.headers['content-disposition']), /attachment; filename="invite\.ics"/);
    const lines = response.body.replace(/\r\n /g, '').split('\r\n');
    assert.ok(lines.some((line) => line.startsWith(`UID:${series.id}@`)));
    assert.ok(lines.includes('RRULE:FREQ=WEEKLY;INTERVAL=2'));
    assert.ok(lines.includes(`DESCRIPTION:${series.link}`));
    assert.ok(lines.includes('DTSTART;TZID=Europe/London:' + `${startsAt.getUTCFullYear()}0114T100000`));
    // The links say the same.
    assert.equal(new URL(series.calendar.google).searchParams.get('recur'), 'RRULE:FREQ=WEEKLY;INTERVAL=2');
    assert.equal(new URL(series.calendar.outlook).searchParams.get('subject'), 'Web retro');
  });
});
