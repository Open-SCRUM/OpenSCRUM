import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { LOCALES, type Locale } from '@openscrum/shared';
import i18next, { type Resource } from 'i18next';
import { i18nOptions } from './config.ts';
import { createFormat } from './format.ts';
import { chooseLocale, matchLocale } from './locale.ts';

const locales = new URL('../locales/', import.meta.url);

/** The app's own messages, as the app loads them. */
function messages(): Resource {
  const resources: Resource = {};
  for (const language of LOCALES) {
    resources[language] = {};
    for (const file of readdirSync(new URL(`${language}/`, locales))) {
      resources[language][file.replace(/\.json$/, '')] = JSON.parse(
        readFileSync(new URL(`${language}/${file}`, locales), 'utf8'),
      );
    }
  }
  return resources;
}

/** A translator for `language`, set up as the app sets it up. */
async function translator(language: Locale, resources = messages()) {
  const instance = i18next.createInstance();
  await instance.init(i18nOptions(language, resources));
  return instance;
}

describe('choosing a language', () => {
  test('follows the first of the browser’s languages that is offered', () => {
    assert.equal(chooseLocale(['de-AT', 'en-GB']), 'de');
    assert.equal(chooseLocale(['fr-FR', 'de']), 'de');
    assert.equal(chooseLocale(['en-US']), 'en-GB');
  });

  test('is British English when none of the browser’s languages is offered', () => {
    assert.equal(chooseLocale(['fr-FR', 'ja']), 'en-GB');
    assert.equal(chooseLocale([]), 'en-GB');
  });

  test('prefers the language someone chose over the browser’s', () => {
    assert.equal(chooseLocale(['en-GB'], 'de'), 'de');
    assert.equal(chooseLocale(['de'], 'en-GB'), 'en-GB');
    // A choice that is no longer offered is ignored.
    assert.equal(chooseLocale(['de'], 'fr'), 'de');
    assert.equal(chooseLocale(['de'], null), 'de');
  });

  test('matches tags in any case, and by language alone', () => {
    assert.equal(matchLocale('DE-ch'), 'de');
    assert.equal(matchLocale('en-gb'), 'en-GB');
    assert.equal(matchLocale('en'), 'en-GB');
    assert.equal(matchLocale('zz'), undefined);
  });
});

describe('messages', () => {
  test('use the plural keys of the language', async () => {
    const english = await translator('en-GB');
    assert.equal(english.t('passwordHint', { count: 1 }), 'At least 1 character.');
    assert.equal(english.t('passwordHint', { count: 8 }), 'At least 8 characters.');

    const german = await translator('de');
    assert.equal(german.t('passwordHint', { count: 1 }), 'Mindestens 1 Zeichen.');
    assert.equal(german.t('passwordHint', { count: 8 }), 'Mindestens 8 Zeichen.');
  });

  test('follow the plural rules of the language, not English’s', async () => {
    // Polish has four plural forms, which no key in `en-GB` and `de` needs; this
    // shows that the forms come from Intl.PluralRules rather than a rule of ours.
    const polish = i18next.createInstance();
    await polish.init({
      lng: 'pl',
      resources: {
        pl: { translation: { files_one: '{{count}} plik', files_few: '{{count}} pliki', files_many: '{{count}} plików', files_other: '{{count}} pliku' } },
      },
    });
    assert.equal(polish.t('files', { count: 1 }), '1 plik');
    assert.equal(polish.t('files', { count: 3 }), '3 pliki');
    assert.equal(polish.t('files', { count: 5 }), '5 plików');
    assert.equal(polish.t('files', { count: 1.5 }), '1.5 pliku');
  });

  test('are looked up in the language, with British English filling any gap', async () => {
    const resources = messages();
    const german = await translator('de', resources);
    assert.equal(german.t('signIn.title', { ns: 'auth' }), 'Anmelden');

    // A key a translator has not got to yet shows the British English, not its name.
    delete (resources.de!.auth as Record<string, unknown>).goToApp;
    const unfinished = await translator('de', resources);
    assert.equal(unfinished.t('goToApp', { ns: 'auth' }), 'Go to OpenSCRUM');
  });

  test('fill in what the page knows', async () => {
    const german = await translator('de');
    assert.equal(
      german.t('invitation.title', { ns: 'auth', organisation: 'Acme & Söhne' }),
      'Acme & Söhne beitreten',
    );
  });
});

describe('formatting', () => {
  const when = new Date('2026-11-23T16:30:00Z');

  test('follows the language for dates, times and numbers', () => {
    const english = createFormat('en-GB');
    const german = createFormat('de');
    assert.equal(english.date(when, { dateStyle: 'long', timeZone: 'UTC' }), '23 November 2026');
    assert.equal(german.date(when, { dateStyle: 'long', timeZone: 'UTC' }), '23. November 2026');
    assert.equal(english.time(when, { timeStyle: 'short', timeZone: 'UTC' }), '16:30');
    assert.equal(english.number(1234.5), '1,234.5');
    assert.equal(german.number(1234.5), '1.234,5');
  });

  test('says how long ago, in the language', () => {
    const now = new Date('2026-11-23T16:30:00Z');
    const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
    assert.equal(createFormat('en-GB').relativeTime(hoursAgo(2), now), '2 hours ago');
    assert.equal(createFormat('de').relativeTime(hoursAgo(2), now), 'vor 2 Stunden');
    assert.equal(createFormat('en-GB').relativeTime(hoursAgo(-48), now), 'in 2 days');
    assert.equal(createFormat('en-GB').relativeTime(hoursAgo(24), now), 'yesterday');
    assert.equal(createFormat('en-GB').relativeTime(now, now), 'now');
    assert.equal(createFormat('en-GB').relativeTime(hoursAgo(0.5), now), '30 minutes ago');
  });

  test('takes a date as a number or text as well', () => {
    const english = createFormat('en-GB');
    const options = { dateStyle: 'medium', timeZone: 'UTC' } as const;
    assert.equal(english.date('2026-11-23T16:30:00Z', options), english.date(when, options));
    assert.equal(english.date(when.getTime(), options), english.date(when, options));
  });
});
