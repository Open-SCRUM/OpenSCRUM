import assert from 'node:assert/strict';
import { after, afterEach, describe, test } from 'node:test';
import { asc } from 'drizzle-orm';
import { db, selfHosted, signUp, visitor } from './testing.ts';

const { buildApp } = await import('./app.ts');
const { createAuth } = await import('./auth.ts');
const { config } = await import('./config.ts');
const { createSetupGate } = await import('./setup.ts');
const { encrypt } = await import('./crypto.ts');
const { instanceWebhookAnnouncements, users, webhookDeliveries, webhooks } = await import('./db/schema.ts');

// Each app below is built the way the server builds its own: with a gate that
// asks for the setup code while there are no accounts. (The apps in
// testing.ts have no gate, so that the other tests can sign up freely.)
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
after(async () => {
  await Promise.all(apps.map((app) => app.close()));
});
afterEach(() => {
  config.INSTANCE_ADMIN_EMAILS = undefined;
});

/** An app that asks for the setup code, and every code it announces. */
async function appWithSetup(multiTenant = false) {
  const announced: string[] = [];
  const setup = createSetupGate({ announce: (code) => announced.push(code) });
  const app = await buildApp(createAuth({ multiTenant, setup }), { logger: false });
  apps.push(app);
  return { app, setup, announced };
}

const accounts = () => db.$count(users);
const isOpen = async (app: Parameters<typeof visitor>[0]) =>
  (await visitor(app)('GET', '/api/setup')).json().open as boolean;
const checkCode = (app: Parameters<typeof visitor>[0], code: unknown) =>
  visitor(app)('POST', '/api/setup/code', { code });

describe('the setup code', () => {
  test('is made and announced once, in a form that is easy to read out', async () => {
    const { app, announced } = await appWithSetup();
    assert.equal(await isOpen(app), true);
    assert.equal(await isOpen(app), true);
    assert.equal(announced.length, 1);
    assert.match(announced[0]!, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  });

  test('is different after a restart', async () => {
    const first = await appWithSetup();
    const second = await appWithSetup();
    await isOpen(first.app);
    await isOpen(second.app);
    assert.notEqual(first.announced[0], second.announced[0]);
  });

  test('can be typed in lower case and without the dash', async () => {
    const { app, announced } = await appWithSetup();
    await isOpen(app);
    assert.equal((await checkCode(app, announced[0]!.replace('-', '').toLowerCase())).statusCode, 200);
  });

  test('is wrong when it is empty or not text', async () => {
    const { app } = await appWithSetup();
    assert.equal((await checkCode(app, '')).statusCode, 403);
    assert.equal((await checkCode(app, 12345)).statusCode, 400);
  });
});

describe('creating the first account', () => {
  test('is refused without the right code, including through the plain sign-up API', async () => {
    const { app } = await appWithSetup();
    assert.equal((await signUp(visitor(app), 'owner@example.com')).statusCode, 403);
    assert.equal((await signUp(visitor(app), 'owner@example.com', { setupCode: '' })).statusCode, 403);
    assert.equal((await signUp(visitor(app), 'owner@example.com', { setupCode: 12345 })).statusCode, 403);
    assert.equal((await signUp(visitor(app), 'owner@example.com', { setupCode: 'AAAA-BBBB' })).statusCode, 403);
    assert.equal(await accounts(), 0);
  });

  test('is refused by any other way of making an account, such as signing in with Microsoft', async () => {
    const auth = createAuth({
      multiTenant: false,
      setup: createSetupGate({ announce: () => {} }),
    });
    const { internalAdapter } = await auth.$context;
    await assert.rejects(
      internalAdapter.createUser(
        { name: 'Sam', email: 'sam@example.com', emailVerified: true },
        { method: 'oauth' },
      ),
    );
    assert.equal(await accounts(), 0);
  });

  test('works with the code, even after wrong ones', async () => {
    const { app, announced } = await appWithSetup();
    await isOpen(app);
    for (let attempt = 0; attempt < 3; attempt++) {
      assert.equal((await checkCode(app, 'AAAA-AAAA')).statusCode, 403);
    }
    const response = await signUp(visitor(app), 'owner@example.com', { setupCode: announced[0] });
    assert.equal(response.statusCode, 200);
    assert.equal(await accounts(), 1);
  });
});

describe('once the first account exists', () => {
  test('the wizard closes and the code no longer works', async () => {
    const { app, announced } = await appWithSetup();
    await isOpen(app);
    const code = announced[0]!;
    await signUp(visitor(app), 'owner@example.com', { setupCode: code });

    assert.equal(await isOpen(app), false);
    assert.equal((await checkCode(app, code)).statusCode, 404);
    // The code cannot make a second account either: sign-up is by invitation.
    assert.equal((await signUp(visitor(app), 'second@example.com', { setupCode: code })).statusCode, 403);
    assert.equal(await accounts(), 1);
    assert.equal(announced.length, 1);
  });

  test('an upgraded install that already has accounts never shows the wizard or prints a code', async () => {
    await signUp(visitor(selfHosted), 'owner@example.com');
    const { app, announced } = await appWithSetup();
    assert.equal(await isOpen(app), false);
    assert.equal((await checkCode(app, 'ANY-THING')).statusCode, 404);
    assert.equal(announced.length, 0);
  });
});

describe('wrong guesses', () => {
  test('are limited, and then even the right code is refused', async () => {
    const { app, announced } = await appWithSetup();
    await isOpen(app);
    for (let attempt = 0; attempt < 10; attempt++) {
      assert.equal((await checkCode(app, 'AAAA-AAAA')).statusCode, 403);
    }
    assert.equal((await checkCode(app, 'AAAA-AAAA')).statusCode, 429);
    assert.equal((await checkCode(app, announced[0])).statusCode, 429);
    const attempt = await signUp(visitor(app), 'owner@example.com', { setupCode: announced[0] });
    assert.equal(attempt.statusCode, 429);
    assert.equal(await accounts(), 0);
  });
});

describe('the hosted edition', () => {
  test('creates only the operator, whose address is listed as an instance administrator', async () => {
    const { app, announced } = await appWithSetup(true);
    await isOpen(app);
    const setupCode = announced[0];
    // Nobody is listed yet, so nobody may be the operator.
    assert.equal((await signUp(visitor(app), 'ops@example.com', { setupCode })).statusCode, 403);
    config.INSTANCE_ADMIN_EMAILS = 'ops@example.com';
    assert.equal((await signUp(visitor(app), 'someone@example.com', { setupCode })).statusCode, 403);
    assert.equal(await accounts(), 0);
    assert.equal((await signUp(visitor(app), 'ops@example.com', { setupCode })).statusCode, 200);
    // After that, anyone may sign up, as on any hosted service.
    assert.equal((await signUp(visitor(app), 'customer@example.com')).statusCode, 200);
  });
});

describe('the instance webhooks', () => {
  /** An instance webhook that wants both events, and what it has been told. */
  async function listening() {
    await db.delete(instanceWebhookAnnouncements);
    await db.insert(webhooks).values({
      organizationId: null,
      url: 'https://hooks.example.com/openscrum',
      events: ['organisation.created', 'user.signed_up'],
      secret: encrypt('whsec_test'),
      secretHint: 'whsec_test',
    });
    return async () =>
      (await db.select().from(webhookDeliveries).orderBy(asc(webhookDeliveries.createdAt))).map((row) => ({
        event: row.event,
        method: (row.payload as { method: string }).method,
      }));
  }

  test('hear of the first account and the organisation the wizard makes, once each', async () => {
    const told = await listening();
    const { app, announced } = await appWithSetup();
    await isOpen(app);
    const owner = visitor(app);
    assert.equal((await signUp(owner, 'owner@example.com', { setupCode: announced[0] })).statusCode, 200);
    const created = await owner('POST', '/api/auth/organization/create', { name: 'Acme', slug: 'acme' });
    assert.equal(created.statusCode, 200, created.body);

    assert.deepEqual(await told(), [
      { event: 'user.signed_up', method: 'password' },
      { event: 'organisation.created', method: 'setup' },
    ]);
  });

  test('hear of the hosted service’s operator, who makes no organisation in the wizard', async () => {
    const told = await listening();
    config.INSTANCE_ADMIN_EMAILS = 'ops@example.com';
    const { app, announced } = await appWithSetup(true);
    await isOpen(app);
    assert.equal((await signUp(visitor(app), 'ops@example.com', { setupCode: announced[0] })).statusCode, 200);
    assert.deepEqual(await told(), [{ event: 'user.signed_up', method: 'password' }]);
  });
});
