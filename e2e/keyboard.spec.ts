// What axe cannot see, checked at every page and every meeting state that
// axe looks at (the journeys in journeys.ts, on a second set of meetings of
// their own, see seed.ts):
//
// - Tab alone (desktop): every stop shows where focus is, is not wholly
//   hidden under anything drawn over it (such as the sticky header), and
//   moves on; focus is never stuck; on a page with a header, the first stop
//   is "Skip to content". While a menu or dialog is open, focus is inside it.
// - Text spacing (WCAG 1.4.12): with the spacing it asks for, nothing is cut off.
// - Reflow at 320 CSS pixels (1.4.10, which is also 400% zoom of a 1280px
//   window): nothing scrolls sideways.
//
// On a desktop the journeys themselves are done with the keyboard (see
// press in journeys.ts). Then, on their own: the skip link, the switch that
// turns single-key shortcuts off (2.1.4), and reduced motion.
import type { Page } from '@playwright/test';
import { contextAs, expect, test } from './fixtures.ts';
import {
  MEETING_JOURNEYS,
  open,
  pagesSignedIn,
  signedOutPages,
  type Check,
  type Journey,
} from './journeys.ts';

/** Where focus is now: what it is on, whether its focus shows, and whether something drawn over it hides it. */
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
    // Red) is visually hidden, and shows its focus on the label, or on what
    // is drawn inside it, instead.
    const hidden = rect.width <= 1 || rect.height <= 1;
    const label = hidden ? (element.closest('label') ?? (element.id ? document.querySelector(`label[for="${element.id}"]`) : null)) : null;
    const showing = label ? [label, ...label.querySelectorAll('*')] : [element];
    const marked = (candidate: Element) => {
      const computed = candidate === element ? style : getComputedStyle(candidate);
      return (computed.outlineStyle !== 'none' && parseFloat(computed.outlineWidth) >= 1) || computed.boxShadow !== 'none';
    };
    const shows = showing.some(marked);
    const name =
      element.getAttribute('aria-label') ||
      (element as HTMLElement).innerText?.trim().slice(0, 40) ||
      element.getAttribute('placeholder') ||
      element.tagName.toLowerCase();
    return {
      // A date or time field keeps focus while Tab moves through its parts (day, month, year).
      parts: element instanceof HTMLInputElement && /^(date|time|datetime-local|month|week)$/.test(element.type),
      // Radix's invisible sentinels at the edges of an open menu or dialog, which pass focus on at once.
      guard: element.hasAttribute('data-radix-focus-guard'),
      key: `${element.tagName}:${name}:${Math.round(rect.left)},${Math.round(rect.top + scrollY)}`,
      name: `${element.tagName.toLowerCase()} "${name}"`,
      visible: shows,
      obscured: covered,
      drawn: rect.width > 0 && rect.height > 0,
    };
  });

/** Puts the start of Tab at the top of the page, as on arriving at it, whatever has focus now. */
const fromTheTop = (page: Page) =>
  page.evaluate(() => {
    const start = document.createElement('span');
    start.tabIndex = -1;
    document.body.prepend(start);
    start.focus();
    start.remove();
  });

/** The most Tab stops a page is walked through: a page with more fails, so that every page is walked to its end. */
const MOST_STOPS = 200;

/** Tab through the page from the top to its end, and back a little with Shift+Tab. */
async function walk(page: Page, state: string, skippable: boolean, problems: string[]) {
  await fromTheTop(page);
  await page.keyboard.press('Tab');
  let first = await focused(page);
  if (first?.guard) {
    await page.keyboard.press('Tab');
    first = await focused(page);
  }
  if (skippable && !first?.name.startsWith('a "Skip to content"')) {
    problems.push(`${state}: the first Tab stop is ${first?.name ?? 'nothing'}, not the skip link`);
  }
  const seen = new Set<string>();
  let previous: string | undefined;
  let repeats = 0;
  let ended = false;
  for (let press = 0; press < MOST_STOPS * 2 && !ended; press++) {
    const now = press === 0 ? first : await focused(page);
    // Past the last stop, out of the page (no trap), or round to the start again.
    if (!now || seen.has(now.key)) {
      ended = true;
      break;
    }
    if (now.guard) {
      await page.keyboard.press('Tab');
      continue;
    }
    if (now.key === previous && now.parts && ++repeats < 4) {
      await page.keyboard.press('Tab');
      continue;
    }
    if (now.key !== previous) repeats = 0;
    if (!now.drawn) problems.push(`${state}: focus is on ${now.name}, which is not drawn`);
    else if (!now.visible) problems.push(`${state}: focus on ${now.name} does not show (after ${previous ?? "the start"})`);
    if (now.obscured) problems.push(`${state}: focus on ${now.name} is hidden under something drawn over it`);
    if (now.key === previous) {
      problems.push(`${state}: focus is stuck on ${now.name}`);
      ended = true;
      break;
    }
    seen.add(now.key);
    previous = now.key;
    if (seen.size >= MOST_STOPS) break;
    await page.keyboard.press('Tab');
  }
  if (!ended) problems.push(`${state}: more than ${MOST_STOPS} Tab stops, so the walk did not reach the end`);
  // Back up again with Shift+Tab, which is where a sticky header covers things.
  for (let stop = 0; stop < 15; stop++) {
    await page.keyboard.press('Shift+Tab');
    const now = await focused(page);
    if (!now) break;
    if (now.obscured) problems.push(`${state}: going back, focus on ${now.name} is hidden under something drawn over it`);
  }
}

/** With the spacing 1.4.12 asks for, nothing is cut off. Text shortened on purpose, with an ellipsis or a clamp, does not count. */
async function spacing(page: Page, state: string, problems: string[]) {
  const style = await page.addStyleTag({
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
        const computed = getComputedStyle(element);
        const hides = (value: string) => value === 'hidden' || value === 'clip';
        if (!hides(computed.overflowX) && !hides(computed.overflowY)) return false;
        if (computed.textOverflow === 'ellipsis' || computed.webkitLineClamp !== 'none') return false;
        return element.scrollHeight > element.clientHeight + 2 || element.scrollWidth > element.clientWidth + 2;
      })
      .slice(0, 5)
      .map((element) => `${element.tagName.toLowerCase()} "${(element as HTMLElement).innerText.trim().slice(0, 40)}"`),
  );
  await style.evaluate((element) => (element as Element).remove());
  if (clipped.length) problems.push(`${state}: cut off with more text spacing: ${clipped.join(', ')}`);
}

/** At 320 CSS pixels wide, nothing scrolls sideways (a row that scrolls on purpose does not count). */
async function reflow(page: Page, state: string, problems: string[]) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(200);
  const overflow = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const wide = [...document.querySelectorAll('body *')]
      .filter((element) => element.getBoundingClientRect().right > width + 1 && !element.closest('.overflow-x-auto'))
      .slice(0, 3)
      .map((element) => `${element.tagName.toLowerCase()}.${String(element.className).slice(0, 60)}`);
    return { scrolls: document.documentElement.scrollWidth > width + 1, wide };
  });
  await page.setViewportSize(size);
  // Back at full width, for the parts of the page that sort themselves by width as it runs.
  await page.waitForTimeout(300);
  if (overflow.scrolls) problems.push(`${state}: scrolls sideways at 320px: ${overflow.wide.join(', ')}`);
}

/** The keyboard, spacing and reflow checks as a journey's check, collecting what fails. */
function checks(isMobile: boolean, problems: string[]): Check {
  return async (page, state, options = {}) => {
    await page.waitForLoadState('networkidle');
    if (options.within) {
      const inside = await page.evaluate((selector) => !!document.activeElement?.closest(selector), options.within);
      if (!inside) problems.push(`${state}: focus is not inside the open ${options.within}`);
    } else if (!isMobile) {
      await walk(page, state, options.skippable ?? true, problems);
    }
    await spacing(page, state, problems);
    await reflow(page, state, problems);
  };
}

test.describe('keyboard, text spacing and reflow', () => {
  test.describe('signed out', () => {
    test.use({ person: 'nobody' });

    test('sign in, sign up and forgotten password', async ({ page, browser, theme, isMobile }, testInfo) => {
      const problems: string[] = [];
      await signedOutPages(page, { browser, theme, testInfo, isMobile, check: checks(isMobile, problems) });
      expect(problems, problems.join('\n')).toEqual([]);
    });
  });

  test.describe('meetings', () => {
    test.describe.configure({ mode: 'serial' });

    for (const [title, journey] of MEETING_JOURNEYS) {
      test(title, async ({ page, browser, theme, isMobile, seeded }, testInfo) => {
        test.setTimeout(240_000);
        const problems: string[] = [];
        const meetings = seeded.meetings[`${testInfo.project.name}:keyboard`]!;
        const on: Journey = { browser, theme, testInfo, isMobile, check: checks(isMobile, problems) };
        await journey(page, meetings, on);
        expect(problems, problems.join('\n')).toEqual([]);
      });
    }
  });

  // After the meetings, so that the action list has the item a retrospective added.
  test('every page signed in, and the account menu', async ({ page, browser, theme, isMobile, seeded }, testInfo) => {
    test.setTimeout(240_000);
    const problems: string[] = [];
    await pagesSignedIn(page, seeded, { browser, theme, testInfo, isMobile, check: checks(isMobile, problems) });
    expect(problems, problems.join('\n')).toEqual([]);
  });
});

test.describe('keyboard only', () => {
  test.skip(({ isMobile }) => isMobile, 'Tab is a desktop keyboard; phones are checked for spacing, reflow and targets.');

  test('the skip link moves focus to the page', async ({ page }) => {
    await open(page, '/');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page.locator('main#main')).toBeFocused();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('main'))).toBe(true);
  });

  test('single-key shortcuts can be turned off', async ({ page, seeded }, testInfo) => {
    const meetings = seeded.meetings[`${testInfo.project.name}:keyboard`]!;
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

  test('a guest can turn single-key shortcuts off, on their own meeting page', async ({
    page,
    browser,
    theme,
    seeded,
  }, testInfo) => {
    const meetings = seeded.meetings[`${testInfo.project.name}:keyboard`]!;
    // Voting, again if the meetings' journeys left the votes revealed.
    await open(page, `/planning/${meetings.planning.id}`);
    const again = page.getByRole('button', { name: 'Vote again' });
    const ownDeck = page.getByRole('group', { name: 'Your vote' });
    await expect(ownDeck.or(again)).toBeVisible();
    if (await again.isVisible()) {
      // It ignores presses until the reveal has settled, and says so.
      await expect(again).not.toHaveAttribute('aria-disabled', 'true');
      await again.focus();
      await page.keyboard.press('Enter');
    }
    await expect(ownDeck).toBeVisible();

    const context = await contextAs(browser, 'nobody', theme, testInfo);
    const guest = await context.newPage();
    await guest.goto(`/join/${meetings.planning.guestLink}`);
    await guest.getByLabel('Your name').fill('Sasha Guest');
    await guest.getByLabel('Your name').press('Enter');
    await guest.waitForURL(/\/guest\//);

    const deck = guest.getByRole('group', { name: 'Your vote' });
    const shortcuts = guest.getByRole('checkbox', { name: 'Single-key shortcuts in meetings' });
    await expect(shortcuts).toBeChecked();
    await expect(deck.locator('[aria-keyshortcuts]').first()).toBeAttached();
    await shortcuts.focus();
    await guest.keyboard.press('Space');
    await expect(shortcuts).not.toBeChecked();

    await expect(deck.locator('[aria-keyshortcuts]')).toHaveCount(0);
    await guest.locator('main').click({ position: { x: 1, y: 1 } });
    await guest.keyboard.press('8');
    await expect(deck.locator('[aria-pressed="true"]')).toHaveCount(0);

    // And on again: the 8 key votes.
    await shortcuts.focus();
    await guest.keyboard.press('Space');
    await guest.locator('main').click({ position: { x: 1, y: 1 } });
    await guest.keyboard.press('8');
    await expect(deck.getByRole('button', { name: '8', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await context.close();
  });
});

test.describe('jumping to a section', () => {
  test.skip(({ isMobile }) => isMobile, 'Checked on a desktop, wide and narrower.');

  // The page keeps room for the sticky header when it scrolls (scroll-padding-top,
  // for focus); a section jumped to must still land clear of the header and of
  // the jump menu, and stay the one marked as being read.
  for (const width of [1280, 1024]) {
    test(`organisation settings, ${width}px wide: the section stays marked and clear of the header`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await open(page, '/settings');
      const wide = width >= 1280;
      const ids = await page.locator('[data-settings-section][id]').evaluateAll((sections) =>
        sections.filter((section) => section.querySelector('h2')).map((section) => section.id),
      );
      expect(ids.length).toBeGreaterThan(3);
      const target = ids[2]!;
      if (wide) {
        await page.getByRole('navigation', { name: /./ }).locator(`a[href="#${target}"]`).focus();
        await page.keyboard.press('Enter');
      } else {
        await page.locator('select').first().selectOption(target);
      }
      // Past the moment a jump stays marked whatever the page says, then any scroll.
      await page.waitForTimeout(1_300);
      await page.evaluate(() => window.dispatchEvent(new Event('scroll')));
      await page.waitForTimeout(100);
      const marked = wide
        ? await page.locator('a[aria-current="true"]').getAttribute('href')
        : `#${await page.locator('select').first().inputValue()}`;
      expect(marked).toBe(`#${target}`);
      // Below everything pinned above it: the header, and the jump menu on a narrower screen.
      const { top, clear } = await page.evaluate((id) => {
        const heading = document.getElementById(id)!.querySelector('h2')!.getBoundingClientRect();
        const pinned = [...document.querySelectorAll<HTMLElement>('header, .sticky')]
          .filter((element) => getComputedStyle(element).position === 'sticky')
          .map((element) => element.getBoundingClientRect())
          .filter((box) => box.height > 0 && box.left < heading.right && box.right > heading.left);
        return { top: heading.top, clear: Math.max(0, ...pinned.map((box) => box.bottom)) };
      }, target);
      expect(top).toBeGreaterThanOrEqual(clear);
    });
  }
});

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('transitions and animations are cut', async ({ page, seeded }, testInfo) => {
    const meetings = seeded.meetings[`${testInfo.project.name}:keyboard`]!;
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
