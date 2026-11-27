// The pages, and the meetings taken through their states, that both kinds
// of check look at: axe (pages.spec.ts and meetings.spec.ts) and the keyboard,
// reflow and text-spacing checks (keyboard.spec.ts). Each journey calls
// `check` at every state, so the two cover exactly the same ground.
//
// On a desktop, the journeys are done with the keyboard: controls are
// focused and pressed with Enter or Space, and text is typed. On a phone they
// are tapped.
import type { Browser, Locator, Page, TestInfo } from '@playwright/test';
import { contextAs, expect, type Theme } from './fixtures.ts';
import type { Seeded } from './seed.ts';

export type Meetings = Seeded['meetings'][string];

export type CheckOptions = {
  /** An overlay that is open (a menu or dialog): only it is checked. */
  within?: string;
  /** Whether the page has a header to skip, so that its first Tab stop is "Skip to content". */
  skippable?: boolean;
};

/** Looks at the page as it is now, in the state named. */
export type Check = (page: Page, state: string, options?: CheckOptions) => Promise<void>;

export type Journey = {
  browser: Browser;
  theme: Theme;
  testInfo: TestInfo;
  isMobile: boolean;
  check: Check;
};

/** A meeting taken through its states, calling the journey's check at each. */
export type MeetingJourney = (page: Page, meetings: Meetings, journey: Journey) => Promise<void>;

/** The pages that need nobody signed in. They have no header to skip. */
export const SIGNED_OUT_PAGES: [string, string][] = [
  ['sign in', '/sign-in'],
  ['sign up', '/sign-up'],
  ['forgot password', '/forgot-password'],
];

/** Every page outside a meeting, signed in as the owner. */
export const signedInPages = (seeded: Seeded): [string, string][] => [
  ['home', '/'],
  ['team', '/team'],
  ['team settings', `/team/${seeded.teamId}/settings`],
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
  ['capacity, choosing a sprint', '/capacity'],
  ['capacity plan', `/capacity/${seeded.capacity.id}`],
];

/** Opens a page and waits for it to settle. Every page names its tab (WCAG 2.4.2). */
export async function open(page: Page, url: string) {
  await page.goto(url);
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  await page.waitForLoadState('networkidle');
  await expect(page).toHaveTitle(/.+ · OpenSCRUM$/);
}

/** Presses a control: by keyboard on a desktop, by touch on a phone. */
export async function press(page: Page, control: Locator, isMobile: boolean) {
  if (isMobile) {
    await control.click();
    return;
  }
  await control.focus();
  await page.keyboard.press('Enter');
}

/** Types into a field and sends it with Enter: by keyboard on a desktop. */
export async function typeAndSend(page: Page, field: Locator, text: string, isMobile: boolean) {
  if (isMobile) await field.fill(text);
  else {
    await field.focus();
    await page.keyboard.type(text);
  }
  await field.press('Enter');
}

/** The open overlay to check on its own, if one is open (see expectAccessible). */
export async function overlay(page: Page) {
  for (const selector of ['[role="dialog"]', '[role="alertdialog"]', '[role="menu"]', '[role="listbox"]']) {
    if (await page.locator(selector).first().isVisible().catch(() => false)) return selector;
  }
  return undefined;
}

/** Closes the open menu or dialog with Escape, and waits until it has gone. */
export async function close(page: Page) {
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="dialog"], [role="alertdialog"], [role="menu"], [data-radix-focus-guard]')).toHaveCount(0);
}

/** Confirms the dialog a step asks about, if it asks, checking the dialog first. */
async function confirm(page: Page, journey: Journey, state: string) {
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  if (!(await dialog.isVisible().catch(() => false))) return;
  await journey.check(page, `${state} (confirmation)`, { within: '[role="alertdialog"], [role="dialog"]' });
  await press(page, dialog.getByRole('button').last(), journey.isMobile);
  // Until it has finished closing, the dialog still holds focus and hands it back.
  await expect(page.locator('[role="dialog"], [role="alertdialog"], [data-radix-focus-guard]')).toHaveCount(0);
}

/**
 * Chooses one of the meeting bar's actions, such as Share or Summary. On a
 * narrow screen the ones that do not fit are in the bar's "…" menu instead.
 */
export async function barAction(page: Page, name: string, journey: Journey) {
  const banner = page.getByRole('banner');
  const inBar = banner.getByRole('button', { name, exact: true });
  // The bar sorts its actions as the window's width changes, which takes a moment.
  const shown = await inBar
    .waitFor({ state: 'visible', timeout: 2000 })
    .then(() => true)
    .catch(() => false);
  if (shown) {
    await press(page, inBar, journey.isMobile);
    return;
  }
  await press(page, banner.getByRole('button', { name: / options$/ }), journey.isMobile);
  await page.getByRole('menuitem', { name, exact: true }).click();
}

/** Joins a meeting by its guest link in a browser of its own, checking the join page, and returns the guest's page. */
async function joinAsGuest(journey: Journey, link: string, state: string) {
  const context = await contextAs(journey.browser, 'nobody', journey.theme, journey.testInfo);
  const page = await context.newPage();
  await page.goto(`/join/${link}`);
  await page.getByLabel('Your name').waitFor();
  await expect(page).toHaveTitle(/.+ · OpenSCRUM$/);
  await journey.check(page, `${state}, the guest join page`, { skippable: false });
  await typeAndSend(page, page.getByLabel('Your name'), 'Riley Guest', journey.isMobile);
  await page.waitForURL(/\/guest\//);
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  await page.waitForLoadState('networkidle');
  await expect(page).toHaveTitle(/.+ · OpenSCRUM$/);
  await journey.check(page, `${state}, as a guest`);
  return page;
}

/** The pages that need nobody signed in. */
export async function signedOutPages(page: Page, journey: Journey) {
  for (const [name, url] of SIGNED_OUT_PAGES) {
    await page.goto(url);
    await page.getByRole('heading', { level: 1 }).first().waitFor();
    await expect(page).toHaveTitle(/.+ · OpenSCRUM$/);
    await journey.check(page, name, { skippable: false });
  }
}

/** Every page outside a meeting, and the account menu. */
export async function pagesSignedIn(page: Page, seeded: Seeded, journey: Journey) {
  for (const [name, url] of signedInPages(seeded)) {
    await open(page, url);
    await journey.check(page, name);
  }
  // The team's action list, with the item its retrospective agreed (see retrospectiveLive).
  await open(page, `/actions?team=${seeded.teamId}`);
  await expect(page.getByText(/Fix the flaky build/).first()).toBeVisible();
  await journey.check(page, "the team's action items");
  await open(page, '/');
  await press(page, page.getByRole('banner').getByRole('button', { name: /your account/ }), journey.isMobile);
  await page.getByRole('menu').waitFor();
  await journey.check(page, 'account menu', { within: '[role="menu"]' });
  await close(page);
}

/** A summary's page and its export menu, once the summary is showing. */
async function summary(page: Page, journey: Journey, state: string) {
  const exporting = page.getByRole('button', { name: 'Export', exact: true });
  await exporting.waitFor();
  await journey.check(page, state);
  await press(page, exporting, journey.isMobile);
  await page.getByRole('menu').waitFor();
  await journey.check(page, `${state}, export menu`, { within: '[role="menu"]' });
  await close(page);
}

export async function planningLive(page: Page, meetings: Meetings, journey: Journey) {
  const { isMobile } = journey;
  await open(page, `/planning/${meetings.planning.id}`);
  await journey.check(page, 'planning, before voting');

  // A guest joins and votes; the member watches without voting.
  const guest = await joinAsGuest(journey, meetings.planning.guestLink, 'planning');
  const memberContext = await contextAs(journey.browser, 'member', journey.theme, journey.testInfo);
  const member = await memberContext.newPage();
  await open(member, `/planning/${meetings.planning.id}`);
  await press(member, member.getByRole('button', { name: 'Watch without voting' }), isMobile);
  await expect(member.getByRole('button', { name: 'Vote instead' })).toBeVisible();
  await journey.check(member, 'planning, as an observer');

  // A card each, then the reveal; focus lands on the verdict.
  const deck = page.getByRole('group', { name: 'Your vote' });
  const three = deck.getByRole('button', { name: '3', exact: true });
  await press(page, three, isMobile);
  await expect(three).toHaveAttribute('aria-pressed', 'true');
  await press(guest, guest.getByRole('group', { name: 'Your vote' }).getByRole('button', { name: '5', exact: true }), isMobile);
  await expect(page.getByText(/2 of 2 voted/)).toBeVisible();
  await journey.check(page, 'planning, everyone voted');

  await press(page, page.getByRole('button', { name: 'Reveal votes' }), isMobile);
  const verdict = page.getByRole('heading', { level: 3, name: /Votes|Agreed|Split/ });
  await expect(verdict).toBeVisible();
  if (!isMobile) await expect(verdict).toBeFocused();
  await journey.check(page, 'planning, revealed');
  await journey.check(guest, 'planning, revealed, as a guest');
  await journey.check(member, 'planning, revealed, as an observer');

  await page.getByText('Show spread').click();
  await journey.check(page, 'planning, revealed, spread shown');

  await barAction(page, 'Summary', journey);
  await summary(page, journey, 'planning summary');

  await guest.context().close();
  await memberContext.close();
}

export async function planningMenus(page: Page, meetings: Meetings, journey: Journey) {
  await open(page, `/planning/${meetings.planning.id}`);
  await barAction(page, 'Share', journey);
  await page.getByRole('dialog').waitFor();
  await journey.check(page, 'planning, share dialog', { within: '[role="dialog"]' });
  await close(page);

  await press(page, page.getByRole('banner').getByRole('button', { name: / options$/ }), journey.isMobile);
  await page.getByRole('menu').waitFor();
  await journey.check(page, 'planning, session options menu', { within: '[role="menu"]' });
  await close(page);

  // Where the stories are not beside the story (a phone), they open in a sheet.
  const queue = page.getByRole('button', { name: /^Story \d+ of \d+$/ });
  if (await queue.isVisible()) {
    await press(page, queue, journey.isMobile);
    await page.getByRole('dialog').waitFor();
    await journey.check(page, 'planning, the stories sheet', { within: '[role="dialog"]' });
    await close(page);
  }

  await barAction(page, 'Present', journey);
  await journey.check(page, 'planning, presenter view');
  await page.keyboard.press('Escape');
}

export async function planningAsync(page: Page, meetings: Meetings, journey: Journey) {
  await open(page, `/planning/${meetings.asyncPlanning.id}`);
  await journey.check(page, 'async planning');
}

export async function retrospectiveLive(page: Page, meetings: Meetings, journey: Journey) {
  const { isMobile } = journey;
  await open(page, `/retrospectives/${meetings.retrospective.id}`);
  await journey.check(page, 'retrospective, writing');

  const guest = await joinAsGuest(journey, meetings.retrospective.guestLink, 'retrospective, writing');
  await typeAndSend(page, page.getByRole('textbox', { name: 'Add to Went well' }), 'The release went out on time', isMobile);
  await typeAndSend(guest, guest.getByRole('textbox', { name: 'Add to To improve' }), 'Too many meetings', isMobile);
  await expect(page.getByText('The release went out on time')).toBeVisible();
  await journey.check(page, 'retrospective, cards written');

  for (const [step, state] of [
    ['Reveal the cards', 'retrospective, grouping'],
    ['Start voting', 'retrospective, voting'],
    ['End voting', 'retrospective, discussing'],
  ] as const) {
    await press(page, page.getByRole('button', { name: step }).first(), isMobile);
    await confirm(page, journey, state);
    await expect(page.getByRole('status').filter({ hasText: 'Now at the' })).toBeAttached();
    await page.waitForLoadState('networkidle');
    await journey.check(page, state);
    await journey.check(guest, `${state}, as a guest`);
    if (step === 'Reveal the cards') {
      // Grouping, by the card's menu. Clicked with a pointer on every screen:
      // the hidden back of a turning card once lay over it and took the click.
      await page.getByRole('button', { name: 'Move to group: “Too many meetings”' }).click();
      await page.getByRole('menu').waitFor();
      await journey.check(page, 'retrospective, grouping, the Move to group menu of a card', { within: '[role="menu"]' });
      await page.getByRole('menuitem', { name: 'New group with this card' }).click();
      await expect(page.getByRole('textbox', { name: 'Group title' }).first()).toBeVisible();
      await journey.check(page, 'retrospective, grouping, with a group');
    }
  }
  await guest.context().close();

  // An action item, which the action list (Action items) then has to show.
  // Named after the meeting, as a team's open items show in all its retrospectives.
  const item = `Fix the flaky build (${meetings.retrospective.id.slice(0, 8)})`;
  await typeAndSend(page, page.getByRole('textbox', { name: 'New action item' }), item, isMobile);
  await expect(page.getByText(item).first()).toBeVisible();
  await journey.check(page, 'retrospective, discussing, with an action item');

  // Discussing shows the summary and "Schedule the next one" on the page.
  await summary(page, journey, 'retrospective summary');
  await press(page, page.getByRole('button', { name: 'Schedule the next one' }), isMobile);
  const opened = await overlay(page);
  await journey.check(page, 'retrospective, scheduling the next one', opened ? { within: opened } : {});
  if (opened) await close(page);
}

export async function retrospectiveOthers(page: Page, meetings: Meetings, journey: Journey) {
  await open(page, `/retrospectives/${meetings.asyncRetrospective.id}`);
  await journey.check(page, 'async retrospective, with an icebreaker');

  await open(page, '/retrospectives');
  await press(page, page.getByRole('button', { name: 'Options', exact: true }), journey.isMobile);
  const opened = await overlay(page);
  await journey.check(page, 'retrospective start options: template, icebreaker, async', opened ? { within: opened } : {});
}

export async function refinement(page: Page, meetings: Meetings, journey: Journey) {
  const { isMobile } = journey;
  await open(page, `/refinement/${meetings.refinement.id}`);
  await journey.check(page, 'refinement, before answers');

  const guest = await joinAsGuest(journey, meetings.refinement.guestLink, 'refinement');
  await press(page, page.getByRole('button', { name: 'Yes, we understand it' }), isMobile);
  await press(guest, guest.getByRole('button', { name: 'Partly' }), isMobile);
  await expect(page.getByText('2 of 2 answered')).toBeVisible();
  await journey.check(page, 'refinement, everyone answered');

  await press(page, page.getByRole('button', { name: 'Reveal answers' }), isMobile);
  await confirm(page, journey, 'refinement, revealed');
  await expect(page.getByRole('button', { name: 'Reveal answers' })).toBeHidden();
  await journey.check(page, 'refinement, revealed');
  await journey.check(guest, 'refinement, revealed, as a guest');
  await guest.context().close();

  await barAction(page, 'Summary', journey);
  await summary(page, journey, 'refinement summary');
}

export async function healthCheck(page: Page, meetings: Meetings, journey: Journey) {
  const { isMobile } = journey;
  await open(page, `/health-checks/${meetings.healthCheck.id}`);
  await journey.check(page, 'health check, setting up');

  await press(page, page.getByRole('button', { name: 'Start voting' }), isMobile);
  await confirm(page, journey, 'health check, voting');
  // Voting starts with the areas drawn twice, by the reply and then by the live
  // update; focus that was in the first list is moved to the page (useKeepFocus).
  await expect(page.getByRole('radio', { name: 'Green' }).first()).toBeAttached();
  await page.waitForTimeout(500);
  await journey.check(page, 'health check, voting');
  const guest = await joinAsGuest(journey, meetings.healthCheck.guestLink, 'health check, voting');

  // The radios are drawn as their labels: chosen with Space, as with a keyboard.
  const green = page.getByRole('radio', { name: 'Green' }).first();
  await green.focus();
  await page.keyboard.press('Space');
  await expect(green).toBeChecked();
  await guest.getByRole('radio', { name: 'Amber' }).first().focus();
  await guest.keyboard.press('Space');
  await journey.check(page, 'health check, voted');

  await press(page, page.getByRole('button', { name: 'Reveal votes' }), isMobile);
  await confirm(page, journey, 'health check, revealed');
  await expect(page.getByRole('button', { name: 'Reveal votes' })).toBeHidden();
  await journey.check(page, 'health check, revealed');
  await journey.check(guest, 'health check, revealed, as a guest');
  await guest.context().close();

  await barAction(page, 'Summary', journey);
  await summary(page, journey, 'health check summary');
}

export async function standup(page: Page, meetings: Meetings, journey: Journey) {
  const { isMobile } = journey;
  await open(page, `/standups/${meetings.standup.id}`);
  await journey.check(page, 'stand-up, before writing');

  for (const [question, answer] of [
    ['Yesterday', 'Finished the export'],
    ['Today', 'Start on search'],
  ] as const) {
    const field = page.getByRole('textbox', { name: question });
    if (isMobile) await field.fill(answer);
    else {
      await field.focus();
      await page.keyboard.type(answer);
    }
  }
  await expect(page.getByText('Saved')).toBeVisible();
  await journey.check(page, 'stand-up, written');

  await press(page, page.getByRole('button', { name: 'Start the live stand-up' }), isMobile);
  await confirm(page, journey, 'stand-up, live');
  await expect(page.getByRole('button', { name: 'Next person' })).toBeVisible();
  await journey.check(page, 'stand-up, live');
  await press(page, page.getByRole('button', { name: 'Next person' }), isMobile);
  await journey.check(page, 'stand-up, live, next person');

  await barAction(page, 'Summary', journey);
  await summary(page, journey, 'stand-up summary');
}

/** Every meeting journey, in the order they run: some share a meeting and build on its state. */
export const MEETING_JOURNEYS: [string, MeetingJourney][] = [
  ['planning poker, live: before votes, voting, revealed, summary, with a guest and an observer', planningLive],
  ['planning poker: share, session options and the presenter view', planningMenus],
  ['planning poker, async', planningAsync],
  ['retrospective, live: writing, grouping, voting, discussing, summary, scheduling, with a guest', retrospectiveLive],
  ['retrospective: async with an icebreaker, and the start options', retrospectiveOthers],
  ['refinement: answering, revealed, summary, with a guest', refinement],
  ['health check: setting up, voting, revealed, summary, with a guest', healthCheck],
  ['stand-up: writing, live, summary', standup],
];
