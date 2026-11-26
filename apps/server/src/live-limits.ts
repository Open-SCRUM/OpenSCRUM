import type { FastifyRequest } from 'fastify';
import type { PubSub } from './realtime/pubsub.ts';

// Limits on the live meeting connections (the /ws/ routes), so that someone
// with a guest link, or a script, cannot flood a meeting. Every meeting type
// uses these, so they are all held to the same rules.

/**
 * The largest message a browser may send on a meeting connection. The pages
 * send nothing (everything they do goes through the HTTP API), so anything
 * bigger than a few KB is abuse, and the connection is closed with 1009.
 */
export const MAX_MESSAGE_BYTES = 4096;

/** How many connections one person (or guest) may have open to one meeting: tabs and devices. */
export const CONNECTIONS_PER_PERSON = 5;

/** How many meeting connections one address may have open on an instance. */
export const CONNECTIONS_PER_ADDRESS = 50;

/** The close code for a connection refused for being over a limit: "policy violation". */
export const TOO_MANY_CONNECTIONS_CLOSE_CODE = 1008;

/** How long joins and leaves are gathered before the people in the meeting reload once. */
export const PRESENCE_BATCH_MS = 100;

/** Counts open connections by key and refuses one that would go over a cap. */
export class ConnectionLimiter {
  private perPerson = new Map<string, number>();
  private perAddress = new Map<string, number>();
  private readonly personCap: number;
  private readonly addressCap: number;

  constructor(personCap = CONNECTIONS_PER_PERSON, addressCap = CONNECTIONS_PER_ADDRESS) {
    this.personCap = personCap;
    this.addressCap = addressCap;
  }

  /**
   * Counts a connection by `personId` to `channel` from `address`, and gives
   * back the function to call when it closes. Gives back null, counting
   * nothing, when either cap is already reached.
   */
  admit(channel: string, personId: string, address: string): (() => void) | null {
    const person = `${channel}\n${personId}`;
    if ((this.perPerson.get(person) ?? 0) >= this.personCap) return null;
    if ((this.perAddress.get(address) ?? 0) >= this.addressCap) return null;
    add(this.perPerson, person, 1);
    add(this.perAddress, address, 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      add(this.perPerson, person, -1);
      add(this.perAddress, address, -1);
    };
  }
}

function add(counts: Map<string, number>, key: string, by: number) {
  const count = (counts.get(key) ?? 0) + by;
  if (count > 0) counts.set(key, count);
  else counts.delete(key);
}

/**
 * The address a connection came from. Behind a proxy, such as Caddy in the
 * Docker setup, every connection comes from the proxy, which adds the address
 * it saw last in X-Forwarded-For (as for the error reports in errors.ts).
 */
export function clientAddress(request: FastifyRequest) {
  const forwarded = [request.headers['x-forwarded-for'] ?? []].flat().join(',');
  return forwarded.split(',').at(-1)?.trim() || request.ip || 'unknown';
}

/** The parts of a WebSocket the limits use. */
export interface LimitedSocket {
  close(code?: number, reason?: string): void;
  on(event: 'close', listener: () => void): unknown;
}

// The connections open on this instance. The caps are per instance: with
// several, each one counts its own.
const limiter = new ConnectionLimiter();

/**
 * Lets a new meeting connection in, or refuses it when the person, or the
 * address, already has as many open as allowed: it is then closed with
 * TOO_MANY_CONNECTIONS_CLOSE_CODE and false is given back, and the handler
 * should do nothing more with it. Otherwise it is counted until it closes.
 */
export function admitConnection(
  socket: LimitedSocket,
  request: FastifyRequest,
  channel: string,
  personId: string,
  limits = limiter,
): boolean {
  const release = limits.admit(channel, personId, clientAddress(request));
  if (!release) {
    // On the next turn, as the handlers do for a refused guest, so the
    // browser's end is listening by the time it is closed.
    setImmediate(() => socket.close(TOO_MANY_CONNECTIONS_CLOSE_CODE, 'Too many connections'));
    return false;
  }
  socket.on('close', release);
  return true;
}

// The channels with a reload waiting to go out, per PubSub (each app has its own).
const pending = new WeakMap<PubSub, Set<string>>();

/**
 * Tells everyone in a meeting that someone joined or left, so they reload.
 * Joins and leaves within PRESENCE_BATCH_MS of the first one are sent as one
 * "changed", so a burst of them costs each connection one reload rather than
 * one per join. The one message goes through `pubsub` as any other, so it
 * reaches the other instances too.
 */
export function presenceChanged(pubsub: PubSub, channel: string, delayMs = PRESENCE_BATCH_MS) {
  const channels = pending.get(pubsub) ?? new Set<string>();
  pending.set(pubsub, channels);
  if (channels.has(channel)) return;
  channels.add(channel);
  setTimeout(() => {
    channels.delete(channel);
    pubsub.publish(channel, 'changed');
  }, delayMs).unref();
}
