import { useEffect, useEffectEvent, useSyncExternalStore } from 'react';
import { LAYER } from './presenting.ts';

const isDigit = (card: string) => /^[0-9]$/.test(card);

/**
 * The key that picks a planning card, given the whole deck (with ? and the
 * break card at the end): ? for ? and C for the break card. In a deck of
 * numbers, a card showing a single digit is picked by that digit, so the key
 * always matches the face (5 is 5), and 13, 21 or ½ have no key. A deck with
 * no single-digit card, such as T-shirt sizes, is picked by position instead:
 * 1 to 9 for its first nine cards.
 */
export const cardKey = (card: string, index: number, deck: readonly string[]) => {
  if (card === '?') return '?';
  if (card === '☕') return 'c';
  if (deck.some(isDigit)) return isDigit(card) ? card : undefined;
  return index < 9 ? String(index + 1) : undefined;
};

/** The shortcuts that vote with the deck: each card's key (see cardKey) picks it. */
export const cardShortcuts = (deck: readonly string[], onPick: (card: string) => void) =>
  Object.fromEntries(
    deck.flatMap((card, index) => {
      const key = cardKey(card, index, deck);
      return key ? [[key, () => onPick(card)]] : [];
    }),
  );

// Single-key shortcuts can be turned off, on the Account page (WCAG 2.1.4):
// someone using speech control can set them off by saying a word, and some
// screen readers' own single keys pass through to the page. The choice is
// kept in this browser only, like the theme.
const SHORTCUTS_KEY = 'shortcuts';
const shortcutListeners = new Set<() => void>();
/** The choice as last read or made, so that a keypress does not read storage. */
let current: boolean | undefined;

/** Whether single-key shortcuts are on in this browser. They are unless turned off. */
export function shortcutsOn() {
  try {
    return localStorage.getItem(SHORTCUTS_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** Turns single-key shortcuts on or off in this browser. */
export function setShortcutsOn(on: boolean) {
  try {
    if (on) localStorage.removeItem(SHORTCUTS_KEY);
    else localStorage.setItem(SHORTCUTS_KEY, 'off');
  } catch {
    // Not remembered: the choice lasts until the page is reloaded.
  }
  current = on;
  for (const listener of shortcutListeners) listener();
}

// A change made in another tab (or storage cleared) reaches meetings already
// open here. Not in Node, where the unit tests load this file without a window.
globalThis.addEventListener?.('storage', (event: StorageEvent) => {
  if (event.key !== SHORTCUTS_KEY && event.key !== null) return;
  current = shortcutsOn();
  for (const listener of shortcutListeners) listener();
});

/** Whether single-key shortcuts are on, kept up to date wherever it is shown. */
export function useShortcutsOn() {
  return useSyncExternalStore(
    (listener) => {
      shortcutListeners.add(listener);
      return () => shortcutListeners.delete(listener);
    },
    () => (current ??= shortcutsOn()),
  );
}

/**
 * Single keys that act on the page, such as `r` for Reveal votes, keyed by
 * the character they type (letters in lower case). A key does nothing while
 * the person is typing in a field, while a menu, dialog or popover is open,
 * or with Ctrl, Alt or ⌘ held, so browser and system shortcuts keep working.
 * Shift is allowed, since some keys, such as ?, need it. Nothing happens
 * while the person has turned single-key shortcuts off (see setShortcutsOn).
 */
export function useShortcuts(shortcuts: Record<string, () => void>) {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!(current ??= shortcutsOn())) return;
    if (event.defaultPrevented || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    if (document.querySelector(LAYER)) return;
    const run = shortcuts[event.key.length === 1 ? event.key.toLowerCase() : ''];
    if (!run) return;
    event.preventDefault();
    run();
  });
  useEffect(() => {
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
}
