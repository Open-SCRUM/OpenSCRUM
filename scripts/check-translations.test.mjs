import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import {
  findMessageProblems,
  findServerTemplateProblems,
  findUntranslatedText,
  listedFiles,
} from './check-translations.mjs';

const folder = mkdtempSync(path.join(tmpdir(), 'check-translations-'));
after(() => rmSync(folder, { recursive: true, force: true }));

/** Writes `files` (name to contents) under a new folder, and returns the folder. */
function sample(files) {
  const directory = mkdtempSync(path.join(folder, 'sample-'));
  for (const [name, contents] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
    writeFileSync(path.join(directory, name), contents);
  }
  return directory;
}

/** What the check finds in one screen, as `line: text`. */
async function wordsIn(source) {
  const directory = sample({
    'tsconfig.json': JSON.stringify({ compilerOptions: { jsx: 'react-jsx' }, include: ['*.tsx'] }),
    'Screen.tsx': source,
  });
  const found = await findUntranslatedText({
    tsconfig: path.join(directory, 'tsconfig.json'),
    files: [path.join(directory, 'Screen.tsx')],
  });
  return found.map(({ line, text }) => `${line}: ${text}`);
}

describe('words written into a screen', () => {
  test('are found in text between tags, with the line they are on', async () => {
    assert.deepEqual(
      await wordsIn(`export const Screen = () => (
  <main>
    <h1>Welcome back</h1>
    <p>
      Sign in to continue
    </p>
  </main>
);
`),
      ['3: Welcome back', '5: Sign in to continue'],
    );
  });

  test('are found in aria-label, title, placeholder and alt', async () => {
    assert.deepEqual(
      await wordsIn(`export const Screen = () => (
  <div>
    <button aria-label="Close the window" title={'Close'} />
    <input placeholder="Your name" />
    <img alt="A cat" src="cat.png" />
  </div>
);
`),
      ['3: aria-label="Close the window"', "3: title='Close'", '4: placeholder="Your name"', '5: alt="A cat"'],
    );
  });

  test('are found in a string put where the text goes', async () => {
    assert.deepEqual(
      await wordsIn(`const n = 3;
export const Screen = () => (
  <p>
    {'Hello'}
    {\`Step \${n}\`}
  </p>
);
`),
      ['4: \'Hello\'', '5: `Step ${n}`'],
    );
  });

  test('are not found when they come from t(), or are not words', async () => {
    assert.deepEqual(
      await wordsIn(`declare const t: (key: string) => string;
declare const name: string;
export const Screen = () => (
  <div className="flex gap-2" data-slot="card" aria-hidden>
    <h1 title={t('title')} aria-label={name}>{t('welcome')}</h1>
    <span>{name} · 12 &mdash; …</span>
    <input type="email" placeholder={\`\${name}\`} />
  </div>
);
`),
      [],
    );
  });

  test('can be excused with a comment, on the line or the line before', async () => {
    assert.deepEqual(
      await wordsIn(`export const Screen = () => (
  <div>
    {/* i18n-ignore: the product's name */}
    OpenSCRUM
    <b>OS</b> {/* i18n-ignore: initials */}
    <i>Still found</i>
  </div>
);
`),
      ['6: Still found'],
    );
  });

  test('are reported for a file that is not in the project, which cannot be checked', async () => {
    const directory = sample({
      'tsconfig.json': JSON.stringify({ include: ['*.tsx'] }),
      'Screen.tsx': 'export const Screen = () => <p>Hello</p>;',
    });
    const [found] = await findUntranslatedText({
      tsconfig: path.join(directory, 'tsconfig.json'),
      files: [path.join(directory, 'Elsewhere.tsx')],
    });
    assert.match(found.text, /is not part of tsconfig\.json/);
  });
});

describe('messages', () => {
  const messages = (files) =>
    findMessageProblems(
      sample(
        Object.fromEntries(Object.entries(files).map(([name, contents]) => [name, JSON.stringify(contents)])),
      ),
    );

  test('match when every language has the same files and keys', () => {
    assert.deepEqual(
      messages({
        'en-GB/auth.json': { title: 'Sign in', nested: { hello: 'Hello {{name}}' } },
        'de/auth.json': { title: 'Anmelden', nested: { hello: 'Hallo {{name}}' } },
      }),
      [],
    );
  });

  test('fail for a key that one language has and the other has not', () => {
    const problems = messages({
      'en-GB/auth.json': { title: 'Sign in', onlyEnglish: 'Only here' },
      'de/auth.json': { title: 'Anmelden', onlyGerman: 'Nur hier' },
    });
    assert.equal(problems.length, 2);
    assert.match(problems[0], /de[\\/]auth\.json: onlyEnglish is missing; .*en-GB[\\/]auth\.json has it/);
    assert.match(problems[1], /en-GB[\\/]auth\.json: onlyGerman is missing; .*de[\\/]auth\.json has it/);
  });

  test('fail for a file that one language has and the other has not', () => {
    const problems = messages({
      'en-GB/auth.json': { title: 'Sign in' },
      'en-GB/account.json': { title: 'Account' },
      'de/auth.json': { title: 'Anmelden' },
      'de/standups.json': { title: 'Stand-ups' },
    });
    assert.equal(problems.length, 2);
    assert.match(problems[0], /de[\\/]account\.json: is missing/);
    assert.match(problems[1], /en-GB[\\/]standups\.json: is missing/);
  });

  test('count a plural once, whatever forms the language has', () => {
    assert.deepEqual(
      messages({
        'en-GB/common.json': { cards_one: '{{count}} card', cards_other: '{{count}} cards' },
        'de/common.json': { cards_one: '{{count}} Karte', cards_other: '{{count}} Karten' },
      }),
      [],
    );
    // Another language may have fewer forms, or more.
    assert.deepEqual(
      messages({
        'en-GB/common.json': { cards_one: '{{count}} card', cards_other: '{{count}} cards' },
        'pl/common.json': {
          cards_one: '{{count}} karta',
          cards_few: '{{count}} karty',
          cards_many: '{{count}} kart',
          cards_other: '{{count}} karty',
        },
      }),
      [],
    );
  });

  test('fail for a plural without its _other form', () => {
    const problems = messages({
      'en-GB/common.json': { cards_one: '{{count}} card', cards_other: '{{count}} cards' },
      'de/common.json': { cards_one: '{{count}} Karte' },
    });
    assert.match(problems[0], /cards has no _other form/);
  });

  test('fail for a {{value}} or <tag> that a translation changes or drops', () => {
    const problems = messages({
      'en-GB/auth.json': { greeting: 'Hello {{name}}', link: 'New? <a>Sign up</a>' },
      'de/auth.json': { greeting: 'Hallo {{vorname}}', link: 'Neu? Registrieren' },
    });
    assert.equal(problems.length, 2);
    assert.match(problems[0], /greeting uses vorname, but en-GB uses name/);
    assert.match(problems[1], /link uses no values, but en-GB uses <a>/);
  });

  test('fail for words wrapped in a tag named after an element that cannot hold them, such as <link>', () => {
    const problems = messages({
      'en-GB/auth.json': { newHere: 'New? <link>Sign up</link>', line: 'One<br/>Two' },
      'de/auth.json': { newHere: 'Neu? <link>Registrieren</link>', line: 'Eins<br/>Zwei' },
    });
    // Once for each language; a self-closing <br/> is fine.
    assert.equal(problems.length, 2);
    assert.match(problems[0], /en-GB[\\/]auth\.json: newHere wraps words in <link>.*such as <a>/);
    assert.match(problems[1], /de[\\/]auth\.json: newHere wraps words in <link>/);
  });

  test('fail for a file that is not JSON, or has a message that is not text', () => {
    const directory = sample({ 'en-GB/auth.json': '{ "title": ', 'de/auth.json': '{ "title": 5 }' });
    const problems = findMessageProblems(directory);
    assert.match(problems.join('\n'), /en-GB[\\/]auth\.json: is not valid JSON/);
    assert.match(problems.join('\n'), /de[\\/]auth\.json: title is not text/);
  });
});

describe('the screens listed', () => {
  test('are every .tsx file under a folder, and a named file on its own, without tests', () => {
    const directory = sample({
      'src/a/One.tsx': '',
      'src/a/deep/Two.tsx': '',
      'src/a/One.test.tsx': '',
      'src/a/notes.md': '',
    });
    const listed = (list) =>
      listedFiles(list, directory).map((file) => path.relative(directory, file).replaceAll('\\', '/'));
    assert.deepEqual(listed('src/a'), ['src/a/One.tsx', 'src/a/deep/Two.tsx']);
    assert.deepEqual(listed('# a note\nsrc/a/deep/Two.tsx # and another\n\n'), ['src/a/deep/Two.tsx']);
    // Named twice, it is checked once.
    assert.deepEqual(listed('src/a/deep\nsrc/a/deep/Two.tsx'), ['src/a/deep/Two.tsx']);
  });

  test('must exist, so that a renamed folder is not silently left unchecked', () => {
    assert.throws(() => listedFiles('src/gone', sample({})), /src\/gone, which does not exist/);
  });
});

describe('the server templates', () => {
  /** What the check finds in one folder of templates, `files` being `<language>.ts` to its contents. */
  async function problemsIn(files, languages = ['en-GB', 'de']) {
    const directory = sample({ 'package.json': '{ "type": "module" }', ...files });
    return findServerTemplateProblems({ folders: [directory], languages, base: directory });
  }
  const english = `export const enGB = {
  title: (name) => name + ' – estimates',
  csvHeader: ['Title', 'Key'],
  outcomes: { ready: 'Ready', split: 'Split' },
};
`;

  test('match when every language has the same keys, and lists of the same length', async () => {
    const german = `export const de = {
  title: (name) => name + ' – Schätzungen',
  csvHeader: ['Titel', 'Schlüssel'],
  outcomes: { ready: 'Bereit', split: 'Aufgeteilt' },
};
`;
    const index = 'export const templates = {};\n';
    assert.deepEqual(await problemsIn({ 'en-GB.ts': english, 'de.ts': german, 'index.ts': index }), []);
  });

  test('fail for a key one language has and the other has not, or a list of another length', async () => {
    const german = `export const de = {
  title: 'Schätzungen',
  csvHeader: ['Titel'],
  outcomes: { ready: 'Bereit', later: 'Später' },
};
`;
    assert.deepEqual(await problemsIn({ 'en-GB.ts': english, 'de.ts': german }), [
      'de.ts: title is string, but in en-GB.ts it is a function',
      'de.ts: csvHeader is a list of 1, but in en-GB.ts it is a list of 2',
      'de.ts: csvHeader[1] is missing; en-GB.ts has it',
      'de.ts: outcomes.split is missing; en-GB.ts has it',
      'de.ts: outcomes.later is not in en-GB.ts',
    ]);
  });

  test('fail for a language the web app has and the server does not', async () => {
    assert.deepEqual(await problemsIn({ 'en-GB.ts': english }), ['de.ts: is missing; the web app has de']);
  });
});
