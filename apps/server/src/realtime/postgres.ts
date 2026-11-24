import { randomUUID } from 'node:crypto';
import { and, eq, gt, lt, ne, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { realtimePresence } from '../db/realtime-schema.ts';
import { hear, register, type Realtime } from './index.ts';
import type { LiveChannel, Participant, Presence } from './presence.ts';
import type { PubSub } from './pubsub.ts';

// Shares real-time state between server instances through the database they
// already use, so there is nothing else to run. Messages and changes to who is
// here travel as PostgreSQL notifications (LISTEN/NOTIFY). Who is here is also
// kept in a table, so an instance that starts later knows about everyone, and
// so people connected to an instance that died are dropped once its rows go stale.

/** The one notification channel every instance listens on. */
const CHANNEL = 'openscrum_realtime';

/** NOTIFY refuses more than 8000 bytes. A message near that is sent as a plain "changed". */
const MAX_PAYLOAD_BYTES = 7000;

/** What a notification carries. `from` is the instance that sent it. */
type Notification =
  | { from: string; kind: 'message'; channel: string; message: string }
  | { from: string; kind: 'join' | 'leave'; channel: string; userId: string; name: string }
  | { from: string; kind: 'announce'; topic: string };

export type PostgresRealtimeOptions = {
  url: string;
  /** How often this instance refreshes its rows and reads everyone else's. */
  refreshMs?: number;
  /** How long after its last refresh an instance's rows stop counting. */
  expiryMs?: number;
  log?: (message: string, error?: unknown) => void;
};

/** The wait before trying to reach the database again: it doubles up to 20 seconds. */
const backoffSeconds = (attempt: number) => Math.min(0.25 * 2 ** attempt, 20);

export function createPostgresRealtime({
  url,
  refreshMs = 5_000,
  expiryMs = 30_000,
  log = (message, error) => console.error(message, error ?? ''),
}: PostgresRealtimeOptions): Realtime {
  const instanceId = randomUUID();
  let closing = false;

  // One connection for queries and notifications, and the client opens a
  // second, of its own, to listen on.
  const client = postgres(url, {
    max: 1,
    onnotice: () => {},
    // Called before each attempt to reconnect, so it is where an outage is logged.
    backoff: (attempt) => {
      const seconds = backoffSeconds(attempt);
      log(`Real time lost its connection to PostgreSQL. Trying again in ${seconds} s.`);
      return seconds;
    },
  });
  const db = drizzle({ client });

  const handlers = new Map<string, Set<(message: string) => void>>();
  const deliver = (channel: string, message: string) => {
    for (const handler of handlers.get(channel) ?? []) handler(message);
  };

  // Who is connected to this instance, per channel and then user, with how many tabs.
  const here = new Map<string, Map<string, { name: string; tabs: number }>>();
  // Who is connected to the others, as of the last refresh and what was heard since:
  // channel, then instance, then user.
  const elsewhere = new Map<string, Map<string, Map<string, string>>>();

  /** Runs something against the database, logging rather than throwing: an outage must not crash the server. */
  const quietly = (what: string, work: () => Promise<unknown>) =>
    work().catch((error) => {
      if (!closing) log(`Real time could not ${what}.`, error);
    });

  const notify = (notification: Notification) =>
    quietly('send a notification', () => client.notify(CHANNEL, JSON.stringify(notification)));

  const everyone = (channel: string) => {
    const people = new Map<string, string>();
    for (const instance of elsewhere.get(channel)?.values() ?? []) {
      for (const [userId, name] of instance) people.set(userId, name);
    }
    for (const [userId, { name }] of here.get(channel) ?? []) people.set(userId, name);
    return people;
  };

  // When each channel that has someone in it, here or elsewhere, went from
  // nobody to somebody, as this instance saw it. Another instance's join is
  // heard as it happens; one that was already going when this instance
  // started counts from the first refresh that found it.
  const since = new Map<string, Date>();
  /** Notes when a channel gets its first person, and forgets it once it is empty. */
  const track = (channel: string) => {
    if (everyone(channel).size === 0) since.delete(channel);
    else if (!since.has(channel)) since.set(channel, new Date());
  };

  const pubsub: PubSub = {
    publish(channel, message) {
      deliver(channel, message);
      const body: Notification = { from: instanceId, kind: 'message', channel, message };
      // Too big to send: the others only learn that something changed, and reload.
      const small = Buffer.byteLength(JSON.stringify(body)) <= MAX_PAYLOAD_BYTES;
      void notify(small ? body : { ...body, message: 'changed' });
    },
    subscribe(channel, handler) {
      const set = handlers.get(channel) ?? new Set();
      handlers.set(channel, set);
      set.add(handler);
      return () => {
        set.delete(handler);
        if (set.size === 0) handlers.delete(channel);
      };
    },
  };

  const presenceKey = [realtimePresence.channel, realtimePresence.userId, realtimePresence.instanceId];

  const presence: Presence = {
    join(channel, participant) {
      const people = here.get(channel) ?? new Map();
      here.set(channel, people);
      const entry = people.get(participant.userId) ?? { name: participant.name, tabs: 0 };
      people.set(participant.userId, entry);
      entry.tabs++;
      track(channel);
      if (entry.tabs === 1) {
        void quietly('record who is here', () =>
          db
            .insert(realtimePresence)
            .values({ channel, userId: participant.userId, instanceId, name: participant.name })
            .onConflictDoUpdate({
              target: presenceKey,
              set: { name: participant.name, lastSeen: sql`now()` },
            }),
        );
        const { userId, name } = participant;
        void notify({ from: instanceId, kind: 'join', channel, userId, name });
      }
      let left = false;
      return () => {
        if (left) return;
        left = true;
        entry.tabs--;
        if (entry.tabs > 0) return;
        people.delete(participant.userId);
        if (people.size === 0) here.delete(channel);
        track(channel);
        void quietly('record who left', () =>
          db
            .delete(realtimePresence)
            .where(
              and(
                eq(realtimePresence.channel, channel),
                eq(realtimePresence.userId, participant.userId),
                eq(realtimePresence.instanceId, instanceId),
              ),
            ),
        );
        const { userId, name } = participant;
        void notify({ from: instanceId, kind: 'leave', channel, userId, name });
      };
    },
    list(channel): Participant[] {
      return [...everyone(channel)]
        .map(([userId, name]) => ({ userId, name }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    live(prefix): LiveChannel[] {
      return [...since]
        .filter(([channel]) => channel.startsWith(prefix))
        .map(([channel, from]) => ({ channel, participants: presence.list(channel), since: from }));
    },
  };

  function onNotification(payload: string) {
    let note: Notification;
    try {
      note = JSON.parse(payload);
    } catch {
      return;
    }
    // This instance did what the note says before it sent it.
    if (note.from === instanceId) return;
    if (note.kind === 'message') {
      deliver(note.channel, note.message);
    } else if (note.kind === 'announce') {
      hear(note.topic);
    } else {
      const instances = elsewhere.get(note.channel) ?? new Map<string, Map<string, string>>();
      elsewhere.set(note.channel, instances);
      const people = instances.get(note.from) ?? new Map<string, string>();
      instances.set(note.from, people);
      if (note.kind === 'join') people.set(note.userId, note.name);
      else people.delete(note.userId);
      if (people.size === 0) instances.delete(note.from);
      if (instances.size === 0) elsewhere.delete(note.channel);
      track(note.channel);
    }
  }

  const summary = (channel: string) => JSON.stringify([...everyone(channel)].sort());

  /**
   * Keeps this instance's rows fresh, drops stale ones, and reads who is
   * connected elsewhere. Where that differs from what was known, the people
   * on this instance are told, as a person arriving or leaving would have.
   */
  async function refresh() {
    const mine = [...here].flatMap(([channel, people]) =>
      [...people].map(([userId, { name }]) => ({ channel, userId, instanceId, name })),
    );
    if (mine.length > 0) {
      await db
        .insert(realtimePresence)
        .values(mine)
        .onConflictDoUpdate({
          target: presenceKey,
          set: { name: sql`excluded.name`, lastSeen: sql`now()` },
        });
    }
    const cutoff = sql`now() - ${`${expiryMs} milliseconds`}::interval`;
    await db.delete(realtimePresence).where(lt(realtimePresence.lastSeen, cutoff));
    const rows = await db
      .select()
      .from(realtimePresence)
      .where(and(ne(realtimePresence.instanceId, instanceId), gt(realtimePresence.lastSeen, cutoff)));

    const before = new Map([...elsewhere.keys()].map((channel) => [channel, summary(channel)]));
    elsewhere.clear();
    for (const row of rows) {
      const instances = elsewhere.get(row.channel) ?? new Map<string, Map<string, string>>();
      elsewhere.set(row.channel, instances);
      const people = instances.get(row.instanceId) ?? new Map<string, string>();
      instances.set(row.instanceId, people);
      people.set(row.userId, row.name);
    }
    for (const channel of new Set([...before.keys(), ...elsewhere.keys()])) {
      track(channel);
      if (before.get(channel) !== summary(channel)) deliver(channel, 'changed');
    }
  }

  const timer = setInterval(() => void quietly('refresh who is here', refresh), refreshMs);
  timer.unref();

  // The client reconnects by itself once it is listening. This covers the
  // database being down when the server starts.
  let listening = false;
  async function listen() {
    for (let attempt = 1; !closing; attempt++) {
      try {
        await client.listen(CHANNEL, onNotification, () => {
          // Hearing again after a gap: anything in it was missed, so everyone reloads.
          if (listening) {
            log('Real time is listening to PostgreSQL again.');
            for (const channel of handlers.keys()) deliver(channel, 'changed');
            void quietly('refresh who is here', refresh);
          }
          listening = true;
        });
        return;
      } catch (error) {
        if (closing) return;
        const seconds = backoffSeconds(attempt);
        log(`Real time could not listen to PostgreSQL. Trying again in ${seconds} s.`, error);
        await new Promise((resolve) => setTimeout(resolve, seconds * 1000).unref());
      }
    }
  }
  void listen().then(() => quietly('read who is here', refresh));

  return register({
    pubsub,
    presence,
    announce: (topic) => void notify({ from: instanceId, kind: 'announce', topic }),
    async close() {
      closing = true;
      clearInterval(timer);
      // Leaving cleanly, so nobody waits for the rows to go stale.
      await db
        .delete(realtimePresence)
        .where(eq(realtimePresence.instanceId, instanceId))
        .catch(() => {});
      await client.end({ timeout: 1 }).catch(() => {});
    },
  });
}
