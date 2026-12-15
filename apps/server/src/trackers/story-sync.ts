// Sending what a meeting changed about a story back to its issue, and
// creating issues for stories that were typed in. Planning poker and
// refinement stories both do this; what is the same for both is here, and
// each meeting keeps its own rows.

import {
  TRACKERS,
  trackerNames,
  type StoryLabelChoices,
  type StorySyncField,
  type TrackerProvider,
} from '@openscrum/shared';
import { fail } from '../http.ts';
import { criteriaSection, withCriteria } from './description.ts';
import { actionTracker, connectedTracker, usingTracker, writableTracker } from './index.ts';
import { TrackerError, type IssueChanges, type TrackedIssue, type Tracker } from './tracker.ts';

/**
 * How long a claim on sending a story, or creating its issue, holds. A
 * request that died leaves it behind; after this long it is taken over. It is
 * well over what the slowest send can take.
 */
export const CLAIM_MINUTES = 5;

/** Claims made before this have run out. */
export const claimsBefore = () => new Date(Date.now() - CLAIM_MINUTES * 60_000);

/** What a story holds that sending it back needs: its own values, and the tracker's as last read. */
export type SyncedStory = {
  title: string;
  description: string | null;
  labels: string[];
  source: string | null;
  externalId: string | null;
  externalKey: string | null;
  trackerTitle: string | null;
  trackerDescription: string | null;
  trackerLabels: string[] | null;
  trackerUpdatedAt: string | null;
  syncedDescription: string | null;
};

/** Refinement only: the acceptance criteria and notes, and what was last sent of them. */
export type RefinementExtras = {
  criteria: { text: string; done: boolean }[];
  sentCriteria: string | null;
  notes: string;
  sentNotes: string | null;
  notesCommentId: string | null;
  /** The meeting's name, which the notes comment starts with. */
  meetingName: string;
};

/** The same labels, in any order. */
export const sameLabels = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

/** The columns that record what the tracker has for an issue, read just now. */
export const seenColumns = (issue: TrackedIssue) => ({
  trackerTitle: issue.title,
  trackerDescription: issue.description,
  trackerLabels: issue.labels,
  trackerUpdatedAt: issue.updatedAt,
});

/**
 * The columns to set when a story is refreshed from its issue. What was
 * edited here and has not been sent is kept, unless the tracker changed the
 * same thing meanwhile: then the tracker's wins, so nothing is ever sent over
 * it. A story read before edits could be sent has nothing to keep.
 */
export function refreshedColumns(story: SyncedStory, issue: TrackedIssue) {
  const known = story.trackerLabels !== null;
  const keepTitle = known && story.title !== story.trackerTitle && issue.title === story.trackerTitle;
  const keepDescription =
    known &&
    (story.description ?? null) !== (story.syncedDescription ?? null) &&
    issue.description === story.trackerDescription;
  const keepLabels =
    known && !sameLabels(story.labels, story.trackerLabels!) && sameLabels(issue.labels, story.trackerLabels!);
  return {
    title: keepTitle ? story.title : issue.title,
    description: keepDescription ? story.description : issue.description,
    labels: keepLabels ? story.labels : issue.labels,
    // A description taken from the issue is in step with it; an edit kept is not.
    syncedDescription: keepDescription ? story.syncedDescription : issue.description,
    ...seenColumns(issue),
    // A refresh is the answer to a conflict: the issue as it is now is the new
    // starting point, so an error from an earlier send no longer applies.
    trackerError: null,
  };
}

/** A notes comment: the meeting it is from, then the notes. */
const notesComment = (meetingName: string, notes: string) =>
  `**Refinement notes: ${meetingName.replace(/[\\`*_{}[\]()#+\-.!|~<>]/g, '\\$&')}**\n\n${notes}`;

/** What sending a story would change on its issue, by field. */
export function pending(story: SyncedStory, extras?: RefinementExtras) {
  const unsent: StorySyncField[] = [];
  const changes: IssueChanges = {};
  if (story.trackerLabels === null) return { unsent, changes, notes: null, section: null };
  if (story.title !== story.trackerTitle) {
    unsent.push('title');
    changes.title = story.title;
  }
  const described = (story.description ?? null) !== (story.syncedDescription ?? null);
  // Criteria are only written when the meeting has some: a section from
  // another meeting is left alone otherwise.
  const section = extras && extras.criteria.length > 0 ? criteriaSection(extras.criteria) : null;
  const criteria = section !== null && section !== extras!.sentCriteria;
  if (described) unsent.push('description');
  if (criteria) unsent.push('criteria');
  if (described || criteria) {
    changes.description = withCriteria(story.description, extras?.criteria ?? []);
  }
  if (!sameLabels(story.labels, story.trackerLabels)) {
    unsent.push('labels');
    changes.labels = {
      add: story.labels.filter((label) => !story.trackerLabels!.includes(label)),
      remove: story.trackerLabels.filter((label) => !story.labels.includes(label)),
    };
  }
  const notes = extras && extras.notes.trim() && extras.notes !== extras.sentNotes ? extras.notes : null;
  if (notes) unsent.push('notes');
  return { unsent, changes, notes, section };
}

/** A send refused before anything was written, with why. */
export class SyncRefused extends Error {}

/**
 * Why a send is refused because the issue changed in the tracker since it
 * was last read here, or null if it has not. Nothing is ever written over a
 * change made there.
 */
export function conflictOf(provider: TrackerProvider, story: SyncedStory, fresh: TrackedIssue): string | null {
  const changed: string[] = [];
  if (fresh.title !== story.trackerTitle) changed.push('title');
  if ((fresh.description ?? null) !== (story.trackerDescription ?? null)) changed.push('description');
  if (!sameLabels(fresh.labels, story.trackerLabels ?? [])) changed.push('labels');
  const key = story.externalKey ?? story.title;
  const tracker = trackerNames[provider];
  if (changed.length > 0) {
    const list = changed.length === 1 ? changed[0] : `${changed.slice(0, -1).join(', ')} and ${changed.at(-1)}`;
    return `${key} has changed in ${tracker} since it was last read here: its ${list}. Refresh the story to see the changes, then send it again.`;
  }
  if (fresh.updatedAt !== story.trackerUpdatedAt) {
    return `${key} has changed in ${tracker} since it was last read here. Refresh the story to see the changes, then send it again.`;
  }
  return null;
}

/** What a story records after a send: the issue as it is now, and what was sent. */
export type Sent = {
  seen: ReturnType<typeof seenColumns> | null;
  syncedDescription: string | null;
  sentCriteria?: string | null;
  sentNotes?: string | null;
  notesCommentId?: string | null;
};

/**
 * Sends a story's changes to its issue: only what changed, and only once the
 * issue has been read again and found as it was last seen. Resolves with
 * what to record, or with null when there was nothing to send. Refuses with
 * `SyncRefused` before writing anything; the tracker's own refusals are
 * `TrackerError`s.
 */
export async function sendStory(
  tracker: Tracker,
  provider: TrackerProvider,
  story: SyncedStory,
  extras?: RefinementExtras,
): Promise<Sent | null> {
  const key = story.externalKey ?? story.title;
  const issue = { id: story.externalId!, key };
  if (story.trackerLabels === null) {
    throw new SyncRefused(
      `${key} was last read from ${trackerNames[provider]} before changes could be sent back. Refresh the story, then send it again.`,
    );
  }
  const { unsent, changes, notes, section } = pending(story, extras);
  if (unsent.length === 0) return null;

  const [fresh] = await tracker.getIssues([issue.id]);
  if (!fresh) throw new SyncRefused(`${key} no longer exists in ${trackerNames[provider]}, or this connection cannot see it.`);
  const conflict = conflictOf(provider, story, fresh);
  if (conflict) throw new SyncRefused(conflict);

  const sent: Sent = { seen: null, syncedDescription: story.syncedDescription };
  if (changes.title !== undefined || changes.description !== undefined || changes.labels) {
    await tracker.updateIssue(issue, changes);
    if (changes.description !== undefined) {
      sent.syncedDescription = story.description;
      if (section !== null) sent.sentCriteria = section;
    }
  }
  if (notes && extras) {
    sent.notesCommentId = await tracker.upsertComment(issue, extras.notesCommentId, notesComment(extras.meetingName, notes));
    sent.sentNotes = notes;
  }
  // What the tracker has now, which is what was sent as it keeps it.
  const [after] = await tracker.getIssues([issue.id]);
  sent.seen = after ? seenColumns(after) : null;
  return sent;
}

/** Where a new issue goes: a Jira project and issue type, or a Linear team. */
export type Destination = { projectId: string; issueTypeId?: string };

/**
 * Creates the issue for a typed-in story, with its description (and, in
 * refinement, its acceptance criteria) and labels. Resolves with the issue,
 * and what to record once it is read back; the notes are posted afterwards
 * with `postNotes`, so that the issue is linked first whatever happens.
 */
export async function createStoryIssue(
  tracker: Tracker,
  destination: Destination,
  story: Pick<SyncedStory, 'title' | 'description' | 'labels'>,
  extras?: Pick<RefinementExtras, 'criteria'>,
) {
  const criteria = extras?.criteria ?? [];
  const created = await tracker.createIssue({
    projectId: destination.projectId,
    issueTypeId: destination.issueTypeId,
    title: story.title,
    description: withCriteria(story.description, criteria),
    labels: story.labels,
    assigneeEmail: null,
  });
  return { created, section: criteria.length > 0 ? criteriaSection(criteria) : null };
}

/** Posts a story's notes on its new issue, if it has any. */
export async function postNotes(tracker: Tracker, issue: { id: string; key: string }, extras: RefinementExtras) {
  if (!extras.notes.trim()) return null;
  return {
    notesCommentId: await tracker.upsertComment(issue, null, notesComment(extras.meetingName, extras.notes)),
    sentNotes: extras.notes,
  };
}

/** Reads an issue back after it was written, for what to record. A failure only leaves it to be refreshed. */
export async function readBack(tracker: Tracker, id: string) {
  try {
    const [issue] = await tracker.getIssues([id]);
    return issue ?? null;
  } catch {
    return null;
  }
}

/**
 * What to show for a failed send or create: why it was refused, or the
 * tracker's own words. A connection the tracker refused asks for write access
 * to be checked. Null for a failure nobody expected, which is for the log.
 */
export function failureMessage(provider: TrackerProvider, failure: unknown): string | null {
  if (failure instanceof SyncRefused) return failure.message;
  if (failure instanceof TrackerError) {
    return failure.kind === 'rejected'
      ? `${trackerNames[provider]} would not let OpenSCRUM change the issue. Check that the connection has write access, or connect it again.`
      : failure.message;
  }
  // `connectedTracker` could not use the saved details.
  if (failure instanceof Error && 'statusCode' in failure) return failure.message;
  return null;
}

/** Why a connection without write access cannot be used. */
export const readOnlyMessage = (provider: TrackerProvider) =>
  `${trackerNames[provider]} was connected without write access. An owner or admin needs to connect it again with write access to send changes.`;

/** The connection to send a story's changes through, or a 4xx saying why there is none. */
export async function sendingTracker(organizationId: string, provider: TrackerProvider): Promise<Tracker> {
  const tracker = await writableTracker(organizationId, provider);
  if (!tracker) fail(404, `${trackerNames[provider]} is not connected.`);
  if (tracker === 'read-only') fail(409, readOnlyMessage(provider));
  return tracker;
}

/**
 * The connection to create issues through and where they go: the project and
 * issue type (Jira) or team (Linear) asked for, or else the meeting's team's
 * tracker default, else the organisation's. A 4xx says what is missing.
 */
export async function creationTarget(
  organizationId: string,
  teamId: string | null,
  body: { provider: TrackerProvider; projectId?: string; issueTypeId?: string },
): Promise<{ tracker: Tracker; destination: Destination }> {
  const { provider } = body;
  const tracker = await sendingTracker(organizationId, provider);
  let destination: Destination | null = body.projectId
    ? { projectId: body.projectId, issueTypeId: body.issueTypeId }
    : null;
  if (!destination) {
    const chosen = (await actionTracker(organizationId, provider, teamId))?.destination;
    destination = chosen ? { projectId: chosen.projectId, issueTypeId: chosen.issueTypeId } : null;
  }
  if (!destination) fail(409, `Choose where in ${trackerNames[provider]} the story goes.`);
  if (provider === 'jira' && !destination.issueTypeId) fail(400, 'Choose which type of issue to create in Jira.');
  return { tracker, destination };
}

/** What a typed-in story's labels need chosen first, in each tracker whose labels belong to a place in it. */
const CHOOSE_PLACE_FIRST: Record<TrackerProvider, string> = {
  linear: 'Choose a Linear team first.',
  github: 'Choose a GitHub repository first.',
  azure: 'Choose an Azure DevOps project or team first.',
  gitlab: 'Choose a GitLab project first.',
  // Jira's labels are the whole site's, so nothing is chosen first.
  jira: 'Choose a Jira project first.',
};

/**
 * The labels a story can be given. An imported story's come from its issue's
 * project or team; a typed-in one's from where it would be created: the
 * `provider` and `project` asked for, or the team's or organisation's default.
 */
export async function labelChoices(
  organizationId: string,
  teamId: string | null,
  story: { source: string | null; externalId: string | null; externalKey: string | null },
  query: { provider?: string; project?: string },
): Promise<StoryLabelChoices> {
  const provider =
    TRACKERS.find((candidate) => candidate === (story.source ?? query.provider)) ?? fail(400, 'Choose a tracker.');
  const tracker = (await connectedTracker(organizationId, provider)) ?? fail(404, `${trackerNames[provider]} is not connected.`);
  return usingTracker(provider, async () => {
    // Jira's labels are the whole site's, so they need no project. A Linear
    // team's and a GitHub repository's are their own.
    if (provider === 'jira') return { provider, ...(await tracker.listLabels('')) };
    let team: string | null;
    if (story.source && story.externalId) {
      team = (await tracker.getIssues([story.externalId]))[0]?.projectId ?? null;
      if (!team) {
        fail(404, `${story.externalKey ?? 'The issue'} no longer exists in ${trackerNames[provider]}, or this connection cannot see it.`);
      }
    } else {
      team = query.project?.trim() || ((await actionTracker(organizationId, provider, teamId))?.destination?.projectId ?? null);
      if (!team) fail(409, CHOOSE_PLACE_FIRST[provider]);
    }
    return { provider, ...(await tracker.listLabels(team)) };
  });
}

/** Labels as a story keeps them: trimmed, each once. */
export const cleanLabels = (labels: readonly string[]) => [...new Set(labels.map((label) => label.trim()).filter(Boolean))];
