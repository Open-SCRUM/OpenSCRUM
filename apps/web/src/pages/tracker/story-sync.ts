// What a story panel shows about the story's tracker, worked out from what
// the server says (`StorySync`). Kept apart from the screens so it can be
// tested on its own.

import type { StorySync, TrackerProvider } from '@openscrum/shared';

/** The one line a story shows about its tracker, most pressing first. */
export type SyncStatus =
  | { kind: 'error'; message: string }
  | { kind: 'busy' }
  | { kind: 'unsent' }
  | { kind: 'sent'; at: string }
  | { kind: 'none' };

/**
 * What to say about a story and its tracker. `dismissed` is an error the
 * person has already acted on by refreshing the story, which the server keeps
 * until the next send: it is not shown again.
 */
export function syncStatus(sync: StorySync, dismissed?: string): SyncStatus {
  if (sync.busy) return { kind: 'busy' };
  if (sync.error && sync.error !== dismissed) return { kind: 'error', message: sync.error };
  if (!sync.source) return { kind: 'none' };
  if (sync.unsent.length > 0) return { kind: 'unsent' };
  if (sync.sentAt) return { kind: 'sent', at: sync.sentAt };
  return { kind: 'none' };
}

/**
 * The tracker an imported story's changes can be sent to, or null: the
 * viewer must be allowed to send (in a hosted meeting, only the host), and its
 * tracker must be connected with write access.
 */
export function sendTarget(sync: StorySync): TrackerProvider | null {
  if (!sync.canSend || !sync.source) return null;
  return sync.targets.some((target) => target.provider === sync.source) ? sync.source : null;
}

/** Whether a typed-in story can be created in a tracker by the viewer, and in which. */
export function createTargets(sync: StorySync) {
  return sync.canSend && !sync.source ? sync.targets : [];
}

/**
 * The titles of a Split's stories that have no issue yet, which creating them
 * would make. A title the server has no record for has never been tried.
 */
export const splitsToCreate = (sync: StorySync, titles: string[]) =>
  titles.filter((title) => !sync.splits.find((split) => split.title === title)?.externalKey);
