import { accentColorSchema, DEFAULT_ACCENT } from '@openscrum/shared';
import { useSyncExternalStore } from 'react';

// Both settings are remembered in this browser only, as a convenience: the
// inline script in index.html applies them before the first paint. Storage can
// be unavailable (for example in a private window), in which case the choice
// simply lasts until the page is reloaded.
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered; nothing else to do.
  }
}

export type Theme = 'dark' | 'light';

const currentTheme = (): Theme =>
  document.documentElement.classList.contains('dark') ? 'dark' : 'light';

const themeListeners = new Set<() => void>();

/** Switches this person's colour scheme. Dark is the default. */
export function setTheme(theme: Theme) {
  document.documentElement.classList.toggle('dark', theme === 'dark');
  remember('theme', theme);
  for (const listener of themeListeners) listener();
}

/** The current theme, kept up to date wherever it is shown. */
export function useTheme(): Theme {
  return useSyncExternalStore((listener) => {
    themeListeners.add(listener);
    return () => themeListeners.delete(listener);
  }, currentTheme);
}

/** Shows an accent colour without saving it anywhere, falling back to the default one. */
export function previewAccent(color: string | null | undefined) {
  const accent = accentColorSchema.safeParse(color).success ? color! : DEFAULT_ACCENT;
  document.documentElement.style.setProperty('--brand', accent);
  return accent;
}

/** Applies the organisation's accent colour and remembers it for the next visit. */
export function applyAccent(color: string | null | undefined) {
  remember('accent', previewAccent(color));
}
