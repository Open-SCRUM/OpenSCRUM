// Setup for the few test files that need a real PostgreSQL server rather than
// the in-memory database testing.ts gives the others: a second connection of
// their own (to hold an advisory lock against the app), notifications
// (LISTEN/NOTIFY) between processes, or the raw postgres client. Such a file
// imports this module in place of testing.ts, says why at its top, and gets the
// same helpers.
//
// The file gets a throwaway database on the server in DATABASE_URL, named with
// the process id so that files, and whole runs, side by side never share one.
// It is migrated like any other and dropped once the file is done.
import postgres from 'postgres';

const url = new URL(process.env.DATABASE_URL!);
const database = `${url.pathname.slice(1)}_test_${process.pid}`;
const serverUrl = url.href;
// Set before this module first waits: from then on, the test file's other
// imports may load and read the configuration.
url.pathname = `/${database}`;
process.env.DATABASE_URL = url.href;
process.env.TEST_DATABASE = 'postgres';

const admin = postgres(serverUrl, { max: 1, onnotice: () => {} });
// One left behind by a run that was killed, should the process id come round again.
await admin.unsafe(`drop database if exists "${database}" with (force)`);
await admin.unsafe(`create database "${database}"`);
// An open connection would keep the process alive, and the drop below waiting.
await admin.end();

// Dropped once nothing is left to run, after the file's own `after` hooks have
// closed what they opened on it.
let dropped = false;
process.on('beforeExit', async () => {
  if (dropped) return;
  dropped = true;
  const admin = postgres(serverUrl, { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`drop database if exists "${database}" with (force)`);
  } catch (error) {
    console.error(`Dropping the test database ${database} failed:`, error);
  } finally {
    await admin.end();
  }
});

const testing = await import('./testing.ts');

export type { Visitor } from './testing.ts';
export const {
  db,
  sql,
  selfHosted,
  hosted,
  outbox,
  hostedWithEmail,
  selfHostedWithEmail,
  selfHostedWithFailingEmail,
  providerApps,
  hostedWithProviders,
  selfHostedWithProviders,
  visitor,
  signUp,
  createOrganisation,
  activeOrganisation,
  organisationWithInvitation,
  listMembers,
  organisationWithMember,
  linkSentTo,
  removeMember,
} = testing;
