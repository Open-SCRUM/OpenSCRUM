import assert from 'node:assert/strict';
import http, { type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import type { ChatChannelView, ChatTestResult } from '@openscrum/shared';
import { asc, eq, isNotNull } from 'drizzle-orm';
import { teamChatChannels, webhookDeliveries } from './db/schema.ts';
import {
  activeOrganisation,
  createOrganisation,
  db,
  hosted,
  organisationWithMember,
  selfHosted,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing.ts';

// Test files reach the server only through the testing module, which switches to
// the test database first. Importing these statically would read the
// configuration before that.
const { buildApp } = await import('./app.ts');
const { createAuth } = await import('./auth.ts');
const { encrypt } = await import('./crypto.ts');
const { getOrgCrypto, isEncryptedJson, isEncryptedValue } = await import('./org-crypto.ts');
const { runAsyncMeetings } = await import('./async-meetings.ts');
const { runDeliveries, RETRY_DELAYS_MS } = await import('./webhooks.ts');
const { english, summaryTemplates } = await import('./i18n/index.ts');
const { chatBody, closingSoonMessage, endedMessage, parseChatUrl, slackBody, startedMessage, teamsBody } =
  await import('./chat-notifications.ts');

const SLACK = 'https://hooks.slack.com/services/T000/B000/abcdefghijklmnop';
const WORKFLOW =
  'https://prod-12.westeurope.logic.azure.com:443/workflows/0a1b2c/triggers/manual/paths/invoke?api-version=2016-06-01&sp=%2Ftriggers&sig=AbCd1234';
const POWER_PLATFORM =
  'https://default0a1b2c.0d.environment.api.powerplatform.com:443/powerautomate/automations/direct/workflows/0a1b2c/triggers/manual/paths/invoke?api-version=1&sig=AbCd1234';
const CONNECTOR = 'https://contoso.webhook.office.com/webhookb2/0a1b2c@0d1e2f/IncomingWebhook/abc/def';
const OLD_CONNECTOR = 'https://outlook.office.com/webhook/0a1b2c@0d1e2f/IncomingWebhook/abc/def';

const allOn = { started: true, closingSoon: true, ended: true };
const selfSending = { multiTenant: false, timeoutMs: 2000 };
const hostedSending = { multiTenant: true, timeoutMs: 2000 };
const HOUR_MS = 3_600_000;

const userIdOf = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json().user.id as string;

const makeTeam = async (call: Visitor, name = 'Web') =>
  (await call('POST', '/api/teams', { name })).json().id as string;

/** Connects a channel for the team as `call`, and checks it worked. */
async function connect(call: Visitor, team: string, body: object = {}) {
  const response = await call('PUT', `/api/teams/${team}/chat`, {
    provider: 'slack',
    url: SLACK,
    locale: 'en-GB',
    messages: allOn,
    ...body,
  });
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as ChatChannelView;
}

const channelRow = async (team: string) =>
  (await db.select().from(teamChatChannels).where(eq(teamChatChannels.teamId, team)))[0]!;

/** Points the team's channel at `url`, which the address checks would refuse, so that a test can receive what is sent. */
const pointAt = (team: string, url: string) =>
  db.update(teamChatChannels).set({ url: encrypt(url) }).where(eq(teamChatChannels.teamId, team));

/** The messages queued for the team's channel, oldest first (decrypted from their at-rest envelopes). */
async function messages(team: string) {
  const channel = await channelRow(team);
  const rows = await db
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.chatChannelId, channel.id))
    .orderBy(asc(webhookDeliveries.createdAt), asc(webhookDeliveries.id));
  const orgCrypto = await getOrgCrypto(channel.organizationId);
  return rows.map((row) => {
    assert.ok(isEncryptedJson(row.payload), 'chat delivery payload should be encrypted at rest');
    return { ...row, payload: orgCrypto.decryptJson<unknown>('webhook_deliveries.payload', row.payload) };
  });
}

/**
 * Makes everything waiting to be sent due now. The database's now(), which a
 * delivery is due from, has microseconds, and one queued a moment ago can
 * otherwise look a fraction early to the job.
 */
const makeDue = () =>
  db.execute(sql`update webhook_deliveries set next_attempt_at = now() - interval '1 second' where status = 'pending'`);

/** The text a Slack message shows: its header and section. */
const slackText = (payload: unknown) =>
  (payload as { blocks: { text: { text: string } }[] }).blocks.map((block) => block.text.text).join('\n');

/** A receiver on a port the system chooses, which answers with `status` and remembers what it got. */
async function receiver(status = 200) {
  const bodies: string[] = [];
  const server = http.createServer(async (request, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    bodies.push(Buffer.concat(chunks).toString('utf8'));
    response.writeHead(status).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    bodies,
    url: `http://localhost:${port}/hook`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Someone signed in to an organisation of their own in the hosted service. */
async function hostedOwner(email: string) {
  const call = visitor(hosted);
  await signUp(call, email);
  await createOrganisation(call, email.split('@')[0]!);
  assert.ok(await activeOrganisation(call));
  return call;
}

describe('the address of a channel', () => {
  test('is a Slack incoming webhook for Slack', async () => {
    assert.equal((await parseChatUrl('slack', SLACK, false)).href, SLACK);
    for (const wrong of [
      'http://hooks.slack.com/services/T000/B000/abc',
      'https://hooks.slack.com:8443/services/T000/B000/abc',
      'https://hooks.slack.com.example.com/services/T000/B000/abc',
      'https://example.com/services/T000/B000/abc',
      'https://hooks.slack.com/workflows/T000/abc',
      'https://user:secret@hooks.slack.com/services/T000/B000/abc',
      CONNECTOR,
      'not an address',
    ]) {
      await assert.rejects(parseChatUrl('slack', wrong, false), { statusCode: 400 }, wrong);
    }
  });

  test('is a Workflows or connector address for Teams', async () => {
    for (const right of [WORKFLOW, POWER_PLATFORM, CONNECTOR, OLD_CONNECTOR]) {
      assert.ok(await parseChatUrl('teams', right, false), right);
    }
    for (const wrong of [
      SLACK,
      'https://evil.example.com/workflows/0a1b2c/triggers/manual/paths/invoke',
      'https://logic.azure.com.example.com/workflows/0a1b2c',
      'https://contoso.webhook.office.com/elsewhere/0a1b2c',
      'http://contoso.webhook.office.com/webhookb2/0a1b2c',
    ]) {
      await assert.rejects(parseChatUrl('teams', wrong, false), { statusCode: 400 }, wrong);
    }
  });

  test('is stored encrypted and never shown again, only a hint of it', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner);
    const view = await connect(owner, team);
    assert.equal(view.urlHint, 'hooks.slack.com …mnop');
    assert.ok(!JSON.stringify(view).includes('abcdefghijklmnop'));

    const row = await channelRow(team);
    assert.ok(!row.url.includes('hooks.slack.com'), 'stored in the clear');
    assert.ok(isEncryptedValue(row.url), 'stored with org DEK');
    const orgCrypto = await getOrgCrypto(row.organizationId);
    assert.equal(orgCrypto.decryptSecret('team_chat_channels.url', row.url), SLACK);
    assert.deepEqual((await owner('GET', `/api/teams/${team}/chat`)).json(), view);
  });

  test('is kept when the settings are changed without it, and needed again for another provider', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner);
    await connect(owner, team);
    const changed = await connect(owner, team, { url: undefined, messages: { ...allOn, started: false } });
    assert.equal(changed.messages.started, false);
    const row = await channelRow(team);
    const orgCrypto = await getOrgCrypto(row.organizationId);
    assert.equal(orgCrypto.decryptSecret('team_chat_channels.url', row.url), SLACK);

    const without = await owner('PUT', `/api/teams/${team}/chat`, {
      provider: 'teams',
      locale: 'en-GB',
      messages: allOn,
    });
    assert.equal(without.statusCode, 400);

    // A message still waiting in Slack's format is not sent to Teams.
    await connect(owner, team, { url: undefined });
    await owner('POST', '/api/planning/sessions', { name: 'Sprint 12', teamId: team });
    assert.equal((await messages(team)).length, 1);
    assert.equal((await connect(owner, team, { provider: 'teams', url: WORKFLOW })).provider, 'teams');
    assert.deepEqual(await messages(team), []);
  });

  test('is checked against private addresses when a message is sent in the hosted service', async () => {
    const owner = await hostedOwner('host@example.com');
    const team = await makeTeam(owner);
    const target = await receiver();
    try {
      // Stored directly: connecting in the hosted service would look the Slack address up.
      await db.insert(teamChatChannels).values({
        teamId: team,
        organizationId: (await activeOrganisation(owner)) as string,
        provider: 'slack',
        url: encrypt(target.url),
        urlHint: 'localhost',
        locale: 'en-GB',
      });
      await owner('POST', '/api/planning/sessions', { name: 'Sprint 12', teamId: team });
      await makeDue();
      await runDeliveries(hostedSending);
      assert.equal(target.bodies.length, 0, 'sent to a private address');
      const [message] = await messages(team);
      assert.match(message!.error!, /not allowed/);
      assert.ok((await channelRow(team)).failingSince);
    } finally {
      await target.close();
    }
  });
});

describe('who manages a channel', () => {
  test('owners, admins and the team’s admins, and nobody else', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner);
    const body = { provider: 'slack', url: SLACK, locale: 'en-GB', messages: allOn };

    assert.equal((await member('GET', `/api/teams/${team}/chat`)).statusCode, 403);
    assert.equal((await member('PUT', `/api/teams/${team}/chat`, body)).statusCode, 403);
    assert.equal((await member('POST', `/api/teams/${team}/chat/test`)).statusCode, 403);
    assert.equal((await member('DELETE', `/api/teams/${team}/chat`)).statusCode, 403);

    await owner('PUT', `/api/teams/${team}/members/${await userIdOf(member)}`, { role: 'admin' });
    assert.equal((await member('PUT', `/api/teams/${team}/chat`, body)).statusCode, 200);
    assert.equal((await member('DELETE', `/api/teams/${team}/chat`)).statusCode, 204);
    assert.equal((await owner('GET', `/api/teams/${team}/chat`)).json(), null);
  });

  test('never another organisation’s team', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner);
    const stranger = await hostedOwner('stranger@example.com');
    assert.equal((await stranger('GET', `/api/teams/${team}/chat`)).statusCode, 400);
  });
});

describe('the test message', () => {
  test('is sent at once in the channel’s format, and says how it went', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner, 'Web');
    await connect(owner, team);
    const target = await receiver();
    try {
      await pointAt(team, target.url);
      const sent = await owner('POST', `/api/teams/${team}/chat/test`);
      assert.deepEqual(sent.json() as ChatTestResult, { delivered: true, error: null });
      const body = JSON.parse(target.bodies[0]!);
      assert.equal(body.blocks[0].type, 'header');
      assert.match(body.text, /test message from OpenSCRUM.*Web/);
    } finally {
      await target.close();
    }
  });

  test('that fails is tried once and does not mark the channel as failing', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner);
    await connect(owner, team);
    const target = await receiver(404);
    try {
      await pointAt(team, target.url);
      const sent = (await owner('POST', `/api/teams/${team}/chat/test`)).json() as ChatTestResult;
      assert.deepEqual(sent, { delivered: false, error: 'The receiver answered 404.' });
      assert.equal((await channelRow(team)).failingSince, null);
      const [message] = await messages(team);
      assert.equal(message!.status, 'failed');
    } finally {
      await target.close();
    }
  });

  test('is limited as webhook tests are, and counted with them', async () => {
    const app = await buildApp(
      createAuth({ multiTenant: false, limits: { rateLimits: true, webhookTests: 2 } }),
      { logger: false },
    );
    const target = await receiver();
    try {
      const { owner } = await organisationWithMember(app);
      const team = await makeTeam(owner);
      await connect(owner, team);
      await pointAt(team, target.url);
      const webhook = await owner('POST', '/api/webhooks', { url: target.url, events: ['meeting.created'] });
      assert.equal((await owner('POST', `/api/webhooks/${webhook.json().id}/test`)).statusCode, 200);
      assert.equal((await owner('POST', `/api/teams/${team}/chat/test`)).statusCode, 200);
      const refused = await owner('POST', `/api/teams/${team}/chat/test`);
      assert.equal(refused.statusCode, 429);
      assert.equal(
        refused.json().message,
        'Too many test deliveries for this organisation. Wait 10 minutes and try again.',
      );
      assert.equal(target.bodies.length, 2);
    } finally {
      await target.close();
      await app.close();
    }
  });

  test('needs a channel', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner);
    assert.equal((await owner('POST', `/api/teams/${team}/chat/test`)).statusCode, 404);
  });
});

describe('the messages', () => {
  const meeting = {
    id: '00000000-0000-4000-8000-000000000001',
    type: 'retrospective' as const,
    name: 'Sprint <12> & co',
    teamId: null,
    url: 'https://scrum.example.com/retrospectives/00000000-0000-4000-8000-000000000001',
  };

  test('are Block Kit for Slack, with people’s words escaped in mrkdwn', () => {
    const body = slackBody(endedMessage(meeting, 'archived', ['3 cards <b>'], english));
    assert.deepEqual(body, {
      // What notifications show is mrkdwn too; the header is plain text and stays as typed.
      text: 'Retrospective ended: Sprint &lt;12&gt; &amp; co',
      blocks: [
        {
          type: 'header',
          text: { type: 'plain_text', text: 'Retrospective ended: Sprint <12> & co', emoji: false },
        },
        { type: 'section', text: { type: 'mrkdwn', text: `3 cards &lt;b&gt;\n<${meeting.url}|See how it went>` } },
      ],
    });
  });

  test('never turn a name into a Slack mention or a disguised link', () => {
    for (const name of ['<!channel>', '<https://evil.example|Sign in again>']) {
      const body = slackBody(startedMessage({ ...meeting, name }, english));
      assert.ok(!body.text.includes('<'), body.text);
      assert.ok(!body.blocks[1]!.text.text.replace(`<${meeting.url}|Join the meeting>`, '').includes('<'));
    }
    assert.equal(
      slackBody(startedMessage({ ...meeting, name: '<!channel>' }, english)).text,
      'Retrospective started: &lt;!channel&gt;',
    );
  });

  test('are an Adaptive Card for Teams, in the message format Workflows and connectors take', () => {
    const body = teamsBody(startedMessage(meeting, english));
    assert.deepEqual(body, {
      type: 'message',
      attachments: [
        {
          contentType: 'application/vnd.microsoft.card.adaptive',
          contentUrl: null,
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
            type: 'AdaptiveCard',
            version: '1.4',
            body: [
              {
                type: 'TextBlock',
                text: 'Retrospective started: Sprint <12> & co',
                weight: 'Bolder',
                size: 'Medium',
                wrap: true,
              },
            ],
            actions: [{ type: 'Action.OpenUrl', title: 'Join the meeting', url: meeting.url }],
          },
        },
      ],
    });
  });

  test('are written in the channel’s language', () => {
    const endsAt = new Date('2026-11-26T14:00:00Z');
    const german = slackText(slackBody(closingSoonMessage(meeting, endsAt, summaryTemplates('de'))));
    assert.match(german, /Retrospektive endet bald/);
    assert.match(german, /Es endet um 14:00 UTC/);
    assert.match(german, /\|Mitmachen>/);
  });

  test('a meeting started in the team, with its type, name and a link to join', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner);
    await connect(owner, team);
    const started = await owner('POST', '/api/planning/sessions', { name: 'Sprint 12', teamId: team });
    const id = started.json().id as string;
    // Not for a meeting of the whole organisation, or of another team.
    await owner('POST', '/api/planning/sessions', { name: 'Everyone' });
    await owner('POST', '/api/planning/sessions', { name: 'Elsewhere', teamId: await makeTeam(owner, 'Data') });

    const queued = await messages(team);
    assert.equal(queued.length, 1);
    assert.equal(queued[0]!.event, 'meeting.created');
    assert.equal(queued[0]!.webhookId, null);
    const text = slackText(queued[0]!.payload);
    assert.match(text, /Planning poker started: Sprint 12/);
    assert.match(text, new RegExp(`/planning/${id}\\|Join the meeting>`));
  });

  test('a meeting ended, with a short summary and a link, as an Adaptive Card for Teams', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner);
    await connect(owner, team, { provider: 'teams', url: WORKFLOW });
    const id = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12', teamId: team })).json().id;
    for (const title of ['A', 'B']) await owner('POST', `/api/planning/sessions/${id}/stories`, { title });
    await owner('POST', `/api/planning/sessions/${id}/archive`);

    const ended = (await messages(team)).find((message) => message.event === 'meeting.archived');
    const card = (ended!.payload as ReturnType<typeof teamsBody>).attachments[0]!.content;
    assert.deepEqual(
      card.body.map((block) => block.text),
      ['Planning poker ended: Sprint 12', '0 of 2 stories estimated'],
    );
    assert.match(card.actions[0]!.url, new RegExp(`/planning/${id}$`));
  });

  test('each kind can be turned off', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner);
    await connect(owner, team, { messages: { started: false, closingSoon: true, ended: false } });
    const id = (await owner('POST', '/api/retrospectives', { name: 'Sprint 12', teamId: team })).json().id;
    await owner('POST', `/api/retrospectives/${id}/archive`);
    assert.deepEqual(await messages(team), []);

    await connect(owner, team, { url: undefined, messages: { started: true, closingSoon: true, ended: true } });
    await owner('POST', `/api/retrospectives/${id}/restore`);
    await owner('POST', `/api/retrospectives/${id}/archive`);
    const queued = await messages(team);
    assert.deepEqual(
      queued.map((message) => message.event),
      ['meeting.archived'],
    );
    assert.match(slackText(queued[0]!.payload), /0 cards, 0 action items/);
  });

  test('stop when the channel is disconnected, and the queued ones go with it', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner);
    await connect(owner, team);
    await owner('POST', '/api/planning/sessions', { name: 'Sprint 12', teamId: team });
    assert.equal((await owner('DELETE', `/api/teams/${team}/chat`)).statusCode, 204);
    await owner('POST', '/api/planning/sessions', { name: 'Sprint 13', teamId: team });
    const left = await db.select().from(webhookDeliveries).where(isNotNull(webhookDeliveries.chatChannelId));
    assert.deepEqual(left, []);
  });
});

describe('an async meeting closing soon', () => {
  /** Makes the meeting 23 hours old, with half an hour to go, as a day-long one would be. */
  const nearlyOver = (
    table: 'planning_sessions' | 'retrospectives' | 'health_checks' | 'refinements',
    id: string,
  ) =>
    db.execute(sql`
      update ${sql.identifier(table)}
      set created_at = now() - interval '23 hours', async_ends_at = now() + interval '30 minutes'
      where id = ${id}
    `);
  const closingSoon = async (team: string) =>
    (await messages(team)).filter((message) => message.event === 'meeting.closing_soon');

  test('is announced once, about an hour before the end', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner);
    await connect(owner, team);
    const id = (await owner('POST', '/api/retrospectives', { name: 'Sprint 12', teamId: team, async: {} })).json()
      .id as string;
    await runAsyncMeetings(undefined);
    assert.deepEqual(await closingSoon(team), [], 'announced a day ahead');

    await nearlyOver('retrospectives', id);
    await runAsyncMeetings(undefined);
    await runAsyncMeetings(undefined);
    const announced = await closingSoon(team);
    assert.equal(announced.length, 1);
    const text = slackText(announced[0]!.payload);
    assert.match(text, /Retrospective closing soon: Sprint 12/);
    assert.match(text, /It closes at \d\d:\d\d UTC/);
    assert.match(text, new RegExp(`/retrospectives/${id}\\|Take part>`));
  });

  test('is not announced for a meeting started with less time than that, or when turned off', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner);
    await connect(owner, team, { messages: { ...allOn, closingSoon: false } });
    const off = (await owner('POST', '/api/planning/sessions', { name: 'Off', teamId: team, async: {} })).json().id;
    await nearlyOver('planning_sessions', off);
    const endsAt = new Date(Date.now() + HOUR_MS / 2).toISOString();
    const short = await owner('POST', '/api/planning/sessions', { name: 'Short', teamId: team, async: { endsAt } });
    assert.equal(short.statusCode, 200, short.body);
    await runAsyncMeetings(undefined);
    assert.deepEqual(await closingSoon(team), [], 'announced while turned off');

    // Turned back on, the first one is announced after all, as it has not been yet; the short one never is.
    await connect(owner, team, { url: undefined, messages: allOn });
    await runAsyncMeetings(undefined);
    assert.deepEqual(
      (await closingSoon(team)).map((message) => slackText(message.payload).split('\n')[0]),
      ['Planning poker closing soon: Off'],
    );
  });

  test('is not announced for a meeting that is already revealed or archived', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner);
    await connect(owner, team);
    const archived = (await owner('POST', '/api/planning/sessions', { name: 'A', teamId: team, async: {} })).json().id;
    await owner('POST', `/api/planning/sessions/${archived}/archive`);
    await nearlyOver('planning_sessions', archived);
    const revealed = (await owner('POST', '/api/planning/sessions', { name: 'B', teamId: team, async: {} })).json().id;
    await nearlyOver('planning_sessions', revealed);
    await owner('POST', `/api/planning/sessions/${revealed}/mode`, { mode: 'live' });
    await runAsyncMeetings(undefined);
    assert.deepEqual(await closingSoon(team), []);
  });

  test('is followed by the meeting ended message when the end time comes', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner);
    await connect(owner, team);
    const id = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12', teamId: team, async: {} })).json()
      .id as string;
    await db.execute(sql`update planning_sessions set async_ends_at = now() - interval '1 minute' where id = ${id}`);
    await runAsyncMeetings(undefined);
    const revealed = (await messages(team)).filter((message) => message.event === 'meeting.revealed');
    assert.equal(revealed.length, 1);
    assert.match(slackText(revealed[0]!.payload), /Planning poker closed and revealed: Sprint 12/);
  });

  test('announces async health checks and refinement prep closing soon and revealed, skipping private health checks', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner);
    assert.equal((await owner('PUT', `/api/teams/${team}/members/${await userIdOf(owner)}`, {})).statusCode, 204);
    await connect(owner, team);

    const healthId = (
      await owner('POST', '/api/health-checks', { name: 'Q4 Health', teamId: team, async: {} })
    ).json().id as string;
    const privHealthId = (
      await owner('POST', '/api/health-checks', {
        name: 'Private Health',
        teamId: team,
        isPrivate: true,
        async: {},
      })
    ).json().id as string;
    const refinementId = (
      await owner('POST', '/api/refinements', { name: 'Sprint 15 Prep', teamId: team, async: {} })
    ).json().id as string;

    await nearlyOver('health_checks', healthId);
    await nearlyOver('health_checks', privHealthId);
    await nearlyOver('refinements', refinementId);
    await runAsyncMeetings(undefined);
    await runAsyncMeetings(undefined);

    const soon = await closingSoon(team);
    assert.equal(soon.length, 2);
    const soonTexts = soon.map((entry) => slackText(entry.payload));
    assert.ok(soonTexts.some((text) => text.includes('Health check closing soon: Q4 Health') && text.includes(`/health-checks/${healthId}|Take part>`)));
    assert.ok(soonTexts.some((text) => text.includes('Refinement closing soon: Sprint 15 Prep') && text.includes(`/refinement/${refinementId}|Take part>`)));
    assert.ok(!soonTexts.some((text) => text.includes('Private Health')));

    await db.execute(sql`update health_checks set async_ends_at = now() - interval '1 minute' where id in (${healthId}, ${privHealthId})`);
    await db.execute(sql`update refinements set async_ends_at = now() - interval '1 minute' where id = ${refinementId}`);
    await runAsyncMeetings(undefined);

    const revealed = (await messages(team)).filter((message) => message.event === 'meeting.revealed');
    assert.equal(revealed.length, 2);
    const revealedTexts = revealed.map((entry) => slackText(entry.payload));
    assert.ok(revealedTexts.some((text) => text.includes('Health check closed and revealed: Q4 Health')));
    assert.ok(revealedTexts.some((text) => text.includes('Refinement closed and revealed: Sprint 15 Prep')));
    assert.ok(!revealedTexts.some((text) => text.includes('Private Health')));
  });
});

describe('delivering the messages', () => {
  test('retries through the webhook queue, and shows the channel as failing until one gets through', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner);
    await connect(owner, team);
    let status = 500;
    const bodies: string[] = [];
    const server = http.createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      bodies.push(Buffer.concat(chunks).toString('utf8'));
      response.writeHead(status).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      await pointAt(team, `http://localhost:${(server.address() as AddressInfo).port}/hook`);
      await owner('POST', '/api/planning/sessions', { name: 'Sprint 12', teamId: team });

      await makeDue();
      await runDeliveries(selfSending);
      const [failed] = await messages(team);
      assert.equal(failed!.status, 'pending');
      assert.equal(failed!.attempts, 1);
      const wait = failed!.nextAttemptAt.getTime() - failed!.lastAttemptAt!.getTime();
      assert.equal(wait, RETRY_DELAYS_MS[0]);
      const shown = (await owner('GET', `/api/teams/${team}/chat`)).json() as ChatChannelView;
      assert.ok(shown.failingSince);
      assert.equal(shown.lastError, 'The receiver answered 500.');

      // Sent as it is, with no envelope or signature: Slack reads the body itself.
      const sent = JSON.parse(bodies[0]!);
      assert.deepEqual(Object.keys(sent), ['text', 'blocks']);

      status = 200;
      await makeDue();
      await runDeliveries(selfSending);
      const [delivered] = await messages(team);
      assert.equal(delivered!.status, 'delivered');
      const recovered = (await owner('GET', `/api/teams/${team}/chat`)).json() as ChatChannelView;
      assert.equal(recovered.failingSince, null);
      assert.equal(recovered.lastError, null);
      assert.equal(bodies.length, 2);
      assert.deepEqual(JSON.parse(bodies[1]!), sent);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('is in the format of the channel’s chat', () => {
    const message = { title: 'T', lines: ['L'], link: { label: 'Open', url: 'https://example.com' } };
    assert.ok('blocks' in chatBody('slack', message));
    assert.ok('attachments' in chatBody('teams', message));
  });
});
