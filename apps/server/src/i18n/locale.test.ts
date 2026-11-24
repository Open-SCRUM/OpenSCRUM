import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { FastifyRequest } from 'fastify';
import { db, selfHosted, signUp, sql, visitor } from '../testing.ts';
import { acceptedLocale, matchLocale, requestLocale } from './locale.ts';

describe('the language a browser asks for', () => {
  test('is the offered language that best fits each tag, most wanted first', () => {
    assert.equal(acceptedLocale('de-AT,de;q=0.9,en;q=0.8'), 'de');
    assert.equal(acceptedLocale('fr-FR, de;q=0.5, en;q=0.7'), 'en-GB');
    assert.equal(acceptedLocale('en-US'), 'en-GB');
    assert.equal(acceptedLocale('DE'), 'de');
    assert.equal(acceptedLocale('en;q=0.2, de'), 'de');
  });

  test('is nothing when it asks for none we offer', () => {
    assert.equal(acceptedLocale(undefined), undefined);
    assert.equal(acceptedLocale(''), undefined);
    assert.equal(acceptedLocale('fr, *;q=0.1'), undefined);
    assert.equal(acceptedLocale('de;q=0'), undefined);
    assert.equal(matchLocale('tlh'), undefined);
  });
});

describe('the language a summary is written in', () => {
  const request = (org: FastifyRequest['org'], acceptLanguage?: string) =>
    ({ org, headers: acceptLanguage ? { 'accept-language': acceptLanguage } : {} }) as FastifyRequest;

  async function personWith(email: string, locale?: string) {
    await signUp(visitor(selfHosted), email, locale ? { locale } : {});
    const [user] = await db.execute<{ id: string; name: string }>(
      sql`select id, name from users where email = ${email}`,
    );
    return { id: user!.id, name: user!.name };
  }

  test('is the one saved on the account, whatever the browser asks for', async () => {
    const user = await personWith('german@example.com', 'de');
    assert.equal(await requestLocale(request({ user, organizationId: 'x', role: 'member' }, 'en-GB')), 'de');
  });

  test('is the browser’s for someone who has saved none, then British English', async () => {
    const user = await personWith('nobody-chose@example.com');
    const org = { user, organizationId: 'x', role: 'member' };
    assert.equal(await requestLocale(request(org, 'de-CH')), 'de');
    assert.equal(await requestLocale(request(org)), 'en-GB');
    assert.equal(await requestLocale(request(null, 'de')), 'de');
    assert.equal(await requestLocale(request(null, 'fr')), 'en-GB');
  });

  test('goes by the header alone for an API token, so that a script gets the same words', async () => {
    const user = await personWith('script-owner@example.com', 'de');
    const org = { user, organizationId: 'x', role: 'member', token: { id: 't', scope: 'read' } };
    assert.equal(await requestLocale(request(org)), 'en-GB');
    assert.equal(await requestLocale(request(org, 'de')), 'de');
  });
});
