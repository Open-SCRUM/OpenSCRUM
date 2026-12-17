import {
  cardsProblem,
  meetingTeamSchema,
  teamSettingsSchema,
  trackerNames,
  TRACKERS,
  type ActionDestination,
  type TeamSettings,
  type TrackerProvider,
  teamMemberSchema,
  teamSchema,
  type TeamsInfo,
} from "@openscrum/shared";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { recordAuditEvent } from "./audit-log.ts";
import { db } from "./db/client.ts";
import { fail } from "./http.ts";
import { checkTeamQuota } from "./org-quotas.ts";
import { teamsCodec } from "./org-codecs.ts";
import { getOrgCrypto } from "./org-crypto.ts";
import {
  members,
  planningSessions,
  refinements,
  retrospectives,
  teamMembers,
  teams,
  teamSettings,
  users,
} from "./db/schema.ts";
import { organisationDefaults, storedTeamSettings, TRACKER_DEFAULT_COLUMNS } from "./team-settings.ts";
import { connectedTracker, projectExists } from "./trackers/index.ts";

/** What a team's default in each tracker is a choice of. */
const PLACE_NAMES: Record<TrackerProvider, string> = {
  linear: "team",
  jira: "project",
  github: "repository",
  azure: "project or team",
  gitlab: "project",
};

const isUuid = (value: string) => z.uuid().safeParse(value).success;

const isAdmin = (role: string) => role === "owner" || role === "admin";

/** The team in this organisation, or a 400. Another organisation's team is never found. */
async function requireTeam(organizationId: string, teamId: string) {
  const [team] = isUuid(teamId)
    ? await db
        .select({ id: teams.id })
        .from(teams)
        .where(
          and(eq(teams.id, teamId), eq(teams.organizationId, organizationId)),
        )
    : [];
  return team ?? fail(400, "That team does not exist.");
}

/**
 * The team chosen in the body of a request that starts or moves a meeting:
 * its id, or null for the whole organisation (also when none is given).
 */
export async function chosenTeam(organizationId: string, body: unknown) {
  const parsed = meetingTeamSchema.partial().safeParse(body ?? {});
  if (!parsed.success) fail(400, "That team does not exist.");
  const teamId = parsed.data.teamId ?? null;
  if (teamId) await requireTeam(organizationId, teamId);
  return teamId;
}

/**
 * What the lists of meetings filter by, from their `?team=` parameter: nothing
 * for all meetings, 'mine' for those of the teams the person is in, or a
 * team's id. The meeting queries already limit themselves to the organisation.
 */
export function teamFilter(
  column: PgColumn,
  organizationId: string,
  userId: string,
  value: string | undefined,
): SQL | undefined {
  if (!value || value === "all") return undefined;
  if (value === "mine") {
    return inArray(
      column,
      db
        .select({ id: teamMembers.teamId })
        .from(teamMembers)
        .where(
          and(
            eq(teamMembers.userId, userId),
            eq(teamMembers.organizationId, organizationId),
          ),
        ),
    );
  }
  return isUuid(value)
    ? eq(column, value)
    : fail(400, "That team does not exist.");
}

/** Whether `userId` is currently a member of `teamId` in `organizationId`. */
export async function isTeamMember(
  organizationId: string,
  teamId: string,
  userId: string,
): Promise<boolean> {
  if (!isUuid(teamId) || !isUuid(userId)) return false;
  const [row] = await db
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .where(
      and(
        eq(teamMembers.organizationId, organizationId),
        eq(teamMembers.teamId, teamId),
        eq(teamMembers.userId, userId),
      ),
    );
  return row !== undefined;
}

/** Whether `userId` is a team admin of `teamId` in `organizationId`. */
export async function isTeamAdmin(
  organizationId: string,
  teamId: string,
  userId: string,
): Promise<boolean> {
  if (!isUuid(teamId) || !isUuid(userId)) return false;
  const [row] = await db
    .select({ role: teamMembers.role })
    .from(teamMembers)
    .where(
      and(
        eq(teamMembers.organizationId, organizationId),
        eq(teamMembers.teamId, teamId),
        eq(teamMembers.userId, userId),
      ),
    );
  return row?.role === "admin";
}

/**
 * Whether `userId` may access a meeting that may be private to its team.
 * Non-private meetings and organisation-wide meetings (`teamId === null`)
 * are visible to every member of the organisation. Private team meetings are
 * restricted strictly to members of `meeting.teamId`.
 */
export async function canAccessPrivateMeeting(
  organizationId: string,
  meeting: { teamId: string | null; isPrivate: boolean },
  userId: string,
): Promise<boolean> {
  if (!meeting.isPrivate || !meeting.teamId) return true;
  return isTeamMember(organizationId, meeting.teamId, userId);
}

/**
 * Whether `userId` may change a meeting's team-only privacy. Requires the
 * meeting to belong to a team, the viewer to be a member of that team (so
 * turning privacy on cannot lock them out), and the viewer to be the creator,
 * host, team admin, or an organisation owner/admin.
 */
export async function canChangeMeetingPrivacy(
  organizationId: string,
  meeting: {
    teamId: string | null;
    createdBy: string | null;
    facilitatorId: string | null;
  },
  userId: string,
  orgRole: string,
): Promise<boolean> {
  if (!meeting.teamId) return false;
  if (!(await isTeamMember(organizationId, meeting.teamId, userId))) return false;
  if (
    meeting.createdBy === userId ||
    meeting.facilitatorId === userId ||
    isAdmin(orgRole)
  ) {
    return true;
  }
  return isTeamAdmin(organizationId, meeting.teamId, userId);
}

/**
 * SQL condition excluding private team meetings that `userId` is not a member of.
 * Combine inside `.where(and(..., privateMeetingFilter(...)))`.
 */
export function privateMeetingFilter(
  teamIdColumn: PgColumn,
  isPrivateColumn: PgColumn,
  organizationId: string,
  userId: string,
): SQL {
  return or(
    eq(isPrivateColumn, false),
    isNull(teamIdColumn),
    inArray(
      teamIdColumn,
      db
        .select({ id: teamMembers.teamId })
        .from(teamMembers)
        .where(
          and(
            eq(teamMembers.userId, userId),
            eq(teamMembers.organizationId, organizationId),
          ),
        ),
    ),
  )!;
}

/** Teams, their members, and who can change them. */
export const teamRoutes: FastifyPluginAsync = async (app) => {
  app.addHook("preValidation", app.requireOrg);

  /** The team they last started a meeting in, if it still exists. */
  async function lastUsedTeam(organizationId: string, userId: string) {
    const latest = await Promise.all(
      [planningSessions, retrospectives, refinements].map(async (table) => {
        // Only meetings with a team count, so one for the whole organisation
        // does not undo the default.
        const [row] = await db
          .select({ teamId: table.teamId, createdAt: table.createdAt })
          .from(table)
          .where(
            and(
              eq(table.organizationId, organizationId),
              eq(table.createdBy, userId),
              isNotNull(table.teamId),
            ),
          )
          .orderBy(desc(table.createdAt))
          .limit(1);
        return row;
      }),
    );
    return latest
      .filter((row) => row !== undefined)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]?.teamId;
  }

  // Every member of the organisation can see every team: teams group and
  // default things, they do not restrict access.
  app.get("/api/teams", async (request): Promise<TeamsInfo> => {
    const { user, organizationId, role } = request.org!;
    const [rawRows, orgCrypto] = await Promise.all([
      db
        .select()
        .from(teams)
        .where(eq(teams.organizationId, organizationId)),
      getOrgCrypto(organizationId),
    ]);
    const rows = teamsCodec
      .decryptAll(orgCrypto, rawRows)
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    // Someone who left the organisation is no longer shown in its teams.
    const people = await db
      .select({
        teamId: teamMembers.teamId,
        userId: teamMembers.userId,
        name: users.name,
        role: teamMembers.role,
      })
      .from(teamMembers)
      .innerJoin(
        members,
        and(
          eq(members.organizationId, teamMembers.organizationId),
          eq(members.userId, teamMembers.userId),
        ),
      )
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(eq(teamMembers.organizationId, organizationId))
      .orderBy(asc(users.name), asc(users.id));
    const result = rows.map((team) => {
      const teamPeople = people.filter((person) => person.teamId === team.id);
      return {
        id: team.id,
        name: team.name,
        key: team.key,
        members: teamPeople.map((person) => ({
          userId: person.userId,
          name: person.name,
          role: person.role as "member" | "admin",
        })),
        canManage: isAdmin(role),
        canManageMembers: false,
        canManageSettings: false,
      };
    });
    for (const team of result) {
      // Whoever may change who is in a team may change its settings too.
      team.canManageMembers = team.canManageSettings =
        isAdmin(role) ||
        team.members.some(
          (person) => person.userId === user.id && person.role === "admin",
        );
    }
    const mine = result.filter((team) =>
      team.members.some((person) => person.userId === user.id),
    );
    const lastUsed = await lastUsedTeam(organizationId, user.id);
    // The last team they started a meeting in, as long as they are still in
    // it; failing that, their only team.
    const defaultTeamId =
      lastUsed && mine.some((team) => team.id === lastUsed)
        ? lastUsed
        : mine.length === 1
          ? mine[0]!.id
          : null;
    return { teams: result, defaultTeamId };
  });

  /** Fails if the key is another team's in the organisation. */
  async function checkKeyFree(
    organizationId: string,
    key: string | null | undefined,
    ownId?: string,
  ) {
    if (!key) return;
    const [taken] = await db
      .select({ id: teams.id })
      .from(teams)
      .where(and(eq(teams.organizationId, organizationId), eq(teams.key, key)));
    if (taken && taken.id !== ownId)
      fail(409, "Another team already uses that key.");
  }

  const teamBody = (body: unknown) => {
    const parsed = teamSchema.safeParse(body);
    return parsed.success
      ? parsed.data
      : fail(
          400,
          "A team needs a name, and its key, if it has one, 2 to 10 letters or digits.",
        );
  };

  app.post("/api/teams", async (request) => {
    const { user, organizationId, role } = request.org!;
    if (!isAdmin(role)) fail(403, "Only an owner or admin can create teams.");
    const body = teamBody(request.body);
    await checkTeamQuota(organizationId, app.limits.teamsPerOrganisation);
    await checkKeyFree(organizationId, body.key);
    const orgCrypto = await getOrgCrypto(organizationId);
    const [team] = await db
      .insert(teams)
      .values(teamsCodec.encrypt(orgCrypto, { organizationId, name: body.name, key: body.key || null }))
      .returning({ id: teams.id });
    await recordAuditEvent({
      organizationId,
      actor: user,
      action: "team.created",
      targetType: "team",
      targetId: team!.id,
      metadata: { name: body.name, key: body.key || null },
    });
    return team;
  });

  app.put<{ Params: { id: string } }>(
    "/api/teams/:id",
    async (request, reply) => {
      const { organizationId, role } = request.org!;
      if (!isAdmin(role)) fail(403, "Only an owner or admin can change teams.");
      const { id } = await requireTeam(organizationId, request.params.id);
      const body = teamBody(request.body);
      await checkKeyFree(organizationId, body.key, id);
      const orgCrypto = await getOrgCrypto(organizationId);
      await db
        .update(teams)
        .set(teamsCodec.encrypt(orgCrypto, { name: body.name, key: body.key || null }))
        .where(eq(teams.id, id));
      return reply.code(204).send();
    },
  );

  // The team's meetings are kept: their team_id goes back to null.
  app.delete<{ Params: { id: string } }>(
    "/api/teams/:id",
    async (request, reply) => {
      const { user, organizationId, role } = request.org!;
      if (!isAdmin(role)) fail(403, "Only an owner or admin can delete teams.");
      const { id } = await requireTeam(organizationId, request.params.id);
      const [existing] = await db
        .select({ name: teams.name, key: teams.key })
        .from(teams)
        .where(eq(teams.id, id));
      const orgCrypto = await getOrgCrypto(organizationId);
      const decrypted = existing ? teamsCodec.decrypt(orgCrypto, existing) : null;
      await db.delete(teams).where(eq(teams.id, id));
      await recordAuditEvent({
        organizationId,
        actor: user,
        action: "team.deleted",
        targetType: "team",
        targetId: id,
        metadata: { name: decrypted?.name ?? null, key: decrypted?.key ?? null },
      });
      return reply.code(204).send();
    },
  );

  /**
   * Fails unless the viewer may change who is in the team: owners and admins
   * always, a team admin only for their own team, and then only plain members
   * (`changesAdmins` is for a change that makes or removes a team admin).
   */
  async function requireMembershipRights(
    organizationId: string,
    teamId: string,
    userId: string,
    role: string,
    changesAdmins: boolean,
  ) {
    await requireTeam(organizationId, teamId);
    if (isAdmin(role)) return;
    const [own] = await db
      .select({ role: teamMembers.role })
      .from(teamMembers)
      .where(
        and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)),
      );
    if (own?.role !== "admin")
      fail(403, "Only an owner, an admin or a team admin can do that.");
    if (changesAdmins)
      fail(403, "Only an owner or admin can make or remove team admins.");
  }

  /** The person's role in the team, if they are in it. */
  async function roleInTeam(teamId: string, userId: string) {
    if (!isUuid(teamId) || !isUuid(userId)) return undefined;
    const [row] = await db
      .select({ role: teamMembers.role })
      .from(teamMembers)
      .where(
        and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)),
      );
    return row?.role;
  }

  // Adds someone to the team, or changes their role in it.
  app.put<{ Params: { id: string; userId: string } }>(
    "/api/teams/:id/members/:userId",
    async (request, reply) => {
      const { user, organizationId, role } = request.org!;
      const { id, userId } = request.params;
      const body = teamMemberSchema.safeParse(request.body ?? {});
      if (!body.success) fail(400, "Invalid request.");
      await requireMembershipRights(
        organizationId,
        id,
        user.id,
        role,
        body.data.role === "admin" ||
          (await roleInTeam(id, userId)) === "admin",
      );
      const [member] = isUuid(userId)
        ? await db
            .select({ id: members.id })
            .from(members)
            .where(
              and(
                eq(members.organizationId, organizationId),
                eq(members.userId, userId),
              ),
            )
        : [];
      if (!member) fail(404, "That person is not in this organisation.");
      await db
        .insert(teamMembers)
        .values({ teamId: id, userId, organizationId, role: body.data.role })
        .onConflictDoUpdate({
          target: [teamMembers.teamId, teamMembers.userId],
          set: { role: body.data.role },
        });
      return reply.code(204).send();
    },
  );

  app.delete<{ Params: { id: string; userId: string } }>(
    "/api/teams/:id/members/:userId",
    async (request, reply) => {
      const { user, organizationId, role } = request.org!;
      const { id, userId } = request.params;
      await requireMembershipRights(
        organizationId,
        id,
        user.id,
        role,
        (await roleInTeam(id, userId)) === "admin",
      );
      if (isUuid(userId)) {
        await db
          .delete(teamMembers)
          .where(
            and(eq(teamMembers.teamId, id), eq(teamMembers.userId, userId)),
          );
      }
      return reply.code(204).send();
    },
  );

  /** Where the team's tracker default points, and whether that is still in the tracker. */
  async function trackerDefaultState(
    organizationId: string,
    provider: TrackerProvider,
    destination: ActionDestination | null,
  ) {
    if (!destination) return false;
    try {
      const tracker = await connectedTracker(organizationId, provider);
      return tracker ? !(await projectExists(tracker, destination.projectId)) : false;
    } catch {
      // A connection that cannot be used says nothing about the project.
      return false;
    }
  }

  app.get<{ Params: { id: string } }>(
    "/api/teams/:id/settings",
    async (request): Promise<TeamSettings> => {
      const { user, organizationId, role } = request.org!;
      const { id } = request.params;
      await requireMembershipRights(organizationId, id, user.id, role, false);
      const own = await storedTeamSettings(id);
      const defaults = await organisationDefaults(organizationId);
      const chosen = {} as Record<TrackerProvider, ActionDestination | null>;
      const gone = {} as Record<TrackerProvider, boolean>;
      for (const provider of TRACKERS) {
        chosen[provider] = own?.[TRACKER_DEFAULT_COLUMNS[provider]] ?? null;
        gone[provider] = await trackerDefaultState(organizationId, provider, chosen[provider]);
      }
      return {
        cards: own?.cards ?? null,
        retroTemplate: (own?.retroTemplate as TeamSettings["retroTemplate"]) ?? null,
        retroVotes: own?.retroVotes ?? null,
        privateRetrospectives: own?.privateRetrospectives ?? false,
        privateHealthChecks: own?.privateHealthChecks ?? false,
        ...chosen,
        organisation: {
          cards: defaults.cards,
          retroTemplate: defaults.retroTemplate,
          retroVotes: defaults.retroVotes,
        },
        gone,
      };
    },
  );

  // Saves all of the team's settings: one that is null goes back to the
  // organisation's default. Meetings that exist keep what they started with.
  app.put<{ Params: { id: string } }>(
    "/api/teams/:id/settings",
    async (request, reply) => {
      const { user, organizationId, role } = request.org!;
      const { id } = request.params;
      await requireMembershipRights(organizationId, id, user.id, role, false);
      const body = teamSettingsSchema.safeParse(request.body);
      if (!body.success || (body.data.cards && cardsProblem(body.data.cards))) {
        fail(400, "Those settings cannot be used.");
      }
      const { cards, retroTemplate, retroVotes, privateRetrospectives, privateHealthChecks } = body.data;
      const values: Partial<typeof teamSettings.$inferInsert> = {
        cards,
        retroTemplate,
        retroVotes,
        privateRetrospectives,
        privateHealthChecks,
      };
      for (const provider of TRACKERS) {
        const column = TRACKER_DEFAULT_COLUMNS[provider];
        const chosen = body.data[provider];
        if (!chosen) {
          values[column] = null;
          continue;
        }
        const name = trackerNames[provider];
        const tracker =
          (await connectedTracker(organizationId, provider)) ??
          fail(400, `${name} is not connected.`);
        if (!(await projectExists(tracker, chosen.projectId))) {
          fail(400, `That ${PLACE_NAMES[provider]} does not exist in ${name}.`);
        }
        const { projectId, projectName, issueTypeId, issueTypeName } = chosen;
        values[column] =
          provider === "jira" && issueTypeId && issueTypeName
            ? { projectId, projectName, issueTypeId, issueTypeName }
            : { projectId, projectName };
      }
      await db
        .insert(teamSettings)
        .values({ teamId: id, organizationId, ...values })
        .onConflictDoUpdate({ target: teamSettings.teamId, set: values });
      return reply.code(204).send();
    },
  );
};
