import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { reloadOnce, reloadOnStaleChunk } from './chunk-reload.ts';

function fakeBrowser(options: { blocked?: boolean } = {}) {
  const values = new Map<string, string>();
  const store = {
    getItem(key: string) {
      if (options.blocked) throw new Error('Access denied');
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (options.blocked) throw new Error('Access denied');
      values.set(key, value);
    },
  };
  const environment = {
    storage: () => store,
    reload: () => {
      environment.reloads++;
    },
    reloads: 0,
    time: 1_000_000,
    now: () => environment.time,
  };
  return environment;
}

describe('reloading for a stale chunk', () => {
  test('reloads the first time', () => {
    const browser = fakeBrowser();
    assert.equal(reloadOnce(browser), true);
    assert.equal(browser.reloads, 1);
  });

  test('does not reload again straight away, so it cannot loop', () => {
    const browser = fakeBrowser();
    reloadOnce(browser);
    browser.time += 2_000;
    assert.equal(reloadOnce(browser), false);
    assert.equal(browser.reloads, 1);
  });

  test('reloads again for a later release in the same tab', () => {
    const browser = fakeBrowser();
    reloadOnce(browser);
    browser.time += 60_000;
    assert.equal(reloadOnce(browser), true);
    assert.equal(browser.reloads, 2);
  });

  test('does not reload when it cannot remember that it did', () => {
    const browser = fakeBrowser({ blocked: true });
    assert.equal(reloadOnce(browser), false);
    assert.equal(browser.reloads, 0);
  });

  test('handles the preload error: reloads and swallows it the first time, lets it through the second', () => {
    const browser = fakeBrowser();
    const listeners: Array<(event: Event) => void> = [];
    reloadOnStaleChunk({ addEventListener: (_type: string, listener: unknown) => listeners.push(listener as (event: Event) => void) }, browser);
    assert.equal(listeners.length, 1);

    const first = new Event('vite:preloadError', { cancelable: true });
    listeners[0]!(first);
    assert.equal(first.defaultPrevented, true);
    assert.equal(browser.reloads, 1);

    const second = new Event('vite:preloadError', { cancelable: true });
    listeners[0]!(second);
    assert.equal(second.defaultPrevented, false);
    assert.equal(browser.reloads, 1);
  });
});
