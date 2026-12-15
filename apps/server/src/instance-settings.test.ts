import assert from 'node:assert/strict';
import net from 'node:net';
import { afterEach, after, before, describe, test } from 'node:test';
import {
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

const { buildApp } = await import('./app.ts');
const { createAuth, createLiveAuth } = await import('./auth.ts');
const { config } = await import('./config.ts');
const { instanceSetting, isInstanceAdmin, loadInstanceSettings } = await import('./instance-settings.ts');

// The apps below are built the way the server builds its own: from the
// instance's settings, and again whenever they change.
const liveSelfHosted = await buildApp(createLiveAuth(false), { logger: false });
const liveHosted = await buildApp(createLiveAuth(true), { logger: false });
after(async () => {
  await liveSelfHosted.close();
  await liveHosted.close();
});

const SETTINGS = '/api/instance/settings';
const secrets = {
  MICROSOFT_CLIENT_ID: 'microsoft-app-id',
  MICROSOFT_CLIENT_SECRET: 'microsoft-secret-value-1234',
};

/** Signs up the first person and makes them the owner of the organisation. */
async function owner(app: Parameters<typeof visitor>[0], email = 'owner@example.com') {
  const call = visitor(app);
  await signUp(call, email);
  await createOrganisation(call, 'Acme');
  return call;
}

const changeSettings = (call: Visitor, values: object) => call('PUT', SETTINGS, { values });

// Settings are for the whole instance, so every test starts and ends without any.
const clearSettings = async () => {
  await db.execute(sql`delete from instance_settings`);
  await loadInstanceSettings();
};
before(clearSettings);
afterEach(async () => {
  await clearSettings();
  config.INSTANCE_ADMIN_EMAILS = undefined;
});

describe('who may change the settings', () => {
  test('the owner of a self-hosted install may, and a member may not', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    assert.equal((await owner('GET', SETTINGS)).statusCode, 200);
    assert.deepEqual((await owner('GET', '/api/instance/admin')).json(), { admin: true });
    assert.equal((await member('GET', SETTINGS)).statusCode, 403);
    assert.equal((await changeSettings(member, { EMAIL_FROM: 'a@example.com' })).statusCode, 403);
    assert.equal((await member('POST', `${SETTINGS}/test-email`)).statusCode, 403);
    assert.deepEqual((await member('GET', '/api/instance/admin')).json(), { admin: false });
  });

  test('nobody who is not signed in may', async () => {
    assert.equal((await visitor(selfHosted)('GET', SETTINGS)).statusCode, 401);
    assert.equal((await visitor(selfHosted)('PUT', SETTINGS, { values: {} })).statusCode, 401);
  });

  test('the owner of an organisation on the hosted service may not', async () => {
    const call = await owner(hosted);
    assert.equal((await call('GET', SETTINGS)).statusCode, 403);
    assert.equal((await changeSettings(call, { EMAIL_FROM: 'a@example.com' })).statusCode, 403);
    assert.deepEqual((await call('GET', '/api/instance/admin')).json(), { admin: false });
  });

  test('an address in INSTANCE_ADMIN_EMAILS may, in either edition', async () => {
    config.INSTANCE_ADMIN_EMAILS = 'someone@example.com, Operator@Example.com';
    const operator = visitor(hosted);
    await signUp(operator, 'operator@example.com');
    assert.equal((await operator('GET', SETTINGS)).statusCode, 200);
    const other = visitor(hosted);
    await signUp(other, 'other@example.com');
    assert.equal((await other('GET', SETTINGS)).statusCode, 403);
  });

  test('with email, an address in INSTANCE_ADMIN_EMAILS only counts once it is confirmed', async () => {
    config.INSTANCE_ADMIN_EMAILS = 'operator@example.com';
    // Someone else could have signed up with the operator's address first.
    const withEmail = createAuth({ multiTenant: true, sendEmail: async () => {} });
    const operator = { id: crypto.randomUUID(), email: 'operator@example.com' };
    assert.equal(await isInstanceAdmin({ ...operator, emailVerified: false }, withEmail), false);
    assert.equal(await isInstanceAdmin({ ...operator, emailVerified: true }, withEmail), true);
  });

  test('settings that are not ones to change here are refused', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    for (const key of ['AUTH_SECRET', 'PUBLIC_URL', 'DATABASE_URL', 'MULTI_TENANT']) {
      assert.equal((await changeSettings(owner, { [key]: 'x' })).statusCode, 400, key);
    }
  });
});

describe('saving settings', () => {
  test('secrets are encrypted in the database and never sent back', async () => {
    const call = await owner(selfHosted);
    const saved = await changeSettings(call, secrets);
    assert.equal(saved.statusCode, 200);

    const rows = await db.execute(sql`select key, value, secret from instance_settings order by key`);
    assert.equal(rows.length, 2);
    const stored = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    assert.equal(stored.MICROSOFT_CLIENT_ID, secrets.MICROSOFT_CLIENT_ID);
    assert.notEqual(stored.MICROSOFT_CLIENT_SECRET, secrets.MICROSOFT_CLIENT_SECRET);
    assert.ok(!String(stored.MICROSOFT_CLIENT_SECRET).includes('secret-value'));

    for (const response of [saved, await call('GET', SETTINGS)]) {
      assert.ok(!response.body.includes(secrets.MICROSOFT_CLIENT_SECRET), 'the secret was sent');
      const { settings } = response.json();
      assert.deepEqual(settings.MICROSOFT_CLIENT_SECRET, { source: 'app', last4: '1234' });
      assert.deepEqual(settings.MICROSOFT_CLIENT_ID, { source: 'app', value: 'microsoft-app-id' });
      assert.deepEqual(settings.GOOGLE_CLIENT_ID, { source: null });
    }
  });

  test('secrets are not in an account export', async () => {
    const call = await owner(selfHosted);
    await changeSettings(call, secrets);
    const exported = await call('GET', '/api/account/export');
    assert.equal(exported.statusCode, 200);
    assert.ok(!exported.body.includes(secrets.MICROSOFT_CLIENT_SECRET));
    assert.ok(!exported.body.includes('microsoft-secret'));
  });

  test('settings are read again from the database, as after a restart', async () => {
    const call = await owner(selfHosted);
    await changeSettings(call, { ...secrets, EMAIL_FROM: 'OpenSCRUM <noreply@example.com>', SMTP_URL: 'smtp://127.0.0.1:2525' });
    await loadInstanceSettings();
    assert.equal(instanceSetting('MICROSOFT_CLIENT_SECRET'), secrets.MICROSOFT_CLIENT_SECRET);
    assert.equal(instanceSetting('SMTP_URL'), 'smtp://127.0.0.1:2525');
    assert.equal((await call('GET', SETTINGS)).json().settings.EMAIL_FROM.value, 'OpenSCRUM <noreply@example.com>');
  });

  test('a setting can be cleared, and settings that are not mentioned stay', async () => {
    const call = await owner(selfHosted);
    await changeSettings(call, secrets);
    assert.equal((await changeSettings(call, { MICROSOFT_CLIENT_ID: null, MICROSOFT_CLIENT_SECRET: '' })).statusCode, 200);
    assert.equal(instanceSetting('MICROSOFT_CLIENT_ID'), undefined);
    await changeSettings(call, { GOOGLE_CLIENT_ID: 'g-id', GOOGLE_CLIENT_SECRET: 'g-secret' });
    await changeSettings(call, { GOOGLE_CLIENT_ID: 'g-id-2' });
    assert.equal(instanceSetting('GOOGLE_CLIENT_ID'), 'g-id-2');
    assert.equal(instanceSetting('GOOGLE_CLIENT_SECRET'), 'g-secret');
  });

  test('settings that do not work together are refused, in plain words, and nothing is saved', async () => {
    const call = await owner(selfHosted);
    const message = async (values: object) => {
      const response = await changeSettings(call, values);
      assert.equal(response.statusCode, 400);
      return response.json().message as string;
    };
    assert.match(await message({ MICROSOFT_CLIENT_ID: 'only-an-id' }), /both the client ID and the client secret for Microsoft/);
    assert.match(await message({ LINEAR_CLIENT_SECRET: 'only-a-secret' }), /both .* for Linear/);
    assert.match(await message({ EMAIL_FROM: 'noreply@example.com' }), /Resend API key or an SMTP server/);
    assert.match(await message({ RESEND_API_KEY: 're_key' }), /address to send email from/);
    assert.match(
      await message({ EMAIL_FROM: 'a@example.com', RESEND_API_KEY: 're_key', SMTP_URL: 'smtp://host' }),
      /Resend or with an SMTP server, not both/,
    );
    assert.match(await message({ EMAIL_FROM: 'a@example.com', SMTP_URL: 'not a url' }), /must look like smtps:/);
    // Rules apply to the combination, not just what is sent.
    await changeSettings(call, { EMAIL_FROM: 'a@example.com', RESEND_API_KEY: 're_key_123456' });
    assert.match(await message({ SMTP_URL: 'smtp://host' }), /not both/);
    assert.match(await message({ EMAIL_FROM: null }), /address to send email from/);
    assert.equal(instanceSetting('EMAIL_FROM'), 'a@example.com');
  });

  test('a setting from the environment wins, and cannot be changed', async () => {
    const call = await owner(selfHosted);
    config.GOOGLE_CLIENT_ID = 'env-id';
    config.GOOGLE_CLIENT_SECRET = 'env-secret-value-9876';
    try {
      const view = (await call('GET', SETTINGS)).json().settings;
      assert.deepEqual(view.GOOGLE_CLIENT_ID, { source: 'environment', value: 'env-id' });
      assert.deepEqual(view.GOOGLE_CLIENT_SECRET, { source: 'environment', last4: '9876' });
      const refused = await changeSettings(call, { GOOGLE_CLIENT_ID: 'app-id' });
      assert.equal(refused.statusCode, 400);
      assert.match(refused.json().message, /set by the server's environment/);
      assert.equal(instanceSetting('GOOGLE_CLIENT_ID'), 'env-id');
    } finally {
      config.GOOGLE_CLIENT_ID = undefined;
      config.GOOGLE_CLIENT_SECRET = undefined;
    }
  });

  test('the redirect addresses are given', async () => {
    const call = await owner(selfHosted);
    const { redirectUrls, botEndpoints, publicUrl } = (await call('GET', SETTINGS)).json();
    assert.equal(publicUrl, config.PUBLIC_URL);
    assert.deepEqual(redirectUrls.google, [
      `${config.PUBLIC_URL}/api/auth/callback/google`,
      `${config.PUBLIC_URL}/api/sign-in-connections/google/callback`,
    ]);
    assert.deepEqual(redirectUrls.jira, [`${config.PUBLIC_URL}/api/trackers/jira/oauth/callback`]);
    assert.deepEqual(botEndpoints, {
      slackCommands: `${config.PUBLIC_URL}/api/chat-bots/slack/commands`,
      slackInteractions: `${config.PUBLIC_URL}/api/chat-bots/slack/interactions`,
      teamsMessages: `${config.PUBLIC_URL}/api/chat-bots/teams/messages`,
    });
  });

  test('Slack and Teams bot settings validate pairing and encrypt secrets', async () => {
    const call = await owner(selfHosted);
    assert.match(
      (await changeSettings(call, { SLACK_BOT_TOKEN: 'xoxb-only-token' })).json().message,
      /Slack signing secret/,
    );
    assert.match(
      (await changeSettings(call, { TEAMS_BOT_APP_ID: 'only-id' })).json().message,
      /app ID and the app password/,
    );
    const saved = await changeSettings(call, {
      SLACK_SIGNING_SECRET: 'slack-signing-secret-1234',
      SLACK_BOT_TOKEN: 'xoxb-slack-bot-token-5678',
      TEAMS_BOT_APP_ID: 'teams-app-id',
      TEAMS_BOT_APP_PASSWORD: 'teams-app-password-9012',
      TEAMS_BOT_TENANT_ID: 'tenant-xyz',
    });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.ok(!saved.body.includes('slack-signing-secret'));
    assert.ok(!saved.body.includes('xoxb-slack-bot-token'));
    assert.ok(!saved.body.includes('teams-app-password'));
    assert.equal(saved.json().settings.SLACK_SIGNING_SECRET.last4, '1234');
    assert.equal(saved.json().settings.TEAMS_BOT_TENANT_ID.value, 'tenant-xyz');
  });
});

describe('changes apply without a restart', () => {
  test('sign-in with Microsoft and Google appears and disappears', async () => {
    const call = await owner(liveSelfHosted);
    const providers = async () => (await call('GET', '/api/instance')).json().signInProviders;
    assert.deepEqual(await providers(), []);

    await changeSettings(call, { ...secrets, GOOGLE_CLIENT_ID: 'g-id', GOOGLE_CLIENT_SECRET: 'g-secret' });
    assert.deepEqual(await providers(), ['microsoft', 'google']);
    // And Better Auth really does send people to the new app.
    const started = await call('POST', '/api/auth/sign-in/social', { provider: 'microsoft', callbackURL: '/sign-in' });
    assert.equal(new URL(started.json().url).searchParams.get('client_id'), secrets.MICROSOFT_CLIENT_ID);

    await changeSettings(call, { MICROSOFT_CLIENT_ID: 'another-app', MICROSOFT_CLIENT_SECRET: 'another-secret' });
    const changed = await call('POST', '/api/auth/sign-in/social', { provider: 'microsoft', callbackURL: '/sign-in' });
    assert.equal(new URL(changed.json().url).searchParams.get('client_id'), 'another-app');

    await changeSettings(call, { GOOGLE_CLIENT_ID: null, GOOGLE_CLIENT_SECRET: null });
    assert.deepEqual(await providers(), ['microsoft']);
    // Whoever is signed in stays signed in.
    assert.notEqual((await call('GET', '/api/auth/get-session')).json(), null);
  });

  test('the Connect with buttons for the trackers appear and disappear', async () => {
    const call = await owner(liveSelfHosted);
    const oauth = async () => (await call('GET', '/api/trackers/options')).json().oauth;
    assert.deepEqual(await oauth(), []);
    await changeSettings(call, { LINEAR_CLIENT_ID: 'l-id', LINEAR_CLIENT_SECRET: 'l-secret' });
    assert.deepEqual(await oauth(), ['linear']);
    await changeSettings(call, { LINEAR_CLIENT_ID: null, LINEAR_CLIENT_SECRET: null });
    assert.deepEqual(await oauth(), []);
  });

  test('a hosted operator can change them too', async () => {
    config.INSTANCE_ADMIN_EMAILS = 'operator@example.com';
    const operator = visitor(liveHosted);
    await signUp(operator, 'operator@example.com');
    await changeSettings(operator, secrets);
    assert.deepEqual((await visitor(liveHosted)('GET', '/api/instance')).json().signInProviders, ['microsoft']);
  });
});

/** A small mail server that keeps what it is sent, so an email can be seen arriving. */
function mailServer() {
  const received: string[] = [];
  const server = net.createServer((socket) => {
    let data = false;
    let message = '';
    socket.write('220 test ready\r\n');
    socket.on('data', (chunk) => {
      for (const line of chunk.toString().split('\r\n').filter(Boolean)) {
        if (data) {
          if (line === '.') {
            data = false;
            received.push(message);
            socket.write('250 queued\r\n');
          } else message += `${line}\n`;
        } else if (/^(EHLO|HELO)/i.test(line)) socket.write('250 hello\r\n');
        else if (/^DATA/i.test(line)) {
          data = true;
          message = '';
          socket.write('354 go ahead\r\n');
        } else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });
  return new Promise<{ port: number; received: string[]; close: () => void }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: (server.address() as net.AddressInfo).port,
        received,
        close: () => server.close(),
      }),
    ),
  );
}

describe('email', () => {
  test('email is switched on, and sends a test email to the administrator', async () => {
    const mail = await mailServer();
    try {
      const call = await owner(liveSelfHosted);
      assert.equal((await call('GET', '/api/instance')).json().sendsEmail, false);
      const noEmail = await call('POST', `${SETTINGS}/test-email`);
      assert.equal(noEmail.statusCode, 502);
      assert.match(noEmail.json().message, /Email is not set up yet/);

      await changeSettings(call, {
        EMAIL_FROM: 'OpenSCRUM <noreply@example.com>',
        SMTP_URL: `smtp://127.0.0.1:${mail.port}`,
      });
      assert.equal((await call('GET', '/api/instance')).json().sendsEmail, true);
      const sent = await call('POST', `${SETTINGS}/test-email`);
      assert.equal(sent.statusCode, 200);
      assert.deepEqual(sent.json(), { sentTo: 'owner@example.com' });
      assert.equal(mail.received.length, 1);
      assert.match(mail.received[0]!, /To: owner@example.com/);
      assert.match(mail.received[0]!, /noreply@example.com/);

      await changeSettings(call, { EMAIL_FROM: null, SMTP_URL: null });
      assert.equal((await call('GET', '/api/instance')).json().sendsEmail, false);
    } finally {
      mail.close();
    }
  });

  test('a test email that cannot be sent says why', async () => {
    const call = await owner(liveSelfHosted);
    // Nothing listens on port 1.
    await changeSettings(call, { EMAIL_FROM: 'noreply@example.com', SMTP_URL: 'smtp://127.0.0.1:1' });
    const failed = await call('POST', `${SETTINGS}/test-email`);
    assert.equal(failed.statusCode, 502);
    assert.match(failed.json().message, /owner@example.com was not sent\. Could not connect to the mail server. Check its address and port: .*ECONNREFUSED/);
  });
});
