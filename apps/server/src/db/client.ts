import { drizzle } from 'drizzle-orm/postgres-js';
import { config } from '../config.ts';
import * as schema from './schema.ts';

const connect = () =>
  drizzle({
    // Postgres notices (such as "already exists, skipping" from the migrator)
    // would otherwise be printed on every start.
    connection: { url: config.DATABASE_URL, onnotice: () => {} },
    schema,
  });

/**
 * The database. Tests may put one of their own in `globalThis.testDatabase`
 * before this module loads (see testing.ts); the server never does, and
 * always connects to DATABASE_URL.
 */
export const db: ReturnType<typeof connect> =
  (globalThis as { testDatabase?: ReturnType<typeof connect> }).testDatabase ?? connect();
