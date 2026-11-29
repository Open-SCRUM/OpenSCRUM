import assert from 'node:assert/strict';
import { test } from 'node:test';

// The settings are read when the configuration loads, so they are set before
// the app is imported.
process.env.TERMS_URL = 'https://open-scrum.com/terms';
process.env.PRIVACY_URL = 'https://open-scrum.com/privacy';
process.env.SUPPORT_EMAIL = 'support@open-scrum.com';
const { hosted, selfHosted } = await import('./testing.ts');
const { config } = await import('./config.ts');

const instance = async (app: typeof hosted) =>
  (await app.inject({ method: 'GET', url: '/api/instance' })).json();

test('the instance offers its terms, privacy policy and support address when they are set', async () => {
  for (const app of [hosted, selfHosted]) {
    const { termsUrl, privacyUrl, supportEmail } = await instance(app);
    assert.deepEqual(
      { termsUrl, privacyUrl, supportEmail },
      {
        termsUrl: 'https://open-scrum.com/terms',
        privacyUrl: 'https://open-scrum.com/privacy',
        supportEmail: 'support@open-scrum.com',
      },
    );
  }
});

test('without them, the instance answers as before, with none of them', async (t) => {
  const set = { ...config };
  t.after(() => Object.assign(config, set));
  Object.assign(config, { TERMS_URL: undefined, PRIVACY_URL: undefined, SUPPORT_EMAIL: undefined });

  assert.deepEqual(Object.keys(await instance(hosted)).sort(), [
    'organisationCreationOpen',
    'passwordSignInEnabled',
    'sendsEmail',
    'signInProviders',
    'signUpOpen',
    'sourceUrl',
    'ssoProviders',
  ]);
});
