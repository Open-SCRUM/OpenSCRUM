import {
  HOME_MEETING_TYPES,
  type HomeInfo,
  type HomeMeeting,
  type HomeMeetingType,
  type LiveMeeting,
  type RetroPhase,
} from '@openscrum/shared';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { db } from './db/client.ts';
import {
  healthChecks,
  planningSessions,
  refinements,
  retrospectives,
  sprintReviews,
  standupDays,
  standups,
  teamMembers,
} from './db/schema.ts';
import {
  healthChecksCodec,
  planningSessionsCodec,
  refinementsCodec,
  retrospectivesCodec,
  sprintReviewsCodec,
  standupsCodec,
} from './org-codecs.ts';
import { getOrgCrypto, type OrgCrypto } from './org-crypto.ts';
import type { LiveChannel, Presence } from './realtime/presence.ts';

/** How many meetings Recent shows. */
const RECENT = 10;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isMeetingType = (value: string): value is HomeMeetingType =>
  (HOME_MEETING_TYPES as readonly string[]).includes(value);

/** A row of `everyMeeting`, as the database hands it back. */
type Row = {
  type: HomeMeetingType;
  id: string;
  name: string;
  team_id: string | null;
  started_at: Date | string;
  phase: string | null;
  async_ends_at: Date | string | null;
  async_revealed_at: Date | string | null;
  is_private: boolean;
};

/**
 * Every kind of meeting in one shape, with the organisation and archived date
 * to filter by. A stand-up runs for many days, so it counts as started on the
 * day it was last opened.
 */
const everyMeeting = sql`(
  select 'planning' as type, ${planningSessions.id} as id, ${planningSessions.name} as name,
    ${planningSessions.teamId} as team_id, ${planningSessions.createdAt} as started_at,
    null as phase, ${planningSessions.asyncEndsAt} as async_ends_at,
    ${planningSessions.asyncRevealedAt} as async_revealed_at,
    false as is_private,
    ${planningSessions.organizationId} as organization_id, ${planningSessions.archivedAt} as archived_at
  from ${planningSessions}
  union all
  select 'refinement', ${refinements.id}, ${refinements.name}, ${refinements.teamId},
    ${refinements.createdAt}, null, ${refinements.asyncEndsAt}, ${refinements.asyncRevealedAt},
    false, ${refinements.organizationId}, ${refinements.archivedAt}
  from ${refinements}
  union all
  select 'retrospective', ${retrospectives.id}, ${retrospectives.name}, ${retrospectives.teamId},
    ${retrospectives.createdAt}, ${retrospectives.phase}, ${retrospectives.asyncEndsAt},
    ${retrospectives.asyncRevealedAt}, ${retrospectives.isPrivate}, ${retrospectives.organizationId}, ${retrospectives.archivedAt}
  from ${retrospectives}
  union all
  select 'health-check', ${healthChecks.id}, ${healthChecks.name}, ${healthChecks.teamId},
    ${healthChecks.createdAt}, null, ${healthChecks.asyncEndsAt}, ${healthChecks.asyncRevealedAt},
    ${healthChecks.isPrivate}, ${healthChecks.organizationId}, ${healthChecks.archivedAt}
  from ${healthChecks}
  union all
  select 'standup', ${standups.id}, ${standups.name}, ${standups.teamId},
    coalesce(
      (select max(${standupDays.createdAt}) from ${standupDays} where ${standupDays.standupId} = ${standups.id}),
      ${standups.createdAt}
    ),
    null, null, null, false, ${standups.organizationId}, ${standups.archivedAt}
  from ${standups}
  union all
  select 'sprint-review', ${sprintReviews.id}, ${sprintReviews.name}, ${sprintReviews.teamId},
    ${sprintReviews.createdAt}, null, null, null, false, ${sprintReviews.organizationId}, ${sprintReviews.archivedAt}
  from ${sprintReviews}
) as meeting`;

const iso = (value: Date | string) => new Date(value).toISOString();

const meetingNameCodec = {
  planning: planningSessionsCodec,
  refinement: refinementsCodec,
  retrospective: retrospectivesCodec,
  'health-check': healthChecksCodec,
  standup: standupsCodec,
  'sprint-review': sprintReviewsCodec,
} as const;

const toMeeting = (row: Row, orgCrypto: OrgCrypto): HomeMeeting => ({
  type: row.type,
  id: row.id,
  name: meetingNameCodec[row.type].decrypt(orgCrypto, { name: row.name }).name,
  teamId: row.team_id,
  startedAt: iso(row.started_at),
  phase: (row.phase as RetroPhase | null) ?? null,
  asyncEndsAt: row.async_ends_at === null ? null : iso(row.async_ends_at),
  asyncRevealedAt: row.async_revealed_at === null ? null : iso(row.async_revealed_at),
  isPrivate: Boolean(row.is_private && row.team_id !== null),
});

const uuids = (ids: string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

/**
 * The home page: what is happening now in the viewer's teams, and what
 * happened last. Live meetings come from presence, so they work the same with
 * either real-time backend (see realtime/).
 */
export const homeRoutes: FastifyPluginAsync<{ presence: Presence }> = async (app, { presence }) => {
  app.addHook('preValidation', app.requireOrg);

  app.get('/api/home', async (request): Promise<HomeInfo> => {
    const { organizationId, user } = request.org!;

    // A meeting for the whole organisation belongs to everyone; someone in no
    // team sees every meeting, as they would have no home page otherwise.
    const teamIds = (
      await db
        .select({ id: teamMembers.teamId })
        .from(teamMembers)
        .where(and(eq(teamMembers.userId, user.id), eq(teamMembers.organizationId, organizationId)))
    ).map((row) => row.id);
    const visible = (conditions: SQL[]) =>
      sql.join(
        [
          sql`organization_id = ${organizationId}::uuid`,
          sql`archived_at is null`,
          ...(teamIds.length > 0
            ? [sql`(team_id is null or team_id in (${uuids(teamIds)}))`]
            : [sql`(not is_private or team_id is null)`]),
          ...conditions,
        ],
        sql` and `,
      );
    const find = (conditions: SQL[], limit: number) =>
      db.execute(sql`
        select type, id, name, team_id, started_at, phase, async_ends_at, async_revealed_at, is_private
        from ${everyMeeting}
        where ${visible(conditions)}
        order by started_at desc, id
        limit ${limit}
      `) as unknown as Promise<Row[]>;

    // Every meeting channel is `org:<organisation>:<kind>:<id>` (see each kind's routes).
    const prefix = `org:${organizationId}:`;
    const channels = new Map<string, LiveChannel>(
      presence.live(prefix).flatMap((entry) => {
        const [type = '', id = ''] = entry.channel.slice(prefix.length).split(':');
        return isMeetingType(type) && UUID.test(id) && entry.participants.length > 0
          ? [[`${type}:${id.toLowerCase()}`, entry] as const]
          : [];
      }),
    );
    const ids = [...new Set([...channels.keys()].map((key) => key.split(':')[1]!))];
    const keyOf = (meeting: HomeMeeting) => `${meeting.type}:${meeting.id}`;

    const orgCrypto = await getOrgCrypto(organizationId);
    // An id is one meeting's, but the kind is checked too, as the channel names it.
    const most = ids.length * HOME_MEETING_TYPES.length;
    const live: LiveMeeting[] = (ids.length > 0 ? await find([sql`id in (${uuids(ids)})`], most) : [])
      .map((row) => toMeeting(row, orgCrypto))
      .flatMap((meeting) => {
        const channel = channels.get(keyOf(meeting));
        return channel
          ? [{ ...meeting, participants: channel.participants, liveSince: channel.since.toISOString() }]
          : [];
      })
      .sort((a, b) => a.liveSince.localeCompare(b.liveSince) || a.name.localeCompare(b.name));

    // The live ones are already at the top, so Recent is the others.
    const isLive = new Set(live.map(keyOf));
    const recent = (await find([], RECENT + live.length))
      .map((row) => toMeeting(row, orgCrypto))
      .filter((meeting) => !isLive.has(keyOf(meeting)))
      .slice(0, RECENT);

    return { live, recent, teamIds };
  });
};
