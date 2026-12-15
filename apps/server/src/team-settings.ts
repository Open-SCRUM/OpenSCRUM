import {
  DEFAULT_CARDS,
  DEFAULT_RETRO_TEMPLATE,
  DEFAULT_RETRO_VOTES,
  RETRO_TEMPLATES,
  type ActionDestination,
  type RetroTemplateId,
  type TrackerProvider,
} from '@openscrum/shared';
import { eq } from 'drizzle-orm';
import { db } from './db/client.ts';
import { organisations, teamSettings } from './db/schema.ts';

/** What a new meeting starts with. */
export type MeetingDefaults = {
  cards: string[];
  retroTemplate: RetroTemplateId;
  retroVotes: number;
  privateRetrospectives: boolean;
  privateHealthChecks: boolean;
};

/** The organisation's own defaults, which a team without its own setting falls back to. */
export async function organisationDefaults(organizationId: string): Promise<MeetingDefaults> {
  const [organisation] = await db
    .select({ cards: organisations.defaultCards, template: organisations.defaultRetroTemplate })
    .from(organisations)
    .where(eq(organisations.id, organizationId));
  const template = RETRO_TEMPLATES.find((entry) => entry.id === organisation?.template);
  return {
    cards: organisation?.cards ?? [...DEFAULT_CARDS],
    retroTemplate: template?.id ?? DEFAULT_RETRO_TEMPLATE,
    retroVotes: DEFAULT_RETRO_VOTES,
    privateRetrospectives: false,
    privateHealthChecks: false,
  };
}

/** The team's row of settings, if it has set any. */
export async function storedTeamSettings(teamId: string) {
  const [row] = await db.select().from(teamSettings).where(eq(teamSettings.teamId, teamId));
  return row;
}

/**
 * What a new meeting of the team starts with: the team's own setting where it
 * has one, otherwise the organisation's. A meeting for no team (`null`) gets
 * the organisation's. The meetings use this when they are started and keep
 * what they got, so a later change here never reaches a meeting that exists.
 */
export async function meetingDefaults(
  organizationId: string,
  teamId: string | null,
): Promise<MeetingDefaults> {
  const fallback = await organisationDefaults(organizationId);
  const own = teamId ? await storedTeamSettings(teamId) : undefined;
  const template = RETRO_TEMPLATES.find((entry) => entry.id === own?.retroTemplate);
  return {
    cards: own?.cards ?? fallback.cards,
    retroTemplate: template?.id ?? fallback.retroTemplate,
    retroVotes: own?.retroVotes ?? fallback.retroVotes,
    privateRetrospectives: own?.privateRetrospectives ?? false,
    privateHealthChecks: own?.privateHealthChecks ?? false,
  };
}

/** The column of a team's settings that holds its default in each tracker. */
export const TRACKER_DEFAULT_COLUMNS = {
  linear: 'linearDestination',
  jira: 'jiraDestination',
  github: 'githubDestination',
  azure: 'azureDestination',
  gitlab: 'gitlabDestination',
} as const satisfies Record<TrackerProvider, keyof typeof teamSettings.$inferSelect>;

/**
 * Where the team sends or imports from in a tracker, if it has chosen: a
 * Linear team, a Jira project (and the issue type to create), a GitHub
 * repository, or an Azure DevOps project or one of its teams. The tracker is
 * the organisation's single connection. Whether it still exists there is for
 * the caller to check against the tracker.
 */
export async function teamTrackerDefault(
  teamId: string | null,
  provider: TrackerProvider,
): Promise<ActionDestination | null> {
  const own = teamId ? await storedTeamSettings(teamId) : undefined;
  return own?.[TRACKER_DEFAULT_COLUMNS[provider]] ?? null;
}
