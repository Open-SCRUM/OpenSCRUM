import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  createOrganisation,
  db,
  hosted,
  organisationWithMember,
  selfHosted,
  signUp,
  sql,
  visitor,
} from './testing.ts';

const { decrypt, encrypt } = await import('./crypto.ts');
const { clearOrgKeyCache, getOrgCrypto, isEncryptedJson, isEncryptedValue } = await import('./org-crypto.ts');
const { backfillEncryptedData, encryptDataFromCommandLine, rotateMasterKey } = await import('./encrypt-data-cli.ts');

describe('per-organisation encryption at rest', () => {
  test('stores sensitive organisation data as ciphertext in PostgreSQL across features', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const [orgRow] = await db.execute<{
      id: string;
      encryption_salt: string | null;
      encrypted_dek: string | null;
      encryption_key_version: number | null;
    }>(sql`select id, encryption_salt, encrypted_dek, encryption_key_version from organisations`);
    assert.ok(orgRow?.encryption_salt, 'organisation gets an encryption salt on creation');
    assert.ok(orgRow?.encrypted_dek, 'organisation gets a wrapped DEK on creation');
    assert.equal(orgRow?.encryption_key_version, 1);

    // Create data across all major product features through the real HTTP API.
    const team = (await owner('POST', '/api/teams', { name: 'Secret Platform Team' })).json() as { id: string };
    const session = (
      await owner('POST', '/api/planning/sessions', { name: 'Secret Planning Q4', teamId: team.id })
    ).json() as { id: string };
    await owner('POST', `/api/planning/sessions/${session.id}/stories`, {
      title: 'Secret Payment Refactor',
      description: 'Contains sensitive roadmap details',
    });
    const retro = (
      await owner('POST', '/api/retrospectives', { name: 'Secret Retro 42', teamId: team.id })
    ).json() as { id: string };
    await owner('POST', `/api/retrospectives/${retro.id}/cards`, {
      column: 'went-well',
      text: 'Confidential retro card observation',
    });
    await owner('POST', `/api/retrospectives/${retro.id}/next`, { from: 'write' });
    await owner('POST', `/api/retrospectives/${retro.id}/next`, { from: 'group' });
    await owner('POST', `/api/retrospectives/${retro.id}/next`, { from: 'vote' });
    const actionRes = await owner('POST', `/api/retrospectives/${retro.id}/actions`, {
      title: 'Follow up on confidential incident',
    });
    assert.equal(actionRes.statusCode, 204, actionRes.body);
    const refinement = (
      await owner('POST', '/api/refinements', { name: 'Secret Refinement', teamId: team.id })
    ).json() as { id: string };
    await owner('POST', `/api/refinements/${refinement.id}/stories`, {
      title: 'Secret Architecture Epic',
    });
    const refinementState = (await owner('GET', `/api/refinements/${refinement.id}`)).json() as {
      stories: { id: string }[];
    };
    const refinementStory = refinementState.stories[0]!;
    await owner('POST', `/api/refinements/${refinement.id}/stories/${refinementStory.id}/criteria`, {
      text: 'Must keep customer secrets encrypted',
    });
    const standup = (
      await owner('POST', '/api/standups', { name: 'Secret Daily Stand-up', teamId: team.id })
    ).json() as { id: string };
    const todayState = (await owner('GET', `/api/standups/${standup.id}`)).json() as { day: string };
    const answersRes = await owner('POST', `/api/standups/${standup.id}/answers`, {
      day: todayState.day,
      answers: ['Shipped encryption engine', 'Finishing CLI tests', 'No blockers'],
    });
    assert.equal(answersRes.statusCode, 204, answersRes.body);
    const review = (
      await owner('POST', '/api/sprint-reviews', {
        name: 'Secret Sprint Review',
        sprintGoal: 'Deliver org encryption at rest',
        teamId: team.id,
      })
    ).json() as { id: string };
    await owner('POST', `/api/sprint-reviews/${review.id}/items`, {
      title: 'Secret Demo Item',
    });
    const reviewState = (await owner('GET', `/api/sprint-reviews/${review.id}`)).json() as {
      items: { id: string }[];
    };
    const fbRes = await owner('POST', `/api/sprint-reviews/${review.id}/items/${reviewState.items[0]!.id}/feedback`, {
      text: 'Stakeholders loved the security upgrade',
    });
    assert.equal(fbRes.statusCode, 201, fbRes.body);
    const healthCheck = (
      await owner('POST', '/api/health-checks', { name: 'Secret Health Check', teamId: team.id })
    ).json() as { id: string };
    const sprint = (
      await owner('POST', '/api/sprints', {
        name: 'Secret Sprint 99',
        goal: 'Harden storage layer',
        teamId: team.id,
      })
    ).json() as { id: string };
    assert.ok(sprint.id);
    const planRes = await owner('POST', '/api/capacity/plans', {
      teamId: team.id,
      sprint: { kind: 'dates', name: 'Secret Capacity Plan', startDate: '2026-06-01', endDate: '2026-06-12' },
    });
    assert.equal(planRes.statusCode, 200, planRes.body);
    const refRes = await owner('POST', '/api/reference-stories', {
      title: 'Secret Reference Story',
      cardValue: '5',
      notes: 'Confidential calibration note',
    });
    assert.equal(refRes.statusCode, 200, refRes.body);
    const tokenRes = await owner('POST', '/api/api-tokens', { name: 'Secret CI Token', scope: 'read' });
    assert.equal(tokenRes.statusCode, 200, tokenRes.body);

    // Inspect raw database rows directly: every sensitive column must be ciphertext.
    const [rawTeam] = await db.execute<{ name: string }>(sql`select name from teams where id = ${team.id}`);
    assert.equal(isEncryptedValue(rawTeam!.name), true);
    assert.ok(!rawTeam!.name.includes('Secret Platform Team'));

    const [rawSession] = await db.execute<{ name: string }>(
      sql`select name from planning_sessions where id = ${session.id}`,
    );
    assert.equal(isEncryptedValue(rawSession!.name), true);

    const [rawStory] = await db.execute<{ title: string; description: string }>(
      sql`select title, description from planning_stories where session_id = ${session.id}`,
    );
    assert.equal(isEncryptedValue(rawStory!.title), true);
    assert.equal(isEncryptedValue(rawStory!.description), true);

    const [rawRetro] = await db.execute<{ name: string; columns: unknown }>(
      sql`select name, columns from retrospectives where id = ${retro.id}`,
    );
    assert.equal(isEncryptedValue(rawRetro!.name), true);
    assert.equal(isEncryptedJson(rawRetro!.columns), true);

    const [rawCard] = await db.execute<{ text: string }>(
      sql`select text from retrospective_cards where retrospective_id = ${retro.id}`,
    );
    assert.equal(isEncryptedValue(rawCard!.text), true);

    const [rawAction] = await db.execute<{ title: string }>(
      sql`select title from retrospective_actions where retrospective_id = ${retro.id}`,
    );
    assert.equal(isEncryptedValue(rawAction!.title), true);

    const [rawCriterion] = await db.execute<{ text: string }>(
      sql`select text from refinement_criteria where story_id = ${refinementStory.id}`,
    );
    assert.equal(isEncryptedValue(rawCriterion!.text), true);

    const [rawStandup] = await db.execute<{ name: string; questions: unknown }>(
      sql`select name, questions from standups where id = ${standup.id}`,
    );
    assert.equal(isEncryptedValue(rawStandup!.name), true);
    assert.equal(isEncryptedJson(rawStandup!.questions), true);

    const [rawAnswer] = await db.execute<{ answers: unknown }>(sql`select answers from standup_answers`);
    assert.equal(isEncryptedJson(rawAnswer!.answers), true);

    const [rawReview] = await db.execute<{ name: string; sprint_goal: string }>(
      sql`select name, sprint_goal from sprint_reviews where id = ${review.id}`,
    );
    assert.equal(isEncryptedValue(rawReview!.name), true);
    assert.equal(isEncryptedValue(rawReview!.sprint_goal), true);

    const [rawFeedback] = await db.execute<{ text: string; author_name: string }>(
      sql`select text, author_name from sprint_review_feedback where sprint_review_id = ${review.id}`,
    );
    assert.equal(isEncryptedValue(rawFeedback!.text), true);
    assert.equal(isEncryptedValue(rawFeedback!.author_name), true);

    const [rawHealthCheck] = await db.execute<{ name: string }>(
      sql`select name from health_checks where id = ${healthCheck.id}`,
    );
    assert.equal(isEncryptedValue(rawHealthCheck!.name), true);

    const [rawSprint] = await db.execute<{ name: string; goal: string }>(sql`select name, goal from sprints`);
    assert.equal(isEncryptedValue(rawSprint!.name), true);
    assert.equal(isEncryptedValue(rawSprint!.goal), true);

    const [rawPlan] = await db.execute<{ name: string }>(sql`select name from capacity_plans`);
    assert.equal(isEncryptedValue(rawPlan!.name), true);

    const [rawRefStory] = await db.execute<{ title: string; notes: string }>(
      sql`select title, notes from reference_stories`,
    );
    assert.equal(isEncryptedValue(rawRefStory!.title), true);
    assert.equal(isEncryptedValue(rawRefStory!.notes), true);

    const [rawToken] = await db.execute<{ name: string }>(sql`select name from api_tokens`);
    assert.equal(isEncryptedValue(rawToken!.name), true);

    // Clear the in-memory DEK cache to ensure fresh unwrap from PostgreSQL works end-to-end.
    clearOrgKeyCache();

    // Verify account export decrypts all user contributions cleanly.
    const exported = (await owner('GET', '/api/account/export')).json() as {
      retrospectiveCards: { retrospective: string; text: string }[];
      standupUpdates: { standup: string; answers: string[] }[];
    };
    assert.equal(exported.retrospectiveCards[0]?.retrospective, 'Secret Retro 42');
    assert.equal(exported.retrospectiveCards[0]?.text, 'Confidential retro card observation');
    assert.equal(exported.standupUpdates[0]?.standup, 'Secret Daily Stand-up');
    assert.deepEqual(exported.standupUpdates[0]?.answers, [
      'Shipped encryption engine',
      'Finishing CLI tests',
      'No blockers',
    ]);
  });

  test('isolates cryptographic keys between organisations in hosted mode', async () => {
    const first = visitor(hosted);
    await signUp(first, 'alice@example.com');
    const orgA = ((await createOrganisation(first, 'Alpha Corp')).json() as { id: string }).id;

    const second = visitor(hosted);
    await signUp(second, 'bob@example.com');
    const orgB = ((await createOrganisation(second, 'Beta Corp')).json() as { id: string }).id;

    const teamA = (await first('POST', '/api/teams', { name: 'Alpha Team' })).json() as { id: string };
    const teamB = (await second('POST', '/api/teams', { name: 'Beta Team' })).json() as { id: string };

    const [rowA] = await db.execute<{ name: string }>(sql`select name from teams where id = ${teamA.id}`);
    const [rowB] = await db.execute<{ name: string }>(sql`select name from teams where id = ${teamB.id}`);

    const cryptoA = await getOrgCrypto(orgA);
    const cryptoB = await getOrgCrypto(orgB);

    assert.equal(cryptoA.decrypt('teams.name', rowA!.name), 'Alpha Team');
    assert.equal(cryptoB.decrypt('teams.name', rowB!.name), 'Beta Team');
    assert.throws(() => cryptoA.decrypt('teams.name', rowB!.name));
    assert.throws(() => cryptoB.decrypt('teams.name', rowA!.name));
  });

  test('reads legacy plaintext rows, backfills them idempotently, and rotates the master key', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const [orgRow] = await db.execute<{ id: string }>(sql`select id from organisations`);
    const orgId = orgRow!.id;

    // Simulate an existing pre-encryption organisation with NULL salt/DEK and plaintext / legacy rows.
    await db.execute(
      sql`update organisations set encryption_salt = null, encrypted_dek = null, encryption_key_version = null where id = ${orgId}::uuid`,
    );
    clearOrgKeyCache();

    const [legacyTeam] = await db.execute<{ id: string }>(
      sql`insert into teams (organization_id, name, key) values (${orgId}::uuid, 'Legacy Plaintext Team', 'LEG') returning id`,
    );
    const [legacySession] = await db.execute<{ id: string }>(
      sql`insert into planning_sessions (organization_id, name, cards) values (${orgId}::uuid, 'Legacy Sprint 1', ARRAY['1','2','3']) returning id`,
    );
    const [legacyStory] = await db.execute<{ id: string }>(
      sql`insert into planning_stories (organization_id, session_id, title, description, labels, position)
          values (${orgId}::uuid, ${legacySession!.id}::uuid, 'Legacy Story', 'Legacy Desc', ARRAY['legacy'], 0) returning id`,
    );
    const [legacyRefinement] = await db.execute<{ id: string }>(
      sql`insert into refinements (organization_id, name) values (${orgId}::uuid, 'Legacy Refinement') returning id`,
    );
    const [legacyRefStory] = await db.execute<{ id: string }>(
      sql`insert into refinement_stories (organization_id, refinement_id, title)
          values (${orgId}::uuid, ${legacyRefinement!.id}::uuid, 'Split Me') returning id`,
    );
    const [legacySplit] = await db.execute<{ id: string }>(
      sql`insert into refinement_split_issues (organization_id, story_id, title, source)
          values (${orgId}::uuid, ${legacyRefStory!.id}::uuid, 'Child Ticket', 'jira') returning id`,
    );
    const [legacyWebhook] = await db.execute<{ id: string }>(
      sql`insert into webhooks (organization_id, url, secret, secret_hint, events)
          values (${orgId}::uuid, 'https://hooks.example.com/legacy', ${encrypt('whsec_legacy_secret')}, 'cret', ARRAY['meeting.created']) returning id`,
    );
    await db.execute(
      sql`insert into webhook_deliveries (organization_id, webhook_id, event, payload)
          values (${orgId}::uuid, ${legacyWebhook!.id}::uuid, 'meeting.created', '{"event":"meeting.created","meeting":{"name":"Legacy"}}'::jsonb)`,
    );
    await db.execute(
      sql`insert into tracker_connections (organization_id, provider, deployment, label, encrypted_token, encrypted_refresh_token)
          values (${orgId}::uuid, 'linear', 'cloud', 'Legacy Linear', ${encrypt('lin_legacy_access')}, ${encrypt('lin_legacy_refresh')})`,
    );
    await db.execute(
      sql`insert into instance_settings (key, value, secret)
          values ('RESEND_API_KEY', ${encrypt('re_instance_secret_value')}, true)`,
    );
    await db.execute(
      sql`insert into webhooks (organization_id, url, secret, secret_hint, events)
          values (null, 'https://hooks.example.com/instance', ${encrypt('whsec_instance_secret')}, 'cret', ARRAY['organisation.created'])`,
    );

    // 1. Before backfill, API reads still return legacy plaintext cleanly.
    const listedTeams = (await owner('GET', '/api/teams')).json() as { teams: { id: string; name: string }[] };
    assert.equal(listedTeams.teams.find((t) => t.id === legacyTeam!.id)?.name, 'Legacy Plaintext Team');
    const sessionState = (await owner('GET', `/api/planning/sessions/${legacySession!.id}`)).json() as {
      name: string;
      stories: { id: string; title: string }[];
    };
    assert.equal(sessionState.name, 'Legacy Sprint 1');
    assert.equal(sessionState.stories[0]?.title, 'Legacy Story');

    // 2. Run backfill CLI.
    const logs: string[] = [];
    const exitCode = await encryptDataFromCommandLine(['--backfill'], { print: (line) => logs.push(line) });
    assert.equal(exitCode, 0);
    assert.match(logs[0] ?? '', /Backfill complete/);

    // Verify all seeded rows are now encrypted with org DEK and title_hash is populated.
    const [backfilledTeam] = await db.execute<{ name: string }>(
      sql`select name from teams where id = ${legacyTeam!.id}::uuid`,
    );
    assert.equal(isEncryptedValue(backfilledTeam!.name), true);

    const [backfilledStory] = await db.execute<{ title: string; description: string; labels: string[] }>(
      sql`select title, description, labels from planning_stories where id = ${legacyStory!.id}::uuid`,
    );
    assert.equal(isEncryptedValue(backfilledStory!.title), true);
    assert.equal(isEncryptedValue(backfilledStory!.description), true);
    assert.equal(isEncryptedValue(backfilledStory!.labels[0]!), true);

    const [backfilledSplit] = await db.execute<{ title: string; title_hash: string | null }>(
      sql`select title, title_hash from refinement_split_issues where id = ${legacySplit!.id}::uuid`,
    );
    assert.equal(isEncryptedValue(backfilledSplit!.title), true);
    assert.ok(backfilledSplit!.title_hash, 'backfill computes missing refinement_split_issues.title_hash');

    const [backfilledWebhook] = await db.execute<{ url: string; secret: string }>(
      sql`select url, secret from webhooks where id = ${legacyWebhook!.id}::uuid`,
    );
    assert.equal(isEncryptedValue(backfilledWebhook!.url), true);
    assert.equal(isEncryptedValue(backfilledWebhook!.secret), true);

    const [backfilledDelivery] = await db.execute<{ payload: unknown }>(
      sql`select payload from webhook_deliveries where webhook_id = ${legacyWebhook!.id}::uuid`,
    );
    assert.equal(isEncryptedJson(backfilledDelivery!.payload), true);

    const [backfilledTracker] = await db.execute<{ encrypted_token: string; encrypted_refresh_token: string }>(
      sql`select encrypted_token, encrypted_refresh_token from tracker_connections where organization_id = ${orgId}::uuid`,
    );
    assert.equal(isEncryptedValue(backfilledTracker!.encrypted_token), true);
    assert.equal(isEncryptedValue(backfilledTracker!.encrypted_refresh_token), true);

    const orgCrypto = await getOrgCrypto(orgId);
    assert.equal(
      orgCrypto.decryptSecret('tracker_connections.encrypted_token', backfilledTracker!.encrypted_token),
      'lin_legacy_access',
    );
    assert.equal(
      orgCrypto.decryptSecret('tracker_connections.encrypted_refresh_token', backfilledTracker!.encrypted_refresh_token),
      'lin_legacy_refresh',
    );
    assert.equal(orgCrypto.decryptSecret('webhooks.secret', backfilledWebhook!.secret), 'whsec_legacy_secret');

    // 3. Running backfill again is a strict no-op (no double-encryption).
    const secondRun = await backfillEncryptedData();
    assert.equal(secondRun.rowsUpdated, 0);

    // 4. Master-key rotation skips rows already on the primary key, and `force: true` re-wraps with fresh salts/IVs.
    const noOpRotate = await rotateMasterKey();
    assert.deepEqual(noOpRotate, {
      organisationsRewrapped: 0,
      instanceSecretsReencrypted: 0,
      instanceWebhooksReencrypted: 0,
    });

    const [beforeRotateOrg] = await db.execute<{ encrypted_dek: string }>(
      sql`select encrypted_dek from organisations where id = ${orgId}::uuid`,
    );
    const [beforeRotateSetting] = await db.execute<{ value: string }>(
      sql`select value from instance_settings where key = 'RESEND_API_KEY'`,
    );
    const rotated = await rotateMasterKey({ force: true });
    assert.equal(rotated.organisationsRewrapped, 1);
    assert.equal(rotated.instanceSecretsReencrypted, 1);
    assert.equal(rotated.instanceWebhooksReencrypted, 1);

    const [afterRotateOrg] = await db.execute<{ encrypted_dek: string }>(
      sql`select encrypted_dek from organisations where id = ${orgId}::uuid`,
    );
    const [afterRotateSetting] = await db.execute<{ value: string }>(
      sql`select value from instance_settings where key = 'RESEND_API_KEY'`,
    );
    assert.notEqual(afterRotateOrg!.encrypted_dek, beforeRotateOrg!.encrypted_dek);
    assert.notEqual(afterRotateSetting!.value, beforeRotateSetting!.value);
    assert.equal(decrypt(afterRotateSetting!.value), 're_instance_secret_value');

    clearOrgKeyCache();
    const afterSession = (await owner('GET', `/api/planning/sessions/${legacySession!.id}`)).json() as {
      name: string;
      stories: { title: string }[];
    };
    assert.equal(afterSession.name, 'Legacy Sprint 1');
    assert.equal(afterSession.stories[0]?.title, 'Legacy Story');
  });

  test('encrypt-data CLI rejects missing or unknown flags', async () => {
    const errors: string[] = [];
    assert.equal(
      await encryptDataFromCommandLine([], { complain: (line) => errors.push(line) }),
      1,
    );
    assert.equal(
      await encryptDataFromCommandLine(['--unknown'], { complain: (line) => errors.push(line) }),
      1,
    );
    assert.equal(errors.length, 2);
  });
});
