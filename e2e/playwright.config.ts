// The accessibility suite (`pnpm test:a11y`): axe and keyboard checks in a
// real browser against the built app, served by the real server on a
// throwaway database seeded with sample meetings. See global-setup.ts for what
// it starts, and docs/features/accessibility.md for what it covers.
import { defineConfig, devices } from '@playwright/test';
import { baseURL } from './environment.ts';
import type { Theme } from './fixtures.ts';

export default defineConfig<{ theme: Theme }>({
  testDir: '.',
  testMatch: '*.spec.ts',
  globalSetup: './global-setup.ts',
  // The tests share one seeded organisation, and the live meetings change as
  // they run (votes, reveals), so they run one file at a time.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  // No retries: the meeting journeys move their seeded meetings on (votes are
  // revealed, steps taken), so a second try would start from the wrong state.
  retries: 0,
  // The meeting tests walk through a whole meeting, checking it at each step.
  timeout: 120_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: './results/report' }]] : 'list',
  outputDir: './results/output',
  use: {
    baseURL,
    locale: 'en-GB',
    trace: 'retain-on-failure',
  },
  // Every page in both themes, on a desktop and on a phone (a touch screen,
  // so that the larger touch targets are what is checked there).
  projects: [
    { name: 'desktop-dark', use: { ...devices['Desktop Chrome'], theme: 'dark' } },
    { name: 'desktop-light', use: { ...devices['Desktop Chrome'], theme: 'light' } },
    { name: 'phone-dark', use: { ...devices['Pixel 7'], theme: 'dark' } },
    { name: 'phone-light', use: { ...devices['Pixel 7'], theme: 'light' } },
  ],
});
