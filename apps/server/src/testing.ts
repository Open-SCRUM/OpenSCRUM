// Shared setup and helpers for the server tests. Test files must import the
// app only through this module, so that the configuration is read after the
// test database below is in place.
//
// Test files run side by side, each in a process of its own, and each has a
// database of its own: PGlite, PostgreSQL built for WebAssembly, held in this
// process's memory and gone when it ends. The few files that need a real
// PostgreSQL server import testing-postgres.ts instead, which makes them a
// throwaway database there and then comes back here.
import { after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle, PgliteDatabase, PgliteTransaction } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { FastifyInstance } from 'fastify';
import * as schema from './db/schema.ts';
import type { Email } from './email.ts';

// In production mode the sign-in routes are rate limited, which the tests
// would trip at once, so they always run outside it.
process.env.NODE_ENV = 'test';

// The test database is in place before this module first waits: from then on,
// the test file's other imports may load and read the configuration.
/** The database held in memory, unless this file runs on a real server. */
let inMemory: PGlite | undefined;
let database: ReturnType<typeof drizzle<typeof schema>> | undefined;
if (process.env.TEST_DATABASE !== 'postgres') {
  // postgres-js, which the server runs on, hands back the rows of a raw
  // `execute` as an array, where PGlite hands back an object holding them. The
  // server's raw queries and the tests' read the array, so PGlite's do the
  // same here, in and out of transactions.
  for (const { prototype } of [PgliteDatabase, PgliteTransaction]) {
    const execute = prototype.execute;
    prototype.execute = function (this: typeof prototype, query: Parameters<typeof execute>[0]) {
      return execute.call(this, query).then((result) => result.rows) as never;
    };
  }

  // PGlite tells PostgreSQL the time of day from Date.now(): to the millisecond
  // only, and standing still while a test mocks Date. A real server's clock
  // does neither, and the server puts rows made one after another in order by
  // it, so PGlite is given a clock like that instead.
  const instantiate = WebAssembly.instantiate.bind(WebAssembly) as (
    source: unknown,
    imports?: WebAssembly.Imports,
  ) => Promise<unknown>;
  const now = () => performance.timeOrigin + performance.now();
  Object.assign(WebAssembly, {
    instantiate: (source: unknown, imports?: WebAssembly.Imports) => {
      const env = imports?.env;
      if (!env?.emscripten_date_now) return instantiate(source, imports);
      const get = (target: WebAssembly.ModuleImports, key: string | symbol) =>
        key === 'emscripten_date_now' ? now : Reflect.get(target, key);
      return instantiate(source, { ...imports, env: new Proxy(env, { get }) });
    },
  });

  // A run of the whole suite migrates once and hands each file a copy (see
  // testing-snapshot.ts). A file run on its own starts empty instead; either
  // way, migrating below brings it up to date.
  const snapshot = process.env.TEST_SNAPSHOT;
  inMemory = new PGlite(snapshot ? { loadDataDir: new Blob([readFileSync(snapshot)]) } : {});
  database = drizzle({ client: inMemory, schema });
  // Used by db/client.ts in place of a connection to a server.
  (globalThis as { testDatabase?: unknown }).testDatabase = database;
  // Nothing should reach a real server; should something try, it fails rather
  // than finding the development database.
  process.env.DATABASE_URL = 'postgres://in-memory.invalid/pglite';
}
// Otherwise testing-postgres.ts has pointed DATABASE_URL at the file's own database.

const { buildApp } = await import('./app.ts');
const { createAuth } = await import('./auth.ts');
const { config } = await import('./config.ts');
const { db } = await import('./db/client.ts');
const { runMigrations } = await import('./db/migrate.ts');
const { clearOrgKeyCache } = await import('./org-crypto.ts');
const { sql } = await import('drizzle-orm');

// A test file that loaded the app before this module (a static import of it
// ahead of testing.ts) would be working on some other database.
if (database ? (db as unknown) !== database : config.DATABASE_URL !== process.env.DATABASE_URL) {
  throw new Error(
    'The app was loaded before the test database was set up. Import it after testing.ts.',
  );
}
const migrationsFolder = path.join(import.meta.dirname, '../drizzle');
if (database) await migrate(database, { migrationsFolder });
else await runMigrations();

/** Direct access to the test database, for checking what was stored. */
export { db, sql };

/** The app as a self-hosted install: one organisation, joined by invitation. */
export const selfHosted = await buildApp(createAuth({ multiTenant: false }), { logger: false });
/** The app as a hosted service: anyone can sign up and create an organisation. */
export const hosted = await buildApp(createAuth({ multiTenant: true }), { logger: false });

/** Every email the apps below have sent since the test began. */
export const outbox: Email[] = [];
const sendEmail = async (email: Email) => {
  outbox.push(email);
};
/** A hosted service that sends email. */
export const hostedWithEmail = await buildApp(createAuth({ multiTenant: true, sendEmail }), {
  logger: false,
});
/** A self-hosted install that sends email. */
export const selfHostedWithEmail = await buildApp(createAuth({ multiTenant: false, sendEmail }), {
  logger: false,
});
/** A self-hosted install whose email provider refuses every email. */
export const selfHostedWithFailingEmail = await buildApp(
  createAuth({
    multiTenant: false,
    sendEmail: async () => {
      throw new Error('The mail server is down');
    },
  }),
  { logger: false },
);

/** Apps registered with Microsoft and Google, as an operator would set them up. */
export const providerApps = {
  microsoft: { clientId: 'microsoft-client-id', clientSecret: 'microsoft-secret' },
  google: { clientId: 'google-client-id', clientSecret: 'google-secret' },
};
/** A hosted service where people can also sign in with Microsoft or Google. */
export const hostedWithProviders = await buildApp(
  createAuth({ multiTenant: true, providers: providerApps }),
  { logger: false },
);
/** A self-hosted install where people can also sign in with Microsoft or Google. */
export const selfHostedWithProviders = await buildApp(
  createAuth({ multiTenant: false, providers: providerApps }),
  { logger: false },
);

beforeEach(async () => {
  await db.execute(sql`truncate users, organisations, verifications cascade`);
  clearOrgKeyCache();
  outbox.length = 0;
});

after(async () => {
  // A test that closes its end of a meeting connection leaves the server's end
  // open, and closing that politely waits up to 30 seconds for an answer that
  // never comes, keeping this process alive. They are cut instead.
  for (const app of [
    selfHosted,
    hosted,
    hostedWithEmail,
    selfHostedWithEmail,
    selfHostedWithFailingEmail,
    hostedWithProviders,
    selfHostedWithProviders,
  ]) {
    for (const socket of app.websocketServer.clients) socket.terminate();
  }
  await selfHosted.close();
  await hosted.close();
  await hostedWithEmail.close();
  await selfHostedWithEmail.close();
  await selfHostedWithFailingEmail.close();
  await hostedWithProviders.close();
  await selfHostedWithProviders.close();
  if (inMemory) await inMemory.close();
  else await db.$client.end();
});

/** A browser-like caller that remembers its cookies between requests. */
export function visitor(app: FastifyInstance) {
  const cookies = new Map<string, string>();
  const cookieHeader = () => [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');

  const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: object) => {
    const response = await app.inject({
      method,
      url: path,
      headers: { origin: config.PUBLIC_URL, cookie: cookieHeader() },
      ...(body && { payload: body }),
    });
    for (const cookie of [response.headers['set-cookie'] ?? []].flat()) {
      const [pair = ''] = cookie.split(';');
      const separator = pair.indexOf('=');
      cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
    return response;
  };

  /**
   * Opens a WebSocket as this visitor and collects the messages it receives.
   * Rejects if the server refuses the connection.
   */
  const connect = async <Message>(path: string) => {
    let latest: Message | undefined;
    let onMessage = () => {};
    // Resolves with the close code.
    let closed!: Promise<number>;
    // Listening from the start: the server may send its first message, or
    // close, before the connection is handed back here.
    const socket = await app.injectWS(
      path,
      { headers: { cookie: cookieHeader() } },
      {
        onInit: (socket) => {
          socket.on('message', (data) => {
            latest = JSON.parse(data.toString()) as Message;
            onMessage();
          });
          closed = new Promise<number>((resolve) => socket.on('close', (code) => resolve(code)));
        },
      },
    );

    return {
      /** Resolves with the latest message once it satisfies `predicate`. */
      waitFor: (predicate: (message: Message) => boolean) =>
        new Promise<Message>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('No matching message arrived')), 2000);
          onMessage = () => {
            if (latest === undefined || !predicate(latest)) return;
            clearTimeout(timer);
            resolve(latest);
          };
          onMessage();
        }),
      /** Resolves when the server closes the connection. */
      closed,
      close: () => socket.terminate(),
    };
  };

  return Object.assign(call, { connect });
}

export type Visitor = ReturnType<typeof visitor>;

export const signUp = (call: Visitor, email: string, extra: object = {}) =>
  call('POST', '/api/auth/sign-up/email', {
    name: email.split('@')[0],
    email,
    password: 'correct horse battery',
    ...extra,
  });

export const createOrganisation = (call: Visitor, name: string) =>
  call('POST', '/api/auth/organization/create', { name, slug: name.toLowerCase() });

export const activeOrganisation = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json().session.activeOrganizationId;

/** Signs up the first user, creates the organisation and invites `email`. */
export async function organisationWithInvitation(app: FastifyInstance, email: string) {
  const owner = visitor(app);
  await signUp(owner, 'owner@example.com');
  const organisation = (await createOrganisation(owner, 'Acme')).json();
  const invitation = (
    await owner('POST', '/api/auth/organization/invite-member', { email, role: 'member' })
  ).json();
  return { owner, organisationId: organisation.id as string, invitationId: invitation.id as string };
}

type Member = { id: string; userId: string; role: string; user: { email: string } };

export const listMembers = async (call: Visitor) =>
  (await call('GET', '/api/auth/organization/list-members')).json().members as Member[];

/** An organisation with an owner and one member who joined by invitation. */
export async function organisationWithMember(app: FastifyInstance) {
  const { owner, invitationId } = await organisationWithInvitation(app, 'member@example.com');
  const member = visitor(app);
  await signUp(member, 'member@example.com', { invitationId });
  await member('POST', '/api/auth/organization/accept-invitation', { invitationId });
  const members = await listMembers(owner);
  const idOf = (email: string) => members.find((entry) => entry.user.email === email)!.id;
  return { owner, member, ownerId: idOf('owner@example.com'), memberId: idOf('member@example.com') };
}

/** The link in the latest email sent to `to`, as a path on this server. */
export function linkSentTo(to: string) {
  const email = outbox.findLast((entry) => entry.to === to);
  const url = email?.text.match(/https?:\/\/\S+/)?.[0];
  if (!url) throw new Error(`No link was emailed to ${to}`);
  const { pathname, search } = new URL(url);
  return pathname + search;
}

export const removeMember =(call: Visitor, memberId: string) =>
  call('POST', '/api/auth/organization/remove-member', { memberIdOrEmail: memberId });
