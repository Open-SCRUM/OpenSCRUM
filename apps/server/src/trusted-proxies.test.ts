import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DEFAULT_TRUSTED_PROXIES, parseTrustedProxies } from './trusted-proxies.ts';

describe('trusted proxies', () => {
  test('by default, are this machine and the private ranges of a Compose network', () => {
    const { invalid, trusts } = parseTrustedProxies(DEFAULT_TRUSTED_PROXIES);
    assert.deepEqual(invalid, []);
    for (const address of ['127.0.0.1', '::1', '172.18.0.3', '10.1.2.3', '192.168.1.20']) {
      assert.equal(trusts(address), true, address);
    }
    // As a dual-stack socket reports an IPv4 address.
    assert.equal(trusts('::ffff:172.18.0.3'), true);
    for (const address of ['203.0.113.1', '172.32.0.1', '2001:db8::1', '::ffff:203.0.113.1']) {
      assert.equal(trusts(address), false, address);
    }
  });

  test('can be single addresses and IPv6 ranges', () => {
    const { invalid, trusts } = parseTrustedProxies(' 203.0.113.5 ,, 2001:db8::/32');
    assert.deepEqual(invalid, []);
    assert.equal(trusts('203.0.113.5'), true);
    assert.equal(trusts('203.0.113.6'), false);
    assert.equal(trusts('2001:db8:1::7'), true);
    assert.equal(trusts('2001:db9::7'), false);
    // Not an address at all.
    assert.equal(trusts(''), false);
    assert.equal(trusts('caddy'), false);
  });

  test('entries that are not addresses or ranges are given back', () => {
    const { invalid, trusts } = parseTrustedProxies(
      'caddy, 10.0.0.0/33, 10.0.0.0/x, ::1/129, 10.0.0.0/8/8, 192.0.2.1',
    );
    assert.deepEqual(invalid, ['caddy', '10.0.0.0/33', '10.0.0.0/x', '::1/129', '10.0.0.0/8/8']);
    assert.equal(trusts('192.0.2.1'), true);
  });
});
