// Checks that new database migrations keep working with the previous release's
// code, which is what lets a deploy migrate while the old version still serves
// ("expand, then contract"). Run by `pnpm test`.
//
// It looks at the migrations numbered above the one in
// apps/server/drizzle/.migration-baseline (the latest on main when the rule was
// introduced, moved forward by whoever adds a deliberate contract). A migration
// that drops, renames or tightens something fails the check, unless it carries
// a comment of the form `-- contract: <reason>`.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const defaultFolder = path.join(root, 'apps/server/drizzle');
const guide = 'https://github.com/Open-SCRUM/OpenSCRUM#safe-database-migrations';

// A string, a quoted name or a comment is matched whole, so that a keyword inside
// one is not mistaken for SQL.
const tokens = /'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g;

/** The SQL without comments or the text of strings. Quoted names are kept, or blanked with `blankNames`. */
function clean(sql, blankNames) {
  return sql.replace(tokens, (token) => {
    if (token.startsWith("'")) return "''";
    if (token.startsWith('"')) return blankNames ? '""' : token;
    return ' ';
  });
}

const name = String.raw`("(?:[^"]|"")*"|\w+)`;
const rules = [
  ['DROP TABLE', /\bDROP\s+TABLE\b/i],
  ['DROP COLUMN', /\bDROP\s+COLUMN\b/i],
  ['RENAME', /\bRENAME\b/i],
  ['ALTER COLUMN … TYPE', /\bALTER\s+COLUMN\s+(?:""|\w+)\s+(?:SET\s+DATA\s+)?TYPE\b/i],
  ['SET NOT NULL', /\bSET\s+NOT\s+NULL\b/i],
];

/** Whether the migration says, with a reason, that it is a deliberate contract. */
export const isContract = (sql) => /^[ \t]*--[ \t]*contract:[ \t]*\S/im.test(sql);

/** What in this migration's SQL is not safe to run while the previous release is serving. */
export function problemsIn(sql) {
  const problems = rules
    .filter(([, pattern]) => pattern.test(clean(sql, true)))
    .map(([label]) => label);

  // A constraint dropped and added again under the same name is being changed,
  // which is a tightening unless it was only widened.
  const text = clean(sql, false);
  const namesAfter = (keyword) =>
    [...text.matchAll(new RegExp(String.raw`\b${keyword}\s+CONSTRAINT\s+(?:IF\s+EXISTS\s+)?${name}`, 'gi'))].map(
      (match) => match[1].toLowerCase(),
    );
  const added = new Set(namesAfter('ADD'));
  if (namesAfter('DROP').some((dropped) => added.has(dropped))) {
    problems.push('DROP CONSTRAINT … ADD CONSTRAINT');
  }
  return problems;
}

/** The migrations numbered above `baseline` that need a second release, with what is wrong. */
export function checkMigrations(folder, baseline) {
  return readdirSync(folder)
    .filter((file) => file.endsWith('.sql') && Number.parseInt(file, 10) > baseline)
    .sort()
    .flatMap((file) => {
      const sql = readFileSync(path.join(folder, file), 'utf8');
      const problems = isContract(sql) ? [] : problemsIn(sql);
      return problems.length > 0 ? [{ file, problems }] : [];
    });
}

/** The number in the baseline file, which is the latest migration that is exempt from the check. */
export function readBaseline(folder) {
  const file = path.join(folder, '.migration-baseline');
  if (!existsSync(file)) throw new Error(`${file} is missing. It holds the number of the latest migration to leave unchecked.`);
  const baseline = Number.parseInt(readFileSync(file, 'utf8'), 10);
  if (Number.isNaN(baseline)) throw new Error(`${file} should contain a migration number, such as 33.`);
  return baseline;
}

function main() {
  const failures = checkMigrations(defaultFolder, readBaseline(defaultFolder));
  if (failures.length === 0) {
    console.log('The new migrations are backward-compatible.');
    return;
  }
  console.error('These migrations are not safe to run while the previous release is still serving:\n');
  for (const { file, problems } of failures) {
    console.error(`  ${file}: ${problems.join(', ')}`);
  }
  console.error(`
A deploy migrates the database while the old version is still running, so a
migration must not take away anything the old version uses. Dropping or renaming
a column or table, changing a column's type, SET NOT NULL and tightening a
constraint have to be done in two releases: first stop using the thing, then
remove it in the next release.

If a migration is the second of those two releases (or only loosens a
constraint), say so by adding a line like this to the top of its .sql file:

  -- contract: the column was no longer used as of the previous release

How to do it, with the recipe for renaming a column:
${guide}`);
  process.exitCode = 1;
}

if (path.resolve(process.argv[1] ?? '') === import.meta.filename) main();
