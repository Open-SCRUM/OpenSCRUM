// A tab opened before a release can later ask for a code chunk by a name that
// the new release no longer has. The page is out of date, and reloading it
// gets the new one. It is done once, so a chunk that is missing for another
// reason shows the normal error rather than reloading for ever.

const STORAGE_KEY = 'openscrum:chunk-reload';

/** A reload within this long of the last one counts as a loop, and is not repeated. */
const LOOP_WINDOW_MS = 10_000;

/** What reloading needs from the browser, so that a test can stand in for it. */
export type ChunkReloadEnvironment = {
  /** A function, because merely asking the browser for its storage can throw when it is blocked. */
  storage: () => Pick<Storage, 'getItem' | 'setItem'>;
  reload: () => void;
  now?: () => number;
};

/**
 * Reloads the page, unless it was already reloaded for this reason a moment
 * ago, or there is no way to remember that it was. Gives back whether it
 * reloaded, and the caller shows the error if not.
 */
export function reloadOnce({ storage, reload, now = Date.now }: ChunkReloadEnvironment) {
  try {
    const store = storage();
    const last = Number(store.getItem(STORAGE_KEY));
    if (last && now() - last < LOOP_WINDOW_MS) return false;
    store.setItem(STORAGE_KEY, String(now()));
  } catch {
    // Storage is blocked (some private windows), so a loop could not be stopped.
    return false;
  }
  reload();
  return true;
}

/**
 * Reloads once when Vite reports that a dynamic import or a module preload
 * failed. The page's URL is kept, as a reload does.
 */
export function reloadOnStaleChunk(target: Pick<Window, 'addEventListener'>, environment: ChunkReloadEnvironment) {
  target.addEventListener('vite:preloadError', (event) => {
    // Stops the error being thrown, but only when the reload is under way.
    if (reloadOnce(environment)) event.preventDefault();
  });
}
