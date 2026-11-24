import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { LOCALES } from '@openscrum/shared';
import { emailLocale, emailTemplates } from './emails/index.ts';
import {
  createOrganisation,
  db,
  hostedWithEmail,
  linkSentTo,
  outbox,
  selfHostedWithEmail,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing.ts';

/** Signs up and confirms the address, leaving `call` signed in. */
async function verifiedAccount(call: Visitor, email: string, locale?: string) {
  await signUp(call, email, locale ? { locale } : {});
  await call('GET', linkSentTo(email));
}

const savedLocale = async (email: string) =>
  (await db.execute<{ locale: string | null }>(sql`select locale from users where email = ${email}`))[0]
    ?.locale;

describe('the language saved on an account', () => {
  test('is chosen at sign-up, and the confirmation email is written in it', async () => {
    const person = visitor(hostedWithEmail);
    assert.equal((await signUp(person, 'person@example.com', { locale: 'de' })).statusCode, 200);

    assert.equal(await savedLocale('person@example.com'), 'de');
    assert.equal(outbox[0]!.subject, 'Bestätigen Sie Ihre E-Mail-Adresse für OpenSCRUM');
    assert.match(outbox[0]!.text, /^Hallo person,/);
    assert.match(outbox[0]!.html, /E-Mail-Adresse bestätigen/);
  });

  test('is only one of the languages that are offered', async () => {
    const person = visitor(hostedWithEmail);
    assert.ok((await signUp(person, 'person@example.com', { locale: 'tlh' })).statusCode >= 400);
    assert.equal(outbox.length, 0);
  });

  test('can be changed by its owner, and is returned with the session', async () => {
    const person = visitor(hostedWithEmail);
    await verifiedAccount(person, 'person@example.com');
    assert.equal((await person('GET', '/api/auth/get-session')).json().user.locale ?? null, null);

    const changed = await person('POST', '/api/auth/update-user', { locale: 'de' });
    assert.equal(changed.statusCode, 200);
    assert.equal((await person('GET', '/api/auth/get-session')).json().user.locale, 'de');
    assert.equal(await savedLocale('person@example.com'), 'de');

    const refused = await person('POST', '/api/auth/update-user', { locale: 'xx' });
    assert.ok(refused.statusCode >= 400);
    assert.equal(await savedLocale('person@example.com'), 'de');
  });
});

describe('emails', () => {
  test('are in British English for someone who has not chosen a language', async () => {
    await signUp(visitor(hostedWithEmail), 'person@example.com');
    assert.equal(await savedLocale('person@example.com'), null);
    assert.equal(outbox[0]!.subject, 'Confirm your email address for OpenSCRUM');
  });

  test('fall back to British English for a language that is no longer offered', async () => {
    await verifiedAccount(visitor(hostedWithEmail), 'person@example.com');
    await db.execute(sql`update users set locale = 'fr' where email = 'person@example.com'`);

    await visitor(hostedWithEmail)('POST', '/api/auth/request-password-reset', {
      email: 'person@example.com',
      redirectTo: '/reset-password',
    });
    assert.equal(outbox.at(-1)!.subject, 'Reset your OpenSCRUM password');
  });

  test('for a password reset are in the language of the person who asked', async () => {
    await verifiedAccount(visitor(hostedWithEmail), 'person@example.com', 'de');

    const requested = await visitor(hostedWithEmail)('POST', '/api/auth/request-password-reset', {
      email: 'person@example.com',
      redirectTo: '/reset-password',
    });
    assert.equal(requested.statusCode, 200);
    assert.equal(outbox.at(-1)!.subject, 'Setzen Sie Ihr OpenSCRUM-Passwort zurück');
    assert.match(outbox.at(-1)!.text, /Neues Passwort festlegen: http/);
  });

  test('to someone without an account use the language of whoever invited them', async () => {
    const owner = visitor(selfHostedWithEmail);
    await verifiedAccount(owner, 'owner@example.com', 'de');
    await createOrganisation(owner, 'Acme');

    const { id } = (
      await owner('POST', '/api/auth/organization/invite-member', {
        email: 'invited@example.com',
        role: 'member',
      })
    ).json();

    const email = outbox.at(-1)!;
    assert.equal(email.to, 'invited@example.com');
    assert.equal(email.subject, 'Einladung zu Acme auf OpenSCRUM');
    assert.match(email.text, /owner hat Sie eingeladen, Acme auf OpenSCRUM beizutreten/);
    assert.equal(linkSentTo('invited@example.com'), `/invitations/${id}`);
  });

  test('to someone who has an account use their own language, not the inviter’s', async () => {
    const owner = visitor(hostedWithEmail);
    await verifiedAccount(owner, 'owner@example.com');
    await createOrganisation(owner, 'Acme');
    await verifiedAccount(visitor(hostedWithEmail), 'friend@example.com', 'de');

    await owner('POST', '/api/auth/organization/invite-member', {
      email: 'Friend@Example.com',
      role: 'member',
    });
    assert.equal(outbox.at(-1)!.subject, 'Einladung zu Acme auf OpenSCRUM');

    // And the other way round: the inviter writes German, the person invited has English.
    await verifiedAccount(visitor(hostedWithEmail), 'english@example.com', 'en-GB');
    const german = visitor(hostedWithEmail);
    await verifiedAccount(german, 'german@example.com', 'de');
    await createOrganisation(german, 'Beispiel');
    await german('POST', '/api/auth/organization/invite-member', {
      email: 'english@example.com',
      role: 'member',
    });
    assert.equal(outbox.at(-1)!.subject, 'Join Beispiel on OpenSCRUM');
  });
});

describe('the templates', () => {
  test('exist for every language that is offered, and for no other', () => {
    for (const locale of LOCALES) assert.equal(emailLocale(locale), locale);
    assert.equal(emailLocale('fr'), 'en-GB');
    assert.equal(emailLocale(null), 'en-GB');
    assert.equal(emailLocale(undefined), 'en-GB');
  });

  test('write a reminder in the language of the person, with the time in UTC', () => {
    const reminder = {
      person: 'Sam',
      meeting: 'Sprint 12',
      kind: 'planning',
      hours: 4,
      endsAt: new Date('2026-11-23T16:30:00Z'),
      progress: { kind: 'voted', done: 1, total: 3 },
    } as const;

    const english = emailTemplates('en-GB').reminder(reminder);
    assert.equal(english.subject, 'Sprint 12 ends in about 4 hours');
    // The comma after the weekday depends on the version of the Unicode data in Node.
    assert.match(
      english.lines[0]!,
      /^The async planning poker session “Sprint 12” ends at Monday,? 23 November 2026 at 16:30 UTC\.$/,
    );
    assert.equal(english.lines[1], 'You have voted on 1 of 3 stories.');

    const german = emailTemplates('de').reminder(reminder);
    assert.equal(german.subject, 'Sprint 12 endet in etwa 4 Stunden');
    assert.match(german.lines[0]!, /^Die asynchrone Planning-Poker-Runde „Sprint 12“ endet am .*2026.*16:30 UTC\.$/);
    assert.equal(german.lines[1], 'Sie haben bei 1 von 3 Stories abgestimmt.');
  });
});
