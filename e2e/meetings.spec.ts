// axe on every kind of meeting, in the states that matter: before and after
// a reveal, with guests and observers, live and async. Each project has its
// own meetings (see seed.ts), so these run in order within a file and build
// on each other's state: they are serial.
import type { Browser, Page, TestInfo } from '@playwright/test';
import { contextAs, expect, expectAccessible, test, type Theme } from './fixtures.ts';

test.describe.configure({ mode: 'serial' });

/** Opens a meeting page and waits for it to load. */
async function open(page: Page, url: string) {
  await page.goto(url);
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  await page.waitForLoadState('networkidle');
  // The tab is named after the meeting (WCAG 2.4.2).
  await expect(page).toHaveTitle(/.+ · OpenSCRUM$/);
}

/** Joins a meeting by its guest link in a browser of its own, and returns the guest's page. */
async function joinAsGuest(browser: Browser, theme: Theme, testInfo: TestInfo, link: string, name: string) {
  const context = await contextAs(browser, 'nobody', theme, testInfo);
  const page = await context.newPage();
  await page.goto(`/join/${link}`);
  await page.getByLabel('Your name').fill(name);
  await expectAccessible(page, testInfo, 'guest join page');
  await page.getByLabel('Your name').press('Enter');
  await page.waitForURL(/\/guest\//);
  await page.waitForLoadState('networkidle');
  return page;
}

/** The open overlay to check on its own, if one is open (see expectAccessible). */
async function overlay(page: Page) {
  for (const selector of ['[role="dialog"]', '[role="alertdialog"]', '[role="menu"]', '[role="listbox"]']) {
    if (await page.locator(selector).first().isVisible().catch(() => false)) return selector;
  }
  return undefined;
}

/** Confirms the dialog a step asks about, checking the dialog itself first. */
async function confirm(page: Page, testInfo: TestInfo, state: string) {
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  if (await dialog.isVisible().catch(() => false)) {
    await expectAccessible(page, testInfo, `${state} (confirmation)`, '[role="alertdialog"], [role="dialog"]');
    await dialog.getByRole('button').last().click();
  }
}

test.describe('planning poker', () => {
  test('live: before votes, voting, revealed, with a guest and an observer', async ({
    page,
    browser,
    theme,
    meetings,
  }, testInfo) => {
    await open(page, `/planning/${meetings.planning.id}`);
    await expectAccessible(page, testInfo, 'planning, before voting');

    // A guest joins and votes; the member watches without voting.
    const guest = await joinAsGuest(browser, theme, testInfo, meetings.planning.guestLink, 'Riley Guest');
    await expectAccessible(guest, testInfo, 'planning, as a guest');

    const memberContext = await contextAs(browser, 'member', theme, testInfo);
    const member = await memberContext.newPage();
    await open(member, `/planning/${meetings.planning.id}`);
    await member.getByRole('button', { name: 'Watch without voting' }).click();
    await expect(member.getByRole('button', { name: 'Vote instead' })).toBeVisible();
    await expectAccessible(member, testInfo, 'planning, as an observer');

    // Votes, by keyboard shortcut for the owner and by the card for the guest.
    await page.keyboard.press('3');
    await guest.getByRole('button', { name: /^5\b/ }).first().click();
    await expect(page.getByText(/2 of 2 voted/)).toBeVisible();
    await expectAccessible(page, testInfo, 'planning, everyone voted');

    await page.getByRole('button', { name: 'Reveal votes' }).click();
    await expect(page.getByRole('heading', { name: /Votes|Agreed|Split/ })).toBeVisible();
    await expectAccessible(page, testInfo, 'planning, revealed');
    await expectAccessible(guest, testInfo, 'planning, revealed, as a guest');
    await expectAccessible(member, testInfo, 'planning, revealed, as an observer');

    await page.getByText('Show spread').click();
    await expectAccessible(page, testInfo, 'planning, revealed, spread shown');

    await guest.context().close();
    await memberContext.close();
  });

  test('async', async ({ page, meetings }, testInfo) => {
    await open(page, `/planning/${meetings.asyncPlanning.id}`);
    await expectAccessible(page, testInfo, 'async planning');
  });

  test('presenter view', async ({ page, meetings, isMobile }, testInfo) => {
    test.skip(isMobile, 'The presenter view is for a shared screen; a phone has no Present button.');
    await open(page, `/planning/${meetings.planning.id}`);
    await page.getByRole('button', { name: /Present/ }).first().click();
    await expectAccessible(page, testInfo, 'planning, presenter view');
    await page.keyboard.press('Escape');
  });
});

test.describe('retrospective', () => {
  test('live: writing, revealed, voting, discussing, with a guest', async ({ page, browser, theme, meetings }, testInfo) => {
    await open(page, `/retrospectives/${meetings.retrospective.id}`);
    await expectAccessible(page, testInfo, 'retrospective, writing');

    const guest = await joinAsGuest(browser, theme, testInfo, meetings.retrospective.guestLink, 'Riley Guest');
    await expectAccessible(guest, testInfo, 'retrospective, writing, as a guest');

    const write = page.getByPlaceholder('Write a card').first();
    await write.fill('The release went out on time');
    await write.press('Enter');
    await guest.getByPlaceholder('Write a card').first().fill('Too many meetings');
    await guest.getByPlaceholder('Write a card').first().press('Enter');
    await expectAccessible(page, testInfo, 'retrospective, cards written');

    for (const [step, state] of [
      ['Reveal the cards', 'retrospective, revealed'],
      ['Start voting', 'retrospective, voting'],
      ['End voting', 'retrospective, discussing'],
    ] as const) {
      await page.getByRole('button', { name: step }).first().click();
      await confirm(page, testInfo, state);
      await expect(page.getByText(new RegExp(`Now at the`))).toBeAttached();
      await page.waitForLoadState('networkidle');
      await expectAccessible(page, testInfo, state);
      await expectAccessible(guest, testInfo, `${state}, as a guest`);
    }
    await guest.context().close();
  });

  test('async, with an icebreaker', async ({ page, meetings }, testInfo) => {
    await open(page, `/retrospectives/${meetings.asyncRetrospective.id}`);
    await expectAccessible(page, testInfo, 'async retrospective');
  });

  test('starting one: the template picker', async ({ page }, testInfo) => {
    await open(page, '/retrospectives');
    await page.getByRole('button', { name: 'Options', exact: true }).click();
    await expectAccessible(page, testInfo, 'retrospective start options: template, icebreaker, async', await overlay(page));
  });
});

test.describe('refinement', () => {
  test('live: answering, revealed, with a guest', async ({ page, browser, theme, meetings }, testInfo) => {
    await open(page, `/refinement/${meetings.refinement.id}`);
    await expectAccessible(page, testInfo, 'refinement, before answers');

    const guest = await joinAsGuest(browser, theme, testInfo, meetings.refinement.guestLink, 'Riley Guest');
    await expectAccessible(guest, testInfo, 'refinement, as a guest');

    await page.getByRole('button', { name: 'Yes, we understand it' }).click();
    await guest.getByRole('button', { name: 'Partly' }).click();
    await expect(page.getByText('2 of 2 answered')).toBeVisible();
    await expectAccessible(page, testInfo, 'refinement, everyone answered');

    await page.getByRole('button', { name: 'Reveal answers' }).click();
    await confirm(page, testInfo, 'refinement, revealed');
    await expect(page.getByRole('button', { name: 'Reveal answers' })).toBeHidden();
    await expectAccessible(page, testInfo, 'refinement, revealed');
    await expectAccessible(guest, testInfo, 'refinement, revealed, as a guest');
    await guest.context().close();
  });
});

test.describe('health check', () => {
  test('setting up, voting, revealed, with a guest', async ({ page, browser, theme, meetings }, testInfo) => {
    await open(page, `/health-checks/${meetings.healthCheck.id}`);
    await expectAccessible(page, testInfo, 'health check, setting up');

    await page.getByRole('button', { name: 'Start voting' }).click();
    await confirm(page, testInfo, 'health check, voting');
    await expectAccessible(page, testInfo, 'health check, voting');

    const guest = await joinAsGuest(browser, theme, testInfo, meetings.healthCheck.guestLink, 'Riley Guest');
    await expectAccessible(guest, testInfo, 'health check, voting, as a guest');

    // By keyboard, as the radios are drawn as their labels.
    const green = page.getByRole('radio', { name: 'Green' }).first();
    await green.focus();
    await page.keyboard.press('Space');
    await expect(green).toBeChecked();
    await guest.getByRole('radio', { name: 'Amber' }).first().focus();
    await guest.keyboard.press('Space');
    await expectAccessible(page, testInfo, 'health check, voted');

    await page.getByRole('button', { name: 'Reveal votes' }).click();
    await confirm(page, testInfo, 'health check, revealed');
    await expect(page.getByRole('button', { name: 'Reveal votes' })).toBeHidden();
    await expectAccessible(page, testInfo, 'health check, revealed');
    await expectAccessible(guest, testInfo, 'health check, revealed, as a guest');
    await guest.context().close();
  });
});

test.describe('stand-up', () => {
  test('writing, then live', async ({ page, meetings }, testInfo) => {
    await open(page, `/standups/${meetings.standup.id}`);
    await expectAccessible(page, testInfo, 'stand-up, before writing');

    await page.getByRole('textbox', { name: 'Yesterday' }).fill('Finished the export');
    await page.getByRole('textbox', { name: 'Today' }).fill('Start on search');
    await expect(page.getByText('Saved')).toBeVisible();
    await expectAccessible(page, testInfo, 'stand-up, written');

    await page.getByRole('button', { name: 'Start the live stand-up' }).click();
    await confirm(page, testInfo, 'stand-up, live');
    await expect(page.getByRole('button', { name: 'Next person' })).toBeVisible();
    await expectAccessible(page, testInfo, 'stand-up, live');
    await page.getByRole('button', { name: 'Next person' }).click();
    await expectAccessible(page, testInfo, 'stand-up, live, next person');
  });
});

test.describe('capacity', () => {
  test('a plan', async ({ page, seeded }, testInfo) => {
    await open(page, `/capacity/${seeded.capacity.id}`);
    await expectAccessible(page, testInfo, 'capacity plan');
  });
});

test.describe('meeting menus', () => {
  test('share, the summary and its export menu, and the session options', async ({ page, meetings, isMobile }, testInfo) => {
    await open(page, `/planning/${meetings.planning.id}`);
    if (!isMobile) {
      await page.getByRole('button', { name: 'Share', exact: true }).click();
      await expectAccessible(page, testInfo, 'share dialog', await overlay(page));
      await page.keyboard.press('Escape');
    }

    await page.getByRole('button', { name: 'Session options' }).click();
    await expectAccessible(page, testInfo, 'session options menu', '[role="menu"]');
    await page.keyboard.press('Escape');

    if (!isMobile) {
      await page.getByRole('button', { name: 'Summary', exact: true }).click();
      await page.getByRole('button', { name: 'Export' }).waitFor();
      await expectAccessible(page, testInfo, 'planning summary');
      await page.getByRole('button', { name: 'Export' }).click();
      await expectAccessible(page, testInfo, 'summary export menu', '[role="menu"]');
      await page.keyboard.press('Escape');
    }
  });
});
