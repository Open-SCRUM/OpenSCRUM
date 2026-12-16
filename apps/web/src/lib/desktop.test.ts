import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import {
  buildDesktopSignInUrl,
  DEFAULT_DESKTOP_NOTIFICATION_PREFS,
  DESKTOP_DOWNLOAD_URL,
  isDesktopApp,
  notifyDesktop,
  readDesktopNotificationPrefs,
  setDesktopNotificationPrefs,
} from './desktop.ts';

function makeMemoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    clear: () => data.clear(),
  };
}

describe('desktop bridge & notification preferences', () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: makeMemoryStorage(),
      configurable: true,
    });
    delete (globalThis as { window?: unknown }).window;
    setDesktopNotificationPrefs(DEFAULT_DESKTOP_NOTIFICATION_PREFS);
  });

  test('DESKTOP_DOWNLOAD_URL points to the official HTTPS downloads site', () => {
    assert.equal(DESKTOP_DOWNLOAD_URL, 'https://downloads.open-scrum.com');
  });

  test('isDesktopApp is false in a regular browser and true when the Tauri bridge is present', () => {
    assert.equal(isDesktopApp(), false);

    (globalThis as { window?: unknown }).window = {};
    assert.equal(isDesktopApp(), false);

    (globalThis as { window?: unknown }).window = {
      __OPENSCRUM_DESKTOP__: {
        notify: async () => {},
        openExternal: async () => {},
        switchServer: async () => {},
        getInfo: async () => ({ version: '0.2.0', serverUrl: 'https://app.open-scrum.com', platform: 'windows' }),
      },
    };
    assert.equal(isDesktopApp(), true);
  });

  test('notification preferences default to off and persist toggles', () => {
    assert.deepEqual(readDesktopNotificationPrefs(), {
      enabled: false,
      meetingStarted: true,
      asyncClosingSoon: true,
      yourTurn: true,
    });

    setDesktopNotificationPrefs({ enabled: true, asyncClosingSoon: false });
    assert.deepEqual(readDesktopNotificationPrefs(), {
      enabled: true,
      meetingStarted: true,
      asyncClosingSoon: false,
      yourTurn: true,
    });
  });

  test('notifyDesktop respects isDesktopApp and per-category preferences', async () => {
    const sent: { title: string; body: string; path?: string }[] = [];
    (globalThis as { window?: unknown }).window = {
      __OPENSCRUM_DESKTOP__: {
        notify: async (payload: { title: string; body: string; path?: string }) => {
          sent.push(payload);
        },
        openExternal: async () => {},
        switchServer: async () => {},
        getInfo: async () => ({ version: '0.2.0', serverUrl: 'https://app.open-scrum.com', platform: 'windows' }),
      },
    };

    // Disabled by default
    assert.equal(await notifyDesktop('meetingStarted', { title: 'Started', body: 'Sprint 1' }), false);
    assert.equal(sent.length, 0);

    // Enable master switch but disable asyncClosingSoon
    setDesktopNotificationPrefs({ enabled: true, asyncClosingSoon: false });
    assert.equal(await notifyDesktop('meetingStarted', { title: 'Started', body: 'Sprint 1', path: '/planning/1' }), true);
    assert.equal(await notifyDesktop('asyncClosingSoon', { title: 'Closing', body: 'Retro' }), false);
    assert.equal(await notifyDesktop('yourTurn', { title: 'Your turn', body: 'Daily' }), true);
    assert.equal(sent.length, 2);
    assert.equal(sent[0]?.path, '/planning/1');
  });

  test('buildDesktopSignInUrl preserves provider and safe local redirect, stripping unsafe redirects', () => {
    assert.equal(
      buildDesktopSignInUrl('https://app.open-scrum.com', {
        provider: 'microsoft',
        email: 'a@b.com',
        redirect: '/planning/123',
      }),
      'https://app.open-scrum.com/desktop/sign-in?provider=microsoft&email=a%40b.com&redirect=%2Fplanning%2F123',
    );
    assert.equal(
      buildDesktopSignInUrl('https://app.open-scrum.com', {
        provider: 'google',
        redirect: '//evil.example',
      }),
      'https://app.open-scrum.com/desktop/sign-in?provider=google',
    );
  });
});
