import { boolean, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { trackerConnections } from './tracker-schema.ts';

/**
 * How each run of a scheduled job went (see `jobs.ts`): the operator dashboard
 * shows the latest. Only the last 100 runs of each job are kept. This belongs
 * to the whole instance, not to an organisation, and holds no meeting content.
 */
export const jobRuns = pgTable(
  'job_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** The job's name, as registered. */
    job: text('job').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }).notNull(),
    ok: boolean('ok').notNull(),
    /** Why the run failed, shortened; null when it went well. */
    error: text('error'),
  },
  (table) => [index('job_runs_job_started_idx').on(table.job, table.startedAt)],
);

/**
 * Tracker connections the tracker has refused since they were last saved, so
 * that the operator dashboard can say how many need connecting again. A
 * connection that is saved again, or removed, has no row.
 */
export const trackerRejections = pgTable('tracker_rejections', {
  connectionId: uuid('connection_id')
    .primaryKey()
    .references(() => trackerConnections.id, { onDelete: 'cascade' }),
  rejectedAt: timestamp('rejected_at', { withTimezone: true }).notNull().defaultNow(),
});
