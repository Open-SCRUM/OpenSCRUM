// axe on every kind of meeting, at every state the journeys in journeys.ts
// take it through: before and after a reveal, with guests and observers, live
// and async, its summary and menus. Each project has its own meetings (see
// seed.ts), and the tests of a file share them, so they run in order.
import { expectAccessible, test } from './fixtures.ts';
import { MEETING_JOURNEYS } from './journeys.ts';

test.describe.configure({ mode: 'serial' });

for (const [title, journey] of MEETING_JOURNEYS) {
  test(title, async ({ page, browser, theme, isMobile, meetings }, testInfo) => {
    await journey(page, meetings, {
      browser,
      theme,
      testInfo,
      isMobile,
      check: (on, state, options) => expectAccessible(on, testInfo, state, options?.within),
    });
  });
}
