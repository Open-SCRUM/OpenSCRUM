# Accessibility

OpenSCRUM aims to meet the [Web Content Accessibility Guidelines (WCAG) 2.2](https://www.w3.org/TR/WCAG22/) at level AA, in the web app and in every kind of meeting. This page records how that is checked, what the last audit found and fixed, the level reached, and what is still known not to meet it. The public accessibility statement is written from it.

## Summary

| | |
|---|---|
| Standard | WCAG 2.2, level AA |
| Conformance | **Partially conforms**: every page and meeting state listed under [Scope](#scope) was audited and every failure found there was fixed. What does not conform, or was not checked as fully, is listed under [Known exceptions](#known-exceptions); the main ones are that the PDF exports are not tagged and that no person has yet tested with a screen reader. |
| Last audit | 26 November 2026, against version 0.1.0 (the `main` branch at commit 6110c62, plus the fixes listed under [Fixed in this audit](#fixed-in-this-audit)) |
| Last automated run | 27 November 2026: all 94 tests passed, covering every page and state under [Scope](#scope) in the four combinations of theme and screen (the 5 desktop-only keyboard tests are skipped on each phone), with no axe violations of any impact, serious, moderate or minor. |
| Checked on every change | The automated suite runs on every pull request and before every release, and fails on any serious or critical axe violation and on any keyboard, reflow or text-spacing problem it finds. See [Checked on every change](#checked-on-every-change). |
| Browsers | Chromium. The recorded runs were on Windows; the CI job runs the same suite on Linux. Firefox and Safari were not part of this audit; the interface is standard HTML and WAI-ARIA, and the screen-reader sessions planned under [Known exceptions](#known-exceptions) use them. |
| Language | English (en-GB) and German; each page says which language it is in. |

## Scope

These pages and states were checked, each in the dark and the light theme, on a desktop window (1280×720) and on a phone (Pixel 7, 412×839, touch). Every check in the next section was made at every one of them, except where it says otherwise.

- **Signed out:** sign in, sign up and forgotten password.
- **Pages, signed in as an owner:** Home, Team, team settings (with Slack and Microsoft Teams), Action items (the default list, and a team's list with an item on it), Account, organisation Settings (with Jira, Linear, GitHub and Azure DevOps under Trackers), Instance settings, the list of each kind of meeting, health check history, Capacity (choosing a sprint, and a plan with two people in it), and the account menu.
- **Planning poker, live:** before votes; as a guest, after joining by the guest link (and the join page); as an observer; everyone voted; revealed, for the facilitator, the guest and the observer; the spread shown; the summary and its export menu; the share dialog; the session options menu; on a phone, the stories sheet; the presenter view.
- **Planning poker, async.**
- **Retrospective, live:** writing; as a guest (and the join page); cards written; grouping, a card's **Move to group** menu, and with a group; voting; discussing, with an action item added; each step's confirmation dialog; the guest's view at each step; the summary and its export menu; "Schedule the next one".
- **Retrospective, async** with an icebreaker, and the start options (template, icebreaker, async).
- **Refinement:** before answers; as a guest (and the join page); everyone answered; the reveal's confirmation; revealed, for the facilitator and the guest; the summary and its export menu.
- **Health check:** setting up; voting; as a guest (and the join page); voted; the reveal's confirmation; revealed, for the facilitator and the guest; the summary and its export menu.
- **Stand-up:** before anyone writes; an update written; live; the next person; the summary and its export menu.

Capacity has no summary. What was not covered, and why, is under [Known exceptions](#known-exceptions).

## How it was tested

### Automated checks

The suite is in `e2e/` and runs with `pnpm test:a11y`. It starts the real server, serving the built web app, on a throwaway PostgreSQL database, and seeds it through the public API with an organisation (an owner and a member), a team with both in it, and two sets of meetings for each combination of theme and screen: one for axe and one for the keyboard checks, since both take their meetings through every state. Each meeting is taken through the states under [Scope](#scope) in a real Chromium (`e2e/journeys.ts`), the way a person would: a guest joins by the link and types a name, people pick cards, answer and vote, and the facilitator reveals and moves the meeting on. **On the desktop, all of this is done with the keyboard**: each control is focused and pressed with Enter or Space, and text is typed. On the phone it is tapped. One step uses a pointer on purpose on every screen: opening a retrospective card's **Move to group** menu, which a mouse could not open before this audit.

At every page and state:

- **axe** ([axe-core](https://github.com/dequelabs/axe-core) 4.14, through `@axe-core/playwright`), with every rule tagged for WCAG 2.0, 2.1 and 2.2 at levels A and AA, including target size (2.5.8). A **serious** or **critical** violation fails the run. Moderate and minor ones are written to the report and to `e2e/results/violations.jsonl`. Colours are measured once animations such as the reveal have settled, with the default accent colour. While a menu or dialog is open, only it is checked: the page behind it is then hidden from assistive technology, and is checked on its own with the menu closed.
- **Page titles:** every page names its browser tab after itself, such as "Sprint 42 planning · OpenSCRUM" (2.4.2).
- **Tab** (desktop only): starting from the top of the page, Tab is pressed through every stop to the end of the page (a page with more than 200 stops fails), then Shift+Tab back 15. Each stop must show where focus is (an outline or ring on the control or, for a choice drawn as its label, on the label); it must not be wholly hidden by anything drawn over it, such as the sticky header (2.4.11); and focus must move on, never stuck (2.1.2). Where the page has a header (every page inside the app, and the guest's meeting page), the first stop must be **Skip to content**. While a menu or dialog is open, focus must be inside it, and it must close with Escape.
- **Text spacing:** with the spacing 1.4.12 asks for (line height 1.5, letter spacing 0.12em, word spacing 0.16em, 2em after paragraphs), no text may be cut off. Text shortened on purpose, with an ellipsis or a line clamp and the whole of it in a tooltip and for screen readers, is not counted.
- **Reflow:** the window is narrowed to 320×640 CSS pixels (the same as a 1280px window at 400% zoom), and nothing may scroll sideways (1.4.10), apart from a row that scrolls sideways on purpose, such as the navigation. This also covers 200% zoom (1.4.4).

And once each:

- **Keyboard voting:** in planning, a card is picked and the votes revealed by keyboard, and focus must then be on the verdict.
- **Skip link:** choosing it moves focus to the page.
- **Jumping to a section:** on organisation Settings, 1280 and 1024px wide (desktop only), a section jumped to by keyboard from the side list, or from the jump menu, lands with its heading below the header and the jump menu, and stays marked as the one being read.
- **Shortcuts:** with single-key shortcuts turned off, under Account by a member and on the planning page by a guest, the card keys do nothing and their hints are gone; turned on again by the guest, a card key votes (2.1.4).
- **Reduced motion:** with `prefers-reduced-motion: reduce`, every transition and animation on a planning page is cut. This goes beyond AA (it is 2.3.3, at AAA), because the design promises it.

### Manual review

Done on 26 November 2026, against each WCAG 2.2 A and AA criterion that automated tools cannot decide:

- **Code:** every component that handles keys, focus, live regions or names was read: the meeting shortcuts, the deck, the reveal and where it puts focus, the timer, the progress lines, the retrospective steps and grouping, the health check choices, the stand-up's live turn, the capacity fields, forms with their errors and hints, menus and dialogs, and the presenter view.
- **Accessibility tree:** the names, roles, states and live regions a screen reader is given were read, against how NVDA and VoiceOver present them, for: planning before votes, revealed and as a guest; async planning; every retrospective step, and the async one with its icebreaker; refinement before answers; the health check while setting up and voting; the stand-up before anyone had written, and its **Start the live stand-up** with nobody to take a turn; a capacity plan with nobody in its team; and the action list with no items. A live stand-up with people in it, a capacity plan with people in it, and an action list with items were checked by axe and the keyboard checks above, but their trees were not read. The screen-reader results below come from this. It has **not yet been repeated by a person using NVDA and VoiceOver** (see [Known exceptions](#known-exceptions)).
- **Contrast** that axe does not measure: the edges of fields and other non-text marks (1.4.11), worked out from the colour tokens and measured as Chromium paints them, in both themes.

## Results by page

What follows comes from the automated checks and the manual review above. Where something was only read in the code, and is not reached by the suite, it says "from the code".

### Throughout the app

- **Keyboard:** in every state under [Scope](#scope), the meeting can be run with the keyboard alone, Tab reaches every control in an order that follows the page, and focus always shows, as a 2px outline in the organisation's link colour. On every page inside the app, and on the guest's meeting page, the first Tab stop is **Skip to content**. The sign-in, sign-up, forgotten-password and guest join pages have no header to skip: their form comes first. The sticky header leaves room, so nothing that gets focus is scrolled in under it. Menus and dialogs take focus while they are open and close with Escape.
- **Screen readers:** each page has one `h1` and a heading per section; the pages inside the app and the guest's meeting page have header and main landmarks, with navigation inside the app; and the tab is named after the page. Buttons that show only an icon have a name. Errors in forms are announced as alerts, and a field's hint, such as the password rules, is read with the field.
- **Contrast:** every text colour is 4.5:1 or more on every surface in both themes. The organisation's own accent colour is adjusted as the app runs to keep text in it at 4.5:1 (see `apps/web/DESIGN.md`); the suite checks the default accent. The edges of text fields and selects are 3:1 or more.
- **Zoom and reflow:** every page and state under [Scope](#scope) works at 320 CSS pixels wide without scrolling sideways, and so at 200% and 400% zoom. On a narrow screen the navigation becomes a row of its own that scrolls sideways on purpose, with a chevron at each edge where there is more.
- **Motion:** state changes take 100 to 150ms. The planning reveal is the only larger motion, and with reduced motion it does not play: everything is simply there.
- **Targets:** every control is 24×24 CSS pixels or more, or spaced as 2.5.8 allows (checked by axe). By design they are also 40px or more under a coarse pointer (a touch screen), which is not separately measured.

### Sign in, sign up, forgotten password

Labelled fields with `autocomplete`, so password managers fill them, and pasting is never blocked (3.3.8). Errors are announced. The password rules are read with the password field.

### Home and the lists of meetings

Each meeting in a list is one link whose name says the meeting, its step and its date, followed by its options menu. Counts beside headings are read as separate words ("Live now 2").

### Settings, team settings, instance settings, account

Every setting is a labelled control in a section with a heading. Links inside sentences are underlined, so they do not depend on colour (1.4.1). **Account** has the switch for single-key shortcuts.

### Planning poker

- **Keyboard:** cards are buttons in a group named "Your vote"; Tab reaches each, Enter or Space picks it, and the picked card is announced as pressed. Single keys vote too (the card's number, ? and C for the break card) and R reveals. They work only on the meeting page, never while typing or with a menu or dialog open, are announced through `aria-keyshortcuts`, and can be turned off (2.1.4): by a member under **Account**, and by a guest, who has no account, with **Single-key shortcuts in meetings** under their deck on the planning page. The choice is kept in that browser, and with them off their hints go too.
- **Reordering stories** (from the code): dragging is never the only way. Each story's **⋯** menu has **Move up** and **Move down**, and the move is announced ("Sign in with a passkey moved to place 2 of 3") (2.5.7).
- **Screen readers:** "4 of 6 voted" is a polite live region, so it is said as it changes, but never interrupts. After a reveal, focus moves to the verdict heading, which says the whole verdict ("Split: 3 to 5. Suggested estimate: 5"). Someone whose focus was elsewhere hears it from a live region instead. Each revealed card is listed with the person's name, and the spread is always written out in words. A change of story is announced (from the code). Observers hear that they are watching. A guest is marked as a guest beside their name.
- **Timer** (from the code): the countdown is a `timer`, which screen readers do not read out as it ticks. Starting, pausing and running out are each announced once. The pulse when time is up is slow, never a flash.
- **Presenter view:** it is checked by axe, the Tab walk, text spacing and reflow while open (see [Scope](#scope)). Escape leaves it, unless it is closing a menu or dialog first (from the code). The presenter's own deck is not on the shared screen, so there they vote with the card keys; with shortcuts turned off, the note under the votes says to vote from another window or leave the presenter view (from the code).

### Retrospectives

- **Keyboard:** each column has a labelled box to write in ("Add to Went well"), and each step's button (**Reveal the cards**, **Start voting**, **End voting**) asks to confirm in a dialog that takes focus. The steps are a list with the current one marked as such and the finished ones marked done. Grouping uses each card's **Move to group** menu, named after its card, with no dragging (2.5.7). Votes are **Add a vote** and **Take back a vote** buttons in a group named after the card.
- **Screen readers:** a change of step is announced ("Now at the Vote step."). "3 of 5 have written" is a polite live region. Cards never say who wrote them, for anyone, which is also true for screen readers.
- **Async and icebreaker:** the end time is plain text, with **Reveal now** beside it. The icebreaker is a region with its own heading, the question as text under it, and **Another question** and **Skip** buttons.

### Refinement

The "Do we understand this?" answers are buttons in a group named "Your answer", with the chosen one announced as pressed. Progress ("2 of 2 answered") and the reveal are announced, and the revealed answers are written out. Notes, acceptance criteria and the outcome (Ready, Needs work, Split) are labelled controls with headings.

### Health checks

Each area's Green, Amber and Red are a radio group named after the question ("How do we feel about Fun?"), moved through with the arrow keys as native radio buttons are, with the focus shown on the visible choice. Green and red are never shown by colour alone: each choice and result is written out. Revealed votes are counted in words for each area.

### Stand-ups

Answers are labelled text boxes. **Start the live stand-up** and **Next person** are buttons, whose turn it is is shown and announced, and the queue is a list. **Stop** is a text button, not a bare square (from the code).

### Capacity

Days away and the share of time are labelled number fields for each person. The working is written out in words ("34 of 40 person-days available → 85% of 30 points = 25.5 points"), so the numbers never depend on a chart.

### Action items

Each item is in a list, with its status read before its title, a labelled **Done** control ("Done: Fix the flaky build") and a labelled select for its owner ("Owner of “Fix the flaky build”"), and a link to the meeting it came from.

## Fixed in this audit

| What failed | WCAG | Fix |
|---|---|---|
| Single-key shortcuts in planning poker could not be turned off | 2.1.4 Character Key Shortcuts (A) | A switch, **Single-key shortcuts in meetings**: under **Account** for members, and under the deck on the planning page for guests. It is kept in the browser; with it off no single key acts and the hints go. |
| No page had a title of its own: every tab said "OpenSCRUM" | 2.4.2 Page Titled (A) | Each page names its tab after its heading. |
| The focus outline did not show on the planning cards, the story queue, the "Another card" deck and the timer button | 2.4.7 Focus Visible (AA) | The rule that cancelled the outline was removed, so the app's 2px focus outline shows. |
| Nothing kept the sticky header from covering what had focus when tabbing back up a page | 2.4.11 Focus Not Obscured (AA) | The page reserves the header's height when scrolling to what has focus. |
| No way past the header and navigation to the page | 2.4.1 Bypass Blocks (A) | A **Skip to content** link, the first Tab stop on every page inside the app and on the guest's meeting page. |
| The edges of text fields were 1.3:1 against the page | 1.4.11 Non-text Contrast (AA) | A new field-edge colour, 3.2:1 or more on every surface in both themes. |
| Two links inside sentences were shown by colour alone | 1.4.1 Use of Color (A) | They are underlined, like every other link in running text. |
| The account button showed initials that were not part of its name, and each planning card's name left out the key hint drawn on it | 2.5.3 Label in Name (A) | The account button is named by its initials, then whose account it is. Cards are named by their face. |
| Field hints, such as the password rules, were not read with their field | 1.3.1 Info and Relationships (A) | Each hint is tied to its field with `aria-describedby`. |
| The stories heading was read as "Stories3" | 1.3.1 (A) | The count is read as a word of its own. |
| An async planning session said "You have voted on every story" while the story in view had no vote | 4.1.3 Status Messages (AA) | It is said only once every story, the one in view too, has a vote. |
| Every card's **Move to group** button in a retrospective had the same name, so a list of buttons did not say which card each was for | 2.4.6 Headings and Labels (AA) | Each is named after its card too: "Move to group: “Too many meetings”". |
| The velocity field in capacity showed "Points the team completes in a sprint" but was named "Velocity, in points per sprint" | 2.5.3 Label in Name (A) | It is named by the words beside it. |
| A retrospective's list of steps was 5px wider than a 320px screen, so the page scrolled sideways | 1.4.10 Reflow (AA) | The steps wrap and take less room on the narrowest screens. |
| A retrospective card's **Move to group** button could not be clicked with a mouse while grouping: the hidden back of the card, which turns over at the reveal, lay over it and took the click | Not one criterion: it stopped grouping by pointer altogether | The back of a card lets clicks through to its face. |

## Known exceptions

These do not meet WCAG 2.2 AA, or have not been checked as fully as the rest. Each has a plan.

1. **The PDF exports are not tagged.** A summary's PDF has its title and language set, but no structure (headings, lists and tables are not marked), so a screen reader reads it as plain text in reading order. *Alternative:* the same summary is in the app, and can be copied as text or downloaded as Markdown or CSV, which are accessible. *Plan:* produce tagged PDFs (PDF/UA) when the PDF library supports it, or move to one that does.
2. **Not yet tested by a person with a screen reader.** The screen-reader review was done from the accessibility tree and the code, not by someone using NVDA with Firefox or Chrome, or VoiceOver with Safari on a Mac and an iPhone. *Plan:* a session with each, through one meeting of each kind, before the public statement is published, with the results added here.
3. **Not yet tested.** None of the checks above, automated or by hand, has been made on these; at most their code was read. They are built from the same components as what was tested, but that is not evidence that they conform. *Plan:* add each to the suite's journeys, starting with a tracker stand-in, email links and a member's journeys, so that they are checked on every change too.
   - **Pages:** the first-run setup wizard (shown only before the first account exists); resetting a password and accepting an invitation (which start from an emailed link); signing in with Microsoft or Google; a scheduled meeting's page; the archived lists; health check history with results in it; a stand-up's earlier days; the hosted service's own pages (sign-up with terms, the operator dashboard).
   - **With a tracker connected:** connecting Jira, Linear, GitHub or Azure DevOps; importing stories; story details read from a tracker; sprints and velocity read from one; publishing a summary to Confluence.
   - **Meeting states:** an async planning session or retrospective once people have voted or written, and after its end time; a meeting with a host (facilitated mode, and **Who votes**); a timer running, paused and at time's up; the presenter view of any meeting but planning; a planning story's details, its **⋯** menu (with **Move up** and **Move down**) and **Add several**; a refinement story's notes, acceptance criteria and outcome being filled in; a health check's areas being added or removed; a stand-up's blockers, issues and questions being changed; a capacity plan's days away and velocity being typed in.
   - **Settings in use:** any settings section after a change (such as a connected Slack channel, a webhook, an API token, a team's own cards or board), and the retrospective start options' custom board.
   - **Roles:** the app as a member or an admin rather than the owner, apart from the planning observer.
4. **Content written by people or brought in from a tracker.** Story descriptions from Jira, Linear, GitHub or Azure DevOps, and Markdown that people write in notes, are shown as written: an image there without a text alternative, or a heading out of order, comes from its author. This is outside what OpenSCRUM controls (third-party content). *Plan:* none in the app itself, which shows such content as its author or tracker gave it; the public statement should say that this content is excluded.
5. **Emails** (invitations, reminders, password resets) were not part of this audit. *Plan:* check them against the same criteria in the next audit.
6. **A retrospective group's name** can be edited where it is shown, and looks like text until it is hovered or has focus, when its edge shows. It is labelled for screen readers and reached by Tab. This is not a WCAG failure, but people may not see that the name can be changed. *Plan:* look at it with the design of the grouping step.
7. **Focus after a step is confirmed.** When a step that asks to confirm is confirmed (such as a health check's **Start voting** or a retrospective's **Reveal the cards**), the button that opened the dialog is gone, so focus goes back to the page itself rather than to the new step. Tab then moves on in page order, so nothing is lost or trapped, and a retrospective announces its new step; but a keyboard user starts again from the top of the page. Just after a health check's voting starts, the areas are drawn a second time, and focus that was in the first drawing moves to the page in the same way. This is not a WCAG failure. *Plan:* move focus to the new step's heading, as the planning reveal does with its verdict.

## Checked on every change {#checked-on-every-change}

The **accessibility** job in `.github/workflows/tests.yml` runs the suite on every pull request and as part of the release pipeline, against PostgreSQL in the job. It fails on any serious or critical axe violation, and on any problem the keyboard, text-spacing, reflow, shortcut or reduced-motion checks find, at the pages and states under [Scope](#scope). The report, with a trace of anything that failed, is kept as the `accessibility-report` artifact for 14 days.

To run it yourself:

1. Have PostgreSQL running, and `DATABASE_URL` in `.env` (or the environment) pointing at it. The suite makes a database of its own next to it, `openscrum_a11y_<port>`, and drops it afterwards.
2. `pnpm build`, then `pnpm exec playwright install chromium` the first time.
3. `pnpm test:a11y`. It listens on port 4310, or `A11Y_PORT`.

`A11Y_SOFT=1` carries on past a failing axe check, to see everything in one run. `node e2e/summarise.mjs` then prints every violation recorded, grouped by rule. `A11Y_KEEP_DATABASE=1` keeps the database to look at afterwards. `pnpm test:a11y --project=desktop-dark` runs one theme and screen only. The spec files share their seeded meetings and run in name order, which they depend on: `pages.spec.ts` checks the action list with the item `meetings.spec.ts` adds, so run the whole suite rather than one file. For the same reason a failed test is not retried.

The suite is kept out of `pnpm test`, so that the workspace's own checks stay quick.

## Reporting a problem

If something in OpenSCRUM is hard or impossible to use with the way you work, please tell us: write to the support address of the service you use, or, if you run OpenSCRUM yourself, open an issue in its repository. Say which page, what you were doing, and what you use (for example NVDA with Firefox, or zoom at 300%).
