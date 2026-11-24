// Checks that the web app's screens are translated. Run by `pnpm test` and CI.
//
// Two things are checked:
//
// 1. The screens listed in scripts/translations.paths have no words written
//    straight into them: no text between tags, no string `aria-label`, `title`,
//    `placeholder` or `alt`, and no `{'string'}` in place of text. Each of those
//    has to come from `t()` instead, so that it can be translated. A deliberate
//    exception, such as the product's name, carries a comment on its line or the
//    line above: `{/* i18n-ignore: why */}` or `// i18n-ignore: why`.
// 2. The message files in apps/web/src/locales say the same in every language:
//    the same files, the same keys (a plural key counts once, whatever forms
//    the language has), and the same {{values}} and <tags> in each message.
// 3. The server's templates (the emails, and the summaries and exports it
//    builds), one file per language in each folder of SERVER_TEMPLATES, have
//    the same keys in every language, the same number of entries in each list
//    (such as a CSV's header row), and a file for every language the web app has.
//
// The first uses TypeScript's own compiler API, the one that comes with the
// `typescript` package the web app already has. It is marked "unstable" by
// TypeScript, so a new TypeScript version may need this file looked at.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.join(import.meta.dirname, '..');
const SOURCE_LANGUAGE = 'en-GB';
const ATTRIBUTES = new Set(['aria-label', 'title', 'placeholder', 'alt']);
const IGNORE = 'i18n-ignore';
/** Whether there are words in this, as opposed to numbers, punctuation and entities such as &mdash;. */
const hasLetters = (text) => /\p{L}/u.test(text.replace(/&(?:[a-z][a-z0-9]*|#\d+|#x[0-9a-f]+);/gi, ''));

// ── Words written into screens ──────────────────────────────────────────────

/** TypeScript's compiler API, from the copy the web app has. */
async function loadTypeScript() {
  const require = createRequire(path.join(root, 'apps/web/package.json'));
  const load = (name) => import(pathToFileURL(require.resolve(`typescript/unstable/${name}`)).href);
  const [{ API }, ast] = await Promise.all([load('sync'), load('ast')]);
  return { API, SyntaxKind: ast.SyntaxKind };
}

/**
 * The words written straight into these files, as `{ file, line, text }`.
 * `tsconfig` is the project the files belong to.
 */
export async function findUntranslatedText({ tsconfig, files }) {
  const { API, SyntaxKind } = await loadTypeScript();
  const api = new API({ cwd: path.dirname(tsconfig) });
  const found = [];
  try {
    const project = api.updateSnapshot({ openProject: tsconfig }).getProjects()[0];
    for (const file of files) {
      const source = project?.program.getSourceFile(file);
      if (!source) {
        found.push({ file, line: 1, text: `is not part of ${path.basename(tsconfig)}, so it cannot be checked` });
        continue;
      }
      const lines = source.text.split('\n');
      const lineOf = (offset) => source.text.slice(0, offset).split('\n').length;
      const report = (offset, text) => {
        const line = lineOf(offset);
        // A comment on the line itself, or on a line of its own just above.
        const above = lines[line - 2]?.trim() ?? '';
        const excused =
          lines[line - 1].includes(IGNORE) || (/^(\{?\/[*/])/.test(above) && above.includes(IGNORE));
        if (!excused) found.push({ file, line, text: text.replace(/\s+/g, ' ').trim() });
      };
      /** Where the first word of a node starts, past the space before it. */
      const startOf = (node) => node.pos + (/^\s*/.exec(source.text.slice(node.pos, node.end))?.[0].length ?? 0);
      const isWords = (node) =>
        node.kind === SyntaxKind.StringLiteral || node.kind === SyntaxKind.NoSubstitutionTemplateLiteral
          ? hasLetters(node.text)
          : node.kind === SyntaxKind.TemplateExpression
            ? hasLetters(source.text.slice(node.pos, node.end).replace(/\$\{[^}]*\}/g, ''))
            : false;

      const visit = (node) => {
        if (node.kind === SyntaxKind.JsxText && hasLetters(node.text)) {
          report(startOf(node), node.text);
        } else if (node.kind === SyntaxKind.JsxAttribute) {
          const { initializer } = node;
          const value = initializer?.kind === SyntaxKind.JsxExpression ? initializer.expression : initializer;
          if (ATTRIBUTES.has(node.name.text) && value && isWords(value)) {
            report(startOf(node), `${node.name.text}=${source.text.slice(value.pos, value.end).trim()}`);
          }
        } else if (
          node.kind === SyntaxKind.JsxExpression &&
          (node.parent?.kind === SyntaxKind.JsxElement || node.parent?.kind === SyntaxKind.JsxFragment) &&
          node.expression &&
          isWords(node.expression)
        ) {
          report(startOf(node.expression), source.text.slice(node.expression.pos, node.expression.end));
        }
        node.forEachChild(visit);
      };
      visit(source);
    }
  } finally {
    api.close();
  }
  return found;
}

/** The files a `translations.paths` line names: a file, or every screen under a folder. */
function filesIn(entry, base) {
  const full = path.join(base, entry);
  if (!existsSync(full)) throw new Error(`translations.paths names ${entry}, which does not exist`);
  if (statSync(full).isFile()) return [full];
  return readdirSync(full, { recursive: true, withFileTypes: true })
    .filter((item) => item.isFile() && /\.tsx$/.test(item.name) && !/\.test\.tsx$/.test(item.name))
    .map((item) => path.join(item.parentPath, item.name));
}

/** The files and folders named in scripts/translations.paths, one a line, `#` for notes. */
export function listedFiles(
  list = readFileSync(path.join(import.meta.dirname, 'translations.paths'), 'utf8'),
  base = root,
) {
  const entries = list
    .split('\n')
    .map((line) => line.replace(/#.*/, '').trim())
    .filter(Boolean);
  return [...new Set(entries.flatMap((entry) => filesIn(entry, base)))].sort();
}

// ── Messages ────────────────────────────────────────────────────────────────

const PLURAL_FORM = /_(zero|one|two|few|many|other)$/;

/** Every message in a file as `[key, text]`, with nested objects joined by dots. */
function messagesIn(value, prefix = '') {
  return Object.entries(value).flatMap(([key, entry]) =>
    typeof entry === 'string'
      ? [[prefix + key, entry]]
      : entry && typeof entry === 'object'
        ? messagesIn(entry, `${prefix}${key}.`)
        : [[prefix + key, undefined]],
  );
}

/** The `{{values}}` and `<tags>` a message uses, so that a translation can be held to them. */
const placeholdersOf = (text) =>
  [...new Set([...text.matchAll(/\{\{\s*([^}\s,]+)[^}]*\}\}|<\/?([a-zA-Z][\w-]*)\s*\/?>/g)].map((m) => m[1] ?? `<${m[2]}>`))].sort();

/**
 * HTML's void elements, which can never hold anything. react-i18next's parser
 * knows them, so a message's `<link>Sign up</link>` becomes an empty link
 * followed by the words: nothing to click.
 */
const VOID_ELEMENTS = new Set(
  'area base br col embed hr img input keygen link meta param source track wbr'.split(' '),
);
const voidTagsIn = (text) =>
  [...text.matchAll(/<([a-zA-Z][\w-]*)\s*>/g)].map((m) => m[1]).filter((tag) => VOID_ELEMENTS.has(tag.toLowerCase()));

/** One language's messages, as a map from a key (plural forms joined) to what it uses. */
function summarise(language, folder, problems) {
  const files = new Map();
  for (const name of readdirSync(path.join(folder, language)).filter((file) => file.endsWith('.json'))) {
    const location = path.join('apps/web/src/locales', language, name);
    let json;
    try {
      json = JSON.parse(readFileSync(path.join(folder, language, name), 'utf8'));
    } catch (error) {
      problems.push(`${location}: is not valid JSON (${error.message})`);
      continue;
    }
    const keys = new Map();
    for (const [key, text] of messagesIn(json)) {
      if (typeof text !== 'string') {
        problems.push(`${location}: ${key} is not text`);
        continue;
      }
      for (const tag of voidTagsIn(text)) {
        problems.push(
          `${location}: ${key} wraps words in <${tag}>, an HTML element that cannot hold them, so they would not be inside it; name the tag something else, such as <a>`,
        );
      }
      const base = key.replace(PLURAL_FORM, '');
      const entry = keys.get(base) ?? { forms: new Set(), placeholders: new Set() };
      entry.forms.add(PLURAL_FORM.exec(key)?.[1] ?? '');
      for (const placeholder of placeholdersOf(text)) entry.placeholders.add(placeholder);
      keys.set(base, entry);
    }
    for (const [base, { forms }] of keys) {
      if (forms.has('') && forms.size > 1) problems.push(`${location}: ${base} is both a message and a plural`);
      else if (!forms.has('') && !forms.has('other')) problems.push(`${location}: ${base} has no _other form`);
    }
    files.set(name, { location, keys });
  }
  return files;
}

/**
 * Where the languages in `folder` (src/locales) do not match the source language:
 * a file or key one has and the other has not, or a {{value}} or <tag> that differs.
 */
export function findMessageProblems(folder = path.join(root, 'apps/web/src/locales')) {
  const problems = [];
  const languages = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  if (!languages.includes(SOURCE_LANGUAGE)) return [`${SOURCE_LANGUAGE} is missing from ${folder}`];
  const source = summarise(SOURCE_LANGUAGE, folder, problems);

  for (const language of languages.filter((name) => name !== SOURCE_LANGUAGE)) {
    const other = summarise(language, folder, problems);
    for (const [name, original] of source) {
      const translated = other.get(name);
      if (!translated) {
        problems.push(`${path.join('apps/web/src/locales', language, name)}: is missing; ${SOURCE_LANGUAGE} has it`);
        continue;
      }
      for (const [key, entry] of original.keys) {
        const counterpart = translated.keys.get(key);
        if (!counterpart) {
          problems.push(`${translated.location}: ${key} is missing; ${original.location} has it`);
        } else if ([...entry.placeholders].join() !== [...counterpart.placeholders].join()) {
          problems.push(
            `${translated.location}: ${key} uses ${[...counterpart.placeholders].join(', ') || 'no values'}, but ${SOURCE_LANGUAGE} uses ${[...entry.placeholders].join(', ') || 'none'}`,
          );
        }
      }
      for (const key of translated.keys.keys()) {
        if (!original.keys.has(key)) problems.push(`${original.location}: ${key} is missing; ${translated.location} has it`);
      }
    }
    for (const name of other.keys()) {
      if (!source.has(name)) {
        problems.push(`${path.join('apps/web/src/locales', SOURCE_LANGUAGE, name)}: is missing; ${language} has it`);
      }
    }
  }
  return problems;
}

// ── Server templates ────────────────────────────────────────────────────────

/** The folders of the server's templates, one `<language>.ts` file each, relative to the repository root. */
export const SERVER_TEMPLATES = ['apps/server/src/emails', 'apps/server/src/i18n'];

/** A file named for a language, such as `de.ts` or `en-GB.ts`, as opposed to `index.ts`. */
const LANGUAGE_FILE = /^([a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)\.ts$/;

/**
 * What a template is made of, as `[path, kind]`: a key's text or function is
 * one entry, an object adds its keys, and a list adds its length too, so that a
 * translated CSV header cannot lose a column.
 */
function shapeOf(value, prefix = '') {
  if (Array.isArray(value)) {
    return [[prefix, `a list of ${value.length}`], ...value.flatMap((item, index) => shapeOf(item, `${prefix}[${index}]`))];
  }
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, entry]) => shapeOf(entry, prefix ? `${prefix}.${key}` : key));
  }
  return [[prefix, typeof value === 'function' ? 'a function' : typeof value]];
}

/** The template a language file exports: its one exported object. */
async function templateIn(file) {
  const exported = Object.values(await import(pathToFileURL(file).href)).filter(
    (value) => value && typeof value === 'object',
  );
  return exported.length === 1 ? exported[0] : undefined;
}

/**
 * Where the server's templates in `folders` do not match the source language:
 * a key one language has and the other has not, a key that is text in one and
 * not in the other, a list of a different length, or a language of `languages`
 * (the web app's) that has no file.
 */
export async function findServerTemplateProblems({
  folders = SERVER_TEMPLATES.map((folder) => path.join(root, folder)),
  languages = readdirSync(path.join(root, 'apps/web/src/locales'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name),
  base = root,
} = {}) {
  const problems = [];
  for (const folder of folders) {
    const where = (name) => path.relative(base, path.join(folder, name)).replaceAll('\\', '/');
    const files = readdirSync(folder).filter((name) => LANGUAGE_FILE.test(name));
    const sourceFile = `${SOURCE_LANGUAGE}.ts`;
    if (!files.includes(sourceFile)) {
      problems.push(`${where(sourceFile)}: is missing; the other languages are checked against it`);
      continue;
    }
    for (const language of languages) {
      if (!files.includes(`${language}.ts`)) problems.push(`${where(`${language}.ts`)}: is missing; the web app has ${language}`);
    }
    const shapes = new Map();
    for (const name of files) {
      const template = await templateIn(path.join(folder, name));
      if (template) shapes.set(name, new Map(shapeOf(template)));
      else problems.push(`${where(name)}: should export one template object`);
    }
    const source = shapes.get(sourceFile);
    if (!source) continue;
    for (const [name, shape] of shapes) {
      if (name === sourceFile) continue;
      for (const [key, kind] of source) {
        if (!shape.has(key)) problems.push(`${where(name)}: ${key} is missing; ${sourceFile} has it`);
        else if (shape.get(key) !== kind) {
          problems.push(`${where(name)}: ${key} is ${shape.get(key)}, but in ${sourceFile} it is ${kind}`);
        }
      }
      for (const key of shape.keys()) {
        if (!source.has(key)) problems.push(`${where(name)}: ${key} is not in ${sourceFile}`);
      }
    }
  }
  return problems;
}

// ── Running it ──────────────────────────────────────────────────────────────

async function main() {
  const problems = [...findMessageProblems(), ...(await findServerTemplateProblems())];
  const files = listedFiles();
  const words = await findUntranslatedText({ tsconfig: path.join(root, 'apps/web/tsconfig.json'), files });
  for (const { file, line, text } of words) {
    const where = path.relative(root, file).replaceAll('\\', '/');
    problems.push(`${where}:${line}: ${text.startsWith('is not part') ? text : `“${text}” is not translated; use t()`}`);
  }
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    console.error(
      `\n${problems.length} translation problem${problems.length === 1 ? '' : 's'}. See docs/contributing-translations.md.`,
    );
    process.exit(1);
  }
  console.log(
    `Translations are complete: ${files.length} screens, the messages and the server's templates in every language.`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) await main();
