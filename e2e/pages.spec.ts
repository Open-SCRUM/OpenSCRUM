// axe on every page outside a meeting (see journeys.ts for the list):
// signed out, and signed in as the owner. Meetings are in meetings.spec.ts.
// It runs after meetings.spec.ts (files run in name order), whose
// retrospective adds the action item that the team's action list is checked
// with, so it does not pass on its own: run the whole suite, or a project.
import { expectAccessible, test } from './fixtures.ts';
import { pagesSignedIn, signedOutPages, type Journey } from './journeys.ts';

const axe = (testInfo: Journey['testInfo']): Journey['check'] => (page, state, options) =>
  expectAccessible(page, testInfo, state, options?.within);

test.describe('signed out', () => {
  test.use({ person: 'nobody' });

  test('sign in, sign up and forgotten password', async ({ page, browser, theme, isMobile }, testInfo) => {
    await signedOutPages(page, { browser, theme, testInfo, isMobile, check: axe(testInfo) });
  });
});

test('every page signed in, and the account menu', async ({ page, browser, theme, isMobile, seeded }, testInfo) => {
  test.setTimeout(180_000);
  await pagesSignedIn(page, seeded, { browser, theme, testInfo, isMobile, check: axe(testInfo) });
});
