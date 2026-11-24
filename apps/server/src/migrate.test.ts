import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import postgres from 'postgres';

// These tests start the server and the migrate command as separate processes,
// each on a real PostgreSQL database of its own, so they do not use testing.ts.
// The names carry the process id, so that runs side by side never share one.
const base = new URL(process.env.DATABASE_URL!);
const admin = postgres(base.href, { max: 1, onnotice: () => {} });
const created: string[] = [];

async function newDatabase(name: string) {
  const database = `${base.pathname.slice(1)}_${name}_${process.pid}`;
  await admin.unsafe(`drop database if exists "${database}" with (force)`);
  await admin.unsafe(`create database "${database}"`);
  created.push(database);
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.href;
}

after(async () => {
  for (const database of created) {
    await admin.unsafe(`drop database if exists "${database}" with (force)`);
  }
  await admin.end();
});

const journal = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '../drizzle/meta/_journal.json'), 'utf8'),
) as { entries: unknown[] };

/** Starts the server on a random port and resolves once it is listening. */
function startServer(databaseUrl: string) {
  const child = spawn(process.execPath, ['src/index.ts'], {
    env: { ...process.env, DATABASE_URL: databaseUrl, PORT: '0', HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const listening = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Not listening in time:\n${output}`)), 30_000);
    const onData = (chunk: Buffer) => {
      output += chunk;
      if (output.includes('Server listening at')) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Stopped with code ${code} before listening:\n${output}`));
    });
  });
  return { child, listening };
}

describe('migrations', () => {
  test('two servers started together on an empty database both come up and migrate once', async () => {
    const url = await newDatabase('migrate_race');
    const servers = [startServer(url), startServer(url)];
    try {
      await Promise.all(servers.map((server) => server.listening));
    } finally {
      for (const { child } of servers) child.kill();
    }

    const database = postgres(url, { max: 1 });
    try {
      const [counts] = await database<{ total: number; distinct: number }[]>`
        select count(*)::int as total, count(distinct hash)::int as distinct
        from drizzle.__drizzle_migrations`;
      assert.deepEqual(counts, { total: journal.entries.length, distinct: journal.entries.length });
    } finally {
      await database.end();
    }
  });

  test('the migrate command exits 0 when it succeeds, and again when nothing is left to do', async () => {
    const url = await newDatabase('migrate_ok');
    for (const _ of [1, 2]) {
      const run = spawnSync(process.execPath, ['src/migrate-cli.ts'], {
        env: { ...process.env, DATABASE_URL: url },
        encoding: 'utf8',
      });
      assert.equal(run.status, 0, run.stderr);
    }
  });

  test('the migrate command prints the error and exits non-zero when a migration fails', async () => {
    const url = await newDatabase('migrate_broken');
    // The first migration creates this table, so it cannot be applied.
    const database = postgres(url, { max: 1 });
    await database.unsafe('create table organisations (id int)');
    await database.end();

    const run = spawnSync(process.execPath, ['src/migrate-cli.ts'], {
      env: { ...process.env, DATABASE_URL: url },
      encoding: 'utf8',
    });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /Migrating the database failed/);
    assert.match(run.stderr, /organisations/);
  });
});
