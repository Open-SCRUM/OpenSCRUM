import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { afterEach, before, describe, test } from 'node:test';
import type { ChatBotStatusView, ChatBotView, StandupState } from '@openscrum/shared';
import { eq } from 'drizzle-orm';
import type { ChatBotTransport, JwkWithKid, SlackApiResponse } from './chat-bots.ts';
import {
  healthChecks,
  planningSessions,
  refinements,
  retrospectives,
  standups,
  teamChatBots,
  users,
} from './db/schema.ts';
import {
  db,
  organisationWithMember,
  selfHosted,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing.ts';

const { buildApp } = await import('./app.ts');
const { createAuth } = await import('./auth.ts');
const { config } = await import('./config.ts');
const { loadInstanceSettings } = await import('./instance-settings.ts');
const { getOrgCrypto, isEncryptedValue } = await import('./org-crypto.ts');
const {
  parseBotCommand,
  runStandupPrompts,
  sendAsyncChatNudges,
  validateTeamsServiceUrl,
  verifySlackSignature,
  verifyTeamsJwt,
} = await import('./chat-bots.ts');

const SLACK_SECRET = 'slack-signing-secret-for-tests-123456';
const SLACK_TOKEN = 'xoxb-test-instance-bot-token-9876';
const TEAMS_APP_ID = '11111111-2222-3333-4444-555555555555';
const TEAMS_PASSWORD = 'teams-bot-password-secret-4321';
const TEAMS_SERVICE_URL = 'https://smba.trafficmanager.net/emea';

function signSlack(rawBody: string, secret = SLACK_SECRET, timestamp = Math.floor(Date.now() / 1000)) {
  const sig = `v0=${createHmac('sha256', secret).update(`v0:${timestamp}:${rawBody}`).digest('hex')}`;
  return { 'x-slack-signature': sig, 'x-slack-request-timestamp': String(timestamp) };
}

function makeRsaJwks(kid = 'key-1') {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...(publicKey.export({ format: 'jwk' }) as JwkWithKid), kid, use: 'sig', alg: 'RS256' };
  const signJwt = (
    payload: Record<string, unknown>,
    header: Record<string, unknown> = { alg: 'RS256', typ: 'JWT', kid },
  ) => {
    const h = Buffer.from(JSON.stringify(header)).toString('base64url');
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = cryptoSign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url');
    return `${h}.${p}.${sig}`;
  };
  return { jwk, signJwt };
}

const userIdOf = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json().user.id as string;

const makeTeam = async (call: Visitor, name = 'Web') =>
  (await call('POST', '/api/teams', { name })).json().id as string;

const addTeamMember = async (call: Visitor, teamId: string, userId: string, role: 'member' | 'admin' = 'member') => {
  const res = await call('PUT', `/api/teams/${teamId}/members/${userId}`, { role });
  assert.equal(res.statusCode, 204, res.body);
};

type RecordedCall =
  | { kind: 'slack'; token: string; method: string; body: Record<string, unknown> }
  | { kind: 'teams'; serviceUrl: string; method: string; path: string; body: unknown };

function createMockTransport({
  slackUsersById = {},
  slackUsersByEmail = {},
  failSlackDmFor = new Set<string>(),
  teamsMembers = {},
  failTeamsDmFor = new Set<string>(),
  teamsTokenValid = true,
}: {
  slackUsersById?: Record<string, { email: string; deleted?: boolean; is_bot?: boolean }>;
  slackUsersByEmail?: Record<string, string>;
  failSlackDmFor?: Set<string>;
  teamsMembers?: Record<string, { id: string; name: string; email: string }>;
  failTeamsDmFor?: Set<string>;
  teamsTokenValid?: boolean;
} = {}) {
  const calls: RecordedCall[] = [];
  let msgSeq = 1;

  const transport: ChatBotTransport = {
    async slackApi(token, method, body): Promise<SlackApiResponse> {
      calls.push({ kind: 'slack', token, method, body });
      if (method === 'users.info') {
        const entry = slackUsersById[String(body.user ?? '')];
        if (!entry) return { ok: false, error: 'user_not_found' };
        return {
          ok: true,
          user: {
            id: String(body.user),
            profile: { email: entry.email },
            deleted: entry.deleted ?? false,
            is_bot: entry.is_bot ?? false,
          },
        };
      }
      if (method === 'users.lookupByEmail') {
        const uid = slackUsersByEmail[String(body.email ?? '').toLowerCase()];
        return uid ? { ok: true, user: { id: uid } } : { ok: false, error: 'users_not_found' };
      }
      if (method === 'conversations.open') {
        const uid = String(body.users ?? '');
        if (failSlackDmFor.has(uid)) return { ok: false, error: 'cannot_dm_bot' };
        return { ok: true, channel: { id: `D_${uid}` } };
      }
      if (method === 'chat.postMessage' || method === 'chat.update') {
        return { ok: true, ts: (body.ts as string | undefined) ?? `1700000000.000${msgSeq++}` };
      }
      if (method === 'views.open' || method === 'chat.postEphemeral') {
        return { ok: true };
      }
      return { ok: true };
    },
    async teamsGetToken() {
      return 'mock-teams-access-token';
    },
    async teamsApi(serviceUrl, _token, method, path, body) {
      calls.push({ kind: 'teams', serviceUrl, method, path, body });
      if (method === 'GET' && path.endsWith('/members')) {
        return Object.values(teamsMembers);
      }
      if (method === 'GET' && path.includes('/members/')) {
        const memberId = decodeURIComponent(path.split('/members/')[1] ?? '');
        return teamsMembers[memberId] ?? {};
      }
      if (method === 'POST' && path === '/v3/conversations') {
        const targetId = (body as { members?: Array<{ id?: string }> })?.members?.[0]?.id ?? '';
        if (failTeamsDmFor.has(targetId)) throw new Error('Proactive 1:1 disabled');
        return { id: `dm_${targetId}` };
      }
      if (method === 'POST' && path.endsWith('/activities')) {
        return { id: `act_${msgSeq++}` };
      }
      return {};
    },
    async verifyTeamsToken() {
      return teamsTokenValid;
    },
  };
  return { transport, calls };
}

before(async () => {
  await db.execute(sql`delete from instance_settings`);
  await loadInstanceSettings();
});

afterEach(async () => {
  await db.execute(sql`delete from instance_settings`);
  await loadInstanceSettings();
  config.SLACK_SIGNING_SECRET = undefined;
  config.SLACK_BOT_TOKEN = undefined;
  config.TEAMS_BOT_APP_ID = undefined;
  config.TEAMS_BOT_APP_PASSWORD = undefined;
  config.TEAMS_BOT_TENANT_ID = undefined;
});

describe('Slack signature verification & replay protection', () => {
  test('accepts a valid HMAC-SHA256 signature within 5 minutes and rejects tampering or replays', () => {
    const now = 1_700_000_000;
    const rawBody = 'command=%2Fopenscrum&text=standup&channel_id=C123&user_id=U123';
    const valid = signSlack(rawBody, SLACK_SECRET, now);

    assert.equal(
      verifySlackSignature({
        rawBody,
        signature: valid['x-slack-signature'],
        timestamp: valid['x-slack-request-timestamp'],
        signingSecret: SLACK_SECRET,
        nowSeconds: now + 60,
      }),
      true,
    );

    // Tampered body
    assert.equal(
      verifySlackSignature({
        rawBody: `${rawBody}&extra=1`,
        signature: valid['x-slack-signature'],
        timestamp: valid['x-slack-request-timestamp'],
        signingSecret: SLACK_SECRET,
        nowSeconds: now,
      }),
      false,
    );

    // Wrong secret
    assert.equal(
      verifySlackSignature({
        rawBody,
        signature: valid['x-slack-signature'],
        timestamp: valid['x-slack-request-timestamp'],
        signingSecret: 'wrong-secret',
        nowSeconds: now,
      }),
      false,
    );

    // Replay older than 5 minutes (301s)
    assert.equal(
      verifySlackSignature({
        rawBody,
        signature: valid['x-slack-signature'],
        timestamp: valid['x-slack-request-timestamp'],
        signingSecret: SLACK_SECRET,
        nowSeconds: now + 301,
      }),
      false,
    );

    // Far future timestamp
    assert.equal(
      verifySlackSignature({
        rawBody,
        signature: valid['x-slack-signature'],
        timestamp: valid['x-slack-request-timestamp'],
        signingSecret: SLACK_SECRET,
        nowSeconds: now - 301,
      }),
      false,
    );

    // Non-numeric / missing headers
    assert.equal(
      verifySlackSignature({ rawBody, signature: undefined, timestamp: String(now), signingSecret: SLACK_SECRET, nowSeconds: now }),
      false,
    );
    assert.equal(
      verifySlackSignature({ rawBody, signature: valid['x-slack-signature'], timestamp: 'not-a-ts', signingSecret: SLACK_SECRET, nowSeconds: now }),
      false,
    );
  });
});

describe('Microsoft Teams Bot Framework JWT & serviceUrl verification', () => {
  test('verifies RS256 JWKS JWT strictly and rejects invalid claims, algorithms, expiry and tampering', async () => {
    const now = 1_700_000_000;
    const { jwk, signJwt } = makeRsaJwks('teams-key-1');
    const fetchJwks = async () => [jwk];

    const baseClaims = {
      iss: 'https://api.botframework.com',
      aud: TEAMS_APP_ID,
      nbf: now - 10,
      exp: now + 300,
      serviceurl: `${TEAMS_SERVICE_URL}/`,
    };

    const goodToken = signJwt(baseClaims);
    assert.equal(
      await verifyTeamsJwt(`Bearer ${goodToken}`, TEAMS_APP_ID, {
        serviceUrl: TEAMS_SERVICE_URL,
        nowSeconds: now,
        fetchJwks,
      }),
      true,
    );

    // Wrong audience
    assert.equal(
      await verifyTeamsJwt(`Bearer ${signJwt({ ...baseClaims, aud: 'other-app' })}`, TEAMS_APP_ID, {
        serviceUrl: TEAMS_SERVICE_URL,
        nowSeconds: now,
        fetchJwks,
      }),
      false,
    );

    // Wrong issuer
    assert.equal(
      await verifyTeamsJwt(`Bearer ${signJwt({ ...baseClaims, iss: 'https://evil.example' })}`, TEAMS_APP_ID, {
        serviceUrl: TEAMS_SERVICE_URL,
        nowSeconds: now,
        fetchJwks,
      }),
      false,
    );

    // Expired beyond clock skew
    assert.equal(
      await verifyTeamsJwt(`Bearer ${signJwt({ ...baseClaims, exp: now - 61 })}`, TEAMS_APP_ID, {
        serviceUrl: TEAMS_SERVICE_URL,
        nowSeconds: now,
        fetchJwks,
      }),
      false,
    );

    // Not valid yet
    assert.equal(
      await verifyTeamsJwt(`Bearer ${signJwt({ ...baseClaims, nbf: now + 120 })}`, TEAMS_APP_ID, {
        serviceUrl: TEAMS_SERVICE_URL,
        nowSeconds: now,
        fetchJwks,
      }),
      false,
    );

    // Mismatched serviceurl claim
    assert.equal(
      await verifyTeamsJwt(`Bearer ${goodToken}`, TEAMS_APP_ID, {
        serviceUrl: 'https://smba.trafficmanager.net/amer',
        nowSeconds: now,
        fetchJwks,
      }),
      false,
    );

    // Disallowed alg (none / HS256)
    const unsigned = `${Buffer.from(JSON.stringify({ alg: 'none', kid: 'teams-key-1' })).toString('base64url')}.${Buffer.from(JSON.stringify(baseClaims)).toString('base64url')}.`;
    assert.equal(await verifyTeamsJwt(`Bearer ${unsigned}`, TEAMS_APP_ID, { nowSeconds: now, fetchJwks }), false);

    // Tampered payload
    const [h, , s] = goodToken.split('.');
    const tampered = `${h}.${Buffer.from(JSON.stringify({ ...baseClaims, sub: 'injected' })).toString('base64url')}.${s}`;
    assert.equal(await verifyTeamsJwt(`Bearer ${tampered}`, TEAMS_APP_ID, { nowSeconds: now, fetchJwks }), false);

    // Unknown kid
    assert.equal(
      await verifyTeamsJwt(`Bearer ${signJwt(baseClaims, { alg: 'RS256', kid: 'unknown' })}`, TEAMS_APP_ID, {
        nowSeconds: now,
        fetchJwks,
      }),
      false,
    );
  });

  test('validateTeamsServiceUrl allows official Teams Connector HTTPS hosts and blocks SSRF/other hosts', async () => {
    assert.equal(
      await validateTeamsServiceUrl('https://smba.trafficmanager.net/emea/', false),
      'https://smba.trafficmanager.net/emea',
    );
    assert.equal(
      await validateTeamsServiceUrl('https://directline.botframework.com/', false),
      'https://directline.botframework.com',
    );
    for (const bad of [
      'http://smba.trafficmanager.net/emea/',
      'https://smba.trafficmanager.net:8443/emea/',
      'https://127.0.0.1/emea',
      'https://169.254.169.254/latest/meta-data',
      'https://evil.example.com/v3/conversations',
      'https://smba.trafficmanager.net.evil.example/emea',
      'https://user:pass@smba.trafficmanager.net/emea',
    ]) {
      await assert.rejects(validateTeamsServiceUrl(bad, false), { statusCode: 400 }, bad);
    }
  });
});

describe('command parser', () => {
  test('parses standup, start ceremonies (with aliases and optional name), help and Teams mentions', () => {
    assert.deepEqual(parseBotCommand('standup'), { kind: 'standup' });
    assert.deepEqual(parseBotCommand('<at>OpenSCRUM</at> /openscrum standup'), { kind: 'standup' });
    assert.deepEqual(parseBotCommand('start planning Sprint 42'), {
      kind: 'start',
      ceremony: 'planning',
      name: 'Sprint 42',
    });
    assert.deepEqual(parseBotCommand('start retro'), { kind: 'start', ceremony: 'retro' });
    assert.deepEqual(parseBotCommand('start refinement Backlog prep'), {
      kind: 'start',
      ceremony: 'refinement',
      name: 'Backlog prep',
    });
    assert.deepEqual(parseBotCommand('start health-check Q2 Check'), {
      kind: 'start',
      ceremony: 'health-check',
      name: 'Q2 Check',
    });
    assert.deepEqual(parseBotCommand('start standup Morning sync'), {
      kind: 'start',
      ceremony: 'standup',
      name: 'Morning sync',
    });
    assert.deepEqual(parseBotCommand(''), { kind: 'help' });
    assert.deepEqual(parseBotCommand('help'), { kind: 'help' });
    assert.deepEqual(parseBotCommand('start unknown'), { kind: 'unknown' });
  });
});

describe('team chat bot settings API & encryption', () => {
  test('only owners, admins and team admins can manage bot settings, and custom bot tokens are encrypted', async () => {
    config.SLACK_SIGNING_SECRET = SLACK_SECRET;
    config.SLACK_BOT_TOKEN = SLACK_TOKEN;

    const { owner, member } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner, 'Web');
    const memberUserId = await userIdOf(member);

    const payload = {
      provider: 'slack',
      channelId: 'C01234567',
      externalTeamId: 'T01234567',
      botToken: 'xoxb-custom-team-token-5555',
      locale: 'en-GB',
      standupPromptTime: '09:30',
      standupPromptTimeZone: 'Europe/Berlin',
      standupPromptWeekdaysOnly: true,
      standupPostSummary: true,
      asyncNudges: true,
    };

    assert.equal((await member('GET', `/api/teams/${team}/chat-bot`)).statusCode, 403);
    assert.equal((await member('PUT', `/api/teams/${team}/chat-bot`, payload)).statusCode, 403);
    assert.equal((await member('DELETE', `/api/teams/${team}/chat-bot`)).statusCode, 403);

    await addTeamMember(owner, team, memberUserId, 'admin');
    const saved = await member('PUT', `/api/teams/${team}/chat-bot`, payload);
    assert.equal(saved.statusCode, 200, saved.body);
    const view = saved.json() as ChatBotView;
    assert.equal(view.provider, 'slack');
    assert.equal(view.channelId, 'C01234567');
    assert.equal(view.hasCustomBotToken, true);
    assert.equal(view.botTokenHint, '…5555');
    assert.equal(view.configuredOnInstance, true);
    assert.ok(!saved.body.includes('xoxb-custom-team-token'), 'bot token must never be returned');

    const [row] = await db.select().from(teamChatBots).where(eq(teamChatBots.teamId, team));
    assert.ok(row?.botToken && isEncryptedValue(row.botToken), 'bot token must be encrypted with org DEK');
    const orgCrypto = await getOrgCrypto(row!.organizationId);
    assert.equal(orgCrypto.decryptSecret('team_chat_bots.bot_token', row!.botToken!), 'xoxb-custom-team-token-5555');

    // Duplicate channel on a second team is rejected with 409
    const otherTeam = await makeTeam(owner, 'Mobile');
    const dup = await owner('PUT', `/api/teams/${otherTeam}/chat-bot`, payload);
    assert.equal(dup.statusCode, 409);

    // Invalid timezone rejected
    const badTz = await owner('PUT', `/api/teams/${team}/chat-bot`, {
      ...payload,
      standupPromptTimeZone: 'Mars/Olympus',
    });
    assert.equal(badTz.statusCode, 400);

    // GET returns status + available providers + team standups
    const status = (await owner('GET', `/api/teams/${team}/chat-bot`)).json() as ChatBotStatusView;
    assert.equal(status.available.slack, true);
    assert.equal(status.available.teams, false);
    assert.equal(status.bot?.channelId, 'C01234567');

    // Delete works
    assert.equal((await member('DELETE', `/api/teams/${team}/chat-bot`)).statusCode, 204);
    assert.equal((await owner('GET', `/api/teams/${team}/chat-bot`)).json().bot, null);
  });
});

describe('Slack two-way bot: stand-ups, live WebSocket sync & quick ceremony commands', () => {
  test('verifies signatures, enforces verified-email team membership, syncs stand-up modal live & starts ceremonies', async () => {
    config.SLACK_SIGNING_SECRET = SLACK_SECRET;
    config.SLACK_BOT_TOKEN = SLACK_TOKEN;

    const mock = createMockTransport({
      slackUsersById: {
        U_OWNER: { email: 'owner@example.com' },
        U_MEMBER: { email: 'member@example.com' },
        U_OUTSIDER: { email: 'stranger@example.com' },
      },
    });
    const sentLinks: string[] = [];
    const app = await buildApp(
      createAuth({
        multiTenant: false,
        sendEmail: async (email) => {
          const url = email.text.match(/https?:\/\/\S+/)?.[0];
          if (url) sentLinks.push(new URL(url).pathname + new URL(url).search);
        },
      }),
      { logger: false, chatBotTransport: mock.transport },
    );
    try {
      // Sign up & verify owner, create organisation, invite member (left unverified initially!)
      const owner = visitor(app);
      assert.equal((await signUp(owner, 'owner@example.com')).statusCode, 200);
      assert.ok(sentLinks.length >= 1, 'verification email should be sent');
      assert.equal((await owner('GET', sentLinks.pop()!)).statusCode, 302);
      assert.equal(
        (await owner('POST', '/api/auth/sign-in/email', { email: 'owner@example.com', password: 'correct horse battery' }))
          .statusCode,
        200,
      );
      assert.equal(
        (await owner('POST', '/api/auth/organization/create', { name: 'Acme', slug: 'acme' })).statusCode,
        200,
      );
      const invitationId = (
        await owner('POST', '/api/auth/organization/invite-member', {
          email: 'member@example.com',
          role: 'member',
        })
      ).json().id as string;
      const member = visitor(app);
      assert.equal((await signUp(member, 'member@example.com', { invitationId })).statusCode, 200);
      assert.ok(sentLinks.length >= 1, 'member verification email should be sent');
      assert.equal((await member('GET', sentLinks.pop()!)).statusCode, 302);
      assert.equal(
        (await member('POST', '/api/auth/sign-in/email', { email: 'member@example.com', password: 'correct horse battery' }))
          .statusCode,
        200,
      );
      assert.equal((await member('POST', '/api/auth/organization/accept-invitation', { invitationId })).statusCode, 200);

      const ownerUserId = await userIdOf(owner);
      const memberUserId = await userIdOf(member);
      // Owner is verified; explicitly force member unverified to test strict verified-email enforcement!
      await db.update(users).set({ emailVerified: true }).where(eq(users.id, ownerUserId));
      await db.update(users).set({ emailVerified: false }).where(eq(users.id, memberUserId));

      const team = await makeTeam(owner, 'Platform');
      await addTeamMember(owner, team, ownerUserId, 'admin');
      await addTeamMember(owner, team, memberUserId, 'member');

      const standupId = (await owner('POST', '/api/standups', { name: 'Platform Daily', teamId: team })).json()
        .id as string;
      const connected = await owner('PUT', `/api/teams/${team}/chat-bot`, {
        provider: 'slack',
        channelId: 'C_PLATFORM',
        locale: 'en-GB',
        standupId,
        standupPostSummary: true,
        asyncNudges: true,
      });
      assert.equal(connected.statusCode, 200, connected.body);

      const postSlack = (path: string, form: Record<string, string>, sigSecret = SLACK_SECRET) => {
        const rawBody = new URLSearchParams(form).toString();
        return app.inject({
          method: 'POST',
          url: path,
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            ...signSlack(rawBody, sigSecret),
          },
          payload: rawBody,
        });
      };

      // 1. Invalid signature is rejected with 401
      const badSig = await postSlack('/api/chat-bots/slack/commands', {
        command: '/openscrum',
        text: 'standup',
        channel_id: 'C_PLATFORM',
        user_id: 'U_OWNER',
        trigger_id: 'trig-1',
      }, 'wrong-secret');
      assert.equal(badSig.statusCode, 401);

      // 2. Unverified email member is rejected cleanly (ephemeral)
      const unverifiedRes = await postSlack('/api/chat-bots/slack/commands', {
        command: '/openscrum',
        text: 'standup',
        channel_id: 'C_PLATFORM',
        user_id: 'U_MEMBER',
        trigger_id: 'trig-2',
      });
      assert.equal(unverifiedRes.statusCode, 200);
      assert.match(unverifiedRes.json().text, /could not be matched to a verified member/);

      // 3. Outsider is rejected
      const outsiderRes = await postSlack('/api/chat-bots/slack/commands', {
        command: '/openscrum',
        text: 'start planning Hack',
        channel_id: 'C_PLATFORM',
        user_id: 'U_OUTSIDER',
      });
      assert.equal(outsiderRes.statusCode, 200);
      assert.match(outsiderRes.json().text, /could not be matched/);

      // 4. Verified team member runs `/openscrum standup` -> opens Slack modal via views.open
      const openModal = await postSlack('/api/chat-bots/slack/commands', {
        command: '/openscrum',
        text: 'standup',
        channel_id: 'C_PLATFORM',
        user_id: 'U_OWNER',
        trigger_id: 'trig-owner-1',
      });
      assert.equal(openModal.statusCode, 200, openModal.body);
      const modalCall = mock.calls.find((c) => c.kind === 'slack' && c.method === 'views.open');
      assert.ok(modalCall && modalCall.kind === 'slack');
      const modalView = modalCall.body.view as { callback_id: string; private_metadata: string; blocks: unknown[] };
      assert.equal(modalView.callback_id, 'openscrum_standup_submit');
      assert.equal(modalView.blocks.length, 3);

      // 5. Connect a live WebSocket viewer to the stand-up, then submit the Slack modal!
      const ws = await owner.connect<StandupState>(`/ws/standups/${standupId}`);
      await ws.waitFor((state) => state.id === standupId);

      const emptySubmit = await postSlack('/api/chat-bots/slack/interactions', {
        payload: JSON.stringify({
          type: 'view_submission',
          user: { id: 'U_OWNER' },
          view: {
            callback_id: 'openscrum_standup_submit',
            private_metadata: modalView.private_metadata,
            state: { values: { q_0: { answer: { value: '   ' } } } },
          },
        }),
      });
      assert.equal(emptySubmit.statusCode, 200);
      assert.equal(emptySubmit.json().response_action, 'errors');

      const submitted = await postSlack('/api/chat-bots/slack/interactions', {
        payload: JSON.stringify({
          type: 'view_submission',
          user: { id: 'U_OWNER' },
          view: {
            callback_id: 'openscrum_standup_submit',
            private_metadata: modalView.private_metadata,
            state: {
              values: {
                q_0: { answer: { value: 'Finished OAuth PR' } },
                q_1: { answer: { value: 'Ship Slack bot' } },
                q_2: { answer: { value: 'None' } },
              },
            },
          },
        }),
      });
      assert.equal(submitted.statusCode, 200, submitted.body);
      assert.equal(submitted.json().response_action, 'clear');

      // Live WebSocket immediately receives the synced answers!
      const liveState = await ws.waitFor(
        (state) => state.people.find((p) => p.userId === ownerUserId)?.answers?.[0] === 'Finished OAuth PR',
      );
      assert.deepEqual(
        liveState.people.find((p) => p.userId === ownerUserId)?.answers,
        ['Finished OAuth PR', 'Ship Slack bot', 'None'],
      );
      ws.close();

      // Combined summary was posted to the channel
      const summaryPosts = mock.calls.filter((c) => c.kind === 'slack' && c.method === 'chat.postMessage');
      assert.equal(summaryPosts.length, 1);
      assert.match(JSON.stringify(summaryPosts[0]!.body), /Finished OAuth PR/);

      // Second team member (now verified) submits -> summary is updated in-place via chat.update!
      await db.update(users).set({ emailVerified: true }).where(eq(users.id, memberUserId));
      const secondSubmit = await postSlack('/api/chat-bots/slack/interactions', {
        payload: JSON.stringify({
          type: 'view_submission',
          user: { id: 'U_MEMBER' },
          view: {
            callback_id: 'openscrum_standup_submit',
            private_metadata: modalView.private_metadata,
            state: {
              values: {
                q_0: { answer: { value: 'Reviewed PRs' } },
                q_1: { answer: { value: 'Testing Teams card' } },
              },
            },
          },
        }),
      });
      assert.equal(secondSubmit.statusCode, 200);
      const summaryUpdates = mock.calls.filter((c) => c.kind === 'slack' && c.method === 'chat.update');
      assert.equal(summaryUpdates.length, 1);
      const updatedBody = JSON.stringify(summaryUpdates[0]!.body);
      assert.match(updatedBody, /Finished OAuth PR/);
      assert.match(updatedBody, /Testing Teams card/);

      // 6. Quick ceremony commands: start all 5 meeting kinds and verify join links & DB rows
      for (const [cmd, expectedPath, table] of [
        ['start planning Sprint 99', '/planning/', planningSessions],
        ['start retro Sprint 99 Retro', '/retrospectives/', retrospectives],
        ['start refinement Backlog', '/refinement/', refinements],
        ['start standup Extra Sync', '/standups/', standups],
        ['start health-check Q4 Pulse', '/health-checks/', healthChecks],
      ] as const) {
        const res = await postSlack('/api/chat-bots/slack/commands', {
          command: '/openscrum',
          text: cmd,
          channel_id: 'C_PLATFORM',
          user_id: 'U_OWNER',
        });
        assert.equal(res.statusCode, 200, `${cmd}: ${res.body}`);
        const json = res.json();
        assert.equal(json.response_type, 'in_channel');
        assert.ok(JSON.stringify(json).includes(expectedPath), `${cmd} missing ${expectedPath}`);
        const rows = await db.select({ id: table.id }).from(table);
        assert.ok(rows.length >= 1, `${cmd} created no row`);
      }
    } finally {
      await app.close();
    }
  });
});

describe('Microsoft Teams two-way bot: Adaptive Cards, commands & JWT rejection', () => {
  test('rejects invalid JWT, serves stand-up Adaptive Card, syncs submissions live & launches ceremonies', async () => {
    config.TEAMS_BOT_APP_ID = TEAMS_APP_ID;
    config.TEAMS_BOT_APP_PASSWORD = TEAMS_PASSWORD;

    const mock = createMockTransport({
      teamsMembers: {
        '29:owner': { id: '29:owner', name: 'Owner', email: 'owner@example.com' },
        '29:member': { id: '29:member', name: 'Member', email: 'member@example.com' },
      },
      teamsTokenValid: true,
    });
    const app = await buildApp(createAuth({ multiTenant: false }), {
      logger: false,
      chatBotTransport: mock.transport,
    });
    const rejectingApp = await buildApp(createAuth({ multiTenant: false }), {
      logger: false,
      chatBotTransport: createMockTransport({ teamsTokenValid: false }).transport,
    });

    try {
      const { owner } = await organisationWithMember(app);
      const ownerUserId = await userIdOf(owner);
      const team = await makeTeam(owner, 'Core');
      await addTeamMember(owner, team, ownerUserId, 'admin');
      const standupId = (await owner('POST', '/api/standups', { name: 'Core Stand-up', teamId: team })).json()
        .id as string;

      assert.equal(
        (
          await owner('PUT', `/api/teams/${team}/chat-bot`, {
            provider: 'teams',
            channelId: '19:core-channel@thread.tacv2',
            locale: 'en-GB',
            standupId,
            standupPostSummary: true,
            asyncNudges: true,
          })
        ).statusCode,
        200,
      );

      // 1. Invalid Bot Framework JWT returns 401
      const rejected = await rejectingApp.inject({
        method: 'POST',
        url: '/api/chat-bots/teams/messages',
        headers: { authorization: 'Bearer bad.jwt.token' },
        payload: {
          type: 'message',
          serviceUrl: TEAMS_SERVICE_URL,
          conversation: { id: '19:core-channel@thread.tacv2' },
          from: { id: '29:owner' },
          text: '/openscrum standup',
        },
      });
      assert.equal(rejected.statusCode, 401);

      // 2. Mentioning bot with standup returns Adaptive Card and auto-captures serviceUrl & tenantId
      const cardReq = await app.inject({
        method: 'POST',
        url: '/api/chat-bots/teams/messages',
        headers: { authorization: 'Bearer valid-mock' },
        payload: {
          type: 'message',
          id: 'msg-1',
          serviceUrl: `${TEAMS_SERVICE_URL}/`,
          conversation: { id: '19:core-channel@thread.tacv2;messageid=999', tenantId: 'tenant-abc' },
          channelData: { channel: { id: '19:core-channel@thread.tacv2' }, tenant: { id: 'tenant-abc' } },
          from: { id: '29:owner', name: 'Owner' },
          text: '<at>OpenSCRUM</at> standup',
        },
      });
      assert.equal(cardReq.statusCode, 200, cardReq.body);

      const [updatedBot] = await db.select().from(teamChatBots).where(eq(teamChatBots.teamId, team));
      assert.equal(updatedBot?.serviceUrl, TEAMS_SERVICE_URL);
      assert.equal(updatedBot?.externalTeamId, 'tenant-abc');

      const cardPost = mock.calls.find((c) => c.kind === 'teams' && c.method === 'POST');
      assert.ok(cardPost && cardPost.kind === 'teams');
      assert.match(JSON.stringify(cardPost.body), /AdaptiveCard/);
      assert.match(JSON.stringify(cardPost.body), /standup_submit/);

      // 3. Submitting Adaptive Card syncs into OpenSCRUM stand-up live + posts combined summary
      const ws = await owner.connect<StandupState>(`/ws/standups/${standupId}`);
      await ws.waitFor((state) => state.id === standupId);

      const submitRes = await app.inject({
        method: 'POST',
        url: '/api/chat-bots/teams/messages',
        headers: { authorization: 'Bearer valid-mock' },
        payload: {
          type: 'message',
          id: 'msg-2',
          serviceUrl: TEAMS_SERVICE_URL,
          conversation: { id: '19:core-channel@thread.tacv2' },
          from: { id: '29:owner', name: 'Owner' },
          value: {
            openscrumAction: 'standup_submit',
            q_0: 'Built Teams connector',
            q_1: 'Demo to team',
            q_2: 'Waiting on DNS',
          },
        },
      });
      assert.equal(submitRes.statusCode, 200, submitRes.body);

      const synced = await ws.waitFor(
        (state) => state.people.find((p) => p.userId === ownerUserId)?.answers?.[0] === 'Built Teams connector',
      );
      assert.deepEqual(synced.people.find((p) => p.userId === ownerUserId)?.answers, [
        'Built Teams connector',
        'Demo to team',
        'Waiting on DNS',
      ]);
      ws.close();

      assert.ok(
        mock.calls.some(
          (c) => c.kind === 'teams' && c.method === 'POST' && JSON.stringify(c.body).includes('Built Teams connector'),
        ),
        'combined summary Adaptive Card should be posted to channel',
      );

      // 4. Starting a ceremony from Teams posts the join link Adaptive Card
      const startRes = await app.inject({
        method: 'POST',
        url: '/api/chat-bots/teams/messages',
        headers: { authorization: 'Bearer valid-mock' },
        payload: {
          type: 'message',
          id: 'msg-3',
          serviceUrl: TEAMS_SERVICE_URL,
          conversation: { id: '19:core-channel@thread.tacv2' },
          from: { id: '29:owner', name: 'Owner' },
          text: '<at>OpenSCRUM</at> start retro Teams Retro',
        },
      });
      assert.equal(startRes.statusCode, 200, startRes.body);
      assert.ok(
        mock.calls.some(
          (c) => c.kind === 'teams' && c.method === 'POST' && JSON.stringify(c.body).includes('/retrospectives/'),
        ),
      );
    } finally {
      await app.close();
      await rejectingApp.close();
    }
  });
});

describe('scheduled daily stand-up prompts', () => {
  test('posts once per day at configured local time/timezone, skips weekends and never double-posts', async () => {
    config.SLACK_SIGNING_SECRET = SLACK_SECRET;
    config.SLACK_BOT_TOKEN = SLACK_TOKEN;

    const { owner } = await organisationWithMember(selfHosted);
    const team = await makeTeam(owner, 'Web');
    assert.equal(
      (
        await owner('PUT', `/api/teams/${team}/chat-bot`, {
          provider: 'slack',
          channelId: 'C_DAILY',
          locale: 'en-GB',
          standupPromptTime: '09:30',
          standupPromptTimeZone: 'Europe/Berlin',
          standupPromptWeekdaysOnly: true,
          standupPostSummary: true,
          asyncNudges: true,
        })
      ).statusCode,
      200,
    );

    const mock = createMockTransport();

    // Saturday 2026-12-12 09:35 Europe/Berlin (08:35 UTC) -> skipped (weekday only)
    await runStandupPrompts(new Date('2026-12-12T08:35:00Z'), mock.transport);
    assert.equal(mock.calls.length, 0);

    // Monday 2026-12-14 09:00 Europe/Berlin (08:00 UTC) -> too early
    await runStandupPrompts(new Date('2026-12-14T08:00:00Z'), mock.transport);
    assert.equal(mock.calls.length, 0);

    // Monday 2026-12-14 09:32 Europe/Berlin (08:32 UTC) -> fires once
    await runStandupPrompts(new Date('2026-12-14T08:32:00Z'), mock.transport);
    assert.equal(mock.calls.filter((c) => c.kind === 'slack' && c.method === 'chat.postMessage').length, 1);

    // Running again 1 minute later (or after a server restart) does NOT double-post
    await runStandupPrompts(new Date('2026-12-14T08:33:00Z'), mock.transport);
    assert.equal(mock.calls.filter((c) => c.kind === 'slack' && c.method === 'chat.postMessage').length, 1);

    // Next day Tuesday 2026-12-15 09:30 Europe/Berlin (08:30 UTC) -> fires again
    await runStandupPrompts(new Date('2026-12-15T08:30:00Z'), mock.transport);
    assert.equal(mock.calls.filter((c) => c.kind === 'slack' && c.method === 'chat.postMessage').length, 2);
  });
});

describe('targeted async nudges (secrecy & health-check anonymity)', () => {
  const nearlyOver = (
    table: 'planning_sessions' | 'retrospectives' | 'health_checks' | 'refinements',
    id: string,
  ) =>
    db.execute(sql`
      update ${sql.identifier(table)}
      set created_at = now() - interval '23 hours', async_ends_at = now() + interval '30 minutes'
      where id = ${id}
    `);

  test('Slack: DMs unfinished members for planning/retro/refinement without leaking votes/cards/checks, and keeps health checks strictly anonymous', async () => {
    config.SLACK_SIGNING_SECRET = SLACK_SECRET;
    config.SLACK_BOT_TOKEN = SLACK_TOKEN;

    const { owner, member } = await organisationWithMember(selfHosted);
    const ownerUserId = await userIdOf(owner);
    const memberUserId = await userIdOf(member);
    const team = await makeTeam(owner, 'Web');
    await addTeamMember(owner, team, ownerUserId, 'admin');
    await addTeamMember(owner, team, memberUserId, 'member');

    assert.equal(
      (
        await owner('PUT', `/api/teams/${team}/chat-bot`, {
          provider: 'slack',
          channelId: 'C_ASYNC',
          locale: 'en-GB',
          asyncNudges: true,
        })
      ).statusCode,
      200,
    );

    // 1. Async planning: owner votes 'XXXL' (secret!), member has NOT voted
    const planningId = (
      await owner('POST', '/api/planning/sessions', {
        name: 'Sprint 50 Planning',
        teamId: team,
        cards: ['XXXL', 'S', 'M'],
        async: {},
      })
    ).json().id as string;
    assert.equal(
      (await owner('POST', `/api/planning/sessions/${planningId}/stories`, { title: 'Checkout flow' })).statusCode,
      204,
    );
    const storyId = (await owner('GET', `/api/planning/sessions/${planningId}`)).json().stories[0].id as string;
    assert.equal(
      (await owner('POST', `/api/planning/sessions/${planningId}/async/vote`, { storyId, value: 'XXXL' })).statusCode,
      204,
    );
    await nearlyOver('planning_sessions', planningId);

    // 2. Async retrospective: owner writes a secret card and marks finished; member has NOT finished
    const retroId = (
      await owner('POST', '/api/retrospectives', { name: 'Sprint 50 Retro', teamId: team, async: {} })
    ).json().id as string;
    assert.equal(
      (
        await owner('POST', `/api/retrospectives/${retroId}/cards`, {
          column: 'went-well',
          text: 'SUPER_SECRET_RETRO_CARD',
        })
      ).statusCode,
      204,
    );
    assert.equal(
      (await owner('POST', `/api/retrospectives/${retroId}/async/finished`, { finished: true })).statusCode,
      204,
    );
    await nearlyOver('retrospectives', retroId);

    // 3. Async refinement: owner checks 'down' (secret!), member has NOT checked
    const refinementId = (
      await owner('POST', '/api/refinements', { name: 'Sprint 50 Prep', teamId: team, async: {} })
    ).json().id as string;
    assert.equal(
      (await owner('POST', `/api/refinements/${refinementId}/stories`, { title: 'API pagination' })).statusCode,
      204,
    );
    const refStoryId = (await owner('GET', `/api/refinements/${refinementId}`)).json().stories[0].id as string;
    assert.equal(
      (
        await owner('POST', `/api/refinements/${refinementId}/async/understanding`, {
          storyId: refStoryId,
          value: 'down',
        })
      ).statusCode,
      204,
    );
    await nearlyOver('refinements', refinementId);

    // 4. Async health check: owner votes on all areas, member has NOT voted — MUST STAY STRICTLY ANONYMOUS!
    const healthId = (
      await owner('POST', '/api/health-checks', { name: 'Q4 Health Check', teamId: team, async: {} })
    ).json().id as string;
    const healthState = (await owner('GET', `/api/health-checks/${healthId}`)).json();
    for (const area of healthState.areas as Array<{ id: string }>) {
      assert.equal(
        (
          await owner('POST', `/api/health-checks/${healthId}/votes`, {
            areaId: area.id,
            rating: 'red',
            trend: 'worse',
          })
        ).statusCode,
        204,
      );
    }
    await nearlyOver('health_checks', healthId);

    const mock = createMockTransport({
      slackUsersByEmail: {
        'owner@example.com': 'U_OWNER',
        'member@example.com': 'U_MEMBER',
      },
    });

    await sendAsyncChatNudges(new Date(), mock.transport);
    // Second run must be a no-op (deduplicated)
    const countAfterFirst = mock.calls.length;
    await sendAsyncChatNudges(new Date(), mock.transport);
    assert.equal(mock.calls.length, countAfterFirst);

    const slackCalls = mock.calls.filter((c): c is Extract<RecordedCall, { kind: 'slack' }> => c.kind === 'slack');
    const posts = slackCalls.filter((c) => c.method === 'chat.postMessage');

    // Member (unfinished) gets 3 DMs (planning, retro, refinement) on channel D_U_MEMBER
    const memberDms = posts.filter((c) => c.body.channel === 'D_U_MEMBER');
    assert.equal(memberDms.length, 3);
    const dmBlob = JSON.stringify(memberDms);
    assert.match(dmBlob, /Sprint 50 Planning/);
    assert.match(dmBlob, /Sprint 50 Retro/);
    assert.match(dmBlob, /Sprint 50 Prep/);
    // Never leaks votes, cards, or checks!
    assert.ok(!dmBlob.includes('SUPER_SECRET_RETRO_CARD'));
    assert.ok(!dmBlob.includes('XXXL'));
    assert.ok(!dmBlob.includes('down'));

    // Owner (already finished planning/retro/refinement) gets ZERO DMs!
    assert.equal(posts.filter((c) => c.body.channel === 'D_U_OWNER').length, 0);

    // Health check: NEVER DMs member@example.com, ONLY posts a channel-level anonymous reminder!
    assert.ok(!dmBlob.includes('Q4 Health Check'), 'health check must NEVER DM an individual non-voter');
    const channelPosts = posts.filter((c) => c.body.channel === 'C_ASYNC');
    assert.equal(channelPosts.length, 1);
    const healthPostText = JSON.stringify(channelPosts[0]!.body);
    assert.match(healthPostText, /Health check closing soon: Q4 Health Check/);
    assert.match(healthPostText, new RegExp(`/health-checks/${healthId}`));
    assert.ok(!healthPostText.includes('U_MEMBER'), 'must never mention non-voter');
    assert.ok(!healthPostText.includes('U_OWNER'), 'must never mention voter');
    assert.ok(!healthPostText.includes('member'), 'must never name non-voter');
    assert.ok(!healthPostText.includes('owner'), 'must never name voter');
    assert.ok(!healthPostText.includes('red'), 'must never expose rating');
  });

  test('Teams: falls back to channel mention when 1:1 DM fails for planning, while health checks stay strictly anonymous', async () => {
    config.TEAMS_BOT_APP_ID = TEAMS_APP_ID;
    config.TEAMS_BOT_APP_PASSWORD = TEAMS_PASSWORD;

    const { owner, member } = await organisationWithMember(selfHosted);
    const ownerUserId = await userIdOf(owner);
    const memberUserId = await userIdOf(member);
    const team = await makeTeam(owner, 'Mobile');
    await addTeamMember(owner, team, ownerUserId, 'admin');
    await addTeamMember(owner, team, memberUserId, 'member');

    assert.equal(
      (
        await owner('PUT', `/api/teams/${team}/chat-bot`, {
          provider: 'teams',
          channelId: '19:mobile@thread.tacv2',
          serviceUrl: TEAMS_SERVICE_URL,
          locale: 'en-GB',
          asyncNudges: true,
        })
      ).statusCode,
      200,
    );

    const planningId = (
      await owner('POST', '/api/planning/sessions', { name: 'Mobile Planning', teamId: team, async: {} })
    ).json().id as string;
    assert.equal(
      (await owner('POST', `/api/planning/sessions/${planningId}/stories`, { title: 'Push alerts' })).statusCode,
      204,
    );
    const storyId = (await owner('GET', `/api/planning/sessions/${planningId}`)).json().stories[0].id as string;
    assert.equal(
      (await owner('POST', `/api/planning/sessions/${planningId}/async/vote`, { storyId, value: '5' })).statusCode,
      204,
    );
    await nearlyOver('planning_sessions', planningId);

    const healthId = (
      await owner('POST', '/api/health-checks', { name: 'Mobile Health', teamId: team, async: {} })
    ).json().id as string;
    await nearlyOver('health_checks', healthId);

    const mock = createMockTransport({
      teamsMembers: {
        '29:owner': { id: '29:owner', name: 'Owner', email: 'owner@example.com' },
        '29:member': { id: '29:member', name: 'Member', email: 'member@example.com' },
      },
      failTeamsDmFor: new Set(['29:member']),
    });

    await sendAsyncChatNudges(new Date(), mock.transport);

    const teamsPosts = mock.calls.filter(
      (c): c is Extract<RecordedCall, { kind: 'teams' }> => c.kind === 'teams' && c.method === 'POST' && c.path.endsWith('/activities'),
    );
    const planningPost = teamsPosts.find((c) => JSON.stringify(c.body).includes('Mobile Planning'));
    assert.ok(planningPost);
    assert.match(JSON.stringify(planningPost.body), /<at>Member<\/at>/);
    assert.ok(!JSON.stringify(planningPost.body).includes('Owner'));

    const healthPost = teamsPosts.find((c) => JSON.stringify(c.body).includes('Mobile Health'));
    assert.ok(healthPost);
    assert.ok(!JSON.stringify(healthPost.body).includes('<at>'), 'health check must have no mentions');
    assert.ok(!JSON.stringify(healthPost.body).includes('Member'));
  });
});
