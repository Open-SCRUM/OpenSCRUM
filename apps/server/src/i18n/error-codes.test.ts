import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { LOCALES } from '@openscrum/shared';
import { fail } from '../http.ts';
import { organisationWithMember, selfHosted } from '../testing.ts';
import { ERROR_MESSAGES, errorCodeOf } from './error-codes.ts';

const src = path.join(import.meta.dirname, '..');
const web = path.join(src, '../../web/src/locales');

/** The server's own code, without its tests or this folder. */
const serverSource = readdirSync(src, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name))
  .filter((entry) => !path.join(entry.parentPath, entry.name).startsWith(path.join(src, 'i18n')))
  .map((entry) => readFileSync(path.join(entry.parentPath, entry.name), 'utf8'))
  .join('\n');

/** Shared code, which some validation messages come from. */
const sharedSource = readdirSync(path.join(src, '../../../packages/shared/src'))
  .filter((name) => name.endsWith('.ts'))
  .map((name) => readFileSync(path.join(src, '../../../packages/shared/src', name), 'utf8'))
  .join('\n');

describe('the codes of the errors people see', () => {
  test('each stand for a message the server sends, word for word', () => {
    for (const [code, message] of Object.entries(ERROR_MESSAGES)) {
      const quoted = [`'${message}'`, `"${message}"`].some(
        (text) => serverSource.includes(text) || sharedSource.includes(text),
      );
      assert.ok(quoted, `${code}: "${message}" is not in the server's code; change it here too`);
    }
  });

  test('are different for each message', () => {
    const messages = Object.values(ERROR_MESSAGES);
    assert.equal(new Set(messages).size, messages.length);
  });

  test('have the server’s words in the web app’s English, and a message in every language', () => {
    const messages = (locale: string) => JSON.parse(readFileSync(path.join(web, locale, 'errors.json'), 'utf8'));
    assert.deepEqual(messages('en-GB'), ERROR_MESSAGES);
    for (const locale of LOCALES) {
      assert.deepEqual(Object.keys(messages(locale)).sort(), Object.keys(ERROR_MESSAGES).sort(), locale);
    }
  });

  test('are given to an error by what it says', () => {
    assert.equal(errorCodeOf('Session not found.'), 'session-not-found');
    assert.equal(errorCodeOf('Something nobody wrote.'), undefined);
    assert.throws(() => fail(404, 'Story not found.'), { statusCode: 404, code: 'story-not-found' });
    assert.throws(
      () => fail(400, 'An error without a code.'),
      (error: Error & { code?: string }) => error.code === undefined,
    );
  });

  test('are sent with the message', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const missing = await owner('GET', '/api/retrospectives/00000000-0000-4000-8000-000000000000/summary');
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().code, 'retrospective-not-found');
    assert.equal(missing.json().message, 'Retrospective not found.');

    const refused = await owner('POST', '/api/planning/sessions', { name: '' });
    assert.equal(refused.statusCode, 400);
    assert.equal(refused.json().code, 'session-needs-name');
  });
});
