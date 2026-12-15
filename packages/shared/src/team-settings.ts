import { z } from 'zod';
import type { TrackerProvider } from './index.ts';
import {
  actionDestinationSchema,
  MAX_RETRO_VOTES,
  RETRO_TEMPLATES,
  type RetroTemplateId,
} from './retrospectives.ts';

const templateIds = RETRO_TEMPLATES.map((template) => template.id) as [RetroTemplateId, ...RetroTemplateId[]];

/**
 * A team's own settings. Each is `null` until the team sets it, which means
 * "use the organisation's default". Saving sends all of them, so a setting
 * the team no longer wants goes back to `null`.
 */
export const teamSettingsSchema = z.object({
  /** The deck new planning sessions of the team start with. The server also checks it with `cardsProblem`. */
  cards: z.array(z.string().max(100)).max(100).nullable(),
  /** The built-in template new retrospectives of the team start with. */
  retroTemplate: z.enum(templateIds).nullable(),
  retroVotes: z.number().int().min(1).max(MAX_RETRO_VOTES).nullable(),
  /** Whether new retrospectives for the team start private to team members by default. */
  privateRetrospectives: z.boolean().default(false),
  /** Whether new health checks for the team start private to team members by default. */
  privateHealthChecks: z.boolean().default(false),
  /**
   * Where, in the organisation's connection, the team imports from and sends
   * action items to: a Linear team, a Jira project, a GitHub repository, or an
   * Azure DevOps project or one of its teams. Stand-ups and capacity planning
   * read from there too. Left out, the GitHub and Azure DevOps ones are
   * cleared, as before a team could choose them.
   */
  linear: actionDestinationSchema.nullable(),
  jira: actionDestinationSchema.nullable(),
  github: actionDestinationSchema.nullable().default(null),
  azure: actionDestinationSchema.nullable().default(null),
  gitlab: actionDestinationSchema.nullable().default(null),
});
export type TeamSettingsInput = z.infer<typeof teamSettingsSchema>;

/** What a team's settings page shows: the team's choices, and what it falls back to. */
export type TeamSettings = TeamSettingsInput & {
  /** The organisation's defaults, which every setting that is `null` uses. */
  organisation: { cards: string[]; retroTemplate: RetroTemplateId; retroVotes: number };
  /** Set when a stored tracker default no longer exists in the tracker, so the organisation's is used. */
  gone: Record<TrackerProvider, boolean>;
};
