import { useSyncExternalStore } from 'react';
import { api } from '../api.ts';

/** Native bridge exposed ONLY when the web app runs inside the Tauri desktop shell. */
export type DesktopBridge = {
  notify(payload: { title: string; body: string; path?: string }): Promise<void>;
  openExternal(url: string): Promise<void>;
  switchServer(): Promise<void>;
  getInfo(): Promise<{ version: string; serverUrl: string; platform: string }>;
};

type TauriGlobal = {
  core?: {
    invoke?: <Result = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<Result>;
  };
};

declare global {
  interface Window {
    __OPENSCRUM_DESKTOP__?: DesktopBridge;
    __TAURI__?: TauriGlobal;
    __TAURI_INTERNALS__?: unknown;
  }
}

export type DesktopNotificationCategory = 'meetingStarted' | 'asyncClosingSoon' | 'yourTurn';

export type DesktopNotificationPreferences = {
  enabled: boolean;
  meetingStarted: boolean;
  asyncClosingSoon: boolean;
  yourTurn: boolean;
};

const PREFS_KEY = 'openscrum:desktop-notifications';
const DESKTOP_RETURN_KEY = 'openscrum:desktop-return';

/** Official download page for the OpenSCRUM desktop app (Windows, macOS and Linux). */
export const DESKTOP_DOWNLOAD_URL = 'https://downloads.open-scrum.com';

export const DEFAULT_DESKTOP_NOTIFICATION_PREFS: DesktopNotificationPreferences = {
  enabled: false,
  meetingStarted: true,
  asyncClosingSoon: true,
  yourTurn: true,
};

const prefListeners = new Set<() => void>();
let cachedPrefs: DesktopNotificationPreferences | undefined;

/** Whether the app is currently running inside the Tauri desktop shell. */
export function isDesktopApp(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.__OPENSCRUM_DESKTOP__ || window.__TAURI__?.core?.invoke || window.__TAURI_INTERNALS__);
}

function invokeDesktop<Result = void>(cmd: string, args?: Record<string, unknown>): Promise<Result> | undefined {
  if (typeof window === 'undefined') return undefined;
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return undefined;
  return invoke<Result>(cmd, args);
}

/** Sends a native OS notification through Tauri. No-op in a regular browser. */
export async function desktopNotify(payload: { title: string; body: string; path?: string }): Promise<void> {
  if (!isDesktopApp()) return;
  try {
    if (window.__OPENSCRUM_DESKTOP__) {
      await window.__OPENSCRUM_DESKTOP__.notify(payload);
      return;
    }
    await invokeDesktop('send_desktop_notification', {
      title: payload.title,
      body: payload.body,
      path: payload.path ?? null,
    });
  } catch {
    // Notification permission may be denied at the OS level; never break the UI.
  }
}

/** Opens an external URL in the user's system browser via Tauri opener. */
export async function openExternalInBrowser(url: string): Promise<boolean> {
  if (!isDesktopApp()) return false;
  try {
    if (window.__OPENSCRUM_DESKTOP__) {
      await window.__OPENSCRUM_DESKTOP__.openExternal(url);
      return true;
    }
    await invokeDesktop('open_external_url', { url });
    return true;
  } catch {
    return false;
  }
}

/** Opens the Tauri server-picker screen so the user can switch OpenSCRUM servers. */
export async function switchDesktopServer(): Promise<void> {
  if (!isDesktopApp()) return;
  if (window.__OPENSCRUM_DESKTOP__) {
    await window.__OPENSCRUM_DESKTOP__.switchServer();
    return;
  }
  await invokeDesktop('open_server_picker');
}

/** Reads the user's desktop notification preferences from local storage. */
export function readDesktopNotificationPrefs(): DesktopNotificationPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_DESKTOP_NOTIFICATION_PREFS;
    const parsed = JSON.parse(raw) as Partial<DesktopNotificationPreferences>;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_DESKTOP_NOTIFICATION_PREFS.enabled,
      meetingStarted:
        typeof parsed.meetingStarted === 'boolean'
          ? parsed.meetingStarted
          : DEFAULT_DESKTOP_NOTIFICATION_PREFS.meetingStarted,
      asyncClosingSoon:
        typeof parsed.asyncClosingSoon === 'boolean'
          ? parsed.asyncClosingSoon
          : DEFAULT_DESKTOP_NOTIFICATION_PREFS.asyncClosingSoon,
      yourTurn: typeof parsed.yourTurn === 'boolean' ? parsed.yourTurn : DEFAULT_DESKTOP_NOTIFICATION_PREFS.yourTurn,
    };
  } catch {
    return DEFAULT_DESKTOP_NOTIFICATION_PREFS;
  }
}

/** Saves desktop notification preferences in this desktop install. */
export function setDesktopNotificationPrefs(next: Partial<DesktopNotificationPreferences>) {
  const updated: DesktopNotificationPreferences = {
    ...(cachedPrefs ?? readDesktopNotificationPrefs()),
    ...next,
  };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage errors; preference stays in memory for this session.
  }
  cachedPrefs = updated;
  for (const listener of prefListeners) listener();
}

globalThis.addEventListener?.('storage', (event: StorageEvent) => {
  if (event.key !== PREFS_KEY && event.key !== null) return;
  cachedPrefs = readDesktopNotificationPrefs();
  for (const listener of prefListeners) listener();
});

/** Reactive hook for the desktop notification preferences. */
export function useDesktopNotificationPrefs(): DesktopNotificationPreferences {
  return useSyncExternalStore(
    (listener) => {
      prefListeners.add(listener);
      return () => prefListeners.delete(listener);
    },
    () => (cachedPrefs ??= readDesktopNotificationPrefs()),
  );
}

/**
 * Fires a native desktop notification when running inside Tauri and the user
 * has opted in to `category` (or `'test'` for the manual test button).
 */
export async function notifyDesktop(
  category: DesktopNotificationCategory | 'test',
  payload: { title: string; body: string; path?: string },
): Promise<boolean> {
  if (!isDesktopApp()) return false;
  if (category !== 'test') {
    const prefs = cachedPrefs ?? readDesktopNotificationPrefs();
    if (!prefs.enabled || !prefs[category]) return false;
  }
  await desktopNotify(payload);
  return true;
}

/**
 * Builds the system-browser URL used to start SSO sign-in outside the desktop
 * webview so Microsoft, Google and OIDC providers do not block embedded views.
 */
export function buildDesktopSignInUrl(
  origin: string,
  {
    provider,
    signUp = false,
    email,
    redirect,
  }: { provider: string; signUp?: boolean; email?: string; redirect?: string | null },
): string {
  const params = new URLSearchParams({ provider });
  if (signUp) params.set('signUp', '1');
  if (email) params.set('email', email);
  if (redirect && redirect.startsWith('/') && !redirect.startsWith('//')) {
    params.set('redirect', redirect);
  }
  return `${origin}/desktop/sign-in?${params.toString()}`;
}

/**
 * Hands an authenticated desktop session to the system browser for an OAuth
 * flow (trackers, Notion publishing, or Entra/Workspace directory connections)
 * using a single-use 60-second code, then returns via `openscrum://open`.
 */
export async function openOAuthInSystemBrowser(nextPath: string): Promise<boolean> {
  if (!isDesktopApp()) return false;
  const { code } = await api<{ code: string }>('POST', '/api/desktop/authorize', {
    redirect: nextPath,
  });
  const params = new URLSearchParams({ code, next: nextPath });
  return openExternalInBrowser(`${window.location.origin}/desktop/handoff?${params.toString()}`);
}

/** Marks the current system-browser tab to hand back to the desktop app once OAuth finishes. */
export function markDesktopReturn() {
  try {
    sessionStorage.setItem(DESKTOP_RETURN_KEY, '1');
  } catch {
    // Ignore storage failures.
  }
}

/**
 * If this browser tab was opened by the desktop app for an OAuth connection,
 * hands the completed outcome path back to the desktop app via `openscrum://open`.
 */
export function returnToDesktopAppIfRequested(pathWithSearch: string): boolean {
  if (isDesktopApp()) return false;
  try {
    if (sessionStorage.getItem(DESKTOP_RETURN_KEY) !== '1') return false;
    sessionStorage.removeItem(DESKTOP_RETURN_KEY);
    if (!pathWithSearch.startsWith('/') || pathWithSearch.startsWith('//')) return false;
    const params = new URLSearchParams({
      path: pathWithSearch,
      origin: window.location.origin,
    });
    window.location.assign(`openscrum://open?${params.toString()}`);
    return true;
  } catch {
    return false;
  }
}
