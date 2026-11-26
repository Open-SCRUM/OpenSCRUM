import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// The settings are read when the configuration loads, so they are set before
// the app is imported. With a web app to serve, as in production, every path
// the server does not know gets its page, which security.txt must not.
const web = mkdtempSync(path.join(os.tmpdir(), 'openscrum-web-'));
writeFileSync(path.join(web, 'index.html'), '<!doctype html><title>OpenSCRUM</title>');
after(() => rmSync(web, { recursive: true, force: true }));
process.env.WEB_DIST = web;
process.env.SOURCE_URL = 'https://git.example.com/our/openscrum';
const { hosted, selfHosted } = await import('./testing.ts');
const { config } = await import('./config.ts');

const DAY = 24 * 60 * 60 * 1000;

test('security.txt says how to report a security problem, to anyone', async () => {
  for (const app of [hosted, selfHosted]) {
    const response = await app.inject({ method: 'GET', url: '/.well-known/security.txt' });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8');

    const fields = Object.fromEntries(
      response.body
        .trimEnd()
        .split('\n')
        .map((line) => {
          const colon = line.indexOf(': ');
          return [line.slice(0, colon), line.slice(colon + 2)];
        }),
    );
    const { Expires: expires, ...rest } = fields;
    assert.deepEqual(rest, {
      Contact: 'mailto:support@open-scrum.com',
      Policy: 'https://github.com/Open-SCRUM/OpenSCRUM/blob/main/SECURITY.md',
      'Preferred-Languages': 'en',
      Canonical: new URL('/.well-known/security.txt', config.PUBLIC_URL).href,
    });

    // Less than a year ahead, as RFC 9116 asks, and not about to run out.
    assert.match(expires!, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const ahead = Date.parse(expires!) - Date.now();
    assert.ok(ahead > 360 * DAY && ahead < 365 * DAY, `expires in ${ahead / DAY} days`);
  }
});

test('security.txt does not expire on a server left running', async (t) => {
  const later = Date.now() + 1000 * DAY;
  t.mock.timers.enable({ apis: ['Date'], now: later });
  const { body } = await selfHosted.inject({ method: 'GET', url: '/.well-known/security.txt' });
  assert.ok(Date.parse(/^Expires: (.*)$/m.exec(body)![1]!) > later + 360 * DAY);
});

test('other unknown paths still get the web app', async () => {
  const response = await selfHosted.inject({ method: 'GET', url: '/.well-known/something-else' });
  assert.match(response.body, /<title>OpenSCRUM<\/title>/);
});

test('the instance says where its source code is, as SOURCE_URL sets it', async () => {
  for (const app of [hosted, selfHosted]) {
    const response = await app.inject({ method: 'GET', url: '/api/instance' });
    assert.equal(response.json().sourceUrl, 'https://git.example.com/our/openscrum');
  }
});
