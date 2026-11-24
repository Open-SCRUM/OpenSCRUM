import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { after, before, beforeEach, describe, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { OpenScrumClient, OpenScrumError, readConfig } from './client.ts';
import { createServer } from './server.ts';

const TOKEN = 'os_a-secret-token-that-must-never-be-shown';
const SESSION = '0b6c1b5e-3c5a-4f0e-9d7e-2a1f6f1b9c11';
const RETRO = '5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77';
const OWNER = '9a2f4d3e-6b1c-4e8a-8f5d-7c3b2a1e0d99';

type Seen = { method: string; url: string; headers: IncomingMessage['headers']; body: unknown };
type Answer = { status: number; body?: unknown };

/** A stand-in for OpenSCRUM: it records each request and answers as the test says. */
let seen: Seen[];
let answer: (request: Seen) => Answer;
let stub: ReturnType<typeof createHttpServer>;
let address: string;

const respond = async (request: IncomingMessage, response: ServerResponse) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString();
  const entry = {
    method: request.method ?? '',
    url: request.url ?? '',
    headers: request.headers,
    body: raw ? (JSON.parse(raw) as unknown) : undefined,
  };
  seen.push(entry);
  const { status, body } = answer(entry);
  response.writeHead(status, body === undefined ? {} : { 'content-type': 'application/json' });
  response.end(body === undefined ? undefined : JSON.stringify(body));
};

before(async () => {
  stub = createHttpServer((request, response) => void respond(request, response));
  // Inside Hangar, use a port of its own; anywhere else, any free one.
  const base = Number(process.env.HANGAR_PORT_BASE);
  await new Promise<void>((resolve) => stub.listen(base ? base + 1 : 0, '127.0.0.1', resolve));
  address = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
});

after(async () => {
  stub.closeAllConnections();
  await new Promise((resolve) => stub.close(resolve));
});

beforeEach(() => {
  seen = [];
  answer = () => ({ status: 200, body: {} });
});

/** Connects an MCP client to the server, in memory, the way an assistant would over stdio. */
async function connect(url = address) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer(new OpenScrumClient(url, TOKEN)).connect(serverSide);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientSide);
  return client;
}

/** Calls a tool and returns its text and whether it was an error. */
async function call(name: string, args: Record<string, unknown> = {}) {
  const client = await connect();
  const result = await client.callTool({ name, arguments: args });
  const [first] = result.content as { type: string; text: string }[];
  return { text: first?.text ?? '', isError: result.isError === true };
}

describe('the tools on offer', () => {
  test('lists every tool with a description', async () => {
    const { tools } = await (await connect()).listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      'add_stories',
      'create_action_item',
      'create_planning_session',
      'get_planning_session_summary',
      'get_retrospective_action_items',
      'list_planning_sessions',
      'list_refinement_meetings',
      'list_retrospectives',
    ]);
    for (const tool of tools) assert.ok(tool.description && tool.description.length > 20, tool.name);
  });

  test('marks the tools that change things, so assistants can ask first', async () => {
    const { tools } = await (await connect()).listTools();
    const changing = tools.filter((tool) => tool.annotations?.readOnlyHint === false).map((tool) => tool.name);
    assert.deepEqual(changing.sort(), ['add_stories', 'create_action_item', 'create_planning_session']);
  });
});

describe('reading', () => {
  test('lists planning sessions with the token in the header', async () => {
    answer = () => ({ status: 200, body: [{ id: SESSION, name: 'Sprint 42' }] });
    const result = await call('list_planning_sessions');
    assert.equal(result.isError, false);
    assert.match(result.text, /Sprint 42/);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.method, 'GET');
    assert.equal(seen[0]?.url, '/api/planning/sessions');
    assert.equal(seen[0]?.headers.authorization, `Bearer ${TOKEN}`);
  });

  test('asks for archived planning sessions', async () => {
    await call('list_planning_sessions', { archived: true });
    assert.equal(seen[0]?.url, '/api/planning/sessions?archived=true');
  });

  test('lists retrospectives', async () => {
    await call('list_retrospectives');
    assert.equal(seen[0]?.method, 'GET');
    assert.equal(seen[0]?.url, '/api/retrospectives');
  });

  test('lists refinement meetings, archived or not', async () => {
    await call('list_refinement_meetings');
    await call('list_refinement_meetings', { archived: true });
    assert.deepEqual(
      seen.map((entry) => entry.url),
      ['/api/refinements', '/api/refinements?archived=true'],
    );
  });

  test('reads a planning session’s summary', async () => {
    answer = () => ({ status: 200, body: { name: 'Sprint 42', total: 13 } });
    const result = await call('get_planning_session_summary', { sessionId: SESSION });
    assert.equal(seen[0]?.url, `/api/planning/sessions/${SESSION}/summary`);
    assert.deepEqual(JSON.parse(result.text), { name: 'Sprint 42', total: 13 });
  });

  test('reads only the action items from a retrospective, not its cards', async () => {
    answer = () => ({
      status: 200,
      body: {
        name: 'Sprint 41',
        phase: 'discuss',
        cards: [{ id: 'c1', text: 'Something private-ish' }],
        actions: [{ id: 'a1', title: 'Fix the build', done: false }],
        previous: { name: 'Sprint 40', actions: [{ id: 'a0', title: 'Write docs', done: false }] },
      },
    });
    const result = await call('get_retrospective_action_items', { retrospectiveId: RETRO });
    assert.equal(seen[0]?.url, `/api/retrospectives/${RETRO}`);
    const body = JSON.parse(result.text) as { actions: { title: string }[]; previous: { actions: unknown[] } };
    assert.equal(body.actions[0]?.title, 'Fix the build');
    assert.equal(body.previous.actions.length, 1);
    assert.doesNotMatch(result.text, /private-ish/);
  });

  test('refuses an id that is not an id, without calling OpenSCRUM', async () => {
    const result = await call('get_planning_session_summary', { sessionId: '../../api/api-tokens' });
    assert.equal(result.isError, true);
    assert.equal(seen.length, 0);
  });
});

describe('changing', () => {
  test('creates a planning session', async () => {
    answer = () => ({ status: 200, body: { id: SESSION } });
    const result = await call('create_planning_session', { name: 'Sprint 43', cards: ['1', '2', '3'] });
    assert.equal(result.isError, false);
    assert.match(result.text, new RegExp(SESSION));
    assert.equal(seen[0]?.method, 'POST');
    assert.equal(seen[0]?.url, '/api/planning/sessions');
    assert.equal(seen[0]?.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(seen[0]?.headers['content-type'], 'application/json');
    assert.deepEqual(seen[0]?.body, { name: 'Sprint 43', cards: ['1', '2', '3'] });
  });

  test('leaves the cards out when none are given', async () => {
    await call('create_planning_session', { name: 'Sprint 43' });
    assert.deepEqual(seen[0]?.body, { name: 'Sprint 43' });
  });

  test('adds stories one by one, in order', async () => {
    answer = () => ({ status: 204 });
    const result = await call('add_stories', {
      sessionId: SESSION,
      stories: [{ title: 'First', description: 'Details' }, { title: 'Second' }],
    });
    assert.equal(result.isError, false);
    assert.match(result.text, /Added 2 stories/);
    assert.deepEqual(
      seen.map((entry) => [entry.method, entry.url, entry.body]),
      [
        ['POST', `/api/planning/sessions/${SESSION}/stories`, { title: 'First', description: 'Details' }],
        ['POST', `/api/planning/sessions/${SESSION}/stories`, { title: 'Second' }],
      ],
    );
  });

  test('says how far it got when a later story fails', async () => {
    answer = (request) =>
      (request.body as { title: string }).title === 'Second'
        ? { status: 400, body: { message: 'The title is too long.' } }
        : { status: 204 };
    const result = await call('add_stories', {
      sessionId: SESSION,
      stories: [{ title: 'First' }, { title: 'Second' }],
    });
    assert.equal(result.isError, true);
    assert.match(result.text, /Added 1 of 2 stories/);
    assert.match(result.text, /too long/);
  });

  test('adds an action item, with an owner if given', async () => {
    answer = () => ({ status: 204 });
    const result = await call('create_action_item', { retrospectiveId: RETRO, title: 'Fix the build', ownerId: OWNER });
    assert.equal(result.isError, false);
    assert.equal(seen[0]?.method, 'POST');
    assert.equal(seen[0]?.url, `/api/retrospectives/${RETRO}/actions`);
    assert.deepEqual(seen[0]?.body, { title: 'Fix the build', ownerId: OWNER });
  });

  test('adds an action item with no owner', async () => {
    answer = () => ({ status: 204 });
    await call('create_action_item', { retrospectiveId: RETRO, title: 'Fix the build' });
    assert.deepEqual(seen[0]?.body, { title: 'Fix the build' });
  });
});

describe('errors', () => {
  const readOnlyMessage = 'This token can only read. Make one that can read and write to change things.';

  test('explains a token that cannot write', async () => {
    answer = () => ({ status: 403, body: { statusCode: 403, error: 'Forbidden', message: readOnlyMessage } });
    for (const [name, args] of [
      ['create_planning_session', { name: 'Sprint 43' }],
      ['add_stories', { sessionId: SESSION, stories: [{ title: 'First' }] }],
      ['create_action_item', { retrospectiveId: RETRO, title: 'Fix the build' }],
    ] as const) {
      const result = await call(name, args);
      assert.equal(result.isError, true, name);
      assert.equal(result.text, readOnlyMessage, name);
    }
  });

  test('explains something that is not found', async () => {
    answer = () => ({ status: 404, body: { message: 'Not found.' } });
    const result = await call('get_planning_session_summary', { sessionId: SESSION });
    assert.equal(result.isError, true);
    assert.match(result.text, /Not found/);
    assert.match(result.text, /token’s organisation/);
  });

  test('explains a token that is wrong, expired or revoked', async () => {
    answer = () => ({ status: 401, body: { message: 'Sign in first.' } });
    const result = await call('list_planning_sessions');
    assert.equal(result.isError, true);
    assert.match(result.text, /wrong, expired or revoked/);
    assert.match(result.text, /OPENSCRUM_TOKEN/);
  });

  test('explains the rate limit', async () => {
    answer = () => ({ status: 429, body: { message: 'Too many requests.' } });
    const result = await call('list_retrospectives');
    assert.equal(result.isError, true);
    assert.match(result.text, /600 requests a minute/);
  });

  test('passes on the reason OpenSCRUM gives for a bad request', async () => {
    answer = () => ({ status: 400, body: { message: 'Action items can only be added while discussing.' } });
    const result = await call('create_action_item', { retrospectiveId: RETRO, title: 'Fix the build' });
    assert.equal(result.isError, true);
    assert.match(result.text, /while discussing/);
  });

  test('says when OpenSCRUM cannot be reached', async () => {
    const client = await connect('http://127.0.0.1:1');
    const result = await client.callTool({ name: 'list_planning_sessions', arguments: {} });
    assert.equal(result.isError, true);
    assert.match((result.content as { text: string }[])[0]?.text ?? '', /Could not reach OpenSCRUM/);
  });

  test('never shows the token, whatever the failure', async () => {
    const statuses = [400, 401, 403, 404, 429, 500];
    for (const status of statuses) {
      // Even an answer that echoes the request back must not give the token away.
      answer = (request) => ({ status, body: { message: `Failed for ${request.headers.authorization}` } });
      const result = await call('list_planning_sessions');
      assert.equal(result.isError, true);
      assert.doesNotMatch(result.text, /os_a-secret/, String(status));
    }
  });
});

describe('the address', () => {
  test('copes with a trailing slash', async () => {
    const client = new OpenScrumClient(`${address}/`, TOKEN);
    await client.get('/api/retrospectives');
    assert.equal(seen[0]?.url, '/api/retrospectives');
  });
});

describe('the configuration', () => {
  test('needs an address', () => {
    assert.throws(() => readConfig({ OPENSCRUM_TOKEN: TOKEN }), /OPENSCRUM_URL is not set/);
  });

  test('needs a token, and says where to make one', () => {
    assert.throws(
      () => readConfig({ OPENSCRUM_URL: 'https://app.open-scrum.com' }),
      (error) => error instanceof OpenScrumError && /OPENSCRUM_TOKEN is not set/.test(error.message),
    );
  });

  test('refuses an address that is not one', () => {
    assert.throws(() => readConfig({ OPENSCRUM_URL: 'not a url', OPENSCRUM_TOKEN: TOKEN }), /not a web address/);
  });

  test('reads both', () => {
    assert.deepEqual(readConfig({ OPENSCRUM_URL: ' https://app.open-scrum.com ', OPENSCRUM_TOKEN: TOKEN }), {
      url: 'https://app.open-scrum.com',
      token: TOKEN,
    });
  });
});

describe('starting up', () => {
  test('stops with a clear message, and no secret, when the token is missing', () => {
    const entry = fileURLToPath(new URL('./index.ts', import.meta.url));
    const { status, stderr, stdout } = spawnSync(process.execPath, [entry], {
      env: { PATH: process.env.PATH ?? '', OPENSCRUM_URL: address },
      encoding: 'utf8',
    });
    assert.equal(status, 1);
    assert.match(stderr, /OPENSCRUM_TOKEN is not set/);
    // Standard output carries the protocol, so nothing else may be written to it.
    assert.equal(stdout, '');
  });
});
