// axe on every page outside a meeting: signed out, the lists of meetings, and
// the settings. Meetings themselves, in their states, are in meetings.spec.ts.
import { expect, expectAccessible, test } from './fixtures.ts';

test.describe('signed out', () => {
  test.use({ person: 'nobody' });

  for (const [name, url] of [
    ['sign in', '/sign-in'],
    ['sign up', '/sign-up'],
    ['forgot password', '/forgot-password'],
  ] as const) {
    test(name, async ({ page }, testInfo) => {
      await page.goto(url);
      await page.getByRole('heading', { level: 1 }).first().waitFor();
      // Each page names its tab (WCAG 2.4.2).
      await expect(page).toHaveTitle(/.+ · OpenSCRUM$/);
      await expectAccessible(page, testInfo, name);
    });
  }
});

test.describe('signed in', () => {
  const pages: [string, string | ((seeded: { teamId: string }) => string)][] = [
    ['home', '/'],
    ['team', '/team'],
    ['team settings', ({ teamId }) => `/team/${teamId}/settings`],
    ['actions', '/actions'],
    ['account', '/account'],
    ['organisation settings', '/settings'],
    ['instance settings', '/instance'],
    ['planning list', '/planning'],
    ['refinement list', '/refinement'],
    ['retrospective list', '/retrospectives'],
    ['health check list', '/health-checks'],
    ['health check history', '/health-checks/history'],
    ['stand-up list', '/standups'],
    ['capacity', '/capacity'],
  ];

  for (const [name, url] of pages) {
    test(name, async ({ page, seeded }, testInfo) => {
      await page.goto(typeof url === 'string' ? url : url(seeded));
      await page.getByRole('heading', { level: 1 }).first().waitFor();
      await page.waitForLoadState('networkidle');
      await expect(page).toHaveTitle(/.+ · OpenSCRUM$/);
      await expectAccessible(page, testInfo, name);
    });
  }

  test('account menu open', async ({ page }, testInfo) => {
    await page.goto('/');
    await page.getByRole('heading', { level: 1 }).first().waitFor();
    await page.getByRole('button', { name: /account|alex/i }).first().click();
    await page.getByRole('menu').waitFor();
    await expectAccessible(page, testInfo, 'account menu', '[role="menu"]');
  });
});
