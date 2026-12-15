import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import {
  DEFAULT_OPENSCRUM_URL,
  normalizeBaseUrl,
  OPENSCRUM_WEBHOOK_EVENTS,
  OpenScrumError,
  signOpenScrumPayload,
  verifyOpenScrumSignature,
} from './client.ts';
import { OpenScrumApi } from './credentials/OpenScrumApi.credentials.ts';
import { OpenScrum } from './nodes/OpenScrum/OpenScrum.node.ts';
import { OpenScrumTrigger } from './nodes/OpenScrumTrigger/OpenScrumTrigger.node.ts';
import type {
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
  IWebhookFunctions,
  IWebhookResponse,
} from './types.ts';

const TOKEN = 'os_secret-n8n-test-token-do-not-leak';
const SECRET = 'whsec_test-signing-secret-123456';
const SESSION_ID = '0b6c1b5e-3c5a-4f0e-9d7e-2a1f6f1b9c11';
const RETRO_ID = '5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77';
const REFINEMENT_ID = '3a4b5c6d-7e8f-4a1b-9c2d-3e4f5a6b7c8d';
const TEAM_ID = '11111111-2222-4333-8444-555555555555';
const OWNER_ID = '9a2f4d3e-6b1c-4e8a-8f5d-7c3b2a1e0d99';

type RecordedRequest = {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: unknown;
};

type StubAnswer = { status: number; body?: unknown };

let seen: RecordedRequest[] = [];
let answer: (request: RecordedRequest) => StubAnswer = () => ({ status: 200, body: {} });
let server: ReturnType<typeof createServer>;
let baseUrl: string;

async function handleStub(request: IncomingMessage, response: ServerResponse) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  const entry: RecordedRequest = {
    method: request.method ?? '',
    url: request.url ?? '',
    headers: request.headers,
    body: raw ? (JSON.parse(raw) as unknown) : undefined,
  };
  seen.push(entry);
  const reply = answer(entry);
  response.writeHead(reply.status, reply.body === undefined ? {} : { 'content-type': 'application/json' });
  response.end(reply.body === undefined ? undefined : JSON.stringify(reply.body));
}

before(async () => {
  server = createServer((req, res) => void handleStub(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  seen = [];
  answer = () => ({ status: 200, body: {} });
});

function createExecuteContext(
  params: Record<string, unknown>,
  options: { baseUrl?: string; apiToken?: string; continueOnFail?: boolean; items?: INodeExecutionData[] } = {},
): IExecuteFunctions {
  const items = options.items ?? [{ json: {} }];
  return {
    getInputData: () => items,
    getNodeParameter: (name: string, _itemIndex: number, fallbackValue?: unknown) =>
      name in params ? params[name] : fallbackValue,
    getCredentials: async (type: string) => {
      assert.equal(type, 'openScrumApi');
      return {
        baseUrl: options.baseUrl ?? baseUrl,
        apiToken: options.apiToken ?? TOKEN,
      };
    },
    continueOnFail: () => Boolean(options.continueOnFail),
    getNode: () => ({ name: 'OpenSCRUM', type: 'n8n-nodes-openscrum.openScrum' }),
  };
}

function createWebhookContext(options: {
  params?: Record<string, unknown>;
  headers?: Record<string, string | string[] | undefined>;
  body: IDataObject;
  rawBody?: Buffer | string;
}) {
  let responseStatus = 200;
  let responseBody: unknown = undefined;
  const response: IWebhookResponse = {
    status(code: number) {
      responseStatus = code;
      return this;
    },
    json(payload: unknown) {
      responseBody = payload;
    },
    send(payload?: unknown) {
      responseBody = payload;
    },
  };

  const params = options.params ?? {};
  const headers = options.headers ?? {};

  const ctx: IWebhookFunctions = {
    getNodeParameter: (name: string, fallbackValue?: unknown) =>
      name in params ? params[name] : fallbackValue,
    getHeaderData: () => headers,
    getBodyData: () => options.body,
    getRequestObject: () => ({
      headers,
      body: options.body,
      ...(options.rawBody !== undefined ? { rawBody: options.rawBody } : {}),
    }),
    getResponseObject: () => response,
    helpers: {
      returnJsonArray: (items) =>
        (Array.isArray(items) ? items : [items]).map((item) => ({ json: item })),
    },
  };

  return {
    ctx,
    getStatus: () => responseStatus,
    getResponseBody: () => responseBody,
  };
}

describe('OpenScrumApi credentials', () => {
  test('defines default hosted URL, bearer auth header, and read-safe credential test', () => {
    const cred = new OpenScrumApi();
    assert.equal(cred.name, 'openScrumApi');
    const urlProp = cred.properties.find((p) => p.name === 'baseUrl');
    const tokenProp = cred.properties.find((p) => p.name === 'apiToken');
    assert.equal(urlProp?.default, DEFAULT_OPENSCRUM_URL);
    assert.equal(tokenProp?.typeOptions?.password, true);
    assert.equal(cred.authenticate.properties.headers?.Authorization, '=Bearer {{$credentials.apiToken}}');
    assert.equal(cred.test.request.method, 'GET');
    assert.equal(cred.test.request.url, '/api/planning/sessions');
  });

  test('validates self-hosted HTTPS URLs and rejects plain HTTP for non-localhost', () => {
    assert.equal(normalizeBaseUrl(), 'https://app.open-scrum.com');
    assert.equal(normalizeBaseUrl('https://scrum.example.com///'), 'https://scrum.example.com');
    assert.equal(normalizeBaseUrl('http://localhost:3000/'), 'http://localhost:3000');
    assert.throws(() => normalizeBaseUrl('http://scrum.example.com'), /must start with https/);
    assert.throws(() => normalizeBaseUrl('not-a-url'), /not a valid web address/);
  });
});

describe('OpenScrum action node', () => {
  const node = new OpenScrum();

  test('creates a planning session with optional team, cards, and title-only stories via bulk endpoint', async () => {
    answer = (req) =>
      req.url === '/api/planning/sessions' ? { status: 200, body: { id: SESSION_ID } } : { status: 204 };

    const ctx = createExecuteContext({
      resource: 'planningSession',
      operation: 'create',
      name: 'Sprint 43',
      teamId: TEAM_ID,
      cards: '1, 2, 3, 5, 8',
      stories: 'First story\nSecond story\n',
    });

    const [output] = await node.execute.call(ctx);
    assert.equal(output?.length, 1);
    assert.deepEqual(output?.[0]?.json, {
      id: SESSION_ID,
      name: 'Sprint 43',
      teamId: TEAM_ID,
      storiesAdded: 2,
      url: `${baseUrl}/planning/${SESSION_ID}`,
    });

    assert.equal(seen.length, 2);
    assert.equal(seen[0]?.method, 'POST');
    assert.equal(seen[0]?.url, '/api/planning/sessions');
    assert.equal(seen[0]?.headers.authorization, `Bearer ${TOKEN}`);
    assert.deepEqual(seen[0]?.body, {
      name: 'Sprint 43',
      teamId: TEAM_ID,
      cards: ['1', '2', '3', '5', '8'],
    });
    assert.equal(seen[1]?.method, 'POST');
    assert.equal(seen[1]?.url, `/api/planning/sessions/${SESSION_ID}/stories/bulk`);
    assert.deepEqual(seen[1]?.body, { titles: ['First story', 'Second story'] });
  });

  test('adds stories with descriptions sequentially via /stories endpoint', async () => {
    answer = () => ({ status: 204 });

    const ctx = createExecuteContext({
      resource: 'planningSession',
      operation: 'addStories',
      sessionId: SESSION_ID,
      stories: JSON.stringify([
        { title: 'Reset password', description: 'Allow email reset flow' },
        { title: 'Export PDF' },
      ]),
    });

    const [output] = await node.execute.call(ctx);
    assert.deepEqual(output?.[0]?.json, { sessionId: SESSION_ID, storiesAdded: 2 });
    assert.deepEqual(
      seen.map((entry) => [entry.method, entry.url, entry.body]),
      [
        [
          'POST',
          `/api/planning/sessions/${SESSION_ID}/stories`,
          { title: 'Reset password', description: 'Allow email reset flow' },
        ],
        ['POST', `/api/planning/sessions/${SESSION_ID}/stories`, { title: 'Export PDF' }],
      ],
    );
  });

  test('lists planning sessions, retrospectives, and refinements with filters', async () => {
    answer = (req) => ({ status: 200, body: [{ id: SESSION_ID, sourceUrl: req.url }] });

    const [planning] = await node.execute.call(
      createExecuteContext({ resource: 'planningSession', operation: 'list', archived: true, team: TEAM_ID }),
    );
    const [retros] = await node.execute.call(
      createExecuteContext({ resource: 'retrospective', operation: 'list', archived: false, team: 'mine' }),
    );
    const [refinements] = await node.execute.call(
      createExecuteContext({ resource: 'refinement', operation: 'list', archived: true, team: '' }),
    );

    assert.equal(planning?.[0]?.json.sourceUrl, `/api/planning/sessions?archived=true&team=${TEAM_ID}`);
    assert.equal(retros?.[0]?.json.sourceUrl, '/api/retrospectives?team=mine');
    assert.equal(refinements?.[0]?.json.sourceUrl, '/api/refinements?archived=true');
  });

  test('reads planning summary, refinement summary, retrospective summary, and retrospective action items without cards', async () => {
    answer = (req) => {
      if (req.url === `/api/planning/sessions/${SESSION_ID}/summary`) {
        return { status: 200, body: { name: 'Sprint 43', total: 13, rows: [] } };
      }
      if (req.url === `/api/refinements/${REFINEMENT_ID}/summary`) {
        return { status: 200, body: { name: 'Backlog Refinement', rows: [], text: 'Summary' } };
      }
      if (req.url === `/api/retrospectives/${RETRO_ID}/summary`) {
        return { status: 200, body: { name: 'Sprint 42 Retro', text: 'Retro text' } };
      }
      if (req.url === `/api/retrospectives/${RETRO_ID}`) {
        return {
          status: 200,
          body: {
            id: RETRO_ID,
            name: 'Sprint 42 Retro',
            phase: 'discuss',
            cards: [{ id: 'c1', text: 'Sensitive anonymous card' }],
            actions: [{ id: 'a1', title: 'Improve CI speed', done: false }],
            previous: { name: 'Sprint 41 Retro', actions: [] },
          },
        };
      }
      return { status: 404, body: { message: 'Not found' } };
    };

    const [planSummary] = await node.execute.call(
      createExecuteContext({ resource: 'planningSession', operation: 'getSummary', sessionId: SESSION_ID }),
    );
    assert.equal(planSummary?.[0]?.json.total, 13);

    const [refSummary] = await node.execute.call(
      createExecuteContext({ resource: 'refinement', operation: 'getSummary', refinementId: REFINEMENT_ID }),
    );
    assert.equal(refSummary?.[0]?.json.name, 'Backlog Refinement');

    const [retroSummary] = await node.execute.call(
      createExecuteContext({ resource: 'retrospective', operation: 'getSummary', retrospectiveId: RETRO_ID }),
    );
    assert.equal(retroSummary?.[0]?.json.text, 'Retro text');

    const [retroActions] = await node.execute.call(
      createExecuteContext({ resource: 'retrospective', operation: 'getActionItems', retrospectiveId: RETRO_ID }),
    );
    assert.equal(retroActions?.[0]?.json.name, 'Sprint 42 Retro');
    assert.equal('cards' in (retroActions?.[0]?.json ?? {}), false);
    assert.equal(JSON.stringify(retroActions).includes('Sensitive anonymous card'), false);
  });

  test('adds an action item with optional ownerId and dueOn date', async () => {
    answer = () => ({ status: 204 });

    const [output] = await node.execute.call(
      createExecuteContext({
        resource: 'retrospective',
        operation: 'addActionItem',
        retrospectiveId: RETRO_ID,
        title: 'Document deployment runbook',
        ownerId: OWNER_ID,
        dueOn: '2026-12-31',
      }),
    );

    assert.deepEqual(output?.[0]?.json, {
      added: true,
      retrospectiveId: RETRO_ID,
      title: 'Document deployment runbook',
      ownerId: OWNER_ID,
      dueOn: '2026-12-31',
    });
    assert.equal(seen[0]?.method, 'POST');
    assert.equal(seen[0]?.url, `/api/retrospectives/${RETRO_ID}/actions`);
    assert.deepEqual(seen[0]?.body, {
      title: 'Document deployment runbook',
      ownerId: OWNER_ID,
      dueOn: '2026-12-31',
    });
  });

  test('lists teams via GET /api/teams', async () => {
    answer = () => ({
      status: 200,
      body: { teams: [{ id: TEAM_ID, name: 'Platform', key: 'PLAT' }], defaultTeamId: TEAM_ID },
    });

    const [output] = await node.execute.call(createExecuteContext({ resource: 'team', operation: 'list' }));
    assert.equal(seen[0]?.url, '/api/teams');
    assert.deepEqual(output?.[0]?.json, { id: TEAM_ID, name: 'Platform', key: 'PLAT' });
  });

  test('validates UUIDs and dates before calling the server', async () => {
    await assert.rejects(
      () =>
        node.execute.call(
          createExecuteContext({
            resource: 'planningSession',
            operation: 'getSummary',
            sessionId: '../api-tokens',
          }),
        ),
      /valid OpenSCRUM UUID/,
    );
    await assert.rejects(
      () =>
        node.execute.call(
          createExecuteContext({
            resource: 'retrospective',
            operation: 'addActionItem',
            retrospectiveId: RETRO_ID,
            title: 'Test',
            dueOn: '2026-02-30',
          }),
        ),
      /valid calendar date/,
    );
    assert.equal(seen.length, 0);
  });

  test('redacts personal API token on errors and honours continueOnFail', async () => {
    answer = (req) => ({
      status: 403,
      body: { message: `This token can only read (${req.headers.authorization})` },
    });

    await assert.rejects(
      () =>
        node.execute.call(
          createExecuteContext({
            resource: 'planningSession',
            operation: 'create',
            name: 'Sprint 44',
          }),
        ),
      (err: unknown) => {
        assert.ok(err instanceof OpenScrumError);
        assert.equal(err.statusCode, 403);
        assert.equal(err.message.includes(TOKEN), false);
        assert.match(err.message, /\[token\]/);
        return true;
      },
    );

    const [continued] = await node.execute.call(
      createExecuteContext(
        { resource: 'planningSession', operation: 'create', name: 'Sprint 44' },
        { continueOnFail: true },
      ),
    );
    assert.equal(continued?.[0]?.json.statusCode, 403);
    assert.equal(String(continued?.[0]?.json.error).includes(TOKEN), false);
  });
});

describe('OpenScrumTrigger webhook node', () => {
  const trigger = new OpenScrumTrigger();

  test('exposes all 6 OpenSCRUM webhook events', () => {
    const eventsProp = trigger.description.properties.find((p) => p.name === 'events');
    const values = (eventsProp?.options ?? []).map((opt) => String(opt.value));
    assert.deepEqual(values, [...OPENSCRUM_WEBHOOK_EVENTS]);
  });

  test('verifies valid OpenSCRUM-Signature header and outputs clean payload', async () => {
    const payload = {
      id: '5f0c3c3e-8a6f-4d6e-9d2b-0c1d6b0f6a11',
      event: 'estimate.agreed',
      createdAt: '2026-12-15T10:00:00.000Z',
      organizationId: '7a1f2b34-5c6d-4e7f-8091-a2b3c4d5e6f7',
      data: {
        meeting: {
          id: SESSION_ID,
          type: 'planning',
          name: 'Sprint 43',
          teamId: TEAM_ID,
          url: `https://app.open-scrum.com/planning/${SESSION_ID}`,
        },
        story: { id: 'story-1', title: 'Add webhooks', key: 'OPE-37', url: null },
        estimate: '5',
      },
    };
    const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
    const signature = signOpenScrumPayload(SECRET, rawBody);

    const { ctx } = createWebhookContext({
      params: { events: ['estimate.agreed'], signingSecret: SECRET, toleranceSeconds: 300 },
      headers: {
        'openscrum-event': 'estimate.agreed',
        'openscrum-delivery': payload.id,
        'openscrum-signature': signature,
      },
      body: payload,
      rawBody,
    });

    const result = await trigger.webhook.call(ctx);
    assert.equal(result.noWebhookResponse, undefined);
    const item = result.workflowData?.[0]?.[0]?.json;
    assert.equal(item?.deliveryId, payload.id);
    assert.equal(item?.event, 'estimate.agreed');
    assert.equal(item?.signatureVerified, true);
    assert.equal(item?.estimate, '5');
  });

  test('rejects missing, invalid, and expired signatures with HTTP 401', async () => {
    const payload = {
      id: 'del-1',
      event: 'meeting.created',
      createdAt: '2026-12-15T10:00:00.000Z',
      data: { meeting: { id: SESSION_ID, type: 'planning', name: 'Sprint 43', teamId: null, url: 'https://app.open-scrum.com/planning/1' } },
    };
    const rawBody = JSON.stringify(payload);

    // Missing header
    const missing = createWebhookContext({
      params: { events: ['meeting.created'], signingSecret: SECRET, toleranceSeconds: 300 },
      headers: { 'openscrum-event': 'meeting.created' },
      body: payload,
      rawBody,
    });
    const missingRes = await trigger.webhook.call(missing.ctx);
    assert.equal(missingRes.noWebhookResponse, true);
    assert.equal(missing.getStatus(), 401);

    // Invalid digest
    const invalid = createWebhookContext({
      params: { events: ['meeting.created'], signingSecret: SECRET, toleranceSeconds: 300 },
      headers: {
        'openscrum-event': 'meeting.created',
        'openscrum-signature': signOpenScrumPayload('whsec_wrong', rawBody),
      },
      body: payload,
      rawBody,
    });
    const invalidRes = await trigger.webhook.call(invalid.ctx);
    assert.equal(invalidRes.noWebhookResponse, true);
    assert.equal(invalid.getStatus(), 401);

    // Expired timestamp
    const oldTimestamp = Math.floor(Date.now() / 1000) - 600;
    const expired = createWebhookContext({
      params: { events: ['meeting.created'], signingSecret: SECRET, toleranceSeconds: 300 },
      headers: {
        'openscrum-event': 'meeting.created',
        'openscrum-signature': signOpenScrumPayload(SECRET, rawBody, oldTimestamp),
      },
      body: payload,
      rawBody,
    });
    const expiredRes = await trigger.webhook.call(expired.ctx);
    assert.equal(expiredRes.noWebhookResponse, true);
    assert.equal(expired.getStatus(), 401);
  });

  test('filters out unsubscribed events and acknowledges webhook.test cleanly', async () => {
    const unsubscribed = createWebhookContext({
      params: { events: ['action_item.created'], signingSecret: '' },
      headers: { 'openscrum-event': 'meeting.archived' },
      body: { id: 'del-2', event: 'meeting.archived', createdAt: '2026-12-15T10:00:00.000Z', data: {} },
    });
    const ignored = await trigger.webhook.call(unsubscribed.ctx);
    assert.equal(ignored.workflowData, undefined);
    assert.deepEqual(ignored.webhookResponse, { received: true, ignored: true, event: 'meeting.archived' });

    const testDelivery = createWebhookContext({
      params: { events: ['meeting.created'], signingSecret: '', ignoreTestEvents: true },
      headers: { 'openscrum-event': 'webhook.test' },
      body: { id: 'del-test', event: 'webhook.test', createdAt: '2026-12-15T10:00:00.000Z', data: { message: 'Test' } },
    });
    const testResult = await trigger.webhook.call(testDelivery.ctx);
    assert.equal(testResult.workflowData, undefined);
    assert.deepEqual(testResult.webhookResponse, { received: true, test: true, signatureVerified: false });
  });

  test('verifyOpenScrumSignature checks timestamp replay window and digest', () => {
    const body = '{"ok":true}';
    const nowMs = 1_700_000_000_000;
    const sig = signOpenScrumPayload(SECRET, body, 1_700_000_000);
    assert.equal(verifyOpenScrumSignature(SECRET, sig, body, { nowMs, toleranceSeconds: 300 }).valid, true);
    assert.equal(verifyOpenScrumSignature(SECRET, sig, '{"ok":false}', { nowMs, toleranceSeconds: 300 }).valid, false);
    assert.equal(
      verifyOpenScrumSignature(SECRET, sig, body, { nowMs: nowMs + 301_000, toleranceSeconds: 300 }).valid,
      false,
    );
  });
});
