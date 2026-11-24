import path from 'node:path';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { config } from '../config.ts';
import { db } from './client.ts';

// The same number on every instance, so that they all wait for each other.
// It is only a name for the lock and means nothing else.
const MIGRATION_LOCK = 1_330_201_426;

/**
 * Applies the migrations that have not run yet.
 *
 * Instances that start together (a rolling or blue/green deploy) would
 * otherwise try to apply the same migration at once. A PostgreSQL advisory
 * lock, taken on a connection of its own, makes the others wait; once the first
 * is done they find nothing left to do.
 */
export async function runMigrations() {
  const lock = postgres(config.DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    await lock`select pg_advisory_lock(${MIGRATION_LOCK})`;
    await migrate(db, { migrationsFolder: path.join(import.meta.dirname, '../../drizzle') });
    await lock`select pg_advisory_unlock(${MIGRATION_LOCK})`;
  } finally {
    // Closing the connection also releases the lock, should a migration fail.
    await lock.end();
  }
}
