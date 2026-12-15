import { MAX_AUDIT_RETENTION_DAYS, MIN_AUDIT_RETENTION_DAYS } from '@openscrum/shared';
import { eq, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { deleteOldAuditEvents, recordAuditEvent } from './audit-log.ts';
import { db } from './db/client.ts';
import { retentionSettings } from './db/schema.ts';
import { fail } from './http.ts';
import { jobs, type Job } from './jobs.ts';
import { deleteOldDeliveries } from './webhooks.ts';

/** The shortest time meetings can be kept for. */
export const MIN_RETENTION_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

const settingsSchema = z.object({
  enabled: z.boolean(),
  days: z.number().int().min(MIN_RETENTION_DAYS).max(3650),
  keepSkeleton: z.boolean(),
  auditRetentionDays: z
    .number()
    .int()
    .min(MIN_AUDIT_RETENTION_DAYS)
    .max(MAX_AUDIT_RETENTION_DAYS)
    .nullable()
    .optional(),
});

type Executor = Pick<typeof db, 'execute'>;

const idList = (ids: string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

/**
 * When a meeting was last changed. None of the meeting tables has an
 * `updated_at`, so this is the newest time found on the meeting or on what is
 * in it: a story, card, group, action item or guest being added, a story being
 * revealed, refreshed, planned or sent to the tracker, an action item being
 * ticked off or dropped (both set its `done_at`), or the session being
 * archived. Votes and notes carry no time of their own: they are made while a
 * story or card is new or just revealed, and leave no later trace; nor do an
 * action item's owner and due day. A meeting where only a vote or a note was changed long
 * after everything else therefore counts as unchanged since then. (`greatest`
 * skips missing times.)
 */
const lastChange = {
  planning: sql`greatest(
    s.created_at,
    s.archived_at,
    (select max(greatest(st.created_at, st.revealed_at, st.refreshed_at, st.estimate_sent_at))
      from planning_stories st where st.session_id = s.id),
    (select max(g.created_at) from planning_guests g where g.session_id = s.id)
  )`,
  retrospective: sql`greatest(
    s.created_at,
    (select max(c.created_at) from retrospective_cards c where c.retrospective_id = s.id),
    (select max(g.created_at) from retrospective_guests g where g.meeting_id = s.id),
    (select max(g.created_at) from retrospective_groups g where g.retrospective_id = s.id),
    (select max(greatest(a.created_at, a.done_at))
      from retrospective_actions a where a.retrospective_id = s.id)
  )`,
  refinement: sql`greatest(
    s.created_at,
    (select max(greatest(st.created_at, st.revealed_at, st.refreshed_at, st.planned_at))
      from refinement_stories st where st.refinement_id = s.id),
    (select max(cr.created_at)
      from refinement_criteria cr join refinement_stories st on st.id = cr.story_id
      where st.refinement_id = s.id),
    (select max(g.created_at) from refinement_guests g where g.meeting_id = s.id)
  )`,
  healthCheck: sql`greatest(
    s.created_at,
    s.revealed_at,
    (select max(greatest(a.created_at, a.done_at))
      from health_check_actions a where a.health_check_id = s.id),
    (select max(g.created_at) from health_check_guests g where g.meeting_id = s.id)
  )`,
  // A day of a stand-up. The stand-up itself recurs, so it is never old: its days are.
  standupDay: sql`greatest(
    s.created_at,
    (select max(a.updated_at) from standup_answers a where a.day_id = s.id),
    (select max(i.created_at) from standup_issues i where i.day_id = s.id),
    (select max(b.created_at) from standup_blockers b where b.day_id = s.id),
    (select max(greatest(c.created_at, c.done_at)) from standup_actions c where c.day_id = s.id)
  )`,
  sprintReview: sql`greatest(
    s.created_at,
    s.archived_at,
    (select max(greatest(i.created_at, i.demoed_at))
      from sprint_review_items i where i.sprint_review_id = s.id),
    (select max(f.created_at) from sprint_review_feedback f where f.sprint_review_id = s.id),
    (select max(r.created_at) from sprint_review_reactions r where r.sprint_review_id = s.id),
    (select max(greatest(a.created_at, a.done_at))
      from sprint_review_actions a where a.sprint_review_id = s.id),
    (select max(g.created_at) from sprint_review_guests g where g.meeting_id = s.id)
  )`,
};

type Old = {
  /** Every meeting not changed since the cut-off, including ones already reduced to a skeleton. */
  planning: string[];
  retrospectives: string[];
  refinements: string[];
  healthChecks: string[];
  sprintReviews: string[];
  /** Days of stand-ups. */
  standupDays: string[];
  /** Capacity plans: they are not meetings, so there is no skeleton of one. */
  capacityPlans: string[];
  /** Of those, the ones already reduced to a skeleton. */
  skeletons: Set<string>;
};

/** The meetings of an organisation that have not changed since `cutoff`. */
async function findOld(tx: Executor, organizationId: string, cutoff: Date): Promise<Old> {
  const before = sql`${cutoff.toISOString()}::timestamptz`;
  const find = async (table: string, change: SQL, marker: string) =>
    (await tx.execute(sql`
      select s.id::text as id,
        exists(select 1 from retention_skeletons k where k.${sql.raw(marker)} = s.id) as skeleton
      from ${sql.raw(table)} s
      where s.organization_id = ${organizationId}::uuid and ${change} < ${before}
    `)) as unknown as { id: string; skeleton: boolean }[];

  const planning = await find('planning_sessions', lastChange.planning, 'planning_session_id');
  const retrospectives = await find('retrospectives', lastChange.retrospective, 'retrospective_id');
  const refinements = await find('refinements', lastChange.refinement, 'refinement_id');
  const healthChecks = await find('health_checks', lastChange.healthCheck, 'health_check_id');
  const sprintReviews = await find('sprint_reviews', lastChange.sprintReview, 'sprint_review_id');
  // A day is reduced to a skeleton when it has been marked so, not through the skeletons table.
  const standupDays = (await tx.execute(sql`
    select s.id::text as id, s.reduced_at is not null as skeleton
    from standup_days s
    where s.organization_id = ${organizationId}::uuid and ${lastChange.standupDay} < ${before}
  `)) as unknown as { id: string; skeleton: boolean }[];
  // A capacity plan is old when nothing in it, such as a person's days away, was changed since the cut-off.
  const capacityPlans = (await tx.execute(sql`
    select id::text as id from capacity_plans
    where organization_id = ${organizationId}::uuid and updated_at < ${before}
  `)) as unknown as { id: string }[];
  const all = [...planning, ...retrospectives, ...refinements, ...healthChecks, ...sprintReviews, ...standupDays];
  return {
    planning: planning.map((row) => row.id),
    retrospectives: retrospectives.map((row) => row.id),
    refinements: refinements.map((row) => row.id),
    healthChecks: healthChecks.map((row) => row.id),
    sprintReviews: sprintReviews.map((row) => row.id),
    standupDays: standupDays.map((row) => row.id),
    capacityPlans: capacityPlans.map((row) => row.id),
    skeletons: new Set(all.filter((row) => row.skeleton).map((row) => row.id)),
  };
}

/**
 * The old retrospectives, health checks and sprint reviews whose open action
 * items must stay. An open item is on its team's action list, and in every one
 * of the team's meetings, until it is done or dropped (see action-items.ts),
 * so it is kept however old its meeting is, and the meeting with it. A closed
 * one (done or dropped: `done_at` is set for both) goes with the meeting.
 */
async function carried(tx: Executor, old: Old): Promise<Set<string>> {
  const withOpen = async (table: string, actions: string, column: string, ids: string[]) =>
    ids.length === 0
      ? []
      : ((await tx.execute(sql`
          select s.id::text as id from ${sql.raw(table)} s
          where s.id in (${idList(ids)})
            and exists(select 1 from ${sql.raw(actions)} a
              where a.${sql.raw(column)} = s.id and a.done_at is null)
        `)) as unknown as { id: string }[]);
  const rows = [
    ...(await withOpen('retrospectives', 'retrospective_actions', 'retrospective_id', old.retrospectives)),
    ...(await withOpen('health_checks', 'health_check_actions', 'health_check_id', old.healthChecks)),
    ...(await withOpen('sprint_reviews', 'sprint_review_actions', 'sprint_review_id', old.sprintReviews)),
  ];
  return new Set(rows.map((row) => row.id));
}

/** What a run would do for one organisation: the meetings it would delete or reduce to a skeleton. */
async function plan(tx: Executor, organizationId: string, days: number, keepSkeleton: boolean) {
  const old = await findOld(tx, organizationId, new Date(Date.now() - days * DAY_MS));
  const keep = await carried(tx, old);
  // A skeleton is only made once. When meetings are deleted instead, the
  // skeletons of earlier runs go as well.
  const todo = (ids: string[]) => (keepSkeleton ? ids.filter((id) => !old.skeletons.has(id)) : ids);
  return {
    planning: todo(old.planning),
    retrospectives: todo(old.retrospectives),
    refinements: todo(old.refinements),
    healthChecks: todo(old.healthChecks),
    sprintReviews: todo(old.sprintReviews),
    standupDays: todo(old.standupDays),
    capacityPlans: old.capacityPlans,
    /** Old retrospectives, health checks and sprint reviews that only lose what is not an open action item. */
    carried: keep,
  };
}

/** How many meetings these settings would delete or reduce to a skeleton right now. */
export async function countOldMeetings(organizationId: string, days: number, keepSkeleton: boolean) {
  const todo = await plan(db, organizationId, days, keepSkeleton);
  return (
    todo.planning.length +
    todo.retrospectives.length +
    todo.refinements.length +
    todo.healthChecks.length +
    todo.sprintReviews.length +
    todo.standupDays.length
  );
}

/** Deletes or reduces one organisation's old meetings, all or none. */
async function clean(organizationId: string, days: number, keepSkeleton: boolean) {
  await db.transaction(async (tx) => {
    const todo = await plan(tx, organizationId, days, keepSkeleton);
    const org = sql`${organizationId}::uuid`;

    // Planning sessions. Votes and guests say who did what; a story keeps only
    // its estimate, and one without an estimate goes.
    if (todo.planning.length > 0) {
      const ids = idList(todo.planning);
      if (keepSkeleton) {
        await tx.execute(sql`delete from planning_votes where story_id in
          (select id from planning_stories where session_id in (${ids}))`);
        await tx.execute(sql`delete from planning_guests where session_id in (${ids})`);
        await tx.execute(sql`delete from planning_observers where session_id in (${ids})`);
        await tx.execute(sql`delete from planning_stories
          where session_id in (${ids}) and estimate is null`);
        await tx.execute(sql`update planning_stories set title = '', description = null,
          source = null, external_id = null, external_key = null, external_url = null,
          issue_type = null, status = null, labels = '{}', assignee = null,
          estimate_error = null where session_id in (${ids})`);
        await tx.execute(sql`update planning_sessions set guest_link = null,
          current_story_id = null, created_by = null, facilitator_id = null
          where id in (${ids})`);
        await tx.execute(sql`insert into retention_skeletons (organization_id, planning_session_id)
          select ${org}, id from planning_sessions where id in (${ids})`);
      } else {
        await tx.execute(sql`delete from planning_sessions where id in (${ids})`);
      }
    }

    // Retrospectives, refinement meetings and health checks reduced to a
    // skeleton lose their guests, who are named, and their guest link, so
    // that nobody can join what is left. A deleted meeting takes them with it.
    const noGuests = async (table: string, guests: string, ids: SQL) => {
      await tx.execute(sql`delete from ${sql.raw(guests)} where meeting_id in (${ids})`);
      await tx.execute(sql`update ${sql.raw(table)} set guest_link = null, guest_link_expires_at = null
        where id in (${ids})`);
    };

    // Retrospectives. One with open action items, which are still on the
    // team's list, keeps those and loses the rest, in both modes.
    const lose = todo.retrospectives.filter((id) => !todo.carried.has(id));
    const trim = todo.retrospectives.filter((id) => todo.carried.has(id));
    if (lose.length > 0) {
      const ids = idList(lose);
      if (keepSkeleton) {
        await noGuests('retrospectives', 'retrospective_guests', ids);
        await tx.execute(sql`delete from retrospective_votes where retrospective_id in (${ids})`);
        await tx.execute(sql`delete from retrospective_cards where retrospective_id in (${ids})`);
        await tx.execute(sql`delete from retrospective_groups where retrospective_id in (${ids})`);
        await tx.execute(sql`delete from retrospective_actions where retrospective_id in (${ids})`);
        await tx.execute(sql`update retrospectives set created_by = null where id in (${ids})`);
        await tx.execute(sql`insert into retention_skeletons (organization_id, retrospective_id)
          select ${org}, id from retrospectives where id in (${ids})`);
      } else {
        await tx.execute(sql`delete from retrospectives where id in (${ids})`);
      }
    }
    if (trim.length > 0) {
      const ids = idList(trim);
      await noGuests('retrospectives', 'retrospective_guests', ids);
      await tx.execute(sql`delete from retrospective_votes where retrospective_id in (${ids})`);
      await tx.execute(sql`delete from retrospective_cards where retrospective_id in (${ids})`);
      await tx.execute(sql`delete from retrospective_groups where retrospective_id in (${ids})`);
      await tx.execute(sql`delete from retrospective_actions
        where retrospective_id in (${ids}) and done_at is not null`);
    }

    // Refinement meetings. Their stories have no agreed estimate (that is
    // planning's), so a skeleton is just the meeting's name and date.
    if (todo.refinements.length > 0) {
      const ids = idList(todo.refinements);
      if (keepSkeleton) {
        await noGuests('refinements', 'refinement_guests', ids);
        await tx.execute(sql`update refinements set current_story_id = null, created_by = null
          where id in (${ids})`);
        await tx.execute(sql`delete from refinement_stories where refinement_id in (${ids})`);
        await tx.execute(sql`insert into retention_skeletons (organization_id, refinement_id)
          select ${org}, id from refinements where id in (${ids})`);
      } else {
        await tx.execute(sql`delete from refinements where id in (${ids})`);
      }
    }

    // Health checks. A skeleton is the health check's name and date: its
    // areas (and with them the votes and notes) and action items go. One with
    // open action items keeps those, without their area, and loses the rest,
    // in both modes, as a retrospective does.
    const healthLose = todo.healthChecks.filter((id) => !todo.carried.has(id));
    const healthTrim = todo.healthChecks.filter((id) => todo.carried.has(id));
    if (healthTrim.length > 0) {
      const ids = idList(healthTrim);
      await noGuests('health_checks', 'health_check_guests', ids);
      await tx.execute(sql`update health_checks set current_area_id = null, created_by = null,
        facilitator_id = null where id in (${ids})`);
      await tx.execute(sql`delete from health_check_actions
        where health_check_id in (${ids}) and done_at is not null`);
      await tx.execute(sql`delete from health_check_areas where health_check_id in (${ids})`);
    }
    if (healthLose.length > 0) {
      const ids = idList(healthLose);
      if (keepSkeleton) {
        await noGuests('health_checks', 'health_check_guests', ids);
        await tx.execute(sql`update health_checks set current_area_id = null, created_by = null,
          facilitator_id = null where id in (${ids})`);
        await tx.execute(sql`delete from health_check_actions where health_check_id in (${ids})`);
        await tx.execute(sql`delete from health_check_areas where health_check_id in (${ids})`);
        await tx.execute(sql`insert into retention_skeletons (organization_id, health_check_id)
          select ${org}, id from health_checks where id in (${ids})`);
      } else {
        await tx.execute(sql`delete from health_checks where id in (${ids})`);
      }
    }

    // Sprint reviews. A skeleton keeps the meeting's name, date and sprint goal
    // outcome; items, feedback, reactions, guests and closed action items go.
    // Reviews with open action items keep those open items in both modes.
    const reviewLose = todo.sprintReviews.filter((id) => !todo.carried.has(id));
    const reviewTrim = todo.sprintReviews.filter((id) => todo.carried.has(id));
    if (reviewTrim.length > 0) {
      const ids = idList(reviewTrim);
      await noGuests('sprint_reviews', 'sprint_review_guests', ids);
      await tx.execute(sql`update sprint_reviews set current_item_id = null, created_by = null,
        facilitator_id = null, goal_notes = '' where id in (${ids})`);
      await tx.execute(sql`delete from sprint_review_reactions where sprint_review_id in (${ids})`);
      await tx.execute(sql`delete from sprint_review_feedback where sprint_review_id in (${ids})`);
      await tx.execute(sql`delete from sprint_review_items where sprint_review_id in (${ids})`);
      await tx.execute(sql`delete from sprint_review_actions
        where sprint_review_id in (${ids}) and done_at is not null`);
    }
    if (reviewLose.length > 0) {
      const ids = idList(reviewLose);
      if (keepSkeleton) {
        await noGuests('sprint_reviews', 'sprint_review_guests', ids);
        await tx.execute(sql`update sprint_reviews set current_item_id = null, created_by = null,
          facilitator_id = null, goal_notes = '' where id in (${ids})`);
        await tx.execute(sql`delete from sprint_review_reactions where sprint_review_id in (${ids})`);
        await tx.execute(sql`delete from sprint_review_feedback where sprint_review_id in (${ids})`);
        await tx.execute(sql`delete from sprint_review_items where sprint_review_id in (${ids})`);
        await tx.execute(sql`delete from sprint_review_actions where sprint_review_id in (${ids})`);
        await tx.execute(sql`insert into retention_skeletons (organization_id, sprint_review_id)
          select ${org}, id from sprint_reviews where id in (${ids})`);
      } else {
        await tx.execute(sql`delete from sprint_reviews where id in (${ids})`);
      }
    }

    // Days of stand-ups. A day that is kept as a skeleton is just its date: what
    // people wrote, the issues they ticked and the blockers go. Action items that
    // are not done are still to do, so they stay (without their day, if it goes).
    if (todo.standupDays.length > 0) {
      const ids = idList(todo.standupDays);
      await tx.execute(sql`delete from standup_actions where day_id in (${ids}) and done_at is not null`);
      if (keepSkeleton) {
        await tx.execute(sql`delete from standup_answers where day_id in (${ids})`);
        await tx.execute(sql`delete from standup_blockers where day_id in (${ids})`);
        await tx.execute(sql`delete from standup_issues where day_id in (${ids})`);
        await tx.execute(sql`update standup_days set speaker_id = null, live = false,
          reduced_at = now() where id in (${ids})`);
      } else {
        await tx.execute(sql`delete from standup_days where id in (${ids})`);
      }
    }

    // Capacity plans. Who was away is personal and goes with the plan, in both modes.
    if (todo.capacityPlans.length > 0) {
      await tx.execute(sql`delete from capacity_plans where id in (${idList(todo.capacityPlans)})`);
    }

    // Scheduled meetings (recurring-meetings.ts). A series still to come, or
    // paused, is a setting like a stand-up, so it is never old. One that is
    // over, a meeting scheduled once that has been created, goes once its
    // date is older than the cut-off, in both modes; its meetings stay, as
    // the rules above have them.
    await tx.execute(sql`delete from recurring_meetings
      where organization_id = ${org} and next_at is null
        and starts_at < ${new Date(Date.now() - days * DAY_MS).toISOString()}::timestamptz`);
  });
}

/** Applies every organisation's retention setting. Each organisation only ever touches its own meetings and audit log. */
export async function runRetention() {
  const rows = await db
    .select()
    .from(retentionSettings)
    .where(or(eq(retentionSettings.enabled, true), isNotNull(retentionSettings.auditRetentionDays)));
  for (const row of rows) {
    if (row.enabled) {
      // One organisation failing must not hold back the others.
      await clean(row.organizationId, row.days, row.keepSkeleton).catch((error) =>
        console.error(`Deleting old meetings failed for organisation ${row.organizationId}:`, error),
      );
      // Webhook deliveries carry meeting names, so they are kept no longer than the meetings are.
      await deleteOldDeliveries(row.organizationId, row.days).catch((error) =>
        console.error(`Deleting old webhook deliveries failed for organisation ${row.organizationId}:`, error),
      );
    }
    if (row.auditRetentionDays !== null) {
      await deleteOldAuditEvents(row.organizationId, row.auditRetentionDays).catch((error) =>
        console.error(`Deleting old audit log events failed for organisation ${row.organizationId}:`, error),
      );
    }
  }
}

const RETENTION_JOB = 'retention';

/** The daily clean-up. Register it with the server's jobs. */
export const retentionJob: Job = { name: RETENTION_JOB, everyMs: DAY_MS, run: runRetention };

export const retentionRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', app.requireOrg);
  app.addHook('preHandler', async (request) => {
    const { role } = request.org!;
    if (role !== 'owner' && role !== 'admin') {
      fail(403, 'Only an owner or admin can choose how long meetings are kept.');
    }
  });

  app.get('/api/retention', async (request) => {
    const [row] = await db
      .select()
      .from(retentionSettings)
      .where(eq(retentionSettings.organizationId, request.org!.organizationId));
    return {
      enabled: row?.enabled ?? false,
      days: row?.days ?? 90,
      keepSkeleton: row?.keepSkeleton ?? false,
      auditRetentionDays: row?.auditRetentionDays ?? null,
      nextRunAt: jobs.nextRunAt(RETENTION_JOB)?.toISOString() ?? null,
    };
  });

  // How many meetings settings would delete if they were saved now.
  app.get('/api/retention/preview', async (request) => {
    const query = request.query as Record<string, string>;
    const parsed = settingsSchema.omit({ enabled: true }).safeParse({
      days: Number(query.days),
      keepSkeleton: query.keepSkeleton === 'true',
    });
    if (!parsed.success) fail(400, `Meetings can be kept for ${MIN_RETENTION_DAYS} days at the least.`);
    const count = await countOldMeetings(
      request.org!.organizationId,
      parsed.data.days,
      parsed.data.keepSkeleton,
    );
    return { count };
  });

  app.put('/api/retention', async (request, reply) => {
    const body = settingsSchema.safeParse(request.body);
    if (!body.success) fail(400, `Meetings can be kept for ${MIN_RETENTION_DAYS} days at the least.`);
    const { user, organizationId } = request.org!;
    const { enabled, days, keepSkeleton, auditRetentionDays } = body.data;
    const values = {
      enabled,
      days,
      keepSkeleton,
      ...(auditRetentionDays !== undefined ? { auditRetentionDays } : {}),
    };
    await db
      .insert(retentionSettings)
      .values({ organizationId, ...values })
      .onConflictDoUpdate({
        target: retentionSettings.organizationId,
        set: { ...values, updatedAt: new Date() },
      });
    await recordAuditEvent({
      organizationId,
      actor: user,
      action: 'retention.updated',
      targetType: 'retention_settings',
      targetId: organizationId,
      metadata: {
        enabled,
        days,
        keepSkeleton,
        auditRetentionDays: auditRetentionDays ?? null,
      },
    });
    return reply.code(204).send();
  });
};
