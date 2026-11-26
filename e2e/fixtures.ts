// What every accessibility test shares: the theme it runs in (each Playwright
// project sets one), a browser signed in as a seeded person, the seeded ids,
// and the axe check.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import { paths } from './environment.ts';
import type { Seeded } from './seed.ts';

export type Theme = 'dark' | 'light';
type Person = 'owner' | 'member' | 'nobody';

/** The rules checked: WCAG 2.0, 2.1 and 2.2, levels A and AA. */
const WCAG_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];
/** Violations at these levels fail a test; the others are reported alongside it. */
const FAILING = new Set(['serious', 'critical']);

const seeded = (): Seeded => JSON.parse(readFileSync(path.join(paths.state, 'seed.json'), 'utf8'));

/** A new browser context as `person`, in `theme`. */
export async function contextAs(browser: Browser, person: Person, theme: Theme, testInfo: TestInfo) {
  const context = await browser.newContext({
    ...testInfo.project.use,
    storageState: person === 'nobody' ? undefined : path.join(paths.state, `${person}.json`),
  });
  await context.addInitScript((chosen) => {
    try {
      localStorage.setItem('theme', chosen);
    } catch {
      // Storage refused: the page stays dark.
    }
  }, theme);
  return context;
}

/**
 * Runs axe on the page as it is now and fails on any serious or critical
 * violation of WCAG 2.2 A or AA. Less severe ones are attached to the report.
 * Every violation found, of any impact, is also added to
 * results/violations.jsonl, for the audit's record.
 *
 * `within` limits the check to part of the page. It is for open overlays
 * (menus, dialogs, sheets): while one is open, Radix hides the page behind it
 * from assistive technology with aria-hidden and keeps focus inside the
 * overlay, which axe cannot see, so it reports the hidden page as focusable.
 * The page behind is checked on its own, with the overlay closed.
 */
export async function expectAccessible(page: Page, testInfo: TestInfo, state: string, within?: string) {
  // Colours are measured at rest: after the fonts, and after every animation
  // and transition that ends (such as a reveal), but not the ones that never do.
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(requestAnimationFrame);
    const ending = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity);
    // A paused animation never finishes, so the wait is cut short.
    const settled = Promise.all(ending.map((animation) => animation.finished.catch(() => undefined)));
    await Promise.race([settled, new Promise((resolve) => setTimeout(resolve, 2000))]);
  });
  await page.waitForTimeout(150);
  let builder = new AxeBuilder({ page }).withTags(WCAG_AA);
  if (within) builder = builder.include(within);
  const { violations } = await builder.analyze();

  const describe = (list: typeof violations) =>
    list
      .map(
        (violation) =>
          `[${violation.impact}] ${violation.id}: ${violation.help}\n` +
          violation.nodes
            .slice(0, 6)
            .map(
              (node) =>
                `    ${node.target.join(' ')}\n      ${node.html.slice(0, 200)}\n      ` +
                (node.failureSummary ?? '').replace(/\n/g, '\n      '),
            )
            .join('\n'),
      )
      .join('\n');

  mkdirSync(paths.state, { recursive: true });
  for (const violation of violations) {
    const nodes = violation.nodes.map((node) => ({
      target: node.target.join(' '),
      html: node.html.slice(0, 200),
      summary: node.failureSummary,
    }));
    const { id, impact, help } = violation;
    const record = { project: testInfo.project.name, state, url: new URL(page.url()).pathname, id, impact, help, nodes };
    appendFileSync(path.join(paths.state, '..', 'violations.jsonl'), `${JSON.stringify(record)}\n`);
  }

  const failing = violations.filter((violation) => FAILING.has(violation.impact ?? ''));
  const others = violations.filter((violation) => !FAILING.has(violation.impact ?? ''));
  if (others.length) {
    testInfo.annotations.push({ type: 'axe (moderate or minor)', description: `${state}\n${describe(others)}` });
  }
  // A11Y_SOFT=1 records the failure and carries on, to see everything a page fails in one run.
  (process.env.A11Y_SOFT ? expect.soft : expect)(
    failing.map((violation) => `${violation.impact} ${violation.id}`),
    `Serious or critical axe violations on ${state} (${page.url()}):\n${describe(failing)}\n`,
  ).toEqual([]);
}

type Meetings = Seeded['meetings'][string];

export const test = base.extend<{ theme: Theme; person: Person; seeded: Seeded; meetings: Meetings }, object>({
  theme: ['dark', { option: true }],
  person: ['owner', { option: true }],
  seeded: async ({}, use) => use(seeded()),
  // This project's own meetings (see seed.ts).
  meetings: async ({ seeded }, use, testInfo) => use(seeded.meetings[testInfo.project.name]!),
  // The default page is signed in as `person` (the owner unless a test says
  // otherwise) and shown in the project's theme.
  context: async ({ browser, person, theme }, use, testInfo) => {
    const context = await contextAs(browser, person, theme, testInfo);
    await use(context);
    await context.close();
  },
});

export { expect };
