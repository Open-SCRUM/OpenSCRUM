// The Content-Security-Policy in the Caddyfile allows each inline <script> of
// the app's page by its SHA-256 hash, and nothing else.
// Change such a script, or add a page with a new one, and browsers would quietly
// refuse to run it in production. This test fails first, and says which hash to
// put in the Caddyfile. (The docs' scripts come from VitePress at build time;
// see Caddyfile.docs.)
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');

/** The contents of a page's inline scripts, as the Linux build serves them (LF line endings). */
const inlineScripts = (html) =>
  [...html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1].replaceAll('\r\n', '\n'))
    .filter((script) => script.trim() !== '');

const hashOf = (script) => `'sha256-${createHash('sha256').update(script).digest('base64')}'`;

const pages = [
  { caddyfile: 'Caddyfile', files: ['apps/web/index.html'] },
];

for (const { caddyfile, files } of pages) {
  test(`${caddyfile} allows every inline script of ${files.join(', ')}`, () => {
    const policy = read(caddyfile);
    for (const file of files) {
      for (const script of inlineScripts(read(file))) {
        const hash = hashOf(script);
        assert.ok(
          policy.includes(hash),
          `${file} has an inline script that ${caddyfile}'s Content-Security-Policy does not allow. Add ${hash} to its script-src.`,
        );
      }
    }
  });
}

test('finds inline scripts and leaves out those loaded from a file', () => {
  const html = '<script>a()</script>\n<script type="module" src="/x.js"></script>\n<script defer>\r\nb()\r\n</script>';
  assert.deepEqual(inlineScripts(html), ['a()', '\nb()\n']);
});
