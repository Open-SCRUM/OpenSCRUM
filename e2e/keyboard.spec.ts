// What axe cannot see, checked in the browser on the main pages and every
// meeting: moving through a page with Tab alone (every stop visible, not
// under the sticky header, and no trap), reflow at 320 CSS pixels (which is
// also what 400% zoom of a 1280px window gives), reduced motion, and the
// switch that turns single-key shortcuts off (WCAG 2.1.4).
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import type { Seeded } from './seed.ts';

type Meetings = Seeded['meetings'][string];

/** The pages walked through, signed in as the owner. */
const pages = (seeded: Seeded, meetings: Meetings): [string, string][] => [
  ['home', '/'],
  ['team settings', `/team/${seeded.teamId}/settings`],
  ['organisation settings', '/settings'],
  ['account', '/account'],
  ['actions', '/actions'],
  ['planning', `/planning/${meetings.planning.id}`],
  ['async planning', `/planning/${meetings.asyncPlanning.id}`],
  ['retrospective', `/retrospectives/${meetings.retrospective.id}`],
  ['async retrospective', `/retrospectives/${meetings.asyncRetrospective.id}`],
  ['refinement', `/refinement/${meetings.refinement.id}`],
  ['health check', `/health-checks/${meetings.healthCheck.id}`],
  ['stand-up', `/standups/${meetings.standup.id}`],
  ['capacity', `/capacity/${seeded.capacity.id}`],
];

async function open(page: Page, url: string) {
  await page.goto(url);
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  await page.waitForLoadState('networkidle');
}

/** Where focus is now: a description of the element, how its focus shows, and whether the sticky header covers it. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    if (!element || element === document.body) return null;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    // Covered: at every one of a few points across it, something else is drawn on top.
    const inset = (from: number, size: number, part: number) => from + Math.max(1, Math.min(size - 1, size * part));
    const points = [0.5, 0.15, 0.85].flatMap((x) =>
      [0.5, 0.15, 0.85].map((y) => [inset(rect.left, rect.width, x), inset(rect.top, rect.height, y)] as const),
    );
    const onScreen = points.filter(([x, y]) => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight);
    const covered =
      onScreen.length > 0 &&
      onScreen.every(([x, y]) => {
        const top = document.elementFromPoint(x, y);
        return !!top && !element.contains(top) && !top.contains(element);
      });
    // An input drawn as its label (such as a health check's Green, Amber and
    // Red) is visually hidden, and shows its focus on the label instead.
    const hidden = rect.width <= 1 || rect.height <= 1;
    const shows = hidden ? (element.closest('label') ?? (element.id && document.querySelector(`label[for="${element.id}"]`))) : element;
    const shown = shows ? getComputedStyle(shows) : style;
    const outline = shown.outlineStyle !== 'none' && parseFloat(shown.outlineWidth) >= 1;
    const ring = shown.boxShadow !== 'none';
    const name =
      element.getAttribute('aria-label') ||
      (element as HTMLElement).innerText?.trim().slice(0, 40) ||
      element.getAttribute('placeholder') ||
      element.tagName.toLowerCase();
    return {
      key: `${element.tagName}:${name}:${Math.round(rect.left)},${Math.round(rect.top + scrollY)}`,
      name: `${element.tagName.toLowerCase()} "${name}"`,
      visible: outline || ring,
      // Wholly hidden by something drawn over it, such as the sticky header (2.4.11).
      obscured: covered,
      // Drawn at all: an element with no size cannot show where focus is.
      drawn: rect.width > 0 && rect.height > 0,
    };
  });

test.describe('keyboard only', () => {
  test.skip(({ isMobile }) => isMobile, 'Tab is a desktop keyboard; phones are checked for reflow and targets.');

  test('every page can be moved through with Tab, focus always shows and is never trapped or covered', async ({
    page,
    seeded,
    meetings,
  }) => {
    test.setTimeout(240_000);
    const problems: string[] = [];
    for (const [label, url] of pages(seeded, meetings)) {
      await open(page, url);
      // The first stop on every page in the shell is the skip link.
      await page.keyboard.press('Tab');
      const first = await focused(page);
      if (first && !first.name.startsWith('a "Skip to content"')) {
        problems.push(`${label}: the first Tab stop is ${first.name}, not the skip link`);
      }
      const seen = new Set<string>();
      let previous = first?.key;
      for (let stop = 0; stop < 60; stop++) {
        const now = await focused(page);
        if (!now) break; // Past the last stop, out of the page: no trap.
        if (!now.drawn) problems.push(`${label}: focus is on ${now.name}, which is not drawn`);
        else if (!now.visible) problems.push(`${label}: focus on ${now.name} does not show`);
        if (now.obscured) problems.push(`${label}: focus on ${now.name} is hidden under something drawn over it`);
        if (stop > 0 && now.key === previous) {
          problems.push(`${label}: focus is stuck on ${now.name}`);
          break;
        }
        if (seen.has(now.key)) break; // Round to the start again.
        seen.add(now.key);
        previous = now.key;
        await page.keyboard.press('Tab');
      }
      // And back again with Shift+Tab, which is where a sticky header covers things.
      for (let stop = 0; stop < 15; stop++) {
        await page.keyboard.press('Shift+Tab');
        const now = await focused(page);
        if (!now) break;
        if (now.obscured) problems.push(`${label}: going back, focus on ${now.name} is hidden under something drawn over it`);
      }
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });

  test('the skip link moves focus to the page', async ({ page }) => {
    await open(page, '/');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page.locator('main#main')).toBeFocused();
    await page.keyboard.press('Tab');
    const after = await focused(page);
    expect(await page.evaluate(() => !!document.activeElement?.closest('main'))).toBe(true);
    expect(after).not.toBeNull();
  });

  test('a planning vote and reveal by keyboard alone, and focus lands on the verdict', async ({ page, meetings }) => {
    await open(page, `/planning/${meetings.keyboardPlanning.id}`);
    // Vote again, if an earlier test left the votes revealed.
    const again = page.getByRole('button', { name: 'Vote again' });
    if (await again.isVisible()) {
      await again.focus();
      await page.keyboard.press('Enter');
    }
    const deck = page.getByRole('group', { name: 'Your vote' });
    const eight = deck.getByRole('button', { name: '8', exact: true });
    await eight.focus();
    await page.keyboard.press('Enter');
    await expect(eight).toHaveAttribute('aria-pressed', 'true');
    const reveal = page.getByRole('button', { name: 'Reveal votes' });
    await reveal.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 3 }).first()).toBeFocused();
  });

  test('single-key shortcuts can be turned off', async ({ page, meetings }) => {
    await open(page, '/account');
    const shortcuts = page.getByRole('checkbox', { name: 'Single-key shortcuts in meetings' });
    await expect(shortcuts).toBeChecked();
    await shortcuts.focus();
    await page.keyboard.press('Space');
    await expect(shortcuts).not.toBeChecked();

    await open(page, `/planning/${meetings.asyncPlanning.id}`);
    const deck = page.getByRole('group', { name: 'Your vote' });
    await expect(deck.locator('[aria-keyshortcuts]')).toHaveCount(0);
    await page.keyboard.press('5');
    await expect(deck.locator('[aria-pressed="true"]')).toHaveCount(0);

    await open(page, '/account');
    await page.getByRole('checkbox', { name: 'Single-key shortcuts in meetings' }).click();
  });
});

test.describe('reflow at 320 CSS pixels', () => {
  test.use({ viewport: { width: 320, height: 640 } });

  test('no page scrolls sideways', async ({ page, seeded, meetings }) => {
    test.setTimeout(180_000);
    const problems: string[] = [];
    for (const [label, url] of pages(seeded, meetings)) {
      await open(page, url);
      const overflow = await page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        const wide = [...document.querySelectorAll('body *')]
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            // What sticks out of the page, not what a scrolling row holds.
            return rect.right > width + 1 && !element.closest('.overflow-x-auto, [data-scrolls]');
          })
          .slice(0, 3)
          .map((element) => `${element.tagName.toLowerCase()}.${String(element.className).slice(0, 60)}`);
        return { scrolls: document.documentElement.scrollWidth > width + 1, wide };
      });
      if (overflow.scrolls) problems.push(`${label} scrolls sideways at 320px: ${overflow.wide.join(', ')}`);
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });
});

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('transitions and animations are cut', async ({ page, meetings }) => {
    await open(page, `/planning/${meetings.planning.id}`);
    const durations = await page.evaluate(() =>
      [...document.querySelectorAll('button')].slice(0, 30).map((element) => {
        const style = getComputedStyle(element);
        return Math.max(parseFloat(style.transitionDuration), parseFloat(style.animationDuration) || 0);
      }),
    );
    expect(Math.max(...durations)).toBeLessThan(0.01);
  });
});

test.describe('text spacing', () => {
  test.skip(({ isMobile }) => isMobile, 'Checked once, on a desktop.');

  // WCAG 1.4.12: with this much spacing nothing may be cut off. Text that the
  // design shortens on purpose (an ellipsis or a clamp, with the whole of it
  // in a tooltip and for screen readers) is not counted.
  test('nothing is cut off with the spacing WCAG 1.4.12 asks for', async ({ page, seeded, meetings }) => {
    test.setTimeout(180_000);
    const problems: string[] = [];
    for (const [label, url] of pages(seeded, meetings)) {
      await open(page, url);
      await page.addStyleTag({
        content: `* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }
                  p { margin-bottom: 2em !important; }`,
      });
      await page.waitForTimeout(100);
      const clipped = await page.evaluate(() =>
        [...document.querySelectorAll('body *')]
          .filter((element) => {
            if (!(element instanceof HTMLElement) || !element.innerText?.trim()) return false;
            if (element.closest('.sr-only, [aria-hidden="true"]')) return false;
            // Visually hidden, for screen readers only, however the class is applied.
            const box = element.getBoundingClientRect();
            if (box.width <= 1 || box.height <= 1) return false;
            const style = getComputedStyle(element);
            const hides = (value: string) => value === 'hidden' || value === 'clip';
            if (!hides(style.overflowX) && !hides(style.overflowY)) return false;
            if (style.textOverflow === 'ellipsis' || style.webkitLineClamp !== 'none') return false;
            return element.scrollHeight > element.clientHeight + 2 || element.scrollWidth > element.clientWidth + 2;
          })
          .slice(0, 5)
          .map((element) => `${element.tagName.toLowerCase()} "${(element as HTMLElement).innerText.trim().slice(0, 40)}"`),
      );
      if (clipped.length) problems.push(`${label}: ${clipped.join(', ')}`);
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });
});
