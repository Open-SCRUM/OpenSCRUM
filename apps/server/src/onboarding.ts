import type { Locale, OnboardingInfo } from '@openscrum/shared';
import { eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { db } from './db/client.ts';
import {
  healthChecks,
  invitations,
  members,
  organisations,
  planningSessions,
  planningStories,
  refinements,
  retrospectives,
  standups,
  teams,
  trackerConnections,
} from './db/schema.ts';
import { fail } from './http.ts';
import { requestLocale } from './i18n/locale.ts';
import { planningSessionsCodec, planningStoriesCodec } from './org-codecs.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { checkMeetingQuota, checkStoryQuota } from './quotas.ts';
import { meetingDefaults } from './team-settings.ts';
import { emit, meetingPayload } from './webhooks.ts';

// The first run of a new organisation: the getting-started checklist on the
// home page, and a sample planning session to try a meeting with.

const isAdmin = (role: string) => role === 'owner' || role === 'admin';

/**
 * The sample planning session, in each language: a normal session, named so
 * that nobody takes it for real work, with a few stories to estimate.
 */
const SAMPLES: Record<Locale, { name: string; stories: { title: string; description: string }[] }> = {
  'en-GB': {
    name: 'Sample planning session',
    stories: [
      {
        title: 'Sign in with a link sent by email',
        description:
          'As a returning customer, I want to sign in with a link sent to my email address, so that I do not need to remember a password.',
      },
      {
        title: 'Export the order history as a spreadsheet',
        description:
          'As an account manager, I want to download a customer’s orders as a CSV file, so that I can look at them in a spreadsheet.',
      },
      {
        title: 'Remind people of a basket they left',
        description:
          'As a shopper, I want an email the day after I leave items in my basket, so that I can come back and finish my order.',
      },
      {
        title: 'Fix the date picker on small screens',
        description: 'On a phone, the calendar runs off the edge of the screen and the last days of the month cannot be chosen.',
      },
    ],
  },
  de: {
    name: 'Beispiel-Planungssitzung',
    stories: [
      {
        title: 'Anmelden mit einem Link per E-Mail',
        description:
          'Als wiederkehrende Kundin möchte ich mich mit einem Link anmelden, der an meine E-Mail-Adresse geschickt wird, damit ich mir kein Passwort merken muss.',
      },
      {
        title: 'Bestellverlauf als Tabelle exportieren',
        description:
          'Als Kundenbetreuer möchte ich die Bestellungen eines Kunden als CSV-Datei herunterladen, damit ich sie in einer Tabellenkalkulation ansehen kann.',
      },
      {
        title: 'An einen verlassenen Warenkorb erinnern',
        description:
          'Als Käuferin möchte ich am Tag nach dem Verlassen meines Warenkorbs eine E-Mail bekommen, damit ich zurückkommen und die Bestellung abschließen kann.',
      },
      {
        title: 'Datumsauswahl auf kleinen Bildschirmen reparieren',
        description:
          'Auf dem Handy ragt der Kalender über den Bildschirmrand hinaus, und die letzten Tage des Monats lassen sich nicht auswählen.',
      },
    ],
  },
};

/** What OpenSCRUM keeps in an organisation's Better Auth `metadata` column (JSON text). */
type Metadata = { onboardingDismissed?: boolean } & Record<string, unknown>;

const parseMetadata = (text: string | null): Metadata => {
  if (!text) return {};
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Metadata) : {};
  } catch {
    return {};
  }
};

/** Whether `table` has a row for the organisation. */
const anyIn = (table: { organizationId: unknown }, organizationId: string) =>
  sql`exists (select 1 from ${table} where organization_id = ${organizationId}::uuid)`;

export const onboardingRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preValidation', app.requireOrg);

  // The checklist is for whoever can act on all of it: an owner or admin.
  app.get('/api/onboarding', async (request): Promise<OnboardingInfo> => {
    const { organizationId, role } = request.org!;
    if (!isAdmin(role)) fail(403, 'Only an owner or admin can see the getting-started checklist.');
    const meetings = [planningSessions, refinements, retrospectives, healthChecks, standups];
    const [row] = (await db.execute(sql`
      select
        (select count(*) from ${members} where organization_id = ${organizationId}::uuid) > 1
          or ${anyIn(invitations, organizationId)} as invite,
        ${anyIn(trackerConnections, organizationId)} as tracker,
        ${anyIn(teams, organizationId)} as team,
        ${sql.join(
          meetings.map((table) => anyIn(table, organizationId)),
          sql` or `,
        )} as meeting,
        (select metadata from ${organisations} where id = ${organizationId}::uuid) as metadata
    `)) as unknown as {
      invite: boolean;
      tracker: boolean;
      team: boolean;
      meeting: boolean;
      metadata: string | null;
    }[];
    return {
      done: { invite: row!.invite, tracker: row!.tracker, team: row!.team, meeting: row!.meeting },
      dismissed: parseMetadata(row!.metadata).onboardingDismissed === true,
    };
  });

  // Puts the checklist away for the whole organisation. Kept in the metadata
  // Better Auth already has a column for, beside anything else stored there.
  app.post('/api/onboarding/dismiss', async (request, reply) => {
    const { organizationId, role } = request.org!;
    if (!isAdmin(role)) fail(403, 'Only an owner or admin can put the getting-started checklist away.');
    await db.transaction(async (tx) => {
      const [organisation] = await tx
        .select({ metadata: organisations.metadata })
        .from(organisations)
        .where(eq(organisations.id, organizationId))
        .for('update');
      const metadata = { ...parseMetadata(organisation?.metadata ?? null), onboardingDismissed: true };
      await tx
        .update(organisations)
        .set({ metadata: JSON.stringify(metadata) })
        .where(eq(organisations.id, organizationId));
    });
    return reply.code(204).send();
  });

  // Starts a planning session with a few example stories, in the language of
  // whoever asked, ready to vote on the first. Anyone can start a planning
  // session, so anyone can start this one.
  app.post('/api/onboarding/sample-session', async (request) => {
    const { organizationId, user } = request.org!;
    const sample = SAMPLES[await requestLocale(request)];
    // It can be started again and again, so it counts like any other session (see quotas.ts).
    await checkMeetingQuota(organizationId, app.limits.meetingsPerOrganisation);
    await checkStoryQuota(organizationId, app.limits.storiesPerOrganisation, sample.stories.length);
    const { cards } = await meetingDefaults(organizationId, null);
    const orgCrypto = await getOrgCrypto(organizationId);
    const id = await db.transaction(async (tx) => {
      const [session] = await tx
        .insert(planningSessions)
        .values({
          organizationId,
          ...planningSessionsCodec.encrypt(orgCrypto, { name: sample.name }),
          cards,
          createdBy: user.id,
          facilitatorId: user.id,
        })
        .returning({ id: planningSessions.id });
      const stories = await tx
        .insert(planningStories)
        .values(
          sample.stories.map((story, position) => ({
            organizationId,
            sessionId: session!.id,
            ...planningStoriesCodec.encrypt(orgCrypto, { title: story.title, description: story.description }),
            position,
          })),
        )
        .returning({ id: planningStories.id, position: planningStories.position });
      const first = stories.sort((a, b) => a.position - b.position)[0]!;
      await tx
        .update(planningSessions)
        .set({ currentStoryId: first.id })
        .where(eq(planningSessions.id, session!.id));
      return session!.id;
    });
    await emit(organizationId, 'meeting.created', () => meetingPayload(organizationId, 'planning', id));
    return { id };
  });
};
