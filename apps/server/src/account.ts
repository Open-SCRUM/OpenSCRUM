import { fromNodeHeaders } from 'better-auth/node';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { listActionItems } from './action-items.ts';
import type { Auth } from './auth.ts';
import { db } from './db/client.ts';
import {
  accounts,
  actionReminderOptOuts,
  capacityAvailability,
  capacityPlans,
  members,
  organisations,
  planningSessions,
  planningStories,
  planningVotes,
  recurringMeetings,
  refinementChecks,
  refinements,
  refinementStories,
  retrospectiveCards,
  retrospectives,
  retrospectiveVotes,
  standupAnswers,
  standupDays,
  standups,
  users,
} from './db/schema.ts';
import { fail } from './http.ts';
import {
  capacityPlansCodec,
  planningSessionsCodec,
  planningStoriesCodec,
  recurringMeetingsCodec,
  refinementsCodec,
  refinementStoriesCodec,
  retrospectiveCardsCodec,
  retrospectiveGroupsCodec,
  retrospectivesCodec,
  standupAnswersCodec,
  standupDaysCodec,
  standupsCodec,
} from './org-codecs.ts';
import { getOrgCryptoMap } from './org-crypto.ts';

/**
 * What a person can do with their own account, whichever organisation they
 * are working in: see where they belong, and download a copy of their data.
 * Leaving, transferring ownership and deleting go through Better Auth's own
 * routes (see `auth.ts`).
 */
export const accountRoutes: FastifyPluginAsync<{ auth: Auth }> = async (app, { auth }) => {
  /** The signed-in user, or an error response. */
  async function requireUser(request: FastifyRequest) {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    return session?.user ?? fail(401, 'Not signed in');
  }

  // The organisations they belong to, with what they may do in each, and
  // whether they have a password to confirm deleting the account with.
  app.get('/api/account', async (request) => {
    const user = await requireUser(request);
    const memberships = await db
      .select({
        organizationId: members.organizationId,
        name: organisations.name,
        role: members.role,
        // Everyone else in the organisation, and the other owners among them.
        others: sql<number>`(select count(*)::int from ${members} other where other.organization_id = ${members.organizationId} and other.user_id <> ${members.userId})`,
        otherOwners: sql<number>`(select count(*)::int from ${members} other where other.organization_id = ${members.organizationId} and other.user_id <> ${members.userId} and other.role = 'owner')`,
      })
      .from(members)
      .innerJoin(organisations, eq(organisations.id, members.organizationId))
      .where(eq(members.userId, user.id))
      .orderBy(asc(members.createdAt));
    const [password] = await db
      .select({ id: accounts.id })
      .from(accounts)
      .where(
        and(
          eq(accounts.userId, user.id),
          eq(accounts.providerId, 'credential'),
          sql`${accounts.password} is not null`,
        ),
      );
    return {
      hasPassword: Boolean(password),
      organisations: memberships.map(({ others, otherOwners, ...membership }) => {
        const lastOwner = membership.role === 'owner' && otherOwners === 0;
        return {
          ...membership,
          // The last owner has to hand the organisation on before leaving.
          canLeave: !lastOwner,
          // They would leave other people without an owner, so the account
          // cannot be deleted until they hand it on or delete the organisation.
          blocksDeletion: lastOwner && others > 0,
          canDelete: auth.multiTenant && membership.role === 'owner',
        };
      }),
    };
  });

  // A copy of everything the account holds, as a JSON download. Retrospective
  // cards are only included because their author is the one asking.
  app.get('/api/account/export', async (request, reply) => {
    const user = await requireUser(request);

    const [profile] = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        emailVerified: users.emailVerified,
        image: users.image,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.id, user.id));
    const signInMethods = await db
      .select({ method: accounts.providerId, since: accounts.createdAt })
      .from(accounts)
      .where(eq(accounts.userId, user.id));
    const memberships = await db
      .select({
        organisation: organisations.name,
        role: members.role,
        joinedAt: members.createdAt,
      })
      .from(members)
      .innerJoin(organisations, eq(organisations.id, members.organizationId))
      .where(eq(members.userId, user.id))
      .orderBy(asc(members.createdAt));

    const rawPlanningVotes = await db
      .select({
        organizationId: planningVotes.organizationId,
        organisation: organisations.name,
        session: planningSessions.name,
        story: planningStories.title,
        vote: planningVotes.value,
      })
      .from(planningVotes)
      .innerJoin(planningStories, eq(planningStories.id, planningVotes.storyId))
      .innerJoin(planningSessions, eq(planningSessions.id, planningStories.sessionId))
      .innerJoin(organisations, eq(organisations.id, planningVotes.organizationId))
      .where(eq(planningVotes.userId, user.id))
      .orderBy(asc(planningSessions.createdAt), asc(planningStories.createdAt));
    const rawRefinementAnswers = await db
      .select({
        organizationId: refinementChecks.organizationId,
        organisation: organisations.name,
        refinement: refinements.name,
        story: refinementStories.title,
        answer: refinementChecks.value,
      })
      .from(refinementChecks)
      .innerJoin(refinementStories, eq(refinementStories.id, refinementChecks.storyId))
      .innerJoin(refinements, eq(refinements.id, refinementStories.refinementId))
      .innerJoin(organisations, eq(organisations.id, refinementChecks.organizationId))
      .where(eq(refinementChecks.userId, user.id))
      .orderBy(asc(refinements.createdAt), asc(refinementStories.createdAt));
    const rawRetrospectiveCards = await db
      .select({
        organizationId: retrospectiveCards.organizationId,
        organisation: organisations.name,
        retrospective: retrospectives.name,
        column: retrospectiveCards.column,
        text: retrospectiveCards.text,
        writtenAt: retrospectiveCards.createdAt,
      })
      .from(retrospectiveCards)
      .innerJoin(retrospectives, eq(retrospectives.id, retrospectiveCards.retrospectiveId))
      .innerJoin(organisations, eq(organisations.id, retrospectiveCards.organizationId))
      .where(eq(retrospectiveCards.authorId, user.id))
      .orderBy(asc(retrospectiveCards.createdAt));
    // A vote goes to a card or a group, which have no name of their own, so
    // say which retrospective it was in and what the card or group says.
    const rawRetrospectiveVotes = await db
      .select({
        organizationId: retrospectiveVotes.organizationId,
        organisation: organisations.name,
        retrospective: retrospectives.name,
        votes: retrospectiveVotes.count,
        cardText: sql<string | null>`(select c.text from retrospective_cards c where c.id = ${retrospectiveVotes.targetId})`,
        groupTitle: sql<string | null>`(select g.title from retrospective_groups g where g.id = ${retrospectiveVotes.targetId})`,
      })
      .from(retrospectiveVotes)
      .innerJoin(retrospectives, eq(retrospectives.id, retrospectiveVotes.retrospectiveId))
      .innerJoin(organisations, eq(organisations.id, retrospectiveVotes.organizationId))
      .where(eq(retrospectiveVotes.userId, user.id))
      .orderBy(asc(retrospectives.createdAt));
    // The action items they own, from every kind of meeting, as the team's action list has them.
    const theirOrganisations = await db
      .select({ organizationId: members.organizationId, name: organisations.name })
      .from(members)
      .innerJoin(organisations, eq(organisations.id, members.organizationId))
      .where(eq(members.userId, user.id))
      .orderBy(asc(members.createdAt));
    const actionItems = (
      await Promise.all(
        theirOrganisations.map(async ({ organizationId, name }) =>
          (await listActionItems({ organizationId, ownerId: user.id })).map((item) => ({
            organisation: name,
            meeting: item.meeting.name,
            kind: item.kind,
            title: item.title,
            status: item.status,
            dueOn: item.dueOn,
          })),
        ),
      )
    ).flat();
    const actionRemindersOff = await db
      .select({ organisation: organisations.name, since: actionReminderOptOuts.createdAt })
      .from(actionReminderOptOuts)
      .innerJoin(organisations, eq(organisations.id, actionReminderOptOuts.organizationId))
      .where(eq(actionReminderOptOuts.userId, user.id));
    // The meetings they scheduled. Deleting the account keeps these, without
    // them: the meetings are the team's, and an owner or admin can stop them.
    const rawScheduledMeetings = await db
      .select({
        organizationId: recurringMeetings.organizationId,
        organisation: organisations.name,
        kind: recurringMeetings.kind,
        name: recurringMeetings.name,
        startsAt: recurringMeetings.startsAt,
        nextAt: recurringMeetings.nextAt,
        timeZone: recurringMeetings.timeZone,
        repeatWeeks: recurringMeetings.repeatWeeks,
        pausedAt: recurringMeetings.pausedAt,
      })
      .from(recurringMeetings)
      .innerJoin(organisations, eq(organisations.id, recurringMeetings.organizationId))
      .where(eq(recurringMeetings.createdBy, user.id))
      .orderBy(asc(recurringMeetings.createdAt));

    const rawStandupUpdates = await db
      .select({
        organizationId: standupAnswers.organizationId,
        organisation: organisations.name,
        standup: standups.name,
        day: standupDays.day,
        questions: standupDays.questions,
        answers: standupAnswers.answers,
      })
      .from(standupAnswers)
      .innerJoin(standupDays, eq(standupDays.id, standupAnswers.dayId))
      .innerJoin(standups, eq(standups.id, standupDays.standupId))
      .innerJoin(organisations, eq(organisations.id, standupAnswers.organizationId))
      .where(eq(standupAnswers.userId, user.id))
      .orderBy(asc(standupDays.day));

    const rawCapacityDaysAway = await db
      .select({
        organizationId: capacityAvailability.organizationId,
        organisation: organisations.name,
        plan: capacityPlans.name,
        startDate: capacityPlans.startDate,
        endDate: capacityPlans.endDate,
        daysAway: capacityAvailability.daysAway,
        percentOnTeam: capacityAvailability.percent,
      })
      .from(capacityAvailability)
      .innerJoin(capacityPlans, eq(capacityPlans.id, capacityAvailability.planId))
      .innerJoin(organisations, eq(organisations.id, capacityAvailability.organizationId))
      .where(eq(capacityAvailability.userId, user.id))
      .orderBy(asc(capacityPlans.createdAt));

    const orgCryptoMap = await getOrgCryptoMap([
      ...rawPlanningVotes.map((row) => row.organizationId),
      ...rawRefinementAnswers.map((row) => row.organizationId),
      ...rawRetrospectiveCards.map((row) => row.organizationId),
      ...rawRetrospectiveVotes.map((row) => row.organizationId),
      ...rawScheduledMeetings.map((row) => row.organizationId),
      ...rawStandupUpdates.map((row) => row.organizationId),
      ...rawCapacityDaysAway.map((row) => row.organizationId),
    ]);

    const planningVotesCast = rawPlanningVotes.map(({ organizationId, session, story, ...rest }) => {
      const orgCrypto = orgCryptoMap.get(organizationId)!;
      return {
        ...rest,
        session: planningSessionsCodec.decrypt(orgCrypto, { name: session }).name,
        story: planningStoriesCodec.decrypt(orgCrypto, { title: story }).title,
      };
    });
    const refinementAnswers = rawRefinementAnswers.map(({ organizationId, refinement, story, ...rest }) => {
      const orgCrypto = orgCryptoMap.get(organizationId)!;
      return {
        ...rest,
        refinement: refinementsCodec.decrypt(orgCrypto, { name: refinement }).name,
        story: refinementStoriesCodec.decrypt(orgCrypto, { title: story }).title,
      };
    });
    const retrospectiveCardsWritten = rawRetrospectiveCards.map(({ organizationId, retrospective, text, ...rest }) => {
      const orgCrypto = orgCryptoMap.get(organizationId)!;
      return {
        ...rest,
        retrospective: retrospectivesCodec.decrypt(orgCrypto, { name: retrospective }).name,
        text: retrospectiveCardsCodec.decrypt(orgCrypto, { text }).text,
      };
    });
    const retrospectiveVotesCast = rawRetrospectiveVotes.map(
      ({ organizationId, retrospective, cardText, groupTitle, ...rest }) => {
        const orgCrypto = orgCryptoMap.get(organizationId)!;
        const target =
          cardText !== null
            ? retrospectiveCardsCodec.decrypt(orgCrypto, { text: cardText }).text
            : groupTitle !== null
              ? retrospectiveGroupsCodec.decrypt(orgCrypto, { title: groupTitle }).title
              : null;
        return {
          ...rest,
          retrospective: retrospectivesCodec.decrypt(orgCrypto, { name: retrospective }).name,
          target,
        };
      },
    );
    const scheduledMeetings = rawScheduledMeetings.map(({ organizationId, name, ...rest }) => {
      const orgCrypto = orgCryptoMap.get(organizationId)!;
      return {
        ...rest,
        name: recurringMeetingsCodec.decrypt(orgCrypto, { name }).name,
      };
    });
    const standupUpdates = rawStandupUpdates.map(({ organizationId, standup, questions, answers, ...rest }) => {
      const orgCrypto = orgCryptoMap.get(organizationId)!;
      return {
        ...rest,
        standup: standupsCodec.decrypt(orgCrypto, { name: standup }).name,
        questions: standupDaysCodec.decrypt(orgCrypto, { questions }).questions,
        answers: standupAnswersCodec.decrypt(orgCrypto, { answers }).answers,
      };
    });
    const capacityDaysAway = rawCapacityDaysAway.map(({ organizationId, plan, ...rest }) => {
      const orgCrypto = orgCryptoMap.get(organizationId)!;
      return {
        ...rest,
        plan: capacityPlansCodec.decrypt(orgCrypto, { name: plan }).name,
      };
    });

    reply.header('content-type', 'application/json; charset=utf-8');
    reply.header('content-disposition', 'attachment; filename="openscrum-my-data.json"');
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        account: profile,
        signInMethods,
        memberships,
        planningVotes: planningVotesCast,
        refinementAnswers,
        retrospectiveCards: retrospectiveCardsWritten,
        retrospectiveVotes: retrospectiveVotesCast,
        actionItems,
        actionRemindersOff,
        standupUpdates,
        capacityDaysAway,
        scheduledMeetings,
      },
      null,
      2,
    );
  });
};
