import { randomBytes } from 'node:crypto';
import {
  importPeopleSchema,
  type DirectoryImport,
  type DirectoryPerson,
  type SignInProvider,
} from '@openscrum/shared';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { db } from '../db/client.ts';
import { members, users, verifications } from '../db/schema.ts';
import { fail } from '../http.ts';
import { announceSignUp } from '../instance-webhooks.ts';
import { memberQuotaProblem } from '../org-quotas.ts';

/** How long an admin has to choose whom to import, once the people are fetched. */
const IMPORT_MINUTES = 30;

/** The people fetched from a directory, waiting for an admin to choose from them. */
type StoredImport = {
  organizationId: string;
  userId: string;
  provider: SignInProvider;
  people: DirectoryPerson[];
};

const identifier = (id: string) => `directory-import:${id}`;

/**
 * Keeps the people fetched from a directory for a while, so the admin who
 * fetched them can choose whom to add. Returns the id to fetch them by.
 */
export async function storeImport(stored: StoredImport) {
  const id = randomBytes(24).toString('base64url');
  // One entry per address, in the lower case OpenSCRUM stores addresses in.
  const people = new Map<string, DirectoryPerson>();
  for (const person of stored.people) {
    const email = person.email.toLowerCase();
    people.set(email, { name: person.name, email });
  }
  await db.insert(verifications).values({
    identifier: identifier(id),
    value: JSON.stringify({ ...stored, people: [...people.values()] }),
    expiresAt: new Date(Date.now() + IMPORT_MINUTES * 60_000),
  });
  return id;
}

/** The addresses of everyone already in the organisation, in lower case. */
async function memberEmails(organizationId: string) {
  const rows = await db
    .select({ email: users.email })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(eq(members.organizationId, organizationId));
  return new Set(rows.map((row) => row.email.toLowerCase()));
}

/**
 * Adds people to an organisation as members. Those without an account get one
 * with no password: they are at a domain the organisation has connected, so
 * they sign in with its provider, and their address counts as verified (see
 * connecting, in routes.ts). Those who already have an account keep it.
 * The instance webhooks hear of the new accounts. Returns how many were added.
 */
export async function addPeople(organizationId: string, people: DirectoryPerson[]) {
  const { added, created } = await db.transaction(async (tx) => {
    const emails = people.map((person) => person.email.toLowerCase());
    const created = await tx
      .insert(users)
      .values(
        people.map((person) => ({
          name: person.name,
          email: person.email.toLowerCase(),
          emailVerified: true,
        })),
      )
      .onConflictDoNothing({ target: users.email })
      .returning({ id: users.id, name: users.name, email: users.email });
    const accounts = await tx
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.email, emails));
    const existing = await tx
      .select({ userId: members.userId })
      .from(members)
      .where(
        and(
          eq(members.organizationId, organizationId),
          inArray(
            members.userId,
            accounts.map((account) => account.id),
          ),
        ),
      );
    const already = new Set(existing.map((member) => member.userId));
    const joining = accounts.filter((account) => !already.has(account.id));
    if (joining.length > 0) {
      await tx.insert(members).values(
        joining.map((account) => ({
          organizationId,
          userId: account.id,
          role: 'member',
          createdAt: new Date(),
        })),
      );
    }
    return { added: joining.length, created };
  });
  for (const user of created) await announceSignUp(user, { importedInto: organizationId });
  return added;
}

export const directoryImportRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preValidation', app.requireOrg);

  /** The import, if it is still there and belongs to the admin asking for it. */
  async function load(request: FastifyRequest<{ Params: { id: string } }>) {
    if (request.org!.role !== 'owner' && request.org!.role !== 'admin') {
      fail(403, 'Only an owner or admin can import people.');
    }
    const [row] = await db
      .select()
      .from(verifications)
      .where(eq(verifications.identifier, identifier(request.params.id)));
    const stored = row && (JSON.parse(row.value) as StoredImport);
    if (
      !stored ||
      row.expiresAt < new Date() ||
      stored.userId !== request.org!.user.id ||
      stored.organizationId !== request.org!.organizationId
    ) {
      fail(404, 'This list of people has expired. Fetch it again.');
    }
    return stored;
  }

  app.get<{ Params: { id: string } }>(
    '/api/directory-imports/:id',
    async (request): Promise<DirectoryImport> => {
      const { provider, people, organizationId } = await load(request);
      const already = await memberEmails(organizationId);
      return {
        provider,
        people: people
          .map((person) => ({ ...person, member: already.has(person.email) }))
          .sort((a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email)),
      };
    },
  );

  app.post<{ Params: { id: string } }>('/api/directory-imports/:id', async (request) => {
    const stored = await load(request);
    const body = importPeopleSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Choose at least one person to add.');
    // Only people from the list that was fetched.
    const chosen = new Set(body.data.emails.map((email) => email.toLowerCase()));
    const people = stored.people.filter((person) => chosen.has(person.email));
    if (people.length === 0) fail(400, 'Choose at least one person from the list.');
    const already = await memberEmails(stored.organizationId);
    const newcomers = people.filter((person) => !already.has(person.email.toLowerCase()));
    const problem = await memberQuotaProblem(
      stored.organizationId,
      app.limits.membersPerOrganisation,
      newcomers.length,
    );
    if (problem) fail(409, problem);
    const added = await addPeople(stored.organizationId, people);
    await db.delete(verifications).where(eq(verifications.identifier, identifier(request.params.id)));
    return { added };
  });
};
