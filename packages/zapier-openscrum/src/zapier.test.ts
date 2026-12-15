import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import {
  App,
  DEFAULT_OPENSCRUM_URL,
  normalizeBaseUrl,
  OPENSCRUM_WEBHOOK_EVENTS,
  signOpenScrumPayload,
  verifyOpenScrumSignature,
} from './index.ts';
import type { Bundle, HttpRequestOptions, HttpResponse, ZObject } from './types.ts';

const TOKEN = 'os_secret-zapier-test-token-do-not-leak';
const SECRET = 'whsec_zapier-signing-secret-7890';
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

class TestZapierError extends Error {
  readonly code: string | undefined;
  readonly status: number | undefined;

  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.name = 'ZapierError';
    this.code = code;
    this.status = status;
  }
}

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

/** Simulates zapier-platform-core's request execution including beforeRequest and afterResponse middlewares. */
function createZ<T = Record<string, unknown>>(bundle: Bundle<T>): ZObject {
  const baseBundle = bundle as unknown as Bundle;
  const z: ZObject = {
    console,
    errors: { Error: TestZapierError },
    async request<R = unknown>(initialOptions: HttpRequestOptions): Promise<HttpResponse<R>> {
      let options = initialOptions;
      for (const middleware of App.beforeRequest) {
        options = await middleware(options, z, baseBundle);
      }

      const url = new URL(options.url);
      if (options.params) {
        for (const [key, value] of Object.entries(options.params)) {
          url.searchParams.set(key, value);
        }
      }

      const payload = options.body !== undefined ? options.body : options.json;
      const response = await fetch(url, {
        method: options.method ?? 'GET',
        headers: options.headers,
        ...(payload !== undefined ? { body: typeof payload === 'string' ? payload : JSON.stringify(payload) } : {}),
      });

      const content = await response.text();
      const headers: Record<string, string | undefined> = {};
      response.headers.forEach((val, key) => {
        headers[key] = val;
      });

      let wrapped: HttpResponse<R> = {
        status: response.status,
        headers,
        content,
        json: (content ? JSON.parse(content) : null) as R,
        request: options,
      };

      for (const middleware of App.afterResponse) {
        wrapped = (await middleware(wrapped, z, baseBundle)) as HttpResponse<R>;
      }
      return wrapped;
    },
  };
  return z;
}

function makeBundle<T extends Record<string, unknown> = Record<string, unknown>>(
  inputData: T,
  overrides: Partial<Bundle<T>> = {},
): Bundle<T> {
  return {
    authData: { baseUrl, apiToken: TOKEN },
    inputData,
    ...overrides,
  };
}

describe('Zapier authentication and middleware', () => {
  test('defaults to hosted OpenSCRUM URL and verifies credentials via GET /api/planning/sessions', async () => {
    const urlField = App.authentication.fields.find((f) => f.key === 'baseUrl');
    const tokenField = App.authentication.fields.find((f) => f.key === 'apiToken');
    assert.equal(urlField?.default, DEFAULT_OPENSCRUM_URL);
    assert.equal(tokenField?.type, 'password');

    answer = () => ({ status: 200, body: [{ id: SESSION_ID, name: 'Sprint 43' }] });
    const bundle = makeBundle({});
    const result = await App.authentication.test(createZ(bundle), bundle);
    assert.deepEqual(result, { ok: true, baseUrl, planningSessionsCount: 1 });
    assert.equal(seen[0]?.method, 'GET');
    assert.equal(seen[0]?.url, '/api/planning/sessions');
    assert.equal(seen[0]?.headers.authorization, `Bearer ${TOKEN}`);
  });

  test('supports self-hosted HTTPS URLs and builds a clean connection label', () => {
    assert.equal(normalizeBaseUrl(), 'https://app.open-scrum.com');
    assert.equal(normalizeBaseUrl('https://scrum.acme.internal/'), 'https://scrum.acme.internal');
    assert.throws(() => normalizeBaseUrl('http://scrum.acme.internal'), /must start with https/);

    const labelFn = App.authentication.connectionLabel;
    assert.equal(typeof labelFn, 'function');
    if (typeof labelFn === 'function') {
      const label = labelFn(createZ(makeBundle({})), {
        authData: { baseUrl: 'https://scrum.acme.internal', apiToken: TOKEN },
        inputData: {},
      });
      assert.equal(label, 'OpenSCRUM (scrum.acme.internal)');
    }
  });

  test('translates HTTP errors clearly and never leaks the personal API token', async () => {
    const statuses = [401, 403, 404, 429, 500];
    for (const status of statuses) {
      answer = (req) => ({ status, body: { message: `Failure with ${req.headers.authorization}` } });
      const bundle = makeBundle({});
      await assert.rejects(
        () => App.authentication.test(createZ(bundle), bundle),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.equal(err.message.includes(TOKEN), false, `Token leaked on status ${status}`);
          return true;
        },
      );
    }
  });
});

describe('Zapier webhook triggers', () => {
  test('registers all 6 OpenSCRUM webhook events with samples and outputFields', () => {
    const triggerList = Object.values(App.triggers);
    assert.equal(triggerList.length, OPENSCRUM_WEBHOOK_EVENTS.length);
    const events = triggerList.map((trigger) => String(trigger.operation.sample.event));
    assert.deepEqual(events, [...OPENSCRUM_WEBHOOK_EVENTS]);

    for (const trigger of triggerList) {
      assert.equal(trigger.operation.type, 'hook');
      assert.ok(trigger.operation.sample.id, `${trigger.key} sample needs id`);
      assert.ok((trigger.operation.outputFields?.length ?? 0) >= 9, `${trigger.key} needs outputFields`);
      assert.match(trigger.display.directions ?? '', /Settings → Webhooks/);
    }
  });

  test('verifies HMAC-SHA-256 signature and flattens all 6 event payloads cleanly', async () => {
    const cases = [
      {
        triggerKey: 'meeting_created',
        event: 'meeting.created',
        data: { meeting: { id: SESSION_ID, type: 'planning', name: 'Sprint 43', teamId: TEAM_ID, url: 'https://app.open-scrum.com/planning/1' } },
        check: (record: Record<string, unknown>) => {
          assert.equal(record.meetingId, SESSION_ID);
          assert.equal(record.meetingType, 'planning');
          assert.equal(record.teamId, TEAM_ID);
        },
      },
      {
        triggerKey: 'meeting_archived',
        event: 'meeting.archived',
        data: { meeting: { id: RETRO_ID, type: 'retrospective', name: 'Sprint 42 Retro', teamId: null, url: 'https://app.open-scrum.com/retrospectives/1' } },
        check: (record: Record<string, unknown>) => {
          assert.equal(record.meetingId, RETRO_ID);
          assert.equal(record.meetingType, 'retrospective');
        },
      },
      {
        triggerKey: 'meeting_revealed',
        event: 'meeting.revealed',
        data: { meeting: { id: SESSION_ID, type: 'planning', name: 'Async Planning', teamId: null, url: 'https://app.open-scrum.com/planning/1' } },
        check: (record: Record<string, unknown>) => {
          assert.equal(record.event, 'meeting.revealed');
          assert.equal(record.meetingName, 'Async Planning');
        },
      },
      {
        triggerKey: 'estimate_agreed',
        event: 'estimate.agreed',
        data: {
          meeting: { id: SESSION_ID, type: 'planning', name: 'Sprint 43', teamId: null, url: 'https://app.open-scrum.com/planning/1' },
          story: { id: 'story-1', title: 'Add Zapier app', key: 'OPE-100', url: 'https://linear.app/issue/OPE-100' },
          estimate: '8',
        },
        check: (record: Record<string, unknown>) => {
          assert.equal(record.storyTitle, 'Add Zapier app');
          assert.equal(record.storyKey, 'OPE-100');
          assert.equal(record.estimate, '8');
        },
      },
      {
        triggerKey: 'action_item_created',
        event: 'action_item.created',
        data: {
          meeting: { id: RETRO_ID, type: 'health_check', name: 'Q4 Health Check', teamId: TEAM_ID, url: 'https://app.open-scrum.com/health-checks/1' },
          actionItem: { id: 'act-1', title: 'Rotate on-call', owner: { id: OWNER_ID, name: 'Sam' }, area: 'Teamwork' },
        },
        check: (record: Record<string, unknown>) => {
          assert.equal(record.actionItemTitle, 'Rotate on-call');
          assert.equal(record.ownerName, 'Sam');
          assert.equal(record.area, 'Teamwork');
        },
      },
      {
        triggerKey: 'refinement_outcome_recorded',
        event: 'refinement.outcome_recorded',
        data: {
          meeting: { id: REFINEMENT_ID, type: 'refinement', name: 'Backlog Refinement', teamId: null, url: 'https://app.open-scrum.com/refinement/1' },
          story: { id: 'story-2', title: 'Split billing flow', key: null, url: null },
          outcome: 'split',
          splitTitles: ['Invoice UI', 'Webhook handler'],
        },
        check: (record: Record<string, unknown>) => {
          assert.equal(record.outcome, 'split');
          assert.deepEqual(record.splitTitles, ['Invoice UI', 'Webhook handler']);
        },
      },
    ];

    for (const item of cases) {
      const trigger = App.triggers[item.triggerKey]!;
      const envelope = {
        id: `del-${item.triggerKey}`,
        event: item.event,
        createdAt: '2026-12-15T12:00:00.000Z',
        organizationId: 'org-1',
        data: item.data,
      };
      const rawContent = JSON.stringify(envelope);
      const signature = signOpenScrumPayload(SECRET, rawContent);

      const bundle = makeBundle(
        { signingSecret: SECRET },
        {
          cleanedRequest: envelope,
          rawRequest: {
            content: rawContent,
            headers: {
              'openscrum-event': item.event,
              'openscrum-delivery': envelope.id,
              'openscrum-signature': signature,
            },
          },
        },
      );

      const results = await trigger.operation.perform(createZ(bundle), bundle);
      assert.equal(results.length, 1, item.triggerKey);
      assert.equal(results[0]?.id, envelope.id);
      item.check(results[0]!);
    }
  });

  test('rejects invalid or missing webhook signature when signingSecret is set', async () => {
    const trigger = App.triggers.estimate_agreed!;
    const envelope = {
      id: 'del-bad',
      event: 'estimate.agreed',
      createdAt: '2026-12-15T12:00:00.000Z',
      data: {},
    };
    const rawContent = JSON.stringify(envelope);

    const invalidBundle = makeBundle(
      { signingSecret: SECRET },
      {
        cleanedRequest: envelope,
        rawRequest: {
          content: rawContent,
          headers: { 'openscrum-signature': signOpenScrumPayload('whsec_wrong', rawContent) },
        },
      },
    );
    assert.throws(() => trigger.operation.perform(createZ(invalidBundle), invalidBundle), /Invalid OpenSCRUM webhook signature/);

    const missingBundle = makeBundle(
      { signingSecret: SECRET },
      {
        cleanedRequest: envelope,
        rawRequest: { content: rawContent, headers: {} },
      },
    );
    assert.throws(() => trigger.operation.perform(createZ(missingBundle), missingBundle), /Missing OpenSCRUM-Signature/);
  });

  test('filters mismatched events, webhook.test deliveries, and meetingType filters', async () => {
    const trigger = App.triggers.meeting_created!;

    const testBundle = makeBundle(
      {},
      { cleanedRequest: { id: 't1', event: 'webhook.test', createdAt: '2026-12-15T00:00:00Z', data: {} } },
    );
    assert.deepEqual(await trigger.operation.perform(createZ(testBundle), testBundle), []);

    const wrongTypeBundle = makeBundle(
      { meetingType: 'retrospective' },
      {
        cleanedRequest: {
          id: 'm1',
          event: 'meeting.created',
          createdAt: '2026-12-15T00:00:00Z',
          data: { meeting: { id: SESSION_ID, type: 'planning', name: 'Sprint 43', teamId: null, url: 'https://app.open-scrum.com/planning/1' } },
        },
      },
    );
    assert.deepEqual(await trigger.operation.perform(createZ(wrongTypeBundle), wrongTypeBundle), []);

    const sampleList = await trigger.operation.performList?.(createZ(testBundle), testBundle);
    assert.equal(sampleList?.length, 1);
  });

  test('verifyOpenScrumSignature enforces replay tolerance', () => {
    const raw = '{"hello":"world"}';
    const ts = 1_700_000_000;
    const sig = signOpenScrumPayload(SECRET, raw, ts);
    assert.equal(verifyOpenScrumSignature(SECRET, sig, raw, { nowMs: ts * 1000, toleranceSeconds: 300 }).valid, true);
    assert.equal(
      verifyOpenScrumSignature(SECRET, sig, raw, { nowMs: (ts + 301) * 1000, toleranceSeconds: 300 }).valid,
      false,
    );
  });
});

describe('Zapier creates and searches', () => {
  test('creates a planning session with optional team, cards, and initial stories', async () => {
    answer = (req) =>
      req.url === '/api/planning/sessions' ? { status: 200, body: { id: SESSION_ID } } : { status: 204 };

    const bundle = makeBundle({
      name: 'Sprint 44 Planning',
      teamId: TEAM_ID,
      cards: '1, 2, 3, 5, 8',
      stories: 'Story A\nStory B',
    });

    const result = await App.creates.create_planning_session!.operation.perform(createZ(bundle), bundle);
    assert.deepEqual(result, {
      id: SESSION_ID,
      name: 'Sprint 44 Planning',
      teamId: TEAM_ID,
      storiesAdded: 2,
      url: `${baseUrl}/planning/${SESSION_ID}`,
    });
    assert.deepEqual(seen[0]?.body, {
      name: 'Sprint 44 Planning',
      teamId: TEAM_ID,
      cards: ['1', '2', '3', '5', '8'],
    });
    assert.equal(seen[1]?.url, `/api/planning/sessions/${SESSION_ID}/stories/bulk`);
    assert.deepEqual(seen[1]?.body, { titles: ['Story A', 'Story B'] });
  });

  test('adds stories with descriptions to an existing planning session', async () => {
    answer = () => ({ status: 204 });
    const bundle = makeBundle({
      sessionId: SESSION_ID,
      stories: JSON.stringify([{ title: 'OAuth flow', description: 'Support PKCE' }]),
    });

    const result = await App.creates.add_planning_stories!.operation.perform(createZ(bundle), bundle);
    assert.equal(result.storiesAdded, 1);
    assert.equal(seen[0]?.url, `/api/planning/sessions/${SESSION_ID}/stories`);
    assert.deepEqual(seen[0]?.body, { title: 'OAuth flow', description: 'Support PKCE' });
  });

  test('adds an action item with optional ownerId and dueOn date', async () => {
    answer = () => ({ status: 204 });
    const bundle = makeBundle({
      retrospectiveId: RETRO_ID,
      title: 'Add smoke tests',
      ownerId: OWNER_ID,
      dueOn: '2026-12-31',
    });

    const result = await App.creates.create_action_item!.operation.perform(createZ(bundle), bundle);
    assert.equal(result.added, true);
    assert.equal(seen[0]?.method, 'POST');
    assert.equal(seen[0]?.url, `/api/retrospectives/${RETRO_ID}/actions`);
    assert.deepEqual(seen[0]?.body, {
      title: 'Add smoke tests',
      ownerId: OWNER_ID,
      dueOn: '2026-12-31',
    });
  });

  test('searches planning sessions, retrospectives, and refinements with query filters', async () => {
    answer = (req) => ({
      status: 200,
      body: [
        { id: SESSION_ID, name: 'Sprint 44 Planning', reqUrl: req.url },
        { id: RETRO_ID, name: 'Backlog Cleanup', reqUrl: req.url },
      ],
    });

    const planningBundle = makeBundle({ archived: true, team: TEAM_ID, nameQuery: 'sprint 44' });
    const planning = await App.searches.find_planning_sessions!.operation.perform(createZ(planningBundle), planningBundle);
    assert.equal(planning.length, 1);
    assert.equal(planning[0]?.id, SESSION_ID);
    assert.equal(planning[0]?.reqUrl, `/api/planning/sessions?archived=true&team=${TEAM_ID}`);

    const retroBundle = makeBundle({ team: 'mine' });
    const retros = await App.searches.find_retrospectives!.operation.perform(createZ(retroBundle), retroBundle);
    assert.equal(retros.length, 2);
    assert.equal(retros[0]?.reqUrl, '/api/retrospectives?team=mine');

    const refBundle = makeBundle({ archived: true });
    const refs = await App.searches.find_refinements!.operation.perform(createZ(refBundle), refBundle);
    assert.equal(refs[0]?.reqUrl, '/api/refinements?archived=true');
  });

  test('gets meeting summaries for planning, retrospective, and refinement, plus retrospective action items without cards', async () => {
    answer = (req) => {
      if (req.url === `/api/planning/sessions/${SESSION_ID}/summary`) {
        return { status: 200, body: { name: 'Sprint 44', total: 21 } };
      }
      if (req.url === `/api/retrospectives/${RETRO_ID}/summary`) {
        return { status: 200, body: { name: 'Sprint 43 Retro', text: 'Summary text' } };
      }
      if (req.url === `/api/refinements/${REFINEMENT_ID}/summary`) {
        return { status: 200, body: { name: 'Refinement 12', rows: [], text: 'Refinement text' } };
      }
      if (req.url === `/api/retrospectives/${RETRO_ID}`) {
        return {
          status: 200,
          body: {
            id: RETRO_ID,
            name: 'Sprint 43 Retro',
            phase: 'discuss',
            cards: [{ id: 'c1', text: 'Private retro card' }],
            actions: [{ id: 'a1', title: 'Fix flakiness', done: false }],
            previous: null,
          },
        };
      }
      return { status: 404, body: { message: 'Not found' } };
    };

    const planBundle = makeBundle({ meetingType: 'planning' as const, meetingId: SESSION_ID });
    const [planSum] = await App.searches.get_meeting_summary!.operation.perform(createZ(planBundle), planBundle);
    assert.equal(planSum?.total, 21);

    const retroSumBundle = makeBundle({ meetingType: 'retrospective' as const, meetingId: RETRO_ID });
    const [retroSum] = await App.searches.get_meeting_summary!.operation.perform(createZ(retroSumBundle), retroSumBundle);
    assert.equal(retroSum?.text, 'Summary text');

    const refSumBundle = makeBundle({ meetingType: 'refinement' as const, meetingId: REFINEMENT_ID });
    const [refSum] = await App.searches.get_meeting_summary!.operation.perform(createZ(refSumBundle), refSumBundle);
    assert.equal(refSum?.name, 'Refinement 12');

    const actionsBundle = makeBundle({ retrospectiveId: RETRO_ID });
    const [actionsRes] = await App.searches.get_retrospective_action_items!.operation.perform(
      createZ(actionsBundle),
      actionsBundle,
    );
    assert.equal('cards' in (actionsRes ?? {}), false);
    assert.equal(JSON.stringify(actionsRes).includes('Private retro card'), false);
  });

  test('rejects malformed UUIDs and invalid due dates before sending HTTP requests', async () => {
    const badSessionBundle = makeBundle({ sessionId: 'not-a-uuid', stories: 'Story 1' });
    await assert.rejects(
      () => App.creates.add_planning_stories!.operation.perform(createZ(badSessionBundle), badSessionBundle),
      /valid OpenSCRUM UUID/,
    );

    const badDateBundle = makeBundle({ retrospectiveId: RETRO_ID, title: 'Fix', dueOn: '15-12-2026' });
    await assert.rejects(
      () => App.creates.create_action_item!.operation.perform(createZ(badDateBundle), badDateBundle),
      /YYYY-MM-DD/,
    );
    assert.equal(seen.length, 0);
  });
});
