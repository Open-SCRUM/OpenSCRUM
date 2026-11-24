import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, test } from 'node:test';
import { keepAlive } from './realtime/heartbeat.ts';
import { InMemoryPresence } from './realtime/presence.ts';

// A stand-in for a WebSocket whose other end may have gone silent.
class FakeSocket extends EventEmitter {
  pings = 0;
  terminated = false;
  answers: boolean;
  constructor(answers: boolean) {
    super();
    this.answers = answers;
  }
  ping() {
    this.pings++;
    if (this.answers) this.emit('pong');
  }
  terminate() {
    this.terminated = true;
    this.emit('close');
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Joins presence the way the meeting handlers do: leaving when the socket closes.
function join(presence: InMemoryPresence, socket: FakeSocket, userId: string) {
  const leave = presence.join('meeting', { userId, name: userId });
  socket.on('close', leave);
}

describe('heartbeat', () => {
  test('drops a connection that stopped answering from presence', async () => {
    const presence = new InMemoryPresence();
    const alive = new FakeSocket(true);
    const dead = new FakeSocket(false);
    join(presence, alive, 'alive');
    join(presence, dead, 'dead');
    keepAlive(alive, 10);
    keepAlive(dead, 10);
    assert.equal(presence.list('meeting').length, 2);

    await wait(60);
    assert.equal(dead.terminated, true);
    assert.equal(alive.terminated, false);
    assert.deepEqual(
      presence.list('meeting').map((person) => person.userId),
      ['alive'],
    );
    alive.terminate();
  });

  test('stops pinging once the connection has closed', async () => {
    const socket = new FakeSocket(true);
    keepAlive(socket, 10);
    await wait(35);
    socket.emit('close');
    const pings = socket.pings;
    await wait(40);
    assert.equal(socket.pings, pings);
  });
});
