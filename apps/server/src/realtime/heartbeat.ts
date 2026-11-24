// How often a meeting connection is pinged. A connection that has not answered
// by the next ping is dropped, so one that went silent leaves within two
// intervals (about 30 seconds).
export const HEARTBEAT_INTERVAL_MS = 15_000;

/** The close code for "service restart": the browser should reconnect, to a new instance. */
export const RESTART_CLOSE_CODE = 1012;

/** The parts of a WebSocket the heartbeat uses. */
export interface HeartbeatSocket {
  ping(): void;
  terminate(): void;
  /** Lets the browser know why it is being closed. Without it, the connection is cut. */
  close?(code?: number, reason?: string): void;
  on(event: 'pong' | 'close', listener: () => void): unknown;
}

// Every meeting connection open on this instance, so that they can all be
// told to go at once when the server stops.
const open = new Set<HeartbeatSocket>();

/**
 * Closes every meeting connection open on this instance, telling the browser
 * that the server is restarting so that it reconnects at once. Returns how many.
 */
export function closeAllSockets(code = RESTART_CLOSE_CODE, reason = 'Server restarting') {
  const sockets = [...open];
  for (const socket of sockets) {
    try {
      if (socket.close) socket.close(code, reason);
      else socket.terminate();
    } catch {
      socket.terminate();
    }
  }
  return sockets.length;
}

/**
 * Pings a connection on an interval and terminates it if it missed the last
 * pong. A phone that went to sleep or a link that broke halfway never closes
 * the connection by itself until TCP gives up, so without this the person
 * would stay listed as "here". Terminating fires the socket's usual `close`
 * event, which is what removes them from presence.
 */
export function keepAlive(socket: HeartbeatSocket, intervalMs = HEARTBEAT_INTERVAL_MS) {
  open.add(socket);
  let answered = true;
  socket.on('pong', () => {
    answered = true;
  });
  const timer = setInterval(() => {
    if (!answered) {
      socket.terminate();
      return;
    }
    answered = false;
    try {
      socket.ping();
    } catch {
      socket.terminate();
    }
  }, intervalMs);
  socket.on('close', () => {
    clearInterval(timer);
    open.delete(socket);
  });
}
