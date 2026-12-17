import { sql, type SQL } from 'drizzle-orm';
import { db } from './db/client.ts';
import {
  healthChecks,
  planningSessions,
  planningStories,
  refinements,
  refinementStories,
  retrospectives,
  sprintReviews,
  standups,
} from './db/schema.ts';
import { fail } from './http.ts';
import { effectiveMeetingCap, effectiveStoryCap } from './org-quotas.ts';

// How much one organisation may hold, so that one account cannot fill the
// hosted service's database. The numbers are MEETINGS_PER_ORGANISATION and
// STORIES_PER_ORGANISATION (see rate-limits.ts); 0, the default for a
// self-hosted install, means no limit. Archived meetings count: they are
// still stored. Going over is a 409, as with the other caps on what is stored
// (API tokens, guests): waiting does not help, deleting does.

/** The database, or a transaction under way, to count with. */
type Executor = Pick<typeof db, 'execute' | 'select'>;

const total = async (counts: SQL[], executor: Executor) => {
  const [row] = await executor.execute<{ count: number }>(
    sql`select (${sql.join(counts, sql` + `)})::int as count`,
  );
  return row?.count ?? 0;
};

/** How many meetings of every kind the organisation has, archived ones included. */
export const meetingCount = (organizationId: string, executor: Executor = db) =>
  total(
    [planningSessions, retrospectives, refinements, healthChecks, standups, sprintReviews].map(
      (table) => sql`(select count(*) from ${table} where ${table.organizationId} = ${organizationId})`,
    ),
    executor,
  );

/** How many stories the organisation has in planning sessions and refinement meetings. */
export const storyCount = (organizationId: string, executor: Executor = db) =>
  total(
    [
      sql`(select count(*) from ${planningStories} where ${planningStories.sessionId} in
        (select ${planningSessions.id} from ${planningSessions} where ${planningSessions.organizationId} = ${organizationId}))`,
      sql`(select count(*) from ${refinementStories} where ${refinementStories.refinementId} in
        (select ${refinements.id} from ${refinements} where ${refinements.organizationId} = ${organizationId}))`,
    ],
    executor,
  );

/** Refuses with a 409 when the organisation already has `max` meetings (or its per-organisation override). */
export async function checkMeetingQuota(organizationId: string, max: number) {
  const limit = await effectiveMeetingCap(organizationId, max);
  if (limit === 0) return;
  if ((await meetingCount(organizationId)) >= limit) {
    fail(
      409,
      `This organisation has ${limit} meetings, as many as it can hold. Delete some it no longer needs to start another.`,
    );
  }
}

/** Refuses with a 409 when `adding` more stories would take the organisation over `max` (or its per-organisation override). */
export async function checkStoryQuota(organizationId: string, max: number, adding = 1, executor: Executor = db) {
  const limit = await effectiveStoryCap(organizationId, max, executor);
  if (limit === 0) return;
  const count = await storyCount(organizationId, executor);
  if (count + adding <= limit) return;
  if (count >= limit) {
    fail(
      409,
      `This organisation has ${limit} stories, as many as it can hold. Delete meetings it no longer needs to add more.`,
    );
  }
  fail(409, `This organisation has room for ${limit - count} more stories, fewer than you are adding.`);
}
