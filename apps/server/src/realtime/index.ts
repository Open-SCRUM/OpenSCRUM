import { InMemoryPresence, type Presence } from './presence.ts';
import { InMemoryPubSub, type PubSub } from './pubsub.ts';

/** Everything real time that the meetings share: messages, who is here, and announcements. */
export type Realtime = {
  pubsub: PubSub;
  presence: Presence;
  /** Tells the other server instances about a topic. Not this one: it knows. */
  announce(topic: string): void;
  /** Stops listening and removes what this instance put in shared storage. */
  close(): Promise<void>;
};

/** How the server instances share real-time state: REALTIME in config.ts. */
export type RealtimeMode = 'memory' | 'postgres';

// Announcements are for things other than a meeting that every instance has
// to hear about, such as the instance settings changing.
const handlers = new Map<string, Set<() => void>>();
const live = new Set<Realtime>();

/** What a single instance uses: everything stays in this process. */
export function createMemoryRealtime(): Realtime {
  return register({
    pubsub: new InMemoryPubSub(),
    presence: new InMemoryPresence(),
    announce: () => {},
    close: async () => {},
  });
}

/** Runs `handler` when another instance announces `topic`. */
export function onBroadcast(topic: string, handler: () => void): void {
  const set = handlers.get(topic) ?? new Set();
  handlers.set(topic, set);
  set.add(handler);
}

/** Tells every other server instance about `topic`. Do whatever it means for this one directly. */
export function broadcast(topic: string): void {
  for (const realtime of live) realtime.announce(topic);
}

/** For a Realtime to pass on what it heard from another instance. */
export function hear(topic: string): void {
  for (const handler of handlers.get(topic) ?? []) handler();
}

/** Makes `broadcast` reach the other instances through this Realtime until it closes. */
export function register(realtime: Realtime): Realtime {
  live.add(realtime);
  const close = realtime.close;
  realtime.close = async () => {
    live.delete(realtime);
    await close();
  };
  return realtime;
}
