import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { reconnectDelay } from './live-socket.ts';

describe('reconnectDelay', () => {
  test('after a server restart (1012) comes back within a second, whatever the earlier failures', () => {
    for (const attempt of [0, 3, 10]) {
      assert.equal(reconnectDelay(1012, attempt, () => 0), 100);
      assert.equal(reconnectDelay(1012, attempt, () => 1), 800);
      assert.equal(reconnectDelay(1012, attempt, () => 0.5), 450);
    }
    for (let i = 0; i < 100; i++) {
      const delay = reconnectDelay(1012, 5);
      assert.ok(delay >= 100 && delay <= 800, `${delay} should be 100 to 800`);
    }
  });

  test('after any other close backs off, doubling up to 30 seconds', () => {
    for (const code of [1000, 1001, 1006, 1011, 4401]) {
      for (const [attempt, ceiling] of [[0, 1000], [1, 2000], [3, 8000], [10, 30_000]] as const) {
        const delay = reconnectDelay(code, attempt);
        assert.ok(delay >= ceiling / 2 && delay <= ceiling, `${delay} should be ${ceiling / 2} to ${ceiling}`);
      }
    }
  });
});
