# Contributing translations

OpenSCRUM is written in British English (`en-GB`) and translated from there. The web app uses [i18next](https://www.i18next.com/) with [react-i18next](https://react.i18next.com/); emails, and the summaries and exports the server builds, have their own templates on the server. This page is for people who add or improve translations, or who convert a screen so that it can be translated.

Each person chooses their language on the **Account** page. Until they do, OpenSCRUM follows the languages set in their browser, and falls back to British English. The choice is saved on their account, so it follows them to other devices and decides the language of the emails sent to them.

## Languages

| Language | Code | Status |
| --- | --- | --- |
| English (UK) | `en-GB` | The source. Every other language is checked against it. |
| German | `de` | A first draft that **needs review by a native speaker**. The language picker says so. |

German addresses people formally, as **Sie**, not **du**: OpenSCRUM is a tool for work, and the formal form is the safer default there. Keep to it in every German message, email and doc.

## How the messages are laid out

Messages are JSON files, one per **namespace** per language:

```text
apps/web/src/locales/
  en-GB/
    common.json     words used everywhere: Cancel, Continue, Sign out…
    shell.json      the header, navigation and account menu
    auth.json       signing in, signing up, invitations, guest links
    account.json    the Account page
    setup.json      the first-run wizard
  de/
    common.json
    …
```

A namespace is usually one area of the app. Words that several areas use belong in `common`.

**A new namespace is only a new file.** Add `apps/web/src/locales/en-GB/standups.json` and `apps/web/src/locales/de/standups.json` and use it with `useTranslation('standups')`. Nothing lists the namespaces: Vite finds the files itself. British English is built into the app; other languages are fetched the first time someone uses them.

Keys are grouped with nesting, named for what the text is for rather than what it says:

```json
{
  "signIn": {
    "title": "Sign in",
    "forgotPassword": "Forgot your password?"
  }
}
```

### Using a message

```tsx
import { useTranslation } from 'react-i18next';

function NoOrganisation() {
  const { t } = useTranslation('auth');
  return <h1>{t('noOrganisation.title')}</h1>;
}
```

- Pass values as the second argument: `t('guest.description', { organisation })` with `"{{organisation}} is estimating together."` in the message.
- Take a word from another namespace with `t('cancel', { ns: 'common' })`.
- For a sentence with a link or other markup inside, use `<Trans>` with named tags. The translator moves the tags to where the language needs them:

  ```json
  "newHere": "New here? <a>Create an account</a>"
  ```

  ```tsx
  <Trans t={t} i18nKey="signIn.newHere" components={{ a: <Link to="/sign-up" /> }} />
  ```

  Don't name a tag after an HTML element that can never hold anything, such as `link`, `img`, `input`, `meta` or `br`: react-i18next closes it straight away, so the words end up after an empty link with nothing to click. The check below refuses them.

- The translated text has to be one whole message. Never build a sentence from pieces (`t('you have') + count + t('items')`): other languages order the words differently.

### Plurals

Use plural keys, not your own `count === 1 ? … : …`. Give `t` a `count`, and write one message per form the language has, ending in `_one`, `_other` and so on:

```json
"passwordHint_one": "At least {{count}} character.",
"passwordHint_other": "At least {{count}} characters."
```

```tsx
t('passwordHint', { count: 8 })
```

Which form is used comes from the language's own rules (`Intl.PluralRules`). English and German have `_one` and `_other`; a language such as Polish also has `_few` and `_many`. Every plural needs an `_other` form. The check below counts a plural as one key, so a language may have more or fewer forms than English.

### Dates, times and numbers

Format them with `useFormat()` so that they follow the chosen language and not the browser's:

```tsx
const format = useFormat();
format.date(meeting.startsAt);        // "23 Nov 2026" / "23.11.2026"
format.time(meeting.startsAt);        // "16:30"
format.dateTime(meeting.startsAt);
format.relativeTime(card.createdAt);  // "2 hours ago" / "vor 2 Stunden"
format.number(1234.5);                // "1,234.5" / "1.234,5"
```

Each takes `Intl` options as a last argument when the default style is not right. `useFormat` and `useLocale` are exported by `apps/web/src/i18n`.

## What the server writes

Some of what people read is put together on the server: the emails, and the **copy as text**, **Markdown** and **CSV** summaries of planning poker, refinement, retrospectives, health checks and stand-ups. These have templates of their own on the server, one TypeScript file per language:

```text
apps/server/src/emails/   en-GB.ts  de.ts   the emails
apps/server/src/i18n/     en-GB.ts  de.ts   the summaries and exports
```

A template is an object of text and of small functions for text with values in it, such as `rounds: (count) => …`, so that each language can order the words and choose its plural forms itself. `index.ts` in each folder describes what a template has: a language that leaves anything out does not compile.

The server writes a summary in the language **saved on the account** of whoever asks for it, then in the language their **browser asks for** (`Accept-Language`, which the web app sets to the language being shown), and otherwise in British English. A request made with an API token goes by its header only, so that a script reading an export gets the same words whatever language its owner chose.

- **Built-in names** (the columns of the retrospective templates, the health check areas and the default stand-up questions) are stored in English when a meeting is made. They are translated as long as they still read as they were made; anything a team typed stays as typed. Use the same words as the web app's message files (`retrospectives.json`, `health-checks.json`, `standups.json`): a test compares them.
- In a **CSV** file, only the header row is translated. The columns, their order and what is in them stay the same in every language (a refinement outcome stays `Ready`, `Needs work` or `Split`), so that a spreadsheet built on an export keeps working.
- The English output must not change by accident: `apps/server/src/i18n/summaries.test.ts` has a snapshot of every summary in every language. After a deliberate change, update it with `node --test --test-update-snapshots src/i18n/summaries.test.ts` in `apps/server` and read the difference.

### Errors from the server

An error people commonly see in the web app (a validation, permission or "not found" error) comes with a `code` beside its English `message`:

```json
{ "statusCode": 403, "code": "facilitator-only", "message": "Only the host can do that." }
```

The codes are listed, with the English message of each, in `apps/server/src/i18n/error-codes.ts`. The web app shows the message for the code from `apps/web/src/locales/<language>/errors.json`, and the server's own words for an error without one. To give an error a code, add it to `error-codes.ts` with the message exactly as the server sends it, and to `errors.json` in every language (the English one is the same message). A test checks that every message is still in the server's code and that `errors.json` in English matches. Errors from the trackers, and API errors only scripts see, are in English only.

## Adding a language

1. **Choose its code**, a [BCP 47](https://en.wikipedia.org/wiki/IETF_language_tag) tag such as `fr` or `pt-BR`.
2. **Add it to the list** in `packages/shared/src/index.ts` (`LOCALES`), which the web app and the server both read.
3. **Name it** in `apps/web/src/i18n/locale.ts`, in its own words (`localeNames`: "Français"). If it is a first draft, add it to `localesToReview`, and the language picker says that it needs review.
4. **Copy `apps/web/src/locales/en-GB/` to `apps/web/src/locales/<code>/`** and translate every message. Keep the `{{values}}` and `<tags>` as they are.
5. **Translate the emails**: copy `apps/server/src/emails/en-GB.ts` to `<code>.ts`, translate it, and add it to `templates` in `apps/server/src/emails/index.ts`. A language without every email template does not compile.
6. **Translate the summaries and exports** the same way: copy `apps/server/src/i18n/en-GB.ts` to `<code>.ts`, translate it, and add it to `templates` in `apps/server/src/i18n/index.ts`. Set its `intlLocale` to the code, so that dates are written in the language. Then run the server's tests with `--test-update-snapshots` once to add its snapshot (see [What the server writes](#what-the-server-writes)).
7. **Run the check** (below) and `pnpm typecheck`.

## The check

```bash
node scripts/check-translations.mjs
```

It also runs in `pnpm test` and in CI. It fails, with the file and line, when:

- a screen in the web app has words written straight into it: text between tags, a string `aria-label`, `title`, `placeholder` or `alt`, or `{'text'}` standing in for text. Use `t()` instead.
- a message file, or a key in one, exists in `en-GB` but not in another language, or the other way round.
- a translation uses different `{{values}}` or `<tags>` from the English message, or a plural has no `_other` form.
- a message wraps words in a tag named after an HTML element that cannot hold them, such as `<link>`.
- a server template (in `apps/server/src/emails/` or `apps/server/src/i18n/`) has a key that `en-GB.ts` has not, or the other way round, has text where English has a function, has a list (such as a CSV header row) of another length, or is missing for a language the web app has.

A deliberate exception, such as the product's name, is excused by a comment on its line or on a line of its own just above it, with the reason:

```tsx
{/* i18n-ignore: the product's name */}
OpenSCRUM
```

**Every screen is checked.** `scripts/translations.paths` lists the whole of `apps/web/src`, so a new page is held to the rule from the moment it is added: write its words in the message files from the start.

## Trying a language

Sign in, open **Account** and choose the language under **Language**. The whole app changes at once, without a reload. To see how a screen looks before you are signed in, set the browser's language: the sign-in and sign-up pages follow it.
