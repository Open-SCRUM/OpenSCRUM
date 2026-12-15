import {
  createReferenceStorySchema,
  MAX_REFERENCES_PER_CARD,
  MAX_REFERENCES_PER_SCOPE,
  updateReferenceStorySchema,
  type ReferenceStoriesInfo,
  type ReferenceStory,
} from '@openscrum/shared';
import { and, asc, eq, isNull, ne } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { db } from './db/client.ts';
import { referenceStories } from './db/schema.ts';
import { fail } from './http.ts';
import { referenceStoriesCodec } from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { chosenTeam, isTeamAdmin } from './teams.ts';

const isUuid = (value: string) => z.uuid().safeParse(value).success;
const isAdmin = (role: string) => role === 'owner' || role === 'admin';

type Row = typeof referenceStories.$inferSelect;

const toView = (row: Row): ReferenceStory => ({
  id: row.id,
  teamId: row.teamId,
  cardValue: row.cardValue,
  title: row.title,
  notes: row.notes,
  issueKey: row.issueKey,
  issueUrl: row.issueUrl,
  createdAt: row.createdAt.toISOString(),
});

const scopeWhere = (organizationId: string, teamId: string | null) =>
  and(
    eq(referenceStories.organizationId, organizationId),
    teamId ? eq(referenceStories.teamId, teamId) : isNull(referenceStories.teamId),
  );

/**
 * Whether `userId` may add, edit or delete reference stories for `teamId`
 * (or organisation-wide when `teamId` is null): owners and admins everywhere,
 * and team admins for their own team.
 */
export async function canManageReferenceStories(
  organizationId: string,
  teamId: string | null,
  userId: string,
  orgRole: string,
): Promise<boolean> {
  if (isAdmin(orgRole)) return true;
  if (!teamId) return false;
  return isTeamAdmin(organizationId, teamId, userId);
}

/**
 * Lists reference stories for a team or for the organisation. With `fallback`,
 * a team that has none of its own inherits the organisation's reference stories.
 */
export async function listReferenceStories(
  organizationId: string,
  teamId: string | null,
  { fallback = false } = {},
): Promise<{ stories: ReferenceStory[]; inherited: boolean }> {
  const [own, orgCrypto] = await Promise.all([
    db
      .select()
      .from(referenceStories)
      .where(scopeWhere(organizationId, teamId))
      .orderBy(asc(referenceStories.createdAt), asc(referenceStories.id)),
    getOrgCrypto(organizationId),
  ]);
  if (own.length > 0 || !fallback || !teamId) {
    return { stories: referenceStoriesCodec.decryptAll(orgCrypto, own).map(toView), inherited: false };
  }
  const org = await db
    .select()
    .from(referenceStories)
    .where(scopeWhere(organizationId, null))
    .orderBy(asc(referenceStories.createdAt), asc(referenceStories.id));
  return { stories: referenceStoriesCodec.decryptAll(orgCrypto, org).map(toView), inherited: org.length > 0 };
}

/**
 * Inserts a new reference story after checking per-card and per-scope limits.
 */
export async function insertReferenceStory(values: {
  organizationId: string;
  teamId: string | null;
  cardValue: string;
  title: string;
  notes: string;
  issueKey?: string | null;
  issueUrl?: string | null;
  createdBy: string | null;
}): Promise<ReferenceStory> {
  const existing = await db
    .select({ id: referenceStories.id, cardValue: referenceStories.cardValue })
    .from(referenceStories)
    .where(scopeWhere(values.organizationId, values.teamId));
  if (existing.length >= MAX_REFERENCES_PER_SCOPE) {
    fail(409, `A team or organisation can have at most ${MAX_REFERENCES_PER_SCOPE} reference stories.`);
  }
  const sameCard = existing.filter((entry) => entry.cardValue === values.cardValue).length;
  if (sameCard >= MAX_REFERENCES_PER_CARD) {
    fail(409, `You can pin at most ${MAX_REFERENCES_PER_CARD} reference stories for card ${values.cardValue}.`);
  }
  const orgCrypto = await getOrgCrypto(values.organizationId);
  const [created] = await db
    .insert(referenceStories)
    .values(
      referenceStoriesCodec.encrypt(orgCrypto, {
        organizationId: values.organizationId,
        teamId: values.teamId,
        cardValue: values.cardValue,
        title: values.title,
        notes: values.notes,
        issueKey: values.issueKey || null,
        issueUrl: values.issueUrl || null,
        createdBy: values.createdBy,
      }),
    )
    .returning();
  return toView(referenceStoriesCodec.decrypt(orgCrypto, created!));
}

/** Reference (anchor) stories for planning poker calibration. */
export const referenceStoryRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preValidation', app.requireOrg);

  // Lists reference stories for the organisation, or for `?team=<id>`.
  // With `?fallback=true`, a team without its own inherits the organisation's.
  app.get<{ Querystring: { team?: string; fallback?: string } }>(
    '/api/reference-stories',
    async (request): Promise<ReferenceStoriesInfo> => {
      const { organizationId, user, role } = request.org!;
      const teamId = request.query.team
        ? await chosenTeam(organizationId, { teamId: request.query.team })
        : null;
      const { stories, inherited } = await listReferenceStories(organizationId, teamId, {
        fallback: request.query.fallback === 'true',
      });
      return {
        stories,
        canManage: await canManageReferenceStories(organizationId, teamId, user.id, role),
        inherited,
      };
    },
  );

  app.post('/api/reference-stories', async (request): Promise<ReferenceStory> => {
    const { organizationId, user, role } = request.org!;
    const parsed = createReferenceStorySchema.safeParse(request.body);
    if (!parsed.success) {
      fail(400, parsed.error.issues[0]?.message ?? 'Invalid reference story.');
    }
    const teamId = await chosenTeam(organizationId, { teamId: parsed.data.teamId ?? null });
    if (!(await canManageReferenceStories(organizationId, teamId, user.id, role))) {
      fail(403, 'Only an owner, an admin or a team admin can manage reference stories.');
    }
    return insertReferenceStory({
      organizationId,
      teamId,
      cardValue: parsed.data.cardValue,
      title: parsed.data.title,
      notes: parsed.data.notes,
      issueKey: parsed.data.issueKey ?? null,
      issueUrl: parsed.data.issueUrl ?? null,
      createdBy: user.id,
    });
  });

  app.put<{ Params: { id: string } }>('/api/reference-stories/:id', async (request): Promise<ReferenceStory> => {
    const { organizationId, user, role } = request.org!;
    const { id } = request.params;
    if (!isUuid(id)) fail(404, 'Reference story not found.');
    const [existing] = await db
      .select()
      .from(referenceStories)
      .where(and(eq(referenceStories.id, id), eq(referenceStories.organizationId, organizationId)));
    if (!existing) fail(404, 'Reference story not found.');
    if (!(await canManageReferenceStories(organizationId, existing.teamId, user.id, role))) {
      fail(403, 'Only an owner, an admin or a team admin can manage reference stories.');
    }
    const parsed = updateReferenceStorySchema.safeParse(request.body);
    if (!parsed.success) {
      fail(400, parsed.error.issues[0]?.message ?? 'Invalid reference story.');
    }
    const nextCard = parsed.data.cardValue ?? existing.cardValue;
    if (nextCard !== existing.cardValue) {
      const sameCard = await db
        .select({ id: referenceStories.id })
        .from(referenceStories)
        .where(
          and(
            scopeWhere(organizationId, existing.teamId),
            eq(referenceStories.cardValue, nextCard),
            ne(referenceStories.id, existing.id),
          ),
        );
      if (sameCard.length >= MAX_REFERENCES_PER_CARD) {
        fail(409, `You can pin at most ${MAX_REFERENCES_PER_CARD} reference stories for card ${nextCard}.`);
      }
    }
    const orgCrypto = await getOrgCrypto(organizationId);
    const [updated] = await db
      .update(referenceStories)
      .set(
        referenceStoriesCodec.encrypt(orgCrypto, {
          ...(parsed.data.cardValue !== undefined && { cardValue: parsed.data.cardValue }),
          ...(parsed.data.title !== undefined && { title: parsed.data.title }),
          ...(parsed.data.notes !== undefined && { notes: parsed.data.notes }),
          ...(parsed.data.issueKey !== undefined && { issueKey: parsed.data.issueKey || null }),
          ...(parsed.data.issueUrl !== undefined && { issueUrl: parsed.data.issueUrl || null }),
        }),
      )
      .where(eq(referenceStories.id, existing.id))
      .returning();
    return toView(referenceStoriesCodec.decrypt(orgCrypto, updated!));
  });

  app.delete<{ Params: { id: string } }>('/api/reference-stories/:id', async (request, reply) => {
    const { organizationId, user, role } = request.org!;
    const { id } = request.params;
    if (!isUuid(id)) fail(404, 'Reference story not found.');
    const [existing] = await db
      .select({ id: referenceStories.id, teamId: referenceStories.teamId })
      .from(referenceStories)
      .where(and(eq(referenceStories.id, id), eq(referenceStories.organizationId, organizationId)));
    if (!existing) fail(404, 'Reference story not found.');
    if (!(await canManageReferenceStories(organizationId, existing.teamId, user.id, role))) {
      fail(403, 'Only an owner, an admin or a team admin can manage reference stories.');
    }
    await db.delete(referenceStories).where(eq(referenceStories.id, existing.id));
    return reply.code(204).send();
  });
};
