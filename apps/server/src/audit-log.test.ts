import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AuditLogPage } from '@openscrum/shared';
import {
  activeOrganisation,
  createOrganisation,
  db,
  hosted,
  listMembers,
  organisationWithMember,
  selfHosted,
  signUp,
  sql,
  visitor,
  type Visitor,
} from './testing.ts';

const { sanitiseMetadata } = await import('./audit-log.ts');
const { runRetention } = await import('./retention.ts');

const getAuditLog = async (call: Visitor, query = '') => {
  const response = await call('GET', `/api/audit-log${query}`);
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as AuditLogPage;
};

const getOperatorAuditLog = async (call: Visitor, query = '') => {
  const response = await call('GET', `/api/operator/audit-log${query}`);
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as AuditLogPage;
};

const rawAuditRows = async () =>
  (await db.execute<{ row: string }>(sql`select t::text as row from audit_events t`))
    .map(({ row }) => row)
    .join('\n');

const userIdOf = async (email: string) => {
  const [row] = await db.execute<{ id: string }>(sql`select id from users where email = ${email}`);
  return row!.id;
};

describe('audit log metadata sanitisation', () => {
  test('strips forbidden keys and secret-looking values recursively', () => {
    const clean = sanitiseMetadata({
      name: 'CI Token',
      scope: 'read',
      token: 'os_supersecret1234567890',
      secret: 'whsec_1234567890abcdef',
      password: 'correct horse battery',
      apiKey: 're_live_secret',
      webhookUrl: 'https://hooks.slack.com/services/T000/B000/XXXX',
      resetLink: 'https://app.example.com/reset-password?token=abc',
      votes: ['5', '8'],
      cardAuthor: 'Alice',
      nested: {
        keep: 'safe-value',
        privateKey: '-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----',
        leakedInSafeKey: 'os_abcdef1234567890',
        leakedResetInSafeKey: 'https://scrum.example.com/reset-password?token=xyz123',
      },
    });
    assert.deepEqual(clean, {
      name: 'CI Token',
      scope: 'read',
      nested: { keep: 'safe-value' },
    });
  });
});

describe('organisation audit log: event recording & privacy', () => {
  test('records member invited, invitation cancelled, role changed, ownership transferred, and member removed with true actors', async () => {
    const { owner, memberId } = await organisationWithMember(selfHosted);
    const ownerId = await userIdOf('owner@example.com');

    // Invite + cancel invitation
    const inviteRes = await owner('POST', '/api/auth/organization/invite-member', {
      email: 'pending@example.com',
      role: 'member',
    });
    assert.equal(inviteRes.statusCode, 200, inviteRes.body);
    const invitationId = inviteRes.json().id as string;

    const cancelRes = await owner('POST', '/api/auth/organization/cancel-invitation', { invitationId });
    assert.equal(cancelRes.statusCode, 200, cancelRes.body);

    // Promote member -> admin (member.role_changed)
    const promoteRes = await owner('POST', '/api/auth/organization/update-member-role', {
      memberId,
      role: 'admin',
    });
    assert.equal(promoteRes.statusCode, 200, promoteRes.body);

    // Transfer ownership: promote admin -> owner (ownership.transferred)
    const transferRes = await owner('POST', '/api/auth/organization/update-member-role', {
      memberId,
      role: 'owner',
    });
    assert.equal(transferRes.statusCode, 200, transferRes.body);

    // Invite a second member and remove them (member.removed)
    const invite2 = (
      await owner('POST', '/api/auth/organization/invite-member', {
        email: 'third@example.com',
        role: 'member',
      })
    ).json();
    const third = visitor(selfHosted);
    await signUp(third, 'third@example.com', { invitationId: invite2.id });
    await third('POST', '/api/auth/organization/accept-invitation', { invitationId: invite2.id });
    const thirdMemberId = (await listMembers(owner)).find((m) => m.user.email === 'third@example.com')!.id;

    const removeRes = await owner('POST', '/api/auth/organization/remove-member', {
      memberIdOrEmail: thirdMemberId,
    });
    assert.equal(removeRes.statusCode, 200, removeRes.body);

    const log = await getAuditLog(owner);
    const actions = log.events.map((e) => e.action);
    assert.ok(actions.includes('member.invited'));
    assert.ok(actions.includes('member.invitation_cancelled'));
    assert.ok(actions.includes('member.role_changed'));
    assert.ok(actions.includes('ownership.transferred'));
    assert.ok(actions.includes('member.removed'));

    // Every one of these actions was performed by owner@example.com, NOT the target member.
    for (const action of [
      'member.invited',
      'member.invitation_cancelled',
      'member.role_changed',
      'ownership.transferred',
      'member.removed',
    ] as const) {
      const event = log.events.find((e) => e.action === action);
      assert.ok(event, `missing ${action}`);
      assert.equal(event.actorUserId, ownerId, `${action} should record owner as actor`);
      assert.match(event.actorLabel ?? '', /owner@example\.com/);
    }

    const roleEvent = log.events.find((e) => e.action === 'member.role_changed')!;
    assert.equal(roleEvent.metadata.previousRole, 'member');
    assert.equal(roleEvent.metadata.newRole, 'admin');

    const transferEvent = log.events.find((e) => e.action === 'ownership.transferred')!;
    assert.equal(transferEvent.metadata.previousRole, 'admin');
    assert.equal(transferEvent.metadata.newRole, 'owner');
  });

  test('records teams, trackers, webhooks, chat channels, API tokens, and retention without leaking secrets', async () => {
    const { owner } = await organisationWithMember(selfHosted);

    // 1. Team created & deleted
    const teamRes = await owner('POST', '/api/teams', { name: 'Platform', key: 'PLAT' });
    assert.equal(teamRes.statusCode, 200, teamRes.body);
    const teamId = teamRes.json().id as string;

    // 2. Chat channel added & removed (must never store Slack webhook secret URL)
    const secretSlackUrl = 'https://hooks.slack.com/services/T00000000/B00000000/SUPERSECRETCHATTOKEN123';
    const chatPut = await owner('PUT', `/api/teams/${teamId}/chat`, {
      provider: 'slack',
      url: secretSlackUrl,
      locale: 'en-GB',
      messages: { started: true, closingSoon: true, ended: true },
    });
    assert.equal(chatPut.statusCode, 200, chatPut.body);
    assert.equal((await owner('DELETE', `/api/teams/${teamId}/chat`)).statusCode, 204);

    // Delete team
    assert.equal((await owner('DELETE', `/api/teams/${teamId}`)).statusCode, 204);

    // 3. Tracker connected & disconnected (mock GitHub PAT verify, must never store token)
    const secretTrackerToken = 'github_pat_SUPERSECRETTRACKERKEY999';
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ login: 'acme-bot' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    try {
      const connectRes = await owner('PUT', '/api/trackers/github', { token: secretTrackerToken });
      assert.equal(connectRes.statusCode, 200, connectRes.body);
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal((await owner('DELETE', '/api/trackers/github')).statusCode, 204);

    // 4. Webhook added & removed (must never store signing secret or query token)
    const secretWebhookUrl = 'https://hooks.example.com/ingest?api_key=WEBHOOKQUERYSECRET888';
    const webhookRes = await owner('POST', '/api/webhooks', {
      url: secretWebhookUrl,
      events: ['meeting.created'],
      enabled: true,
    });
    assert.equal(webhookRes.statusCode, 200, webhookRes.body);
    const webhookId = webhookRes.json().id as string;
    const webhookSecret = webhookRes.json().secret as string;
    assert.equal((await owner('DELETE', `/api/webhooks/${webhookId}`)).statusCode, 204);

    // 5. API token created & revoked (must never store raw token)
    const tokenRes = await owner('POST', '/api/api-tokens', { name: 'Deploy CI', scope: 'write' });
    assert.equal(tokenRes.statusCode, 200, tokenRes.body);
    const tokenId = tokenRes.json().id as string;
    const rawApiToken = tokenRes.json().token as string;
    assert.equal((await owner('DELETE', `/api/api-tokens/${tokenId}`)).statusCode, 204);

    // 6. Retention policy updated
    const retentionRes = await owner('PUT', '/api/retention', {
      enabled: true,
      days: 90,
      keepSkeleton: true,
      auditRetentionDays: 180,
    });
    assert.equal(retentionRes.statusCode, 204, retentionRes.body);

    const log = await getAuditLog(owner);
    const actions = new Set(log.events.map((e) => e.action));
    for (const expected of [
      'team.created',
      'team.deleted',
      'chat_channel.added',
      'chat_channel.removed',
      'tracker.connected',
      'tracker.disconnected',
      'webhook.added',
      'webhook.removed',
      'api_token.created',
      'api_token.revoked',
      'retention.updated',
    ] as const) {
      assert.ok(actions.has(expected), `expected action ${expected} to be recorded`);
    }

    // Strict secret non-leakage check in BOTH API output AND raw DB rows
    const serialized = JSON.stringify(log);
    const rawDb = await rawAuditRows();
    for (const secret of [
      secretSlackUrl,
      'SUPERSECRETCHATTOKEN123',
      secretTrackerToken,
      webhookSecret,
      'WEBHOOKQUERYSECRET888',
      rawApiToken,
    ]) {
      assert.ok(!serialized.includes(secret), `API response leaked secret: ${secret}`);
      assert.ok(!rawDb.includes(secret), `DB leaked secret: ${secret}`);
    }

    // Webhook metadata only retains safe host
    const webhookAdded = log.events.find((e) => e.action === 'webhook.added')!;
    assert.equal(webhookAdded.metadata.host, 'hooks.example.com');
  });

  test('records meeting deletion for all 7 meeting types without leaking votes or retro card authors', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);

    // 1. Planning poker (with a secret vote)
    const planningId = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 42 Planning' })).json().id;
    await owner('POST', `/api/planning/sessions/${planningId}/stories`, { title: 'Story A' });
    await member('POST', `/api/planning/sessions/${planningId}/vote`, { value: '13' });
    assert.equal((await owner('DELETE', `/api/planning/sessions/${planningId}`)).statusCode, 204);

    // 2. Refinement
    const refinementId = (await owner('POST', '/api/refinements', { name: 'Backlog Refinement' })).json().id;
    assert.equal((await owner('DELETE', `/api/refinements/${refinementId}`)).statusCode, 204);

    // 3. Retrospective (with an anonymous card written by member)
    const retroId = (await owner('POST', '/api/retrospectives', { name: 'Sprint 42 Retro' })).json().id;
    await member('POST', `/api/retrospectives/${retroId}/cards`, {
      column: 'went-well',
      text: 'Private candid card',
    });
    assert.equal((await owner('DELETE', `/api/retrospectives/${retroId}`)).statusCode, 204);

    // 4. Health check
    const healthId = (await owner('POST', '/api/health-checks', { name: 'Q1 Health Check' })).json().id;
    assert.equal((await owner('DELETE', `/api/health-checks/${healthId}`)).statusCode, 204);

    // 5. Stand-up
    const standupId = (await owner('POST', '/api/standups', { name: 'Daily Standup' })).json().id;
    assert.equal((await owner('DELETE', `/api/standups/${standupId}`)).statusCode, 204);

    // 6. Sprint review
    const reviewId = (await owner('POST', '/api/sprint-reviews', { name: 'Sprint 42 Review' })).json().id;
    assert.equal((await owner('DELETE', `/api/sprint-reviews/${reviewId}`)).statusCode, 204);

    // 7. Standalone confidence vote
    const voteId = (await owner('POST', '/api/confidence-votes', { name: 'Release Confidence' })).json().id;
    await member('POST', `/api/confidence-votes/${voteId}/vote`, { value: 2 });
    assert.equal((await owner('DELETE', `/api/confidence-votes/${voteId}`)).statusCode, 204);

    const log = await getAuditLog(owner, '?action=meeting.deleted');
    const types = new Set(log.events.map((e) => e.metadata.meetingType));
    assert.deepEqual(
      types,
      new Set(['planning', 'refinement', 'retrospective', 'health-check', 'standup', 'sprint-review', 'confidence-vote']),
    );

    const serialized = JSON.stringify(log.events);
    assert.ok(!serialized.includes('Private candid card'));
    assert.ok(!serialized.includes('member@example.com'));
  });

  test('keeps audit records immutable when the actor deletes their account', async () => {
    const { owner, member, memberId } = await organisationWithMember(selfHosted);
    // Promote member to admin so they can create a team, then delete their account.
    await owner('POST', '/api/auth/organization/update-member-role', { memberId, role: 'admin' });
    const teamRes = await member('POST', '/api/teams', { name: 'Core', key: 'CORE' });
    assert.equal(teamRes.statusCode, 200, teamRes.body);

    const delRes = await member('POST', '/api/auth/delete-user', { password: 'correct horse battery' });
    assert.equal(delRes.statusCode, 200, delRes.body);

    const log = await getAuditLog(owner, '?action=team.created');
    assert.equal(log.events.length, 1);
    assert.equal(log.events[0]!.actorUserId, null);
    assert.match(log.events[0]!.actorLabel ?? '', /member@example\.com/);
    assert.equal(log.events[0]!.metadata.name, 'Core');
  });
});

describe('organisation audit log: RBAC, scoping, filtering & export', () => {
  test('enforces owner/admin-only access and strict organisation isolation', async () => {
    const { owner, member, memberId } = await organisationWithMember(hosted);
    await owner('POST', '/api/teams', { name: 'Org One Team' });

    // Plain member is rejected with 403 on both listing and export
    assert.equal((await member('GET', '/api/audit-log')).statusCode, 403);
    assert.equal((await member('GET', '/api/audit-log/export?format=csv')).statusCode, 403);
    assert.equal((await member('GET', '/api/audit-log/export?format=json')).statusCode, 403);
    assert.equal((await visitor(hosted)('GET', '/api/audit-log')).statusCode, 401);

    // Promoting member to admin grants read/export access
    await owner('POST', '/api/auth/organization/update-member-role', { memberId, role: 'admin' });
    const adminView = await getAuditLog(member);
    assert.ok(adminView.events.some((e) => e.action === 'team.created'));

    // A second organisation cannot see Org One's events
    const otherOwner = visitor(hosted);
    await signUp(otherOwner, 'other@example.com');
    await createOrganisation(otherOwner, 'Other Org');
    await otherOwner('POST', '/api/teams', { name: 'Org Two Team' });

    const otherLog = await getAuditLog(otherOwner);
    assert.ok(otherLog.events.some((e) => e.metadata.name === 'Org Two Team'));
    assert.ok(!otherLog.events.some((e) => e.metadata.name === 'Org One Team'));
  });

  test('filters by actor, event type, and date range, and paginates results', async () => {
    const { owner, member, memberId } = await organisationWithMember(selfHosted);
    const ownerId = await userIdOf('owner@example.com');
    const memberUserId = await userIdOf('member@example.com');

    await owner('POST', '/api/auth/organization/update-member-role', { memberId, role: 'admin' });
    await owner('POST', '/api/teams', { name: 'Alpha' });
    await member('POST', '/api/teams', { name: 'Beta' });

    // Filter by actor
    const byMember = await getAuditLog(owner, `?actorId=${memberUserId}`);
    assert.equal(byMember.total, 1);
    assert.equal(byMember.events[0]!.metadata.name, 'Beta');

    const byOwner = await getAuditLog(owner, `?actorId=${ownerId}&action=team.created`);
    assert.equal(byOwner.total, 1);
    assert.equal(byOwner.events[0]!.metadata.name, 'Alpha');

    // Age one event to 2025-01-15 to verify date range filtering
    await db.execute(sql`
      update audit_events
      set created_at = '2025-01-15T12:00:00Z'::timestamptz
      where id = ${byMember.events[0]!.id}::uuid
    `);

    const in2025 = await getAuditLog(owner, '?from=2025-01-01&to=2025-01-31');
    assert.equal(in2025.total, 1);
    assert.equal(in2025.events[0]!.metadata.name, 'Beta');

    const after2025 = await getAuditLog(owner, '?from=2026-01-01');
    assert.ok(after2025.events.every((e) => e.metadata.name !== 'Beta'));

    // Pagination
    const page1 = await getAuditLog(owner, '?limit=2&offset=0');
    const page2 = await getAuditLog(owner, '?limit=2&offset=2');
    assert.equal(page1.events.length, 2);
    assert.ok(page1.total >= 3);
    assert.notEqual(page1.events[0]!.id, page2.events[0]?.id);

    // Invalid filter inputs return 400
    assert.equal((await owner('GET', '/api/audit-log?actorId=not-a-uuid')).statusCode, 400);
    assert.equal((await owner('GET', '/api/audit-log?action=nonexistent.action')).statusCode, 400);
    assert.equal((await owner('GET', '/api/audit-log?from=2026-05-10&to=2026-05-01')).statusCode, 400);
  });

  test('exports CSV (with formula-injection neutralisation) and JSON respecting active filters', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    await owner('POST', '/api/teams', { name: '=HYPERLINK("http://evil.example","Click")' });
    await owner('POST', '/api/api-tokens', { name: 'Reader', scope: 'read' });

    // Filtered CSV export
    const csvRes = await owner('GET', '/api/audit-log/export?format=csv&action=team.created');
    assert.equal(csvRes.statusCode, 200, csvRes.body);
    assert.match(String(csvRes.headers['content-type']), /^text\/csv; charset=utf-8/);
    assert.match(String(csvRes.headers['content-disposition']), /attachment; filename="openscrum-audit-log\.csv"/);
    assert.ok(csvRes.body.startsWith('\uFEFF'));
    const lines = csvRes.body.slice(1).trim().split('\r\n');
    assert.equal(lines.length, 2); // header + 1 team.created row
    assert.ok(lines[1]!.includes('team.created'));
    assert.ok(!lines[1]!.includes('api_token.created'));

    // Verify formula injection neutralisation when actor label starts with a formula character
    await db.execute(sql`
      insert into audit_events (organization_id, actor_user_id, actor_label, action, target_type, target_id, metadata)
      values (${await activeOrganisation(owner)}::uuid, null, '=CMD|calc', 'team.deleted', 'team', '+1+1', '{}'::jsonb)
    `);
    const csvFormula = await owner('GET', '/api/audit-log/export?format=csv&action=team.deleted');
    assert.equal(csvFormula.statusCode, 200, csvFormula.body);
    assert.ok(csvFormula.body.includes("'=CMD|calc"), 'leading = must be neutralised with apostrophe');
    assert.ok(csvFormula.body.includes("'+1+1"), 'leading + must be neutralised with apostrophe');

    // Filtered JSON export
    const jsonRes = await owner('GET', '/api/audit-log/export?format=json&action=api_token.created');
    assert.equal(jsonRes.statusCode, 200, jsonRes.body);
    assert.match(String(jsonRes.headers['content-type']), /^application\/json; charset=utf-8/);
    assert.match(String(jsonRes.headers['content-disposition']), /attachment; filename="openscrum-audit-log\.json"/);
    const exported = jsonRes.json() as { scope: string; count: number; events: AuditLogPage['events'] };
    assert.equal(exported.scope, 'organisation');
    assert.equal(exported.count, 1);
    assert.equal(exported.events[0]!.action, 'api_token.created');
  });
});

describe('operator dashboard instance audit log', () => {
  test('records instance settings changes and password reset links without leaking secrets or links', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const memberUserId = await userIdOf('member@example.com');

    // Non-instance-admins are rejected
    assert.equal((await member('GET', '/api/operator/audit-log')).statusCode, 403);
    assert.equal((await member('GET', '/api/operator/audit-log/export?format=csv')).statusCode, 403);
    assert.equal((await visitor(selfHosted)('GET', '/api/operator/audit-log')).statusCode, 401);

    // 1. Update instance settings (including a secret key)
    const secretResendKey = 're_SUPERSECRETRESENDKEY_1234567890';
    const settingsRes = await owner('PUT', '/api/instance/settings', {
      values: {
        EMAIL_FROM: 'noreply@example.com',
        RESEND_API_KEY: secretResendKey,
      },
    });
    assert.equal(settingsRes.statusCode, 200, settingsRes.body);

    // 2. Create an admin password reset link
    const resetRes = await owner('POST', '/api/instance/password-reset-links', { userId: memberUserId });
    assert.equal(resetRes.statusCode, 200, resetRes.body);
    const resetUrl = resetRes.json().url as string;
    const resetToken = new URL(resetUrl).searchParams.get('token')!;

    // 3. Add and remove an instance webhook
    const instWebhookRes = await owner('POST', '/api/instance/webhooks', {
      url: 'https://ops.example.com/hook?secret=INSTWEBHOOKSECRET',
      events: ['organisation.created'],
      enabled: true,
    });
    assert.equal(instWebhookRes.statusCode, 200, instWebhookRes.body);
    const instWebhookSecret = instWebhookRes.json().secret as string;
    assert.equal((await owner('DELETE', `/api/instance/webhooks/${instWebhookRes.json().id}`)).statusCode, 204);

    // Org events must NOT leak into the instance audit log
    await owner('POST', '/api/teams', { name: 'OrgOnlyTeam' });

    const opLog = await getOperatorAuditLog(owner);
    const opActions = opLog.events.map((e) => e.action);
    assert.ok(opActions.includes('instance.settings_updated'));
    assert.ok(opActions.includes('instance.password_reset_link_created'));
    assert.ok(opActions.includes('instance.webhook_added'));
    assert.ok(opActions.includes('instance.webhook_removed'));
    assert.ok(!opActions.includes('team.created'));

    const settingsEvent = opLog.events.find((e) => e.action === 'instance.settings_updated')!;
    assert.deepEqual(
      (settingsEvent.metadata.updatedKeys as string[]).sort(),
      ['EMAIL_FROM', 'RESEND_API_KEY'],
    );

    const resetEvent = opLog.events.find((e) => e.action === 'instance.password_reset_link_created')!;
    assert.equal(resetEvent.metadata.targetEmail, 'member@example.com');

    // No secret value, reset link, reset token, or webhook secret in API output or raw DB
    const serialized = JSON.stringify(opLog);
    const rawDb = await rawAuditRows();
    for (const secret of [secretResendKey, resetUrl, resetToken, instWebhookSecret, 'INSTWEBHOOKSECRET']) {
      assert.ok(!serialized.includes(secret), `operator API leaked secret: ${secret}`);
      assert.ok(!rawDb.includes(secret), `raw DB leaked secret: ${secret}`);
    }

    // Export works on operator endpoint (both /export and ?format=)
    const csvExport = await owner('GET', '/api/operator/audit-log/export?format=csv&action=instance.settings_updated');
    assert.equal(csvExport.statusCode, 200, csvExport.body);
    assert.ok(csvExport.body.includes('instance.settings_updated'));

    const jsonExport = await owner('GET', '/api/operator/audit-log?format=json&action=instance.password_reset_link_created');
    assert.equal(jsonExport.statusCode, 200, jsonExport.body);
    assert.equal(jsonExport.json().scope, 'instance');
    assert.equal(jsonExport.json().count, 1);

    // Clear instance settings so subsequent tests in this file start clean
    await owner('PUT', '/api/instance/settings', {
      values: { EMAIL_FROM: null, RESEND_API_KEY: null },
    });
  });

  test('refuses organisation owners on multi-tenant hosted instances', async () => {
    const owner = visitor(hosted);
    await signUp(owner, 'founder@example.com');
    await createOrganisation(owner, 'Startup');
    assert.equal((await owner('GET', '/api/operator/audit-log')).statusCode, 403);
    assert.equal((await owner('GET', '/api/operator/audit-log/export?format=json')).statusCode, 403);
  });
});

describe('audit log retention pruning', () => {
  test('never prunes audit logs when auditRetentionDays is unset, and prunes only aged org events when set', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const orgId = await activeOrganisation(owner);

    // Create two org audit events and one instance audit event
    await owner('POST', '/api/teams', { name: 'Old Team' });
    await owner('POST', '/api/teams', { name: 'Recent Team' });
    await owner('POST', '/api/instance/password-reset-links', {
      userId: await userIdOf('member@example.com'),
    });

    // Age "Old Team" and the instance event to 60 days ago
    const beforeLog = await getAuditLog(owner, '?action=team.created');
    const oldTeamEvent = beforeLog.events.find((e) => e.metadata.name === 'Old Team')!;
    const recentTeamEvent = beforeLog.events.find((e) => e.metadata.name === 'Recent Team')!;
    await db.execute(sql`
      update audit_events
      set created_at = now() - interval '60 days'
      where id = ${oldTeamEvent.id}::uuid or organization_id is null
    `);

    // 1. Meeting retention enabled (30 days) WITHOUT auditRetentionDays -> audit log untouched
    assert.equal(
      (await owner('PUT', '/api/retention', { enabled: true, days: 30, keepSkeleton: false })).statusCode,
      204,
    );
    const getBefore = (await owner('GET', '/api/retention')).json();
    assert.equal(getBefore.auditRetentionDays, null);

    await runRetention();
    const afterUnset = await getAuditLog(owner, '?action=team.created');
    assert.equal(afterUnset.events.length, 2, 'audit events must not be pruned when auditRetentionDays is null');

    // 2. Disable meeting retention, enable ONLY auditRetentionDays = 30 -> old org event pruned, recent org event & instance event kept
    assert.equal(
      (
        await owner('PUT', '/api/retention', {
          enabled: false,
          days: 90,
          keepSkeleton: false,
          auditRetentionDays: 30,
        })
      ).statusCode,
      204,
    );
    const getAfter = (await owner('GET', '/api/retention')).json();
    assert.equal(getAfter.auditRetentionDays, 30);

    await runRetention();

    const afterPrune = await getAuditLog(owner, '?action=team.created');
    assert.deepEqual(
      afterPrune.events.map((e) => e.id),
      [recentTeamEvent.id],
    );

    // Instance audit event must NEVER be pruned by org retention settings
    const opLog = await getOperatorAuditLog(owner, '?action=instance.password_reset_link_created');
    assert.equal(opLog.events.length, 1);
    assert.ok(orgId);
  });
});
