// Runs on a real PostgreSQL server (testing-postgres.ts): servers sending
// deliveries at once take the job's advisory lock on database connections of
// their own. PGlite has only the one connection.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http, { type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import { webhookEvents } from '@openscrum/shared';
import { asc, eq, isNull } from 'drizzle-orm';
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
} from './testing-postgres.ts';
import { webhookDeliveries, webhooks } from './db/schema.ts';

// Test files reach the server only through the testing module, which switches to
// the test database first. Importing these statically would read the
// configuration before that.
const { buildApp } = await import('./app.ts');
const { createAuth } = await import('./auth.ts');
const { config } = await import('./config.ts');
const { encrypt } = await import('./crypto.ts');
const { jobs } = await import('./jobs.ts');
const { runRetention } = await import('./retention.ts');
const {
  DISABLE_AFTER_MS,
  MAX_ATTEMPTS,
  RETRY_DELAYS_MS,
  emit,
  emitToInstance,
  isPrivateAddress,
  runDeliveries,
  sign,
} = await import('./webhooks.ts');

const webhooksPath = '/api/webhooks';

/** How the server sends in a self-hosted install and in the hosted service, with a short timeout. */
const selfSending = { multiTenant: false, timeoutMs: 2000 };
const hostedSending = { multiTenant: true, timeoutMs: 2000 };

type Received = { headers: IncomingHttpHeaders; body: string };

/** A receiver on a port the system chooses, which answers as `answer` says and remembers what it got. */
async function receiver(
  answer: (request: Received, response: ServerResponse) => void = (_, response) =>
    void response.writeHead(204).end(),
) {
  const requests: Received[] = [];
  const server = http.createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const received = { headers: request.headers, body: Buffer.concat(chunks).toString('utf8') };
    requests.push(received);
    answer(received, response);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    requests,
    port,
    url: `http://localhost:${port}/hook`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Runs `check` with a receiver, and closes it afterwards. */
async function withReceiver(
  answer: Parameters<typeof receiver>[0],
  check: (target: Awaited<ReturnType<typeof receiver>>) => Promise<void>,
) {
  const target = await receiver(answer);
  try {
    await check(target);
  } finally {
    await target.close();
  }
}

const answerWith = (status: number) => (_: Received, response: ServerResponse) =>
  void response.writeHead(status).end();

type Created = { id: string; secret: string; secretHint: string };

/** Makes a webhook as `call` and returns it, with its secret. */
async function create(
  call: Visitor,
  url: string,
  events: string[] = ['meeting.created'],
  extra: object = {},
  path = webhooksPath,
) {
  const response = await call('POST', path, { url, events, ...extra });
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as Created;
}

const queued = async (webhookId: string) => {
  const { getOrgCrypto } = await import('./org-crypto.ts');
  const rows = await db
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.webhookId, webhookId))
    .orderBy(asc(webhookDeliveries.createdAt), asc(webhookDeliveries.id));
  return Promise.all(
    rows.map(async (row) => ({
      ...row,
      payload: row.organizationId
        ? (await getOrgCrypto(row.organizationId)).decryptJson<unknown>('webhook_deliveries.payload', row.payload)
        : row.payload,
    })),
  );
};

/** Makes everything waiting to be sent due now. */
const makeDue = () =>
  db.execute(
    sql`update webhook_deliveries set next_attempt_at = now() - interval '1 second' where status = 'pending'`,
  );

const webhookRow = async (id: string) =>
  (await db.select().from(webhooks).where(eq(webhooks.id, id)))[0]!;

const userIdOf = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json().user.id as string;

/** Someone signed in to an organisation of their own in the hosted service. */
async function hostedOwner(email: string, name: string) {
  const call = visitor(hosted);
  await signUp(call, email);
  await createOrganisation(call, name);
  return { call, organizationId: (await activeOrganisation(call)) as string };
}

describe('managing webhooks', () => {
  test('owners make, change, list and delete webhooks, and the secret is shown once', async () => {
    const { owner } = await organisationWithMember(selfHosted);

    const made = await create(owner, 'https://hooks.example.com/openscrum', ['meeting.created', 'estimate.agreed']);
    assert.match(made.secret, /^whsec_[\w-]{20,}$/);
    assert.equal(made.secretHint, made.secret.slice(0, 10));

    const listed = (await owner('GET', webhooksPath)).json();
    assert.equal(listed.length, 1);
    assert.deepEqual(
      [listed[0].url, listed[0].events, listed[0].enabled, listed[0].secretHint],
      ['https://hooks.example.com/openscrum', ['meeting.created', 'estimate.agreed'], true, made.secretHint],
    );
    assert.ok(!JSON.stringify(listed).includes(made.secret), 'the list gave the secret away');

    const changed = await owner('PUT', `${webhooksPath}/${made.id}`, {
      url: 'https://hooks.example.com/other',
      events: ['meeting.archived'],
      enabled: false,
    });
    assert.equal(changed.statusCode, 200);
    assert.deepEqual(
      [changed.json().url, changed.json().events, changed.json().enabled],
      ['https://hooks.example.com/other', ['meeting.archived'], false],
    );

    assert.equal((await owner('DELETE', `${webhooksPath}/${made.id}`)).statusCode, 204);
    assert.deepEqual((await owner('GET', webhooksPath)).json(), []);
    assert.equal((await owner('DELETE', `${webhooksPath}/${made.id}`)).statusCode, 404);
  });

  test('a new secret replaces the old one, which stops signing', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    await withReceiver(undefined, async (target) => {
      const made = await create(owner, target.url);
      const again = (await owner('POST', `${webhooksPath}/${made.id}/secret`)).json();
      assert.match(again.secret, /^whsec_/);
      assert.notEqual(again.secret, made.secret);
      assert.equal((await owner('GET', webhooksPath)).json()[0].secretHint, again.secretHint);

      await owner('POST', `${webhooksPath}/${made.id}/test`);
      const body = target.requests[0]!.body;
      const header = target.requests[0]!.headers['openscrum-signature'] as string;
      const time = Number(/t=(\d+)/.exec(header)![1]);
      assert.equal(header, sign(again.secret, body, time));
      assert.notEqual(header, sign(made.secret, body, time));
    });
  });

  test('admins can manage webhooks; members cannot, whatever they ask for', async () => {
    const { owner, member, memberId } = await organisationWithMember(selfHosted);
    const made = await create(owner, 'https://hooks.example.com/a');
    const delivery = `${webhooksPath}/${made.id}/deliveries/${made.id}/redeliver`;
    const body = { url: 'https://hooks.example.com/b', events: ['meeting.created'], enabled: true };

    for (const [method, path] of [
      ['GET', webhooksPath],
      ['POST', webhooksPath],
      ['PUT', `${webhooksPath}/${made.id}`],
      ['DELETE', `${webhooksPath}/${made.id}`],
      ['POST', `${webhooksPath}/${made.id}/secret`],
      ['GET', `${webhooksPath}/${made.id}/deliveries`],
      ['POST', `${webhooksPath}/${made.id}/test`],
      ['POST', delivery],
    ] as const) {
      assert.equal((await member(method, path, body)).statusCode, 403, `${method} ${path}`);
      assert.equal((await visitor(selfHosted)(method, path, body)).statusCode, 401, `${method} ${path}`);
    }
    assert.equal((await owner('GET', webhooksPath)).json().length, 1);

    const promoted = await owner('POST', '/api/auth/organization/update-member-role', {
      memberId,
      role: 'admin',
    });
    assert.equal(promoted.statusCode, 200);
    assert.equal((await member('POST', webhooksPath, body)).statusCode, 200);
    assert.equal((await member('GET', webhooksPath)).json().length, 2);
  });

  test('each organisation sees only its own webhooks and cannot touch another’s', async () => {
    const acme = await hostedOwner('a@example.com', 'Acme');
    const other = await hostedOwner('b@example.com', 'Other');
    const mine = await create(acme.call, 'https://93.184.216.34/hook');
    await create(other.call, 'https://93.184.216.35/hook');

    assert.deepEqual(
      (await acme.call('GET', webhooksPath)).json().map((webhook: { url: string }) => webhook.url),
      ['https://93.184.216.34/hook'],
    );

    const body = { url: 'https://93.184.216.36/hook', events: ['meeting.created'], enabled: true };
    for (const [method, path] of [
      ['PUT', `${webhooksPath}/${mine.id}`],
      ['DELETE', `${webhooksPath}/${mine.id}`],
      ['POST', `${webhooksPath}/${mine.id}/secret`],
      ['GET', `${webhooksPath}/${mine.id}/deliveries`],
      ['POST', `${webhooksPath}/${mine.id}/test`],
      ['POST', `${webhooksPath}/${mine.id}/deliveries/${mine.id}/redeliver`],
    ] as const) {
      assert.equal((await other.call(method, path, body)).statusCode, 404, `${method} ${path}`);
    }
    // Nothing of it changed.
    assert.equal((await acme.call('GET', webhooksPath)).json()[0].url, 'https://93.184.216.34/hook');
  });

  test('a webhook needs a valid address and events it knows', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    for (const body of [
      { url: 'not a web address', events: ['meeting.created'] },
      { url: 'ftp://hooks.example.com/', events: ['meeting.created'] },
      { url: 'http://hooks.example.com/', events: ['meeting.created'] },
      { url: '', events: ['meeting.created'] },
      { url: 'https://hooks.example.com/', events: [] },
      { url: 'https://hooks.example.com/', events: ['meeting.exploded'] },
      { url: 'https://hooks.example.com/' },
    ]) {
      assert.equal((await owner('POST', webhooksPath, body)).statusCode, 400, JSON.stringify(body));
    }
    assert.deepEqual((await owner('GET', webhooksPath)).json(), []);
  });

  test('http is allowed for localhost on a self-hosted install, and nowhere in the hosted service', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    assert.equal(
      (await owner('POST', webhooksPath, { url: 'http://localhost:8080/hook', events: ['meeting.created'] }))
        .statusCode,
      200,
    );

    const { call } = await hostedOwner('a@example.com', 'Elsewhere');
    assert.equal(
      (await call('POST', webhooksPath, { url: 'http://localhost:8080/hook', events: ['meeting.created'] }))
        .statusCode,
      400,
    );
  });

  test('a self-hosted install may send to its own network', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    for (const url of ['https://192.168.1.20/hook', 'https://10.0.0.5:8443/hook', 'https://127.0.0.1/hook']) {
      assert.equal(
        (await owner('POST', webhooksPath, { url, events: ['meeting.created'] })).statusCode,
        200,
        url,
      );
    }
  });

  test('the hosted service refuses private, loopback and link-local addresses', async () => {
    const { call } = await hostedOwner('a@example.com', 'Acme');
    const refused = [
      'https://localhost/hook',
      'https://foo.localhost/hook',
      'https://127.0.0.1/hook',
      'https://127.1.2.3:8443/hook',
      'https://0.0.0.0/hook',
      'https://10.1.2.3/hook',
      'https://172.16.0.1/hook',
      'https://172.31.255.255/hook',
      'https://192.168.0.5/hook',
      'https://100.64.0.1/hook',
      'https://169.254.169.254/latest/meta-data/',
      'https://[::1]/hook',
      'https://[::]/hook',
      'https://[fd00::1]/hook',
      'https://[fe80::1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://[::ffff:10.0.0.1]/hook',
      'https://2130706433/hook', // 127.0.0.1 written as one number, which the URL parser expands
      'https://nonexistent.invalid/hook',
    ];
    for (const url of refused) {
      const response = await call('POST', webhooksPath, { url, events: ['meeting.created'] });
      assert.equal(response.statusCode, 400, url);
    }
    assert.deepEqual((await call('GET', webhooksPath)).json(), []);

    // Public addresses are fine, and changing a webhook to a private one is refused too.
    const made = await create(call, 'https://93.184.216.34/hook');
    const change = await call('PUT', `${webhooksPath}/${made.id}`, {
      url: 'https://10.0.0.1/hook',
      events: ['meeting.created'],
      enabled: true,
    });
    assert.equal(change.statusCode, 400);
    assert.equal((await call('GET', webhooksPath)).json()[0].url, 'https://93.184.216.34/hook');
  });

  test('knows which addresses are private', () => {
    for (const address of ['127.0.0.1', '10.0.0.1', '172.20.1.1', '192.168.1.1', '169.254.1.1', '0.0.0.0', '::1', 'fc00::1', 'fe80::1', '::ffff:7f00:1', '::ffff:192.168.0.1']) {
      assert.equal(isPrivateAddress(address), true, address);
    }
    for (const address of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:2800:220:1:248:1893:25c8:1946', '::ffff:8.8.8.8']) {
      assert.equal(isPrivateAddress(address), false, address);
    }
  });

  test('refuses the IPv6 ranges that lead to an IPv4 address, whichever it is', () => {
    for (const address of [
      // NAT64, in both spellings, to this machine and to a public address
      '64:ff9b::7f00:1',
      '64:ff9b::127.0.0.1',
      '64:ff9b::808:808',
      '64:ff9b:1::a00:1',
      // 6to4
      '2002:7f00:1::1',
      '2002:c0a8:101::1',
      '2002:808:808::1',
      // Teredo
      '2001:0:4136:e378:8000:63bf:3fff:fdd2',
      '2001::1',
    ]) {
      assert.equal(isPrivateAddress(address), true, address);
    }
    // Next to them, but not them.
    for (const address of ['2001:4860:4860::8888', '2001:1::1', '2003::1', '64:ff9b:2::1']) {
      assert.equal(isPrivateAddress(address), false, address);
    }
  });

  test('an organisation has at most twenty webhooks', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    for (let index = 0; index < 20; index++) await create(owner, `https://hooks.example.com/${index}`);
    const response = await owner('POST', webhooksPath, {
      url: 'https://hooks.example.com/21',
      events: ['meeting.created'],
    });
    assert.equal(response.statusCode, 409);
  });
});

/** A short Node program from the docs page, found there so that the page and the test cannot drift apart. */
async function exampleFromDocs() {
  const page = await readFile(new URL('../../../docs/features/webhooks.md', import.meta.url), 'utf8');
  const code = /```js\r?\n(import \{ createHmac[\s\S]*?)```/.exec(page)?.[1];
  assert.ok(code, 'the docs have no verification example');
  const module = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  return module.verifySignature as (secret: string, header: string, body: string, tolerance?: number) => boolean;
}

describe('delivering', () => {
  test('sends the headers, a body that matches, and a signature the docs example verifies', async () => {
    const verifySignature = await exampleFromDocs();
    const { owner } = await organisationWithMember(selfHosted);
    const organizationId = await activeOrganisation(owner);
    await withReceiver(undefined, async (target) => {
      const made = await create(owner, target.url);
      await emit(organizationId, 'meeting.created', { meeting: { id: 'abc', name: 'Sprint 12' } });
      await runDeliveries(selfSending);

      assert.equal(target.requests.length, 1);
      const { headers, body } = target.requests[0]!;
      const message = JSON.parse(body);
      assert.equal(headers['content-type'], 'application/json');
      assert.equal(headers['openscrum-event'], 'meeting.created');
      assert.equal(headers['openscrum-delivery'], message.id);
      assert.match(headers['openscrum-signature'] as string, /^t=\d+,v1=[0-9a-f]{64}$/);
      assert.deepEqual(
        [message.event, message.organizationId, message.data],
        ['meeting.created', organizationId, { meeting: { id: 'abc', name: 'Sprint 12' } }],
      );
      assert.ok(!Number.isNaN(Date.parse(message.createdAt)));

      const header = headers['openscrum-signature'] as string;
      assert.equal(verifySignature(made.secret, header, body), true);
      // Anything else is refused: another secret, a changed body, a garbled header, an old message.
      assert.equal(verifySignature('whsec_wrong', header, body), false);
      assert.equal(verifySignature(made.secret, header, body.replace('Sprint 12', 'Sprint 13')), false);
      assert.equal(verifySignature(made.secret, 'nonsense', body), false);
      // The first character of the signature is changed to one it is not, so it always differs.
      const garbled = header.replace(/v1=(.)/, (_, c: string) => `v1=${c === '0' ? '1' : '0'}`);
      assert.equal(verifySignature(made.secret, garbled, body), false);
      const old = Math.floor(Date.now() / 1000) - 3600;
      assert.equal(verifySignature(made.secret, sign(made.secret, body, old), body), false);
      assert.equal(verifySignature(made.secret, sign(made.secret, body), body), true);

      const [delivery] = await queued(made.id);
      assert.deepEqual([delivery!.status, delivery!.attempts, delivery!.responseCode], ['delivered', 1, 204]);
    });
  });

  test('sends each event only to the enabled webhooks that want it, in the same organisation', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const organizationId = await activeOrganisation(owner);
    const wanting = await create(owner, 'https://hooks.example.com/a', ['meeting.created']);
    const other = await create(owner, 'https://hooks.example.com/b', ['meeting.archived']);
    const off = await create(owner, 'https://hooks.example.com/c', ['meeting.created'], { enabled: false });

    await emit(organizationId, 'meeting.created', { meeting: {} });

    assert.deepEqual((await queued(wanting.id)).map((row) => row.event), ['meeting.created']);
    assert.deepEqual(await queued(other.id), []);
    assert.deepEqual(await queued(off.id), []);

    // Another organisation's events never reach this organisation's webhooks.
    const elsewhere = await hostedOwner('b@example.com', 'Elsewhere');
    await emit(elsewhere.organizationId, 'meeting.created', { meeting: {} });
    assert.equal((await queued(wanting.id)).length, 1);
  });

  test('a delivery that fails is retried after 1 minute, 5 minutes, 30 minutes, 2, 6 and 12 hours, then given up on', async () => {
    assert.deepEqual(RETRY_DELAYS_MS.map((ms) => ms / 60_000), [1, 5, 30, 120, 360, 720]);
    const { owner } = await organisationWithMember(selfHosted);
    const organizationId = await activeOrganisation(owner);
    await withReceiver(answerWith(500), async (target) => {
      const made = await create(owner, target.url);
      await emit(organizationId, 'meeting.created', { meeting: {} });

      await runDeliveries(selfSending);
      // It is not sent again before it is due.
      await runDeliveries(selfSending);
      assert.equal(target.requests.length, 1);

      for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
        const [row] = await queued(made.id);
        assert.deepEqual([row!.status, row!.attempts, row!.responseCode], ['pending', attempt, 500]);
        assert.match(row!.error!, /500/);
        assert.equal(
          row!.nextAttemptAt.getTime() - row!.lastAttemptAt!.getTime(),
          RETRY_DELAYS_MS[attempt - 1],
        );
        await makeDue();
        await runDeliveries(selfSending);
      }

      const [done] = await queued(made.id);
      assert.deepEqual([done!.status, done!.attempts], ['failed', MAX_ATTEMPTS]);
      assert.equal(target.requests.length, MAX_ATTEMPTS);
      // The same delivery each time, with the same body.
      assert.equal(new Set(target.requests.map((request) => request.headers['openscrum-delivery'])).size, 1);
      assert.equal(new Set(target.requests.map((request) => request.body)).size, 1);

      // Nothing more is sent for it.
      await makeDue();
      await runDeliveries(selfSending);
      assert.equal(target.requests.length, MAX_ATTEMPTS);
    });
  });

  test('a retry that succeeds ends the failure', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const organizationId = await activeOrganisation(owner);
    let healthy = false;
    await withReceiver(
      (_, response) => void response.writeHead(healthy ? 200 : 503).end(),
      async (target) => {
        const made = await create(owner, target.url);
        await emit(organizationId, 'meeting.created', { meeting: {} });
        await runDeliveries(selfSending);
        assert.ok((await webhookRow(made.id)).failingSince, 'the failure was not noted');

        healthy = true;
        await makeDue();
        await runDeliveries(selfSending);

        const [row] = await queued(made.id);
        assert.deepEqual([row!.status, row!.attempts, row!.responseCode, row!.error], ['delivered', 2, 200, null]);
        assert.equal((await webhookRow(made.id)).failingSince, null);
      },
    );
  });

  test('a receiver that does not answer in time is a failure', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const organizationId = await activeOrganisation(owner);
    await withReceiver(
      () => {},
      async (target) => {
        const made = await create(owner, target.url);
        await emit(organizationId, 'meeting.created', { meeting: {} });
        const started = Date.now();
        await runDeliveries({ multiTenant: false, timeoutMs: 300 });
        assert.ok(Date.now() - started < 3000);

        const [row] = await queued(made.id);
        assert.deepEqual([row!.status, row!.attempts, row!.responseCode], ['pending', 1, null]);
        assert.match(row!.error!, /no answer/i);
      },
    );
  });

  test('a receiver that cannot be reached is a failure', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const organizationId = await activeOrganisation(owner);
    const gone = await receiver();
    const url = gone.url;
    await gone.close();
    const made = await create(owner, url);
    await emit(organizationId, 'meeting.created', { meeting: {} });
    await runDeliveries(selfSending);
    const [row] = await queued(made.id);
    assert.deepEqual([row!.status, row!.attempts], ['pending', 1]);
    assert.match(row!.error!, /refused/i);
  });

  test('a redirect is not followed, and counts as a failure', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const organizationId = await activeOrganisation(owner);
    await withReceiver(undefined, async (destination) => {
      await withReceiver(
        (_, response) => void response.writeHead(302, { location: destination.url }).end(),
        async (redirecting) => {
          const made = await create(owner, redirecting.url);
          await emit(organizationId, 'meeting.created', { meeting: {} });
          await runDeliveries(selfSending);

          assert.equal(redirecting.requests.length, 1);
          assert.equal(destination.requests.length, 0);
          const [row] = await queued(made.id);
          assert.deepEqual([row!.status, row!.responseCode], ['pending', 302]);
          assert.match(row!.error!, /redirect/i);
        },
      );
    });
  });

  test('connects to the address the name resolved to', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const organizationId = await activeOrganisation(owner);
    await withReceiver(undefined, async (target) => {
      const made = await create(owner, 'https://hooks.example.com/hook');
      // The address was saved as https; point it at the receiver by name without a certificate.
      await db.execute(
        sql`update webhooks set url = ${`http://receiver.test:${target.port}/hook`} where id = ${made.id}::uuid`,
      );
      await emit(organizationId, 'meeting.created', { meeting: {} });
      await runDeliveries({
        ...selfSending,
        lookup: async (host) => (host === 'receiver.test' ? [{ address: '127.0.0.1', family: 4 }] : []),
      });
      assert.equal(target.requests.length, 1);
      assert.equal(target.requests[0]!.headers.host, `receiver.test:${target.port}`);
    });
  });

  test('the hosted service refuses at send time, whatever was saved, and never connects', async () => {
    const acme = await hostedOwner('a@example.com', 'Acme');
    await withReceiver(undefined, async (target) => {
      // Saved before the rules, or by changing the database: the address is checked again when sending.
      const attempts: [string, string, RegExp][] = [
        [`http://127.0.0.1:${target.port}/hook`, 'a loopback address', /private network/],
        [`http://localhost:${target.port}/hook`, 'localhost', /back at the server/],
        [`http://[::1]:${target.port}/hook`, 'IPv6 loopback', /private network/],
        [`http://[::ffff:127.0.0.1]:${target.port}/hook`, 'IPv4 inside IPv6', /private network/],
        [`http://rebound.example:${target.port}/hook`, 'a name that now resolves to a private address', /private network/],
      ];
      for (const [url, what, reason] of attempts) {
        const id = (
          (await db.execute(sql`insert into webhooks (organization_id, url, events, secret, secret_hint)
            values (${acme.organizationId}::uuid, ${url}, array['meeting.created'], ${encrypt('whsec_x')}, 'whsec_x')
            returning id::text`)) as unknown as { id: string }[]
        )[0]!.id;
        await emit(acme.organizationId, 'meeting.created', { meeting: {} });
        // A delivery is due from the database's now(), which has microseconds; the job compares it with a
        // clock in whole milliseconds, so one queued a moment ago can still look a fraction early.
        await makeDue();
        await runDeliveries({
          ...hostedSending,
          lookup: async (host) =>
            host === 'rebound.example' ? [{ address: '10.0.0.7', family: 4 }] : [],
        });
        const [row] = await queued(id);
        assert.equal(row!.status, 'pending', what);
        assert.equal(row!.responseCode, null, what);
        assert.match(row!.error!, reason, what);
        await db.execute(sql`delete from webhooks where id = ${id}::uuid`);
      }
      assert.equal(target.requests.length, 0, 'the receiver was reached');
    });
  });

  test('a delivery to a webhook that has been turned off is given up on', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const organizationId = await activeOrganisation(owner);
    await withReceiver(undefined, async (target) => {
      const made = await create(owner, target.url);
      await emit(organizationId, 'meeting.created', { meeting: {} });
      await owner('PUT', `${webhooksPath}/${made.id}`, { url: target.url, events: ['meeting.created'], enabled: false });
      await runDeliveries(selfSending);

      assert.equal(target.requests.length, 0);
      const [row] = await queued(made.id);
      assert.deepEqual([row!.status, row!.error], ['failed', 'The webhook was turned off.']);
    });
  });

  test('a webhook is turned off, with the reason, once deliveries have failed for three days', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const organizationId = await activeOrganisation(owner);
    await withReceiver(answerWith(500), async (target) => {
      const made = await create(owner, target.url);

      // A failure that began two days ago does not turn it off.
      await emit(organizationId, 'meeting.created', { meeting: {} });
      await runDeliveries(selfSending);
      await db.execute(
        sql`update webhooks set failing_since = now() - interval '2 days' where id = ${made.id}::uuid`,
      );
      await makeDue();
      await runDeliveries(selfSending);
      assert.equal((await webhookRow(made.id)).enabled, true);

      // One that began three days ago does.
      assert.equal(DISABLE_AFTER_MS, 3 * 24 * 60 * 60 * 1000);
      await db.execute(
        sql`update webhooks set failing_since = now() - interval '3 days' where id = ${made.id}::uuid`,
      );
      await makeDue();
      await runDeliveries(selfSending);

      const turnedOff = (await owner('GET', webhooksPath)).json()[0];
      assert.equal(turnedOff.enabled, false);
      assert.match(turnedOff.disabledReason, /failed since \d{4}-\d{2}-\d{2}/);
      assert.match(turnedOff.disabledReason, /500/);

      // Nothing more is queued or sent, and what waited is given up on.
      await emit(organizationId, 'meeting.created', { meeting: {} });
      const sent = target.requests.length;
      await makeDue();
      await runDeliveries(selfSending);
      assert.equal(target.requests.length, sent);
      assert.deepEqual([...new Set((await queued(made.id)).map((row) => row.status))], ['failed']);

      // Turning it on again clears the reason and starts afresh.
      const again = await owner('PUT', `${webhooksPath}/${made.id}`, {
        url: target.url,
        events: ['meeting.created'],
        enabled: true,
      });
      assert.deepEqual([again.json().enabled, again.json().disabledReason, again.json().failingSince], [true, null, null]);
    });
  });

  test('a test event does not count towards turning a webhook off', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    await withReceiver(answerWith(500), async (target) => {
      const made = await create(owner, target.url);
      await owner('POST', `${webhooksPath}/${made.id}/test`);
      assert.equal((await webhookRow(made.id)).failingSince, null);
    });
  });

  test('the job sends what is queued, once, even when two servers run it at the same time', {
    skip: config.MULTI_TENANT ? 'The job sends as the hosted service, which cannot reach a local receiver' : false,
  }, async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const organizationId = await activeOrganisation(owner);
    await withReceiver(
      (_, response) => setTimeout(() => response.writeHead(204).end(), 200),
      async (target) => {
        await create(owner, target.url);
        await emit(organizationId, 'meeting.created', { meeting: {} });

        const results = await Promise.all([jobs.runNow('webhook-deliveries'), jobs.runNow('webhook-deliveries')]);
        assert.deepEqual(results.toSorted(), ['ran', 'skipped']);
        assert.equal(target.requests.length, 1);
      },
    );
  });
});

describe('the delivery log', () => {
  test('shows the last 50 deliveries, newest first, with status, response and time', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const organizationId = await activeOrganisation(owner);
    const made = await create(owner, 'https://hooks.example.com/hook');
    await db.execute(sql`
      insert into webhook_deliveries (organization_id, webhook_id, event, payload, status, attempts, response_code, created_at)
      select ${organizationId}::uuid, ${made.id}::uuid, 'meeting.created', jsonb_build_object('n', n), 'delivered', 1, 204,
        now() - make_interval(mins => 100 - n)
      from generate_series(1, 55) as n`);

    const log = (await owner('GET', `${webhooksPath}/${made.id}/deliveries`)).json();
    assert.equal(log.length, 50);
    assert.deepEqual(
      [log[0].status, log[0].responseCode, log[0].attempts, log[0].event],
      ['delivered', 204, 1, 'meeting.created'],
    );
    assert.ok(!Number.isNaN(Date.parse(log[0].at)));
    assert.ok(Date.parse(log[0].at) > Date.parse(log[49].at), 'the newest is not first');

    // Older ones are deleted by the job, but one still waiting to be sent never is.
    await db.execute(sql`
      insert into webhook_deliveries (organization_id, webhook_id, event, payload, status, next_attempt_at, created_at)
      values (${organizationId}::uuid, ${made.id}::uuid, 'meeting.created', '{}', 'pending', now() + interval '1 day', now() - interval '1 day')`);
    await runDeliveries(selfSending);
    assert.equal((await queued(made.id)).length, 51);
    assert.equal((await queued(made.id)).filter((row) => row.status === 'pending').length, 1);
  });

  test('a failed delivery shows why', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const organizationId = await activeOrganisation(owner);
    await withReceiver(answerWith(500), async (target) => {
      const made = await create(owner, target.url);
      await emit(organizationId, 'meeting.created', { meeting: {} });
      await runDeliveries(selfSending);

      const [entry] = (await owner('GET', `${webhooksPath}/${made.id}/deliveries`)).json();
      assert.deepEqual([entry.status, entry.responseCode, entry.attempts], ['pending', 500, 1]);
      assert.match(entry.error, /500/);
      assert.ok(entry.nextAttemptAt);
    });
  });

  test('Send a test event sends one now and says how it went', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    await withReceiver(undefined, async (target) => {
      const made = await create(owner, target.url, ['meeting.created'], { enabled: false });
      const response = await owner('POST', `${webhooksPath}/${made.id}/test`);
      assert.equal(response.statusCode, 200);
      assert.deepEqual(
        [response.json().event, response.json().status, response.json().responseCode],
        ['webhook.test', 'delivered', 204],
      );
      assert.equal(target.requests[0]!.headers['openscrum-event'], 'webhook.test');
      assert.equal((await owner('GET', `${webhooksPath}/${made.id}/deliveries`)).json().length, 1);
    });

    await withReceiver(answerWith(500), async (target) => {
      const made = await create(owner, target.url);
      const response = await owner('POST', `${webhooksPath}/${made.id}/test`);
      // A test is tried once.
      assert.deepEqual([response.json().status, response.json().responseCode, response.json().attempts], ['failed', 500, 1]);
    });
  });

  test('Redeliver sends a past delivery again as a new one', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const organizationId = await activeOrganisation(owner);
    await withReceiver(undefined, async (target) => {
      const made = await create(owner, target.url);
      await emit(organizationId, 'meeting.created', { meeting: { id: 'abc' } });
      await runDeliveries(selfSending);
      const [first] = (await owner('GET', `${webhooksPath}/${made.id}/deliveries`)).json();

      const again = await owner('POST', `${webhooksPath}/${made.id}/deliveries/${first.id}/redeliver`);
      assert.equal(again.statusCode, 200);
      assert.notEqual(again.json().id, first.id);
      assert.equal(again.json().status, 'delivered');

      assert.equal(target.requests.length, 2);
      const [one, two] = target.requests.map((request) => JSON.parse(request.body));
      assert.notEqual(two.id, one.id);
      assert.deepEqual([two.event, two.data], [one.event, one.data]);
      assert.equal((await owner('GET', `${webhooksPath}/${made.id}/deliveries`)).json().length, 2);

      assert.equal(
        (await owner('POST', `${webhooksPath}/${made.id}/deliveries/${made.id}/redeliver`)).statusCode,
        404,
      );
    });
  });

  test('Test events and redeliveries are limited per organisation', async () => {
    const app = await buildApp(
      createAuth({ multiTenant: false, limits: { rateLimits: true, webhookTests: 2 } }),
      { logger: false },
    );
    try {
      const { owner } = await organisationWithMember(app);
      await withReceiver(undefined, async (target) => {
        const made = await create(owner, target.url);
        const first = await owner('POST', `${webhooksPath}/${made.id}/test`);
        assert.equal(first.statusCode, 200);
        assert.equal(
          (await owner('POST', `${webhooksPath}/${made.id}/deliveries/${first.json().id}/redeliver`)).statusCode,
          200,
        );
        const refused = await owner('POST', `${webhooksPath}/${made.id}/test`);
        assert.equal(refused.statusCode, 429);
        assert.equal(
          refused.json().message,
          'Too many test deliveries for this organisation. Wait 10 minutes and try again.',
        );
        assert.equal(refused.headers['retry-after'], '600');
        assert.equal(target.requests.length, 2);
      });
    } finally {
      await app.close();
    }
  });
});

/** Everything queued for the organisation's webhooks, oldest first, as event names with their data. */
const events = async (webhookId: string) =>
  (await queued(webhookId)).map((row) => ({ event: row.event, data: row.payload as any }));

/** Walks a retrospective to the step where action items can be added. */
async function toDiscuss(call: Visitor, id: string) {
  for (const from of ['write', 'group', 'vote']) {
    assert.equal((await call('POST', `/api/retrospectives/${id}/next`, { from })).statusCode, 204);
  }
}

describe('what the meetings send', () => {
  test('every event is sent where it happens, with the ids, names and links', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const made = await create(owner, 'https://hooks.example.com/hook', [...webhookEvents]);
    const url = (path: string) => `${config.PUBLIC_URL.replace(/\/$/, '')}${path}`;

    // Planning poker.
    const planning = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json().id;
    const planned = `/api/planning/sessions/${planning}`;
    await owner('POST', `${planned}/stories`, { title: 'Login page' });
    await db.execute(sql`update planning_stories set external_key = 'OPE-12', external_url = 'https://tracker.example/OPE-12'`);
    await member('POST', `${planned}/vote`, { value: '8' });
    await owner('POST', `${planned}/reveal`);
    await owner('POST', `${planned}/estimate`, { value: '5' });
    await owner('POST', `${planned}/archive`);

    // A retrospective, and its action item.
    const retro = (await owner('POST', '/api/retrospectives', { name: 'Retro 12' })).json().id;
    await toDiscuss(owner, retro);
    const memberId = await userIdOf(member);
    await owner('POST', `/api/retrospectives/${retro}/actions`, { title: 'Fix the build', ownerId: memberId });
    await owner('POST', `/api/retrospectives/${retro}/archive`);

    // A refinement meeting: an outcome, planning what is ready, and archiving.
    const refinement = (await owner('POST', '/api/refinements', { name: 'Refine 12' })).json().id;
    const refined = `/api/refinements/${refinement}`;
    await owner('POST', `${refined}/stories`, { title: 'Reset password' });
    const story = (await owner('GET', refined)).json().stories[0].id;
    await owner('POST', `${refined}/stories/${story}/outcome`, { outcome: 'ready' });
    const handedOver = (await owner('POST', `${refined}/plan`)).json().sessionId;
    await owner('POST', `${refined}/stories/${story}/outcome`, { outcome: null });
    await owner('POST', `${refined}/archive`);

    // A health check, and its action item.
    const check = (await owner('POST', '/api/health-checks', { name: 'Team check' })).json().id;
    const checked = `/api/health-checks/${check}`;
    await owner('POST', `${checked}/start`);
    await owner('POST', `${checked}/reveal`);
    const area = (await owner('GET', checked)).json().areas[0];
    await owner('POST', `${checked}/areas/${area.id}/actions`, { title: 'Book a room' });
    await owner('POST', `${checked}/archive`);

    const sent = await events(made.id);
    assert.deepEqual(
      sent.map(({ event, data }) => `${event} ${data.meeting.type} ${data.meeting.name}`),
      [
        'meeting.created planning Sprint 12',
        'estimate.agreed planning Sprint 12',
        'meeting.archived planning Sprint 12',
        'meeting.created retrospective Retro 12',
        'action_item.created retrospective Retro 12',
        'meeting.archived retrospective Retro 12',
        'meeting.created refinement Refine 12',
        'refinement.outcome_recorded refinement Refine 12',
        'meeting.created planning Planning: Refine 12',
        'meeting.archived refinement Refine 12',
        'meeting.created health_check Team check',
        'action_item.created health_check Team check',
        'meeting.archived health_check Team check',
      ],
    );

    const [, estimate, , , action, , , outcome, handedOverEvent, , , healthAction] = sent;
    assert.deepEqual(sent[0]!.data, {
      meeting: { id: planning, type: 'planning', name: 'Sprint 12', teamId: null, url: url(`/planning/${planning}`) },
    });
    assert.deepEqual(estimate!.data.story, {
      id: estimate!.data.story.id,
      title: 'Login page',
      key: 'OPE-12',
      url: 'https://tracker.example/OPE-12',
    });
    assert.equal(estimate!.data.estimate, '5');
    assert.equal(action!.data.meeting.url, url(`/retrospectives/${retro}`));
    assert.deepEqual(action!.data.actionItem, {
      id: action!.data.actionItem.id,
      title: 'Fix the build',
      owner: { id: memberId, name: 'member' },
    });
    assert.equal(outcome!.data.outcome, 'ready');
    assert.equal(outcome!.data.story.title, 'Reset password');
    assert.equal(outcome!.data.splitTitles, undefined);
    assert.equal(handedOverEvent!.data.meeting.id, handedOver);
    assert.equal(healthAction!.data.actionItem.title, 'Book a room');
    assert.equal(healthAction!.data.actionItem.owner, null);
    assert.equal(healthAction!.data.actionItem.area, area.name);
    assert.equal(healthAction!.data.meeting.url, url(`/health-checks/${check}`));
  });

  test('a split outcome carries the titles of the new stories', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const made = await create(owner, 'https://hooks.example.com/hook', ['refinement.outcome_recorded']);
    const refinement = (await owner('POST', '/api/refinements', { name: 'Refine 12' })).json().id;
    const refined = `/api/refinements/${refinement}`;
    await owner('POST', `${refined}/stories`, { title: 'Big story' });
    const story = (await owner('GET', refined)).json().stories[0].id;
    await owner('POST', `${refined}/stories/${story}/outcome`, { outcome: 'split', splitTitles: ['Part one', 'Part two'] });

    const [sent] = await events(made.id);
    assert.deepEqual([sent!.data.outcome, sent!.data.splitTitles], ['split', ['Part one', 'Part two']]);
  });

  test('a meeting still starts when the event cannot be queued', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    await create(owner, 'https://hooks.example.com/hook', ['meeting.created']);
    // The queue is gone, as it would be part-way through an upgrade.
    await db.execute(sql`alter table webhook_deliveries rename to webhook_deliveries_away`);
    try {
      assert.equal((await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).statusCode, 200);
    } finally {
      await db.execute(sql`alter table webhook_deliveries_away rename to webhook_deliveries`);
    }
  });

  test('payloads never say who voted what, or who wrote a card', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const made = await create(owner, 'https://hooks.example.com/hook', [...webhookEvents]);
    const people = [await userIdOf(owner), await userIdOf(member)];

    const planning = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json().id;
    const planned = `/api/planning/sessions/${planning}`;
    await owner('POST', `${planned}/stories`, { title: 'Login page' });
    await owner('POST', `${planned}/vote`, { value: '3' });
    await member('POST', `${planned}/vote`, { value: '13' });
    await owner('POST', `${planned}/reveal`);
    await owner('POST', `${planned}/estimate`, { value: '8' });

    const retro = (await owner('POST', '/api/retrospectives', { name: 'Retro 12' })).json().id;
    await owner('POST', `/api/retrospectives/${retro}/cards`, { column: 'went-well', text: 'Owner’s secret card' });
    await member('POST', `/api/retrospectives/${retro}/cards`, { column: 'went-well', text: 'Member’s secret card' });
    await toDiscuss(owner, retro);
    await owner('POST', `/api/retrospectives/${retro}/actions`, { title: 'Fix the build' });
    await owner('POST', `/api/retrospectives/${retro}/archive`);

    const check = (await owner('POST', '/api/health-checks', { name: 'Team check' })).json().id;
    await owner('POST', `/api/health-checks/${check}/start`);
    const area = (await owner('GET', `/api/health-checks/${check}`)).json().areas[0];
    await member('POST', `/api/health-checks/${check}/votes`, { areaId: area.id, rating: 'red' });
    await owner('POST', `/api/health-checks/${check}/reveal`);
    await owner('POST', `/api/health-checks/${check}/areas/${area.id}/actions`, { title: 'Book a room' });

    const everything = JSON.stringify(await events(made.id));
    assert.ok(everything.includes('estimate.agreed') && everything.includes('Fix the build'));
    for (const person of people) assert.ok(!everything.includes(person), `a user id is in the payloads`);
    for (const word of ['secret card', 'votes', 'vote"', 'author', 'member', 'cards', 'createdBy', '"13"']) {
      assert.ok(!everything.toLowerCase().includes(word.toLowerCase()), `“${word}” is in the payloads`);
    }
  });
});

describe('what is deleted with an organisation or by retention', () => {
  test('deleting the organisation deletes its webhooks and deliveries', async () => {
    const acme = await hostedOwner('a@example.com', 'Acme');
    const other = await hostedOwner('b@example.com', 'Other');
    const mine = await create(acme.call, 'https://93.184.216.34/hook');
    const theirs = await create(other.call, 'https://93.184.216.35/hook');
    await emit(acme.organizationId, 'meeting.created', { meeting: {} });
    await emit(other.organizationId, 'meeting.created', { meeting: {} });

    const deleted = await acme.call('POST', '/api/auth/organization/delete', {
      organizationId: acme.organizationId,
    });
    assert.equal(deleted.statusCode, 200, deleted.body);

    assert.deepEqual(await queued(mine.id), []);
    assert.equal(((await db.execute(sql`select count(*)::int as n from webhooks where id = ${mine.id}::uuid`)) as unknown as { n: number }[])[0]!.n, 0);
    // The other organisation is untouched.
    assert.equal((await queued(theirs.id)).length, 1);
  });

  test('retention deletes old deliveries, and keeps the webhooks and the newer deliveries', async () => {
    const acme = await hostedOwner('a@example.com', 'Acme');
    const other = await hostedOwner('b@example.com', 'Other');
    const mine = await create(acme.call, 'https://93.184.216.34/hook');
    const theirs = await create(other.call, 'https://93.184.216.35/hook');
    for (const [organizationId, id] of [
      [acme.organizationId, mine.id],
      [other.organizationId, theirs.id],
    ] as const) {
      await db.execute(sql`
        insert into webhook_deliveries (organization_id, webhook_id, event, payload, status, created_at)
        values (${organizationId}::uuid, ${id}::uuid, 'meeting.created', '{"old": true}', 'delivered', now() - interval '40 days'),
               (${organizationId}::uuid, ${id}::uuid, 'meeting.created', '{"new": true}', 'delivered', now() - interval '2 days')`);
    }
    // Only the organisation that turned retention on loses anything.
    assert.equal((await acme.call('PUT', '/api/retention', { enabled: true, days: 30, keepSkeleton: false })).statusCode, 204);

    await runRetention();

    assert.deepEqual((await queued(mine.id)).map((row) => row.payload), [{ new: true }]);
    assert.equal((await queued(theirs.id)).length, 2);
    assert.equal((await acme.call('GET', webhooksPath)).json().length, 1);
  });
});

describe('instance webhooks', () => {
  const instancePath = '/api/instance/webhooks';
  const instanceDeliveries = () =>
    db
      .select()
      .from(webhookDeliveries)
      .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
      .where(isNull(webhooks.organizationId));

  test('are sent by the same job, with the same headers and signature, and no organisation', async () => {
    const verifySignature = await exampleFromDocs();
    const { owner } = await organisationWithMember(selfHosted);
    await withReceiver(undefined, async (target) => {
      const made = await create(owner, target.url, ['user.signed_up'], {}, instancePath);
      await emitToInstance('user.signed_up', { user: { id: 'abc', name: 'Ada' } });
      await emitToInstance('organisation.created', { organisation: { id: 'def' } });
      await emit(await activeOrganisation(owner), 'meeting.created', { meeting: {} });
      await runDeliveries(selfSending);

      assert.equal(target.requests.length, 1);
      const { headers, body } = target.requests[0]!;
      const message = JSON.parse(body);
      assert.equal(headers['openscrum-event'], 'user.signed_up');
      assert.equal(headers['openscrum-delivery'], message.id);
      assert.equal(verifySignature(made.secret, headers['openscrum-signature'] as string, body), true);
      assert.deepEqual(Object.keys(message).sort(), ['createdAt', 'data', 'event', 'id']);
      assert.deepEqual(message.data, { user: { id: 'abc', name: 'Ada' } });
    });
  });

  test('the hosted service refuses a private address at send time for them too', async () => {
    await withReceiver(undefined, async (target) => {
      const [webhook] = await db
        .insert(webhooks)
        .values({
          organizationId: null,
          url: `http://127.0.0.1:${target.port}/hook`,
          events: ['user.signed_up'],
          secret: encrypt('whsec_x'),
          secretHint: 'whsec_x',
        })
        .returning();
      await emitToInstance('user.signed_up', { user: {} });
      await makeDue();
      await runDeliveries(hostedSending);
      const [row] = await queued(webhook!.id);
      assert.equal(row!.status, 'pending');
      assert.match(row!.error!, /private network/);
      assert.equal(target.requests.length, 0, 'the receiver was reached');
    });
  });

  test('are retried and turned off after three days of failures, like an organisation’s', async () => {
    config.INSTANCE_ADMIN_EMAILS = 'operator@example.com';
    try {
      const operator = visitor(selfHosted);
      await signUp(operator, 'operator@example.com');
      await withReceiver(answerWith(500), async (target) => {
        const made = await create(operator, target.url, ['organisation.created'], {}, instancePath);
        await emitToInstance('organisation.created', { organisation: {} });
        await runDeliveries(selfSending);
        const [first] = await queued(made.id);
        assert.deepEqual([first!.status, first!.attempts, first!.responseCode], ['pending', 1, 500]);
        assert.equal(first!.nextAttemptAt.getTime() - first!.lastAttemptAt!.getTime(), RETRY_DELAYS_MS[0]);

        await db.execute(sql`update webhooks set failing_since = now() - interval '3 days' where id = ${made.id}::uuid`);
        await makeDue();
        await runDeliveries(selfSending);
        const turnedOff = (await operator('GET', instancePath)).json()[0];
        assert.equal(turnedOff.enabled, false);
        assert.match(turnedOff.disabledReason, /failed since/);
      });
    } finally {
      config.INSTANCE_ADMIN_EMAILS = undefined;
    }
  });

  test('are kept, with what they were told, when an organisation is deleted or retention runs', async () => {
    const acme = await hostedOwner('a@example.com', 'Acme');
    const [webhook] = await db
      .insert(webhooks)
      .values({
        organizationId: null,
        url: 'https://93.184.216.34/hook',
        events: ['organisation.created'],
        secret: encrypt('whsec_x'),
        secretHint: 'whsec_x',
      })
      .returning();
    await emitToInstance('organisation.created', { organisation: { id: acme.organizationId } });
    await db.execute(sql`update webhook_deliveries set status = 'delivered', created_at = now() - interval '40 days'`);
    await acme.call('PUT', '/api/retention', { enabled: true, days: 30, keepSkeleton: false });
    await runRetention();
    await acme.call('POST', '/api/auth/organization/delete', { organizationId: acme.organizationId });

    assert.equal((await webhookRow(webhook!.id)).id, webhook!.id);
    assert.equal((await instanceDeliveries()).length, 1);
  });
});
