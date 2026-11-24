export type Participant = { userId: string; name: string };

/** A channel someone is connected to: who, and since when someone has been. */
export type LiveChannel = { channel: string; participants: Participant[]; since: Date };

// Who is connected to a channel right now. Like PubSub, this sits behind an
// interface so the in-memory implementation can be swapped for Redis when the
// server needs to run as more than one instance.
export interface Presence {
  /** Records a connection. Call the returned function when it closes. */
  join(channel: string, participant: Participant): () => void;
  /** Everyone connected to the channel, once each however many tabs they have open. */
  list(channel: string): Participant[];
  /**
   * Every channel whose name starts with `prefix` that someone is connected
   * to, such as an organisation's meetings. `since` is when the channel last
   * went from nobody to somebody.
   */
  live(prefix: string): LiveChannel[];
}

export class InMemoryPresence implements Presence {
  private channels = new Map<string, { since: Date; connections: Set<Participant> }>();

  join(channel: string, participant: Participant): () => void {
    const entry = this.channels.get(channel) ?? { since: new Date(), connections: new Set() };
    this.channels.set(channel, entry);
    // A fresh object per connection, so two tabs of one person are two entries.
    const connection = { ...participant };
    entry.connections.add(connection);
    return () => {
      entry.connections.delete(connection);
      if (entry.connections.size === 0 && this.channels.get(channel) === entry) {
        this.channels.delete(channel);
      }
    };
  }

  list(channel: string): Participant[] {
    const people = new Map<string, Participant>();
    for (const connection of this.channels.get(channel)?.connections ?? []) {
      people.set(connection.userId, connection);
    }
    return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  live(prefix: string): LiveChannel[] {
    return [...this.channels]
      .filter(([channel]) => channel.startsWith(prefix))
      .map(([channel, { since }]) => ({ channel, participants: this.list(channel), since }));
  }
}
