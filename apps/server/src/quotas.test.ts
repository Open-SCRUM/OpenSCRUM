import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { LimitSettings } from './rate-limits.ts';
import { createOrganisation, selfHosted, signUp, visitor, type Visitor } from './testing.ts';

const { buildApp } = await import('./app.ts');
const { createAuth } = await import('./auth.ts');
const { limitsFor } = await import('./rate-limits.ts');
const { meetingCount, storyCount } = await import('./quotas.ts');

const apps: FastifyInstance[] = [];
after(async () => {
  await Promise.all(apps.map((app) => app.close()));
});

/** A hosted app with these quotas in place of the defaults. */
async function appWithQuotas(limits: LimitSettings) {
  const app = await buildApp(createAuth({ multiTenant: true, limits }), { logger: false });
  apps.push(app);
  return app;
}

/** Someone signed up with an organisation of their own, and its id. */
async function owner(app: FastifyInstance, email: string) {
  const call = visitor(app);
  await signUp(call, email);
  const { id } = (await createOrganisation(call, email.split('@')[0]!)).json();
  return { call, organizationId: id as string };
}

/** Starts one meeting of each kind there is, and gives back the answers. */
const startEveryKind = (call: Visitor) =>
  Promise.all(
    ['/api/planning/sessions', '/api/retrospectives', '/api/refinements', '/api/health-checks', '/api/standups'].map(
      (path) => call('POST', path, { name: 'Sprint 12' }),
    ),
  );

describe('the quotas', () => {
  test('are set for the hosted service, and none for a self-hosted install', () => {
    const hosted = limitsFor(true);
    assert.equal(hosted.meetingsPerOrganisation, 5000);
    assert.equal(hosted.storiesPerOrganisation, 50000);
    const self = limitsFor(false);
    assert.equal(self.meetingsPerOrganisation, 0);
    assert.equal(self.storiesPerOrganisation, 0);
    assert.equal(limitsFor(false, { meetingsPerOrganisation: 10 }).meetingsPerOrganisation, 10);
  });
});

describe('meetings per organisation', () => {
  test('every kind counts, archived ones too, and past the quota none can start', async () => {
    const app = await appWithQuotas({ meetingsPerOrganisation: 5 });
    const { call, organizationId } = await owner(app, 'ada@example.com');
    const started = await startEveryKind(call);
    assert.deepEqual(
      started.map((response) => response.statusCode),
      [200, 200, 200, 200, 200],
      started.map((response) => response.body).join('\n'),
    );
    assert.equal(await meetingCount(organizationId), 5);
    const planning = started[0]!.json().id as string;
    await call('POST', `/api/planning/sessions/${planning}/archive`);

    for (const response of await startEveryKind(call)) {
      assert.equal(response.statusCode, 409);
      assert.equal(
        response.json().message,
        'This organisation has 5 meetings, as many as it can hold. Delete some it no longer needs to start another.',
      );
    }
    // Planning the stories of a refinement starts a session too.
    const refinement = started[2]!.json().id as string;
    const planned = await call('POST', `/api/refinements/${refinement}/plan`);
    assert.equal(planned.statusCode, 409);
    assert.match(planned.json().message, /^This organisation has 5 meetings/);

    // Another organisation has a quota of its own, and deleting one makes room.
    const { call: bea } = await owner(app, 'bea@example.com');
    assert.equal((await bea('POST', '/api/retrospectives', { name: 'Retro' })).statusCode, 200);
    assert.equal((await call('DELETE', `/api/planning/sessions/${planning}`)).statusCode, 204);
    assert.equal((await call('POST', '/api/planning/sessions', { name: 'Sprint 13' })).statusCode, 200);
  });

  test('the sample session of a new organisation counts, however often it is started', async () => {
    const app = await appWithQuotas({ meetingsPerOrganisation: 1 });
    const { call } = await owner(app, 'ada@example.com');
    assert.equal((await call('POST', '/api/onboarding/sample-session')).statusCode, 200);
    const again = await call('POST', '/api/onboarding/sample-session');
    assert.equal(again.statusCode, 409);
    assert.match(again.json().message, /^This organisation has 1 meetings, as many as it can hold\./);
  });

  test('a self-hosted install has no quota', async () => {
    const { call } = await owner(selfHosted, 'ada@example.com');
    for (let meeting = 1; meeting <= 3; meeting++) {
      assert.equal((await call('POST', '/api/planning/sessions', { name: `Sprint ${meeting}` })).statusCode, 200);
    }
  });
});

describe('stories per organisation', () => {
  test('planning and refinement stories count together, and past the quota none can be added', async () => {
    const app = await appWithQuotas({ storiesPerOrganisation: 3 });
    const { call, organizationId } = await owner(app, 'ada@example.com');
    const { id: session } = (await call('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json();
    const { id: refinement } = (await call('POST', '/api/refinements', { name: 'Backlog' })).json();
    assert.equal(
      (await call('POST', `/api/planning/sessions/${session}/stories`, { title: 'Login page' })).statusCode,
      204,
    );
    assert.equal((await call('POST', `/api/refinements/${refinement}/stories`, { title: 'Search' })).statusCode, 204);

    // Two more would go over: none of them is added.
    const bulk = await call('POST', `/api/planning/sessions/${session}/stories/bulk`, { titles: ['One', 'Two'] });
    assert.equal(bulk.statusCode, 409);
    assert.equal(bulk.json().message, 'This organisation has room for 1 more stories, fewer than you are adding.');
    assert.equal(await storyCount(organizationId), 2);

    assert.equal(
      (await call('POST', `/api/planning/sessions/${session}/stories/bulk`, { titles: ['One'] })).statusCode,
      204,
    );
    for (const refused of [
      await call('POST', `/api/planning/sessions/${session}/stories`, { title: 'Too many' }),
      await call('POST', `/api/refinements/${refinement}/stories`, { title: 'Too many' }),
    ]) {
      assert.equal(refused.statusCode, 409);
      assert.equal(
        refused.json().message,
        'This organisation has 3 stories, as many as it can hold. Delete meetings it no longer needs to add more.',
      );
    }
    assert.equal(await storyCount(organizationId), 3);

    // Another organisation has a quota of its own.
    const { call: bea } = await owner(app, 'bea@example.com');
    const { id: theirs } = (await bea('POST', '/api/planning/sessions', { name: 'Sprint 1' })).json();
    assert.equal((await bea('POST', `/api/planning/sessions/${theirs}/stories`, { title: 'Theirs' })).statusCode, 204);
  });

  test('the sample session’s stories count too', async () => {
    const app = await appWithQuotas({ storiesPerOrganisation: 1 });
    const { call, organizationId } = await owner(app, 'ada@example.com');
    const refused = await call('POST', '/api/onboarding/sample-session');
    assert.equal(refused.statusCode, 409);
    assert.equal(refused.json().message, 'This organisation has room for 1 more stories, fewer than you are adding.');
    assert.equal(await meetingCount(organizationId), 0);
  });

  test('handing refinement stories to planning counts the copies', async () => {
    const app = await appWithQuotas({ storiesPerOrganisation: 3 });
    const { call } = await owner(app, 'ada@example.com');
    const { id: refinement } = (await call('POST', '/api/refinements', { name: 'Backlog' })).json();
    for (const title of ['Login page', 'Search']) {
      await call('POST', `/api/refinements/${refinement}/stories`, { title });
    }
    const state = (await call('GET', `/api/refinements/${refinement}`)).json();
    for (const story of state.stories as { id: string }[]) {
      const outcome = await call('POST', `/api/refinements/${refinement}/stories/${story.id}/outcome`, {
        outcome: 'ready',
      });
      assert.equal(outcome.statusCode, 204, outcome.body);
    }
    const planned = await call('POST', `/api/refinements/${refinement}/plan`);
    assert.equal(planned.statusCode, 409);
    assert.equal(planned.json().message, 'This organisation has room for 1 more stories, fewer than you are adding.');
  });
});
