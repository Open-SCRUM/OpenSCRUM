// Real-time messages go through this interface rather than straight between
// sockets, so the in-memory implementation can be swapped for Redis when the
// server needs to run as more than one instance.
export interface PubSub {
  publish(channel: string, message: string): void;
  subscribe(channel: string, handler: (message: string) => void): () => void;
}

export class InMemoryPubSub implements PubSub {
  private channels = new Map<string, Set<(message: string) => void>>();

  publish(channel: string, message: string): void {
    for (const handler of this.channels.get(channel) ?? []) handler(message);
  }

  subscribe(channel: string, handler: (message: string) => void): () => void {
    const handlers = this.channels.get(channel) ?? new Set();
    this.channels.set(channel, handlers);
    handlers.add(handler);
    return () => {
      handlers.delete(handler);
      if (handlers.size === 0) this.channels.delete(channel);
    };
  }
}
