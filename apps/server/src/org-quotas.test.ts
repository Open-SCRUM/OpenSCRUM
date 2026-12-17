import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, describe, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { createOrganisation, signUp, visitor } from './testing.ts';

const { buildApp } = await import('./app.ts');
const { createAuth } = await import('./auth.ts');
import type { ExternalQuotaConfig, QuotaEventsFetch } from './org-quotas.ts';

const apps: FastifyInstance[] = [];
after(async () => {
  await Promise.all(apps.map((app) => app.close()));
});

const SECRET = 'test-quota-api-secret-at-least-32-bytes';
const EXTERNAL_QUOTA: ExternalQuotaConfig = {
  secret: SECRET,
  billingUrl: 'https://app.example.test/billing',
  billingEventsUrl: 'http://billing.internal:3001/internal/org-deleted',
};

describe('self-hosted isolation', () => {
  test('self-hosted installs ignore external quota hooks and have no team or member caps by default', async () => {
    const auth = createAuth({ multiTenant: false, externalQuota: EXTERNAL_QUOTA });
    const app = await buildApp(auth, { logger: false });
    apps.push(app);

    const instance = (await app.inject({ method: 'GET', url: '/api/instance' })).json();
    assert.equal(instance.billingPortalEnabled, undefined);

    const call = visitor(app);
    await signUp(call, 'selfhost@example.test');
    const orgId = (await createOrganisation(call, 'Self Host')).json().id as string;
    assert.equal((await call('POST', '/api/teams', { name: 'Team 1' })).statusCode, 200);
    assert.equal((await call('POST', '/api/teams', { name: 'Team 2' })).statusCode, 200);

    const session = await call('POST', '/api/organisation/billing-session');
    assert.equal(session.statusCode, 404);

    const internal = await app.inject({
      method: 'PUT',
      url: `/api/internal/organisations/${orgId}/quotas`,
      headers: { authorization: `Bearer ${SECRET}` },
      payload: { maxTeams: 5 },
    });
    assert.equal(internal.statusCode, 404);
  });
});

describe('per-organisation quotas and external portal handoff', () => {
  test('enforces defaults, applies internal overrides, issues signed handoff tokens, and notifies on org deletion', async () => {
    const notifications: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
    const fakeFetch: QuotaEventsFetch = (async (input, init) => {
      const headers = new Headers(init?.headers);
      notifications.push({
        url: String(input),
        auth: headers.get('authorization'),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as QuotaEventsFetch;

    const auth = createAuth({
      multiTenant: true,
      limits: {
        teamsPerOrganisation: 1,
        membersPerOrganisation: 3,
        meetingsPerOrganisation: 5,
        storiesPerOrganisation: 20,
      },
      externalQuota: EXTERNAL_QUOTA,
      quotaEventsFetch: fakeFetch,
    });
    const app = await buildApp(auth, { logger: false });
    apps.push(app);

    const instance = (await app.inject({ method: 'GET', url: '/api/instance' })).json();
    assert.equal(instance.billingPortalEnabled, true);

    const call = visitor(app);
    await signUp(call, 'owner@acme.test');
    const orgId = (await createOrganisation(call, 'Acme Corp')).json().id as string;

    // Default instance caps apply to new organisations.
    const initial = (await call('GET', '/api/organisation/quotas')).json();
    assert.equal(initial.billingPortalAvailable, true);
    assert.deepEqual(initial.limits, { teams: 1, members: 3, meetings: 5, stories: 20 });

    assert.equal((await call('POST', '/api/teams', { name: 'Alpha' })).statusCode, 200);
    assert.equal((await call('POST', '/api/teams', { name: 'Beta' })).statusCode, 409);

    // 1 owner + 2 invitations = 3 members allowed; 3rd invitation refused.
    assert.equal(
      (await call('POST', '/api/auth/organization/invite-member', { email: 'a@acme.test', role: 'member' }))
        .statusCode,
      200,
    );
    assert.equal(
      (await call('POST', '/api/auth/organization/invite-member', { email: 'b@acme.test', role: 'member' }))
        .statusCode,
      200,
    );
    assert.equal(
      (await call('POST', '/api/auth/organization/invite-member', { email: 'c@acme.test', role: 'member' }))
        .statusCode,
      409,
    );

    // Signed handoff token can be verified with the shared secret.
    const handoff = await call('POST', '/api/organisation/billing-session');
    assert.equal(handoff.statusCode, 200, handoff.body);
    const handoffUrl = new URL(handoff.json().url as string);
    assert.equal(handoffUrl.origin + handoffUrl.pathname, EXTERNAL_QUOTA.billingUrl);
    const token = handoffUrl.searchParams.get('token') ?? '';
    const [payloadB64, sigB64] = token.split('.');
    assert.ok(payloadB64 && sigB64);
    assert.equal(createHmac('sha256', SECRET).update(payloadB64).digest('base64url'), sigB64);
    const claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Record<string, unknown>;
    assert.equal(claims.orgId, orgId);
    assert.equal(claims.orgName, 'Acme Corp');
    assert.equal(claims.email, 'owner@acme.test');

    // Internal quota API rejects missing/wrong bearer secret.
    assert.equal(
      (
        await app.inject({
          method: 'PUT',
          url: `/api/internal/organisations/${orgId}/quotas`,
          headers: { authorization: 'Bearer wrong-secret' },
          payload: { maxTeams: 0 },
        })
      ).statusCode,
      401,
    );

    // Internal quota override lifts limits (0 = unlimited) and sets display metadata.
    const updated = await app.inject({
      method: 'PUT',
      url: `/api/internal/organisations/${orgId}/quotas`,
      headers: { authorization: `Bearer ${SECRET}` },
      payload: {
        planLabel: 'Pro',
        billingStatus: 'active',
        billingSummary: 'Renews on 17 Dec 2027.',
        maxTeams: 0,
        maxMembers: 0,
        maxMeetings: 5000,
        maxStories: 50000,
      },
    });
    assert.equal(updated.statusCode, 200, updated.body);
    assert.equal((await call('POST', '/api/teams', { name: 'Beta' })).statusCode, 200);
    assert.equal(
      (await call('POST', '/api/auth/organization/invite-member', { email: 'c@acme.test', role: 'member' }))
        .statusCode,
      200,
    );

    // Reverting overrides falls back to defaults gracefully: existing 2 teams stay readable, 3rd blocked.
    const cleared = await app.inject({
      method: 'DELETE',
      url: `/api/internal/organisations/${orgId}/quotas`,
      headers: { authorization: `Bearer ${SECRET}` },
    });
    assert.equal(cleared.statusCode, 204);
    const downgraded = (await call('GET', '/api/organisation/quotas')).json();
    assert.equal(downgraded.overLimit.teams, true);
    assert.equal((await call('GET', '/api/teams')).json().teams.length, 2);
    assert.equal((await call('POST', '/api/teams', { name: 'Gamma' })).statusCode, 409);

    // Deleting organisation notifies external billing events endpoint with bearer secret.
    const deleted = await call('POST', '/api/auth/organization/delete', { organizationId: orgId });
    assert.equal(deleted.statusCode, 200, deleted.body);
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0]!.url, EXTERNAL_QUOTA.billingEventsUrl);
    assert.equal(notifications[0]!.auth, `Bearer ${SECRET}`);
    assert.deepEqual(notifications[0]!.body, { event: 'organisation.deleted', organizationId: orgId });
  });
});
