import { useEffect, useSyncExternalStore } from 'react';

const KEY = 'openscrum.presenting';

/** Whether this device was presenting when it last had a meeting open. Off if it cannot be read. */
function remembered() {
  try {
    return localStorage.getItem(KEY) === 'on';
  } catch {
    return false;
  }
}

let presenting: boolean | undefined;
const listeners = new Set<() => void>();

/**
 * Turns the presenter view on or off on this device. It is remembered here,
 * and only here: nobody else in the meeting is told.
 */
export function setPresenting(next: boolean) {
  presenting = next;
  try {
    if (next) localStorage.setItem(KEY, 'on');
    else localStorage.removeItem(KEY);
  } catch {
    // Not remembered, but it still applies until the page is closed.
  }
  for (const listener of listeners) listener();
}

/**
 * Whether this device shows meetings in the presenter view: the meeting
 * scaled for a shared screen, without the presenter's own cards and votes.
 * The meeting bar's Present button and the page read the same value.
 */
export function usePresenting() {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => (presenting ??= remembered()),
  );
}

/** Something that Escape closes before it reaches the page: a menu, a dialog, a popover or a sheet. */
export const LAYER = ':is([role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"])[data-state="open"]';

/**
 * Escape leaves the presenter view, unless it is closing something first,
 * such as a menu or a dialog, or is for the field being typed in. It listens
 * before those do, so that it sees them while they are still open.
 */
export function useLeavePresentingOnEscape(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector(LAYER)) return;
      setPresenting(false);
    };
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
  }, [active]);
}
