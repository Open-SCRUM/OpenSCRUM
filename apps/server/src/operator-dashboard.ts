import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fromNodeHeaders } from 'better-auth/node';
import {
  OPERATOR_ERROR_DAYS,
  OPERATOR_FUNNEL_PERIODS,
  OPERATOR_METRICS,
  OPERATOR_MEETING_TYPES,
  OPERATOR_ORGANISATION_SORTS,
  type OperatorErrorGroup,
  type OperatorFeature,
  type OperatorFunnel,
  type OperatorFunnelPeriod,
  type OperatorHeadline,
  type OperatorMetric,
  type OperatorOrganisations,
  type OperatorOrganisationSort,
  type OperatorOverview,
} from '@openscrum/shared';
import { eq, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Auth } from './auth.ts';
import { config } from './config.ts';
import { db } from './db/client.ts';
import { trackerRejections } from './db/schema.ts';
import { describeEmailFailure, type SendEmail } from './email.ts';
import { fail } from './http.ts';
import { instanceSetting, isInstanceAdmin } from './instance-settings.ts';

// What an instance administrator sees of how the install is used. Every figure
// is counted from OpenSCRUM's own database: nothing is sent anywhere and
// nothing is tracked to make them. They are counts and aggregates only, never
// meeting content (story titles, cards, notes, votes) or one person's activity.
// Organisation names appear only in the hosted service's organisations list.

const DAY_MS = 86_400_000;
/** How many weeks the weekly figures go back, this one included. */
const WEEKS = 12;
/** Figures are worked out at most this often (per server instance); the Refresh button skips the wait. */
const CACHE_MS = 5 * 60_000;
const ORGANISATIONS_PER_PAGE = 25;

// ── Email and tracker outcomes ──────────────────────────────────────────────
// Nothing else keeps these, so they are noted as they happen.

let lastEmailSent: Date | undefined;
let lastEmailError: { at: Date; message: string } | undefined;

/**
 * Wraps how email is sent so that the dashboard can say when it last worked and
 * when it last failed. It is kept in memory: it starts empty when the server
 * does, and each server instance has its own.
 */
export function recordEmailOutcome(send: SendEmail | undefined): SendEmail | undefined {
  if (!send) return undefined;
  return async (email) => {
    try {
      await send(email);
      lastEmailSent = new Date();
    } catch (error) {
      lastEmailError = { at: new Date(), message: describeEmailFailure(error).slice(0, 300) };
      throw error;
    }
  };
}

/** Notes that a tracker refused a connection's saved details, so that it needs connecting again. */
export const noteTrackerRejection = (connectionId: string) =>
  db
    .insert(trackerRejections)
    .values({ connectionId })
    .onConflictDoUpdate({ target: trackerRejections.connectionId, set: { rejectedAt: sql`now()` } })
    .then(() => undefined);

/** The connection was saved again, so what the tracker refused before no longer counts. */
export const clearTrackerRejection = (connectionId: string) =>
  db
    .delete(trackerRejections)
    .where(eq(trackerRejections.connectionId, connectionId))
    .then(() => undefined);

// ── Working out the figures ─────────────────────────────────────────────────

const number = (value: unknown) => Number(value ?? 0);
const day = (date: Date) => date.toISOString().slice(0, 10);
const startOfDay = (date: Date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
/** The Monday that starts the week a date is in (weeks run Monday to Sunday, in UTC). */
const startOfWeek = (date: Date) => {
  const midnight = startOfDay(date);
  return new Date(midnight.getTime() - ((midnight.getUTCDay() + 6) % 7) * DAY_MS);
};

/** A time as a parameter of a query. */
const stamp = (date: Date) => sql`${date.toISOString()}::timestamptz`;

/** The rows a query returned, which `db.execute` hands back as an array. */
const rows = async (query: SQL) => (await db.execute(query)) as unknown as Record<string, unknown>[];

// The tables written by Better Auth keep times without a time zone, always in
// UTC. Everything below turns every time into one with a zone before comparing.
const utc = (column: string) => sql.raw(`${column} at time zone 'UTC'`);

/**
 * Every meeting that was held, of any type, with the organisation and the
 * person who made it. A meeting counts from when it was created; one that was
 * archived still counts, and one deleted by the organisation or by its
 * retention setting does not.
 */
const MEETINGS = sql`
  meetings as (
    select 'planning' as kind, organization_id, created_by, created_at from planning_sessions
    union all select 'refinement', organization_id, created_by, created_at from refinements
    union all select 'retrospective', organization_id, created_by, created_at from retrospectives
    union all select 'health-check', organization_id, created_by, created_at from health_checks
    -- STAND-UPS: not counted yet. Their tables (standups, standup_days) arrived
    -- after this was written, and it has to be decided what one stand-up
    -- meeting is: a stand-up, which lasts for weeks, or each day of one. Then
    -- add a branch for it here, add 'stand-up' to OPERATOR_MEETING_TYPES in
    -- packages/shared, and give it a label in OperatorDashboard.tsx.
  )`;

/**
 * How many things happened in each day or week since a date, per metric (and
 * per meeting type, as `type:<kind>`), as rows of metric, bucket and count.
 * Buckets with nothing are not returned.
 */
async function bucketed(unit: 'day' | 'week', since: Date) {
  // Times with a zone are cut into UTC days and weeks; the others already are UTC.
  const bucket = (zoned: boolean) =>
    sql.raw(`to_char(date_trunc('${unit}', created_at${zoned ? " at time zone 'UTC'" : ''}), 'YYYY-MM-DD')`);
  const result = await rows(sql`
    with ${MEETINGS}
    select 'organisations' as metric, ${bucket(false)} as bucket, count(*) as n
      from organisations where ${utc('created_at')} >= ${stamp(since)} group by 2
    union all
    select 'people', ${bucket(false)}, count(distinct user_id)
      from members where ${utc('created_at')} >= ${stamp(since)} group by 2
    union all
    select 'signUps', ${bucket(false)}, count(*)
      from users where ${utc('created_at')} >= ${stamp(since)} group by 2
    union all
    select 'activeOrganisations', ${bucket(true)}, count(distinct organization_id)
      from meetings where created_at >= ${stamp(since)} group by 2
    union all
    select 'meetings', ${bucket(true)}, count(*)
      from meetings where created_at >= ${stamp(since)} group by 2
    union all
    select 'type:' || kind, ${bucket(true)}, count(*)
      from meetings where created_at >= ${stamp(since)} group by kind, 2
  `);
  const counts = new Map<string, number>();
  for (const row of result) counts.set(`${row.metric}|${row.bucket}`, number(row.n));
  return (metric: string, buckets: string[]) => buckets.map((key) => counts.get(`${metric}|${key}`) ?? 0);
}

/** The figures for the whole install. `now` is a parameter so that tests can choose the day. */
export async function computeOverview(multiTenant: boolean, now = new Date()): Promise<OperatorOverview> {
  const today = startOfDay(now);
  const since7 = new Date(today.getTime() - 6 * DAY_MS);
  const since30 = new Date(today.getTime() - 29 * DAY_MS);
  const thisWeek = startOfWeek(now);
  const firstWeek = new Date(thisWeek.getTime() - (WEEKS - 1) * 7 * DAY_MS);
  const days = Array.from({ length: 30 }, (_, index) => day(new Date(since30.getTime() + index * DAY_MS)));
  const weeks = Array.from({ length: WEEKS }, (_, index) => day(new Date(firstWeek.getTime() + index * 7 * DAY_MS)));

  // For each headline figure: all time, the last 30 days and the last 7 days.
  const [totals] = await rows(sql`
    with ${MEETINGS}
    select
      o.a as organisations_all, o.d30 as organisations_30, o.d7 as organisations_7,
      p.a as people_all, p.d30 as people_30, p.d7 as people_7,
      s.a as sign_ups_all, s.d30 as sign_ups_30, s.d7 as sign_ups_7,
      a.a as active_all, a.d30 as active_30, a.d7 as active_7,
      m.a as meetings_all, m.d30 as meetings_30, m.d7 as meetings_7
    from
      (select count(*) as a,
              count(*) filter (where ${utc('created_at')} >= ${stamp(since30)}) as d30,
              count(*) filter (where ${utc('created_at')} >= ${stamp(since7)}) as d7
         from organisations) o,
      (select count(distinct user_id) as a,
              count(distinct user_id) filter (where ${utc('created_at')} >= ${stamp(since30)}) as d30,
              count(distinct user_id) filter (where ${utc('created_at')} >= ${stamp(since7)}) as d7
         from members) p,
      (select count(*) as a,
              count(*) filter (where ${utc('created_at')} >= ${stamp(since30)}) as d30,
              count(*) filter (where ${utc('created_at')} >= ${stamp(since7)}) as d7
         from users) s,
      (select count(distinct organization_id) as a,
              count(distinct organization_id) filter (where created_at >= ${stamp(since30)}) as d30,
              count(distinct organization_id) filter (where created_at >= ${stamp(since7)}) as d7
         from meetings) a,
      (select count(*) as a,
              count(*) filter (where created_at >= ${stamp(since30)}) as d30,
              count(*) filter (where created_at >= ${stamp(since7)}) as d7
         from meetings) m
  `);
  const daily = await bucketed('day', since30);
  const weekly = await bucketed('week', firstWeek);

  const prefixes: Record<OperatorMetric, string> = {
    organisations: 'organisations',
    people: 'people',
    signUps: 'sign_ups',
    activeOrganisations: 'active',
    meetings: 'meetings',
  };
  const headline: OperatorHeadline[] = OPERATOR_METRICS.map((metric) => {
    const prefix = prefixes[metric];
    return {
      metric,
      last7Days: number(totals?.[`${prefix}_7`]),
      last30Days: number(totals?.[`${prefix}_30`]),
      allTime: number(totals?.[`${prefix}_all`]),
      trend: {
        last7Days: daily(metric, days).slice(-7),
        last30Days: daily(metric, days),
        allTime: weekly(metric, weeks),
      },
    };
  });

  const [use] = await rows(sql`
    select
      (select count(*) from organisations) as organisations,
      (select count(distinct organization_id) from teams) as teams,
      (select count(distinct organization_id) from planning_sessions where guest_link is not null) as guest_links,
      (select count(distinct organization_id) from tracker_connections where provider = 'jira' and deployment = 'cloud') as jira_cloud,
      (select count(distinct organization_id) from tracker_connections where provider = 'jira' and deployment = 'datacenter') as jira_data_center,
      (select count(distinct organization_id) from tracker_connections where provider = 'linear') as linear,
      (select count(distinct organization_id) from tracker_connections where estimate_write_back <> 'off') as write_back_on,
      (select count(distinct organization_id) from planning_stories where estimate_sent_at is not null) as estimates_written,
      (select count(distinct organization_id) from retrospective_actions where sent_provider is not null) as actions_sent,
      (select count(distinct organization_id) from api_tokens) as api_tokens,
      (select count(distinct organization_id) from webhooks) as webhooks
  `);
  const feature = (id: string, label: string, column: string): OperatorFeature => ({
    id,
    label,
    organisations: number(use?.[column]),
  });
  const features = [
    feature('teams', 'Teams', 'teams'),
    feature('guest-links', 'Guest links on planning sessions', 'guest_links'),
    feature('tracker-jira-cloud', 'Jira Cloud connected', 'jira_cloud'),
    feature('tracker-jira-data-center', 'Jira Data Center connected', 'jira_data_center'),
    feature('tracker-linear', 'Linear connected', 'linear'),
    feature('write-back-on', 'Estimate write-back turned on', 'write_back_on'),
    feature('estimates-written', 'Estimates written to a tracker', 'estimates_written'),
    feature('actions-sent', 'Action items sent to a tracker', 'actions_sent'),
    feature('api-tokens', 'API tokens', 'api_tokens'),
    feature('webhooks', 'Webhooks', 'webhooks'),
  ];

  const [state] = await rows(sql`
    select
      (select count(*) from webhooks where enabled and failing_since is not null) as webhooks_failing,
      (select count(*) from webhooks where disabled_reason is not null) as webhooks_turned_off,
      (select count(*) from tracker_rejections) as trackers_to_reconnect,
      pg_database_size(current_database()) as database_bytes,
      (select count(distinct instance_id) from realtime_presence where last_seen > now() - interval '30 seconds') as instances
  `);
  const jobs = await rows(sql`
    select distinct on (job) job, started_at, finished_at, ok, error
      from job_runs order by job, started_at desc
  `);

  const provider = instanceSetting('RESEND_API_KEY') ? 'resend' : instanceSetting('SMTP_URL') ? 'smtp' : null;
  return {
    generatedAt: now.toISOString(),
    multiTenant,
    headline,
    weeks,
    meetingsByType: OPERATOR_MEETING_TYPES.map((type) => ({ type, counts: weekly(`type:${type}`, weeks) })),
    organisationCount: number(use?.organisations),
    features,
    health: {
      email: {
        provider,
        sender: provider ? (instanceSetting('EMAIL_FROM') ?? null) : null,
        lastSentAt: lastEmailSent?.toISOString() ?? null,
        lastError: lastEmailError
          ? { at: lastEmailError.at.toISOString(), message: lastEmailError.message }
          : null,
      },
      jobs: jobs.map((run) => ({
        name: String(run.job),
        startedAt: new Date(run.started_at as string).toISOString(),
        finishedAt: new Date(run.finished_at as string).toISOString(),
        ok: Boolean(run.ok),
        error: (run.error as string | null) ?? null,
      })),
      webhooks: { failing: number(state?.webhooks_failing), turnedOff: number(state?.webhooks_turned_off) },
      trackersToReconnect: number(state?.trackers_to_reconnect),
      databaseBytes: number(state?.database_bytes),
      version: appVersion(),
      realtime: {
        mode: config.REALTIME,
        instances: config.REALTIME === 'postgres' ? number(state?.instances) : null,
      },
    },
  };
}

/** The version of the app, from the package.json at the root of the project, if it has one. */
function appVersion() {
  try {
    const root = path.resolve(import.meta.dirname, '../../../package.json');
    const { version } = JSON.parse(readFileSync(root, 'utf8')) as { version?: unknown };
    return typeof version === 'string' ? version : null;
  } catch {
    return null;
  }
}

/** What became of the people who signed up in a period: counted once per person, and each step includes the next. */
export async function computeFunnel(period: OperatorFunnelPeriod, now = new Date()): Promise<OperatorFunnel> {
  const since = period === 'all' ? null : new Date(startOfDay(now).getTime() - (Number(period) - 1) * DAY_MS);
  const [counts] = await rows(sql`
    with ${MEETINGS},
    held as (
      select created_by as user_id, count(distinct date_trunc('week', created_at at time zone 'UTC')) as weeks
        from meetings where created_by is not null group by created_by
    ),
    cohort as (
      select u.email_verified as confirmed,
             exists (select 1 from members m where m.user_id = u.id) as in_organisation,
             coalesce(h.weeks, 0) as weeks
        from users u left join held h on h.user_id = u.id
        ${since ? sql`where ${utc('u.created_at')} >= ${stamp(since)}` : sql``}
    )
    select
      count(*) as signed_up,
      count(*) filter (where confirmed) as confirmed,
      count(*) filter (where in_organisation) as in_organisation,
      count(*) filter (where in_organisation and weeks >= 1) as first_meeting,
      count(*) filter (where in_organisation and weeks >= 2) as second_week
    from cohort
  `);
  return {
    period,
    steps: [
      { id: 'signed-up', label: 'Signed up', count: number(counts?.signed_up) },
      { id: 'confirmed', label: 'Confirmed their email', count: number(counts?.confirmed) },
      { id: 'in-organisation', label: 'In an organisation', count: number(counts?.in_organisation) },
      { id: 'first-meeting', label: 'Held a first meeting', count: number(counts?.first_meeting) },
      { id: 'second-week', label: 'Held a meeting in a second week', count: number(counts?.second_week) },
    ],
  };
}

type OrganisationRow = OperatorOrganisations['rows'][number];

/** Every organisation with its size and when it last held a meeting. Only the hosted service lists these. */
async function computeOrganisations(): Promise<OrganisationRow[]> {
  const result = await rows(sql`
    with ${MEETINGS}
    select o.name, ${utc('o.created_at')} as created_at, coalesce(m.members, 0) as members, l.last_meeting_at
      from organisations o
      left join (select organization_id, count(*) as members from members group by organization_id) m
        on m.organization_id = o.id
      left join (select organization_id, max(created_at) as last_meeting_at from meetings group by organization_id) l
        on l.organization_id = o.id
  `);
  return result.map((row) => ({
    name: String(row.name),
    createdAt: new Date(row.created_at as string).toISOString(),
    members: number(row.members),
    lastMeetingAt: row.last_meeting_at ? new Date(row.last_meeting_at as string).toISOString() : null,
  }));
}

/** One page of the organisations, filtered by a search of their names and sorted. */
export function pageOfOrganisations(
  all: OrganisationRow[],
  { search, sort, descending, page }: { search: string; sort: OperatorOrganisationSort; descending: boolean; page: number },
): OperatorOrganisations {
  const needle = search.trim().toLowerCase();
  const matching = needle ? all.filter((row) => row.name.toLowerCase().includes(needle)) : [...all];
  const direction = descending ? -1 : 1;
  const order = (a: OrganisationRow, b: OrganisationRow) => {
    if (sort === 'name') return a.name.localeCompare(b.name);
    if (sort === 'members') return a.members - b.members;
    const first = a[sort] ?? '';
    const second = b[sort] ?? '';
    // An organisation that never held a meeting counts as the oldest.
    return first < second ? -1 : first > second ? 1 : 0;
  };
  matching.sort((a, b) => direction * order(a, b) || a.name.localeCompare(b.name));
  const lastPage = Math.max(1, Math.ceil(matching.length / ORGANISATIONS_PER_PAGE));
  const current = Math.min(Math.max(1, page), lastPage);
  return {
    total: matching.length,
    page: current,
    pageSize: ORGANISATIONS_PER_PAGE,
    rows: matching.slice((current - 1) * ORGANISATIONS_PER_PAGE, current * ORGANISATIONS_PER_PAGE),
  };
}

/** The most groups of errors shown, the most recent first. */
const ERROR_GROUPS = 50;

/** The errors of the last few days, grouped by source and message (see errors.ts). */
export async function computeRecentErrors(now = new Date()): Promise<OperatorErrorGroup[]> {
  const since = new Date(now.getTime() - OPERATOR_ERROR_DAYS * DAY_MS);
  const result = await rows(sql`
    with recent as (
      select * from error_events where occurred_at >= ${stamp(since)}
    ),
    groups as (
      select source, message, count(*) as n, min(occurred_at) as first_seen, max(occurred_at) as last_seen
        from recent group by source, message order by last_seen desc limit ${ERROR_GROUPS}
    )
    select g.source, g.message, g.n, g.first_seen, g.last_seen, l.route, l.method, l.release, l.stack
      from groups g
      cross join lateral (
        select route, method, release, stack from recent r
         where r.source = g.source and r.message = g.message
         order by r.occurred_at desc limit 1
      ) l
     order by g.last_seen desc
  `);
  return result.map((row) => ({
    source: row.source === 'browser' ? 'browser' : 'server',
    message: String(row.message),
    count: number(row.n),
    firstSeen: new Date(row.first_seen as string).toISOString(),
    lastSeen: new Date(row.last_seen as string).toISOString(),
    route: (row.route as string | null) ?? null,
    method: (row.method as string | null) ?? null,
    release: String(row.release),
    stack: (row.stack as string | null) ?? null,
  }));
}

const funnelPeriod = (value: unknown): OperatorFunnelPeriod =>
  OPERATOR_FUNNEL_PERIODS.find((period) => period === value) ?? '30';

/** What instance administrators use to see how the install is used and how it is doing. */
export const operatorDashboardRoutes: FastifyPluginAsync<{ auth: Auth }> = async (app, { auth }) => {
  const multiTenant = auth.multiTenant;

  // What was worked out is kept for a few minutes, so that a busy install is
  // not counted on every visit. It is per server instance.
  const cache = new Map<string, { at: number; value: Promise<unknown> }>();
  function cached<Value>(key: string, work: () => Promise<Value>): Promise<Value> {
    const found = cache.get(key);
    if (found && Date.now() - found.at < CACHE_MS) return found.value as Promise<Value>;
    const value = work();
    cache.set(key, { at: Date.now(), value });
    // A failure is not kept: the next visit tries again.
    value.catch(() => cache.delete(key));
    return value;
  }

  async function requireAdmin(request: FastifyRequest) {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    if (!session) fail(401, 'Not signed in');
    if (!(await isInstanceAdmin(session.user, auth))) fail(403, 'Only instance administrators can do this.');
  }

  app.get('/api/instance/operator', async (request) => {
    await requireAdmin(request);
    return cached('overview', () => computeOverview(multiTenant));
  });

  // Counts again on the next visit, for someone who does not want to wait for the cache to expire.
  app.post('/api/instance/operator/refresh', async (request, reply) => {
    await requireAdmin(request);
    cache.clear();
    return reply.code(204).send();
  });

  // Not kept like the figures: an error that just happened should show at once.
  app.get('/api/instance/operator/errors', async (request) => {
    await requireAdmin(request);
    return computeRecentErrors();
  });

  // Only the hosted service has people signing up for themselves.
  app.get<{ Querystring: { period?: string } }>('/api/instance/operator/funnel', async (request) => {
    await requireAdmin(request);
    if (!multiTenant) fail(404, 'The funnel is only for the hosted service.');
    const period = funnelPeriod(request.query.period);
    return cached(`funnel:${period}`, () => computeFunnel(period));
  });

  // Names the organisations, which only the operator of a hosted service has any business seeing.
  app.get<{ Querystring: { search?: string; sort?: string; direction?: string; page?: string } }>(
    '/api/instance/operator/organisations',
    async (request) => {
      await requireAdmin(request);
      if (!multiTenant) fail(404, 'The list of organisations is only for the hosted service.');
      const { search = '', sort, direction, page } = request.query;
      const all = await cached('organisations', computeOrganisations);
      return pageOfOrganisations(all, {
        search: search.slice(0, 100),
        sort: OPERATOR_ORGANISATION_SORTS.find((known) => known === sort) ?? 'name',
        descending: direction === 'desc',
        page: Number(page) || 1,
      });
    },
  );
};
