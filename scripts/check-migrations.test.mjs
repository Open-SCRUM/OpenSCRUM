import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { checkMigrations, isContract, problemsIn, readBaseline } from './check-migrations.mjs';

describe('what is flagged', () => {
  const flagged = {
    'DROP TABLE': 'DROP TABLE "teams";',
    'DROP COLUMN': 'ALTER TABLE "cards" DROP COLUMN "points";',
    RENAME: 'ALTER TABLE "cards" RENAME COLUMN "points" TO "estimate";',
    'RENAME (a table)': 'ALTER TABLE "cards" RENAME TO "stories";',
    'ALTER COLUMN … TYPE': 'ALTER TABLE "cards" ALTER COLUMN "points" SET DATA TYPE numeric;',
    'ALTER COLUMN … TYPE (without SET DATA)': 'alter table cards alter column points type numeric;',
    'SET NOT NULL': 'ALTER TABLE "cards" ALTER COLUMN "points" SET NOT NULL;',
    'DROP CONSTRAINT … ADD CONSTRAINT': `ALTER TABLE "cards" DROP CONSTRAINT "cards_points_check";
--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_points_check" CHECK ("points" > 0);`,
  };
  for (const [what, sql] of Object.entries(flagged)) {
    test(what, () => assert.equal(problemsIn(sql).length, 1, sql));
  }

  test('says which statements are the problem', () => {
    assert.deepEqual(problemsIn('DROP TABLE "a";\nALTER TABLE "b" DROP COLUMN "c";'), [
      'DROP TABLE',
      'DROP COLUMN',
    ]);
  });
});

describe('what is accepted', () => {
  const accepted = {
    'a new table': 'CREATE TABLE "teams" ("id" uuid PRIMARY KEY, "name" text NOT NULL);',
    'a nullable column': 'ALTER TABLE "cards" ADD COLUMN "points" integer;',
    'a column with a default': 'ALTER TABLE "cards" ADD COLUMN "points" integer DEFAULT 0 NOT NULL;',
    'an index': 'CREATE INDEX "cards_team_idx" ON "cards" ("team_id");',
    'a constraint that is only dropped': 'ALTER TABLE "cards" DROP CONSTRAINT "cards_points_check";',
    'a new constraint under a new name': `ALTER TABLE "cards" DROP CONSTRAINT "a";
ALTER TABLE "cards" ADD CONSTRAINT "b" UNIQUE ("x");`,
    'DROP NOT NULL': 'ALTER TABLE "cards" ALTER COLUMN "points" DROP NOT NULL;',
    'a default changed': 'ALTER TABLE "cards" ALTER COLUMN "points" SET DEFAULT 1;',
    'keywords in comments': '-- Later we will DROP TABLE x and RENAME y\nSELECT 1; /* SET NOT NULL */',
    'keywords in text': "INSERT INTO notes (body) VALUES ('DROP TABLE users; -- RENAME');",
    'a column named like a keyword': 'ALTER TABLE "cards" ADD COLUMN "rename" text;',
  };
  for (const [what, sql] of Object.entries(accepted)) {
    test(what, () => assert.deepEqual(problemsIn(sql), []));
  }
});

describe('the marker', () => {
  test('needs a reason', () => {
    assert.ok(isContract('-- contract: the column has been unused since 0030\nDROP TABLE x;'));
    assert.ok(isContract('SELECT 1;\n--contract: unused\nDROP TABLE x;'));
    assert.ok(!isContract('-- contract:\nDROP TABLE x;'));
    assert.ok(!isContract('-- contract: \nDROP TABLE x;'));
    assert.ok(!isContract('DROP TABLE x;'));
  });
});

describe('the files checked', () => {
  const folders = [];
  after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

  function folderWith(files) {
    const folder = mkdtempSync(path.join(tmpdir(), 'migrations-'));
    folders.push(folder);
    for (const [file, sql] of Object.entries(files)) writeFileSync(path.join(folder, file), sql);
    return folder;
  }

  const files = {
    '0001_old.sql': 'DROP TABLE "old";',
    '0002_baseline.sql': 'DROP TABLE "baseline";',
    '0003_new.sql': 'DROP TABLE "new";',
    '0004_marked.sql': '-- contract: unused since 0003\nDROP TABLE "marked";',
    '0005_fine.sql': 'CREATE TABLE "fine" ("id" uuid);',
    'notes.txt': 'DROP TABLE "ignored";',
  };

  test('ignores migrations at or below the baseline, marked ones and other files', () => {
    assert.deepEqual(checkMigrations(folderWith(files), 2), [
      { file: '0003_new.sql', problems: ['DROP TABLE'] },
    ]);
  });

  test('checks everything above a lower baseline', () => {
    const failing = checkMigrations(folderWith(files), 0).map(({ file }) => file);
    assert.deepEqual(failing, ['0001_old.sql', '0002_baseline.sql', '0003_new.sql']);
  });

  test('reads the baseline file', () => {
    assert.equal(readBaseline(folderWith({ '.migration-baseline': '33\n' })), 33);
    assert.throws(() => readBaseline(folderWith({})), /missing/);
    assert.throws(() => readBaseline(folderWith({ '.migration-baseline': 'abc' })), /migration number/);
  });
});

describe('the command', () => {
  test('passes on the migrations in the repository', () => {
    const run = spawnSync(process.execPath, [path.join(import.meta.dirname, 'check-migrations.mjs')], {
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
  });
});
