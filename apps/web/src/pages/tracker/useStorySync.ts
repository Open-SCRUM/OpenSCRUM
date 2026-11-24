import type { StorySync } from '@openscrum/shared';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.ts';

/** How often to look again while someone else is sending the story. */
const BUSY_RECHECK_MS = 2000;

/**
 * Where the story at `path` (its API address) stands with its tracker. It is
 * fetched again whenever `version` changes, which the caller makes out of
 * everything that could be sent, so an edit made by anyone shows as unsent.
 * Undefined while loading, without a `path`, or when the viewer cannot see it.
 * The setter takes what a send or create answered with.
 */
export function useStorySync(path: string | undefined, version: string) {
  const [found, setFound] = useState<{ path: string; sync: StorySync }>();

  const load = useCallback((at: string) => {
    let live = true;
    api<StorySync>('GET', `${at}/tracker`).then(
      (sync) => live && setFound({ path: at, sync }),
      // A guest, or a story removed meanwhile: there is nothing to show.
      () => live && setFound(undefined),
    );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => (path ? load(path) : undefined), [path, version, load]);

  const sync = found && found.path === path ? found.sync : undefined;

  // Someone else is sending it: look again shortly, to show how it went.
  useEffect(() => {
    if (!path || !sync?.busy) return;
    let cancel: (() => void) | undefined;
    const timer = setTimeout(() => {
      cancel = load(path);
    }, BUSY_RECHECK_MS);
    return () => {
      clearTimeout(timer);
      cancel?.();
    };
  }, [path, sync, load]);

  const update = useCallback((next: StorySync) => path && setFound({ path, sync: next }), [path]);
  return [sync, update] as const;
}
