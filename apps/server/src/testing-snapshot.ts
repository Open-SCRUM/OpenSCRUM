// Global setup for a run of the server tests (see scripts/run-tests.mjs). It runs
// the migrations once, on an in-memory PGlite, and saves the database as it
// then is, so that each test file starts from a copy (in testing.ts) rather
// than setting PostgreSQL up and migrating again. The copy lives in a folder of
// this run's own, deleted when the run ends.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

let folder: string | undefined;

export async function globalSetup() {
  const client = new PGlite();
  try {
    const migrationsFolder = path.join(import.meta.dirname, '../drizzle');
    await migrate(drizzle({ client }), { migrationsFolder });
    const snapshot = await client.dumpDataDir('none');
    folder = await mkdtemp(path.join(os.tmpdir(), 'openscrum-tests-'));
    const file = path.join(folder, 'migrated.tar');
    await writeFile(file, Buffer.from(await snapshot.arrayBuffer()));
    // Test files run in processes started after this, which inherit it.
    process.env.TEST_SNAPSHOT = file;
  } finally {
    await client.close();
  }
}

export async function globalTeardown() {
  if (folder) await rm(folder, { recursive: true, force: true });
}
