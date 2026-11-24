// The people being kept online while run.sh deploys: one signed-in person with
// a live WebSocket connection to a planning session, and a loop of plain HTTP
// requests. Both go through Caddy, as a browser would.
//
//   SETUP_CODE=<code from the server's log> node client.mjs <address> <stop file> <report file>
//
// It runs until the stop file exists, then writes a report as JSON: how many
// requests there were, which failed, and when the WebSocket closed and how long
// it took to be back (open, and the first message after it).
import { existsSync, writeFileSync } from 'node:fs';

const [base, stopFile, reportFile] = process.argv.slice(2);
if (!base || !stopFile || !reportFile) {
  console.error('Usage: node client.mjs <address> <stop file> <report file>');
  process.exit(2);
}

const startedAt = Date.now();
const log = (message) => console.log(`[client +${((Date.now() - startedAt) / 1000).toFixed(1)}s] ${message}`);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Signs up the first person, creates an organisation and a planning session.
const cookies = new Map();
async function call(method, path, body) {
  const response = await fetch(base + path, {
    method,
    headers: {
      origin: base,
      cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      ...(body && { 'content-type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
  });
  for (const cookie of response.headers.getSetCookie()) {
    const [pair] = cookie.split(';');
    const at = pair.indexOf('=');
    cookies.set(pair.slice(0, at), pair.slice(at + 1));
  }
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${await response.text()}`);
  return response.json();
}

await call('POST', '/api/auth/sign-up/email', {
  name: 'Deploy Test',
  email: 'deploy-test@example.com',
  password: 'correct horse battery',
  // A new install asks the first person for the code in its log.
  setupCode: process.env.SETUP_CODE,
});
await call('POST', '/api/auth/organization/create', { name: 'Deploy Test', slug: 'deploy-test' });
const { id } = await call('POST', '/api/planning/sessions', { name: 'Kept online' });

// The WebSocket. It reconnects after the same wait as the web app
// (apps/web/src/lib/live-socket.ts): 0.1 to 0.8 s after a restart (close code
// 1012), and otherwise 0.5 to 1 s.
const sockets = [];
const reconnects = [];
let closedAt = 0;
let closeCode = 0;
let stopping = false;

function connect() {
  const socket = new WebSocket(`${base.replace(/^http/, 'ws')}/ws/planning/${id}`, {
    headers: { cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '), origin: base },
  });
  sockets.push(socket);
  let messaged = false;
  socket.addEventListener('message', () => {
    if (messaged) return;
    messaged = true;
    if (closedAt) {
      const ms = Date.now() - closedAt;
      reconnects.push({ code: closeCode, ms });
      log(`WebSocket back ${ms} ms after it closed (code ${closeCode})`);
      closedAt = 0;
    } else {
      log('WebSocket connected');
    }
  });
  socket.addEventListener('close', (event) => {
    if (stopping) return;
    if (!closedAt) {
      closedAt = Date.now();
      closeCode = event.code;
      log(`WebSocket closed (code ${event.code})`);
    }
    const [least, most] = event.code === 1012 ? [100, 800] : [500, 1000];
    setTimeout(connect, least + Math.random() * (most - least));
  });
  socket.addEventListener('error', () => {});
}
connect();

// The requests: the app's page and the health check, about twenty a second.
let requests = 0;
const failures = [];
const retried = [];
const paths = ['/api/health', '/'];

// A browser asks again, once, when a connection it had kept open turns out to
// be closed before anything came back, which is what happens to a request that
// meets Caddy closing idle connections as it reloads. So this does too, says so
// when it does, and counts the request as failed only if the second try fails.
async function get(path) {
  try {
    return await fetch(base + path, { signal: AbortSignal.timeout(5000) });
  } catch (error) {
    const reason = error.cause?.code ?? error.message;
    retried.push(`${path}: ${reason}`);
    log(`request to ${path} lost its connection (${reason}), asking again`);
    return await fetch(base + path, { signal: AbortSignal.timeout(5000) });
  }
}

while (!existsSync(stopFile)) {
  const path = paths[requests % paths.length];
  requests += 1;
  try {
    const response = await get(path);
    await response.arrayBuffer();
    if (!response.ok) {
      failures.push(`${path} answered ${response.status}`);
      log(`request failed: ${path} answered ${response.status}`);
    }
  } catch (error) {
    failures.push(`${path} failed: ${error.message}`);
    log(`request failed: ${path} ${error.message}`);
  }
  await wait(50);
}

stopping = true;
for (const socket of sockets) socket.close();
const report = { requests, failures, retried, reconnects, stillDisconnected: closedAt !== 0 };
writeFileSync(reportFile, JSON.stringify(report, null, 2));
log(`stopped after ${requests} requests, ${failures.length} failed (${retried.length} asked again), ${reconnects.length} WebSocket reconnects`);
process.exit(0);
