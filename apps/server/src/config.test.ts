import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parseConfig, usesDefaultDatabasePassword } from './config.ts';
import { DEFAULT_TRUSTED_PROXIES } from './trusted-proxies.ts';

/** The least a server needs, as environment variables. */
const required = {
  DATABASE_URL: 'postgres://openscrum:a-password@localhost:5432/openscrum',
  AUTH_SECRET: 'x'.repeat(32),
  PUBLIC_URL: 'https://scrum.example.com',
};
const email = {
  EMAIL_FROM: 'OpenSCRUM <noreply@example.com>',
  SMTP_URL: 'smtps://user:secret@smtp.example.com:465',
};

describe('configuration', () => {
  test('a hosted service will not start without email', () => {
    assert.throws(
      () => parseConfig({ ...required, MULTI_TENANT: 'true' }),
      /MULTI_TENANT=true needs email, so that addresses are verified/,
    );
    assert.equal(parseConfig({ ...required, MULTI_TENANT: 'true', ...email }).MULTI_TENANT, true);
    const withResend = { EMAIL_FROM: email.EMAIL_FROM, RESEND_API_KEY: 're_key' };
    assert.equal(parseConfig({ ...required, MULTI_TENANT: 'true', ...withResend }).MULTI_TENANT, true);
  });

  test('a self-hosted install starts without email', () => {
    assert.equal(parseConfig(required).MULTI_TENANT, false);
    assert.equal(parseConfig({ ...required, MULTI_TENANT: 'false' }).MULTI_TENANT, false);
  });

  test('TRUSTED_PROXIES defaults to the Compose network, also when Compose passes it empty', () => {
    assert.equal(parseConfig(required).TRUSTED_PROXIES, DEFAULT_TRUSTED_PROXIES);
    assert.equal(parseConfig({ ...required, TRUSTED_PROXIES: '' }).TRUSTED_PROXIES, DEFAULT_TRUSTED_PROXIES);
    assert.equal(parseConfig({ ...required, TRUSTED_PROXIES: '10.0.0.2' }).TRUSTED_PROXIES, '10.0.0.2');
  });

  test('TRUSTED_PROXIES that are not addresses or ranges are refused, by name', () => {
    assert.throws(
      () => parseConfig({ ...required, TRUSTED_PROXIES: '10.0.0.0/8, caddy' }),
      /TRUSTED_PROXIES takes addresses and CIDR ranges separated by commas, not: caddy\./,
    );
  });

  test('the default database password is noticed', () => {
    assert.equal(usesDefaultDatabasePassword('postgres://openscrum:openscrum@db:5432/openscrum'), true);
    assert.equal(usesDefaultDatabasePassword('postgres://openscrum:s3cret@db:5432/openscrum'), false);
    assert.equal(usesDefaultDatabasePassword('postgres://openscrum@db:5432/openscrum'), false);
    assert.equal(usesDefaultDatabasePassword('not a url'), false);
  });

  test('ENCRYPTION_KEY and ENCRYPTION_KEY_PREVIOUS are optional and require at least 32 characters', () => {
    assert.equal(parseConfig(required).ENCRYPTION_KEY, undefined);
    assert.equal(parseConfig({ ...required, ENCRYPTION_KEY: '' }).ENCRYPTION_KEY, undefined);
    const keyA = 'a'.repeat(32);
    const keyB = 'b'.repeat(32);
    const parsed = parseConfig({ ...required, ENCRYPTION_KEY: keyA, ENCRYPTION_KEY_PREVIOUS: keyB });
    assert.equal(parsed.ENCRYPTION_KEY, keyA);
    assert.equal(parsed.ENCRYPTION_KEY_PREVIOUS, keyB);
    assert.throws(() => parseConfig({ ...required, ENCRYPTION_KEY: 'too-short' }));
    assert.throws(() => parseConfig({ ...required, ENCRYPTION_KEY_PREVIOUS: 'too-short' }));
  });

  test('Slack and Microsoft Teams bot environment variables validate pairing', () => {
    assert.throws(
      () => parseConfig({ ...required, SLACK_BOT_TOKEN: 'xoxb-123' }),
      /SLACK_SIGNING_SECRET alongside SLACK_BOT_TOKEN/,
    );
    assert.equal(
      parseConfig({ ...required, SLACK_SIGNING_SECRET: 'sec', SLACK_BOT_TOKEN: 'xoxb-123' }).SLACK_BOT_TOKEN,
      'xoxb-123',
    );
    assert.equal(parseConfig({ ...required, SLACK_SIGNING_SECRET: 'sec' }).SLACK_SIGNING_SECRET, 'sec');

    assert.throws(
      () => parseConfig({ ...required, TEAMS_BOT_APP_ID: 'app-id' }),
      /TEAMS_BOT_APP_ID and TEAMS_BOT_APP_PASSWORD/,
    );
    assert.throws(
      () => parseConfig({ ...required, TEAMS_BOT_TENANT_ID: 'tenant-1' }),
      /TEAMS_BOT_TENANT_ID needs TEAMS_BOT_APP_ID/,
    );
    const teams = parseConfig({
      ...required,
      TEAMS_BOT_APP_ID: 'app-id',
      TEAMS_BOT_APP_PASSWORD: 'app-password',
      TEAMS_BOT_TENANT_ID: 'tenant-1',
    });
    assert.equal(teams.TEAMS_BOT_TENANT_ID, 'tenant-1');
  });

  test('external quota and billing portal hooks require MULTI_TENANT=true and QUOTA_API_SECRET', () => {
    const secret = 'q'.repeat(32);
    assert.throws(
      () => parseConfig({ ...required, QUOTA_API_SECRET: secret }),
      /only supported when MULTI_TENANT=true/,
    );
    assert.throws(
      () =>
        parseConfig({
          ...required,
          MULTI_TENANT: 'true',
          ...email,
          BILLING_URL: 'https://app.example.com/billing',
        }),
      /Set QUOTA_API_SECRET alongside BILLING_URL or BILLING_EVENTS_URL/,
    );
    const parsed = parseConfig({
      ...required,
      MULTI_TENANT: 'true',
      ...email,
      QUOTA_API_SECRET: secret,
      BILLING_URL: 'https://app.example.com/billing',
      BILLING_EVENTS_URL: 'http://billing:3001/internal/org-deleted',
    });
    assert.equal(parsed.QUOTA_API_SECRET, secret);
    assert.equal(parsed.BILLING_URL, 'https://app.example.com/billing');
  });
});
