import { useSyncExternalStore } from 'react';

/**
 * Whether the screen matches a media query, kept up to date as it changes.
 * For what has to be built differently by width, not only styled: a control
 * that is a button on a wide screen and a menu item on a phone, or a list that
 * is beside the meeting or in a sheet.
 */
export function useMediaQuery(query: string) {
  return useSyncExternalStore(
    (onChange) => {
      const list = matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    () => matchMedia(query).matches,
  );
}

/** Tailwind's `sm`, `md` and `lg` widths, which the meeting pages are laid out by. */
export const SM = '(min-width: 40rem)';
export const MD = '(min-width: 48rem)';
export const LG = '(min-width: 64rem)';
