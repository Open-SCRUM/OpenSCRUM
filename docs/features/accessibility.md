# Accessibility

OpenSCRUM aims to meet the [Web Content Accessibility Guidelines (WCAG) 2.2](https://www.w3.org/TR/WCAG22/) at level AA, in the web app and in every kind of meeting. This page records how that is checked, what the last audit found and fixed, the level reached, and what is still known not to meet it. The public accessibility statement is written from it.

## Summary

| | |
|---|---|
| Standard | WCAG 2.2, level AA |
| Conformance | **Partially conforms**: every page and meeting was audited and every failure found was fixed, apart from the [known exceptions](#known-exceptions) below. The main one: the PDF exports are not tagged. |
| Last audit | 26 November 2026, against version 0.1.0 (the `main` branch at commit 6110c62, plus the fixes listed under [Fixed in this audit](#fixed-in-this-audit)) |
| Last automated run | 26 November 2026: 132 checks passed across the four combinations of theme and screen (12 checks that are for a desktop only, the keyboard, text-spacing and presenter-view ones, are skipped on the phone), with no axe violations of any impact, serious, moderate or minor. |
| Checked on every change | An automated suite of axe and keyboard checks runs on every pull request and before every release, and fails on any serious or critical problem. See [Checked on every change](#checked-on-every-change). |
| Browsers | Chromium, on Windows (the automated suite and the keyboard review). Firefox and Safari were not part of this audit; the interface is standard HTML and WAI-ARIA, and the screen-reader sessions planned under [Known exceptions](#known-exceptions) use them. |
| Language | English (en-GB) and German; each page says which language it is in. |

## Scope

The audit covered the whole web app as a signed-in member and owner, as a guest and signed out:

- **Signed out:** sign in, sign up, forgotten password, joining a meeting by guest link.
- **Pages:** Home, Team, team settings (including Slack and Microsoft Teams), Action items, Account, organisation Settings (including Jira, Linear, GitHub and Azure DevOps under Trackers), Instance settings, every list of meetings, health check history, and Capacity.
- **Planning poker:** live and async, before votes, while voting, after the reveal (verdict, each person's card, the spread), with a guest, with an observer, in the presenter view, the session summary and its export menu, the share dialog and the session options menu.
- **Retrospectives:** live and async (with an icebreaker), with a guest, at each step (write, reveal, vote, discuss), the start options (template picker, icebreaker, async) and "Schedule the next one".
- **Refinement:** before answers, everyone answered, answers revealed, with a guest.
- **Health checks:** setting up, voting, revealed, with a guest.
- **Stand-ups:** before anyone writes, an update written, then live, moving on to the next person.
- **Capacity:** a plan for a team.

Every one of these was checked in the dark and the light theme, on a desktop window (1280×720) and on a phone (Pixel 7, 412×839, touch).

Not covered, and why, is under [Known exceptions](#known-exceptions).

## How it was tested

### Automated checks

The suite is in `e2e/` and runs with `pnpm test:a11y`. It builds nothing itself: it starts the real server, serving the built web app, on a throwaway PostgreSQL database, and seeds it through the public API with an organisation (an owner and a member), a team, and one meeting of each kind for each of the four combinations of theme and screen. The tests then drive each meeting in a real Chromium the way a person does: guests join by their link and type a name, people vote by clicking and by keyboard, and the facilitator reveals.

- **axe** ([axe-core](https://github.com/dequelabs/axe-core) 4.14, through `@axe-core/playwright`), with every rule tagged for WCAG 2.0, 2.1 and 2.2 at levels A and AA, at each state listed under [Scope](#scope). A **serious** or **critical** violation fails the run. Moderate and minor ones are written to the report and to `e2e/results/violations.jsonl`. Colours are measured only once animations such as the reveal have settled. While a menu or dialog is open, only the menu or dialog is checked: the page behind it is hidden from assistive technology then, and is checked on its own with the menu closed.
- **Page titles:** every page names its browser tab after itself, such as "Sprint 42 planning · OpenSCRUM" (2.4.2).
- **Keyboard only** (desktop): on every page and meeting, Tab is pressed through up to 60 stops and Shift+Tab back. Each stop must show where focus is (an outline or ring), must not be wholly hidden behind anything drawn over it, such as the sticky header, and must move on. Focus must never get stuck. The first stop must be **Skip to content**, and it must move focus to the page. A planning vote and reveal are done by keyboard alone, and focus must land on the verdict. Turning single-key shortcuts off under Account must stop them working.
- **Reflow:** at 320×640 CSS pixels (the same as a 1280px window at 400% zoom), no page or meeting scrolls sideways (1.4.10). This also covers 200% zoom (1.4.4).
- **Text spacing:** with the spacing 1.4.12 asks for (line height 1.5, letter spacing 0.12em, word spacing 0.16em, 2em after paragraphs), no text on any page or meeting is cut off.
- **Reduced motion:** with `prefers-reduced-motion: reduce`, every transition and animation is cut, and the reveal does not play. This goes beyond AA (it is 2.3.3, at AAA), because the design promises it.

### Manual review

Done on 26 November 2026, page by page, against each WCAG 2.2 A and AA criterion that automated tools cannot decide. The keyboard review was done by driving each page and meeting state with the keyboard alone in the browser (the walk the suite now repeats on every change), and by reading how each control handles keys. The screen-reader review was done by reading each page's accessibility tree (the names, roles, states and live regions a screen reader is given) at every meeting state above, and the code behind each live region, against how NVDA and VoiceOver present them. It has **not yet been repeated by a person using NVDA and VoiceOver**; see [Known exceptions](#known-exceptions).

## Results by page

### Throughout the app

- **Keyboard:** everything that can be done with a mouse can be done with a keyboard, in a logical order that follows the page. Focus always shows as a 2px outline in the organisation's link colour. The first Tab stop is **Skip to content**. The sticky header leaves room, so nothing that gets focus is scrolled in under it. Menus, dialogs and sheets keep focus inside while they are open, close with Escape, and give focus back to what opened them.
- **Screen readers:** each page has one `h1` and a heading per section, the header, navigation and main area are landmarks, and the tab is named after the page. Buttons that show only an icon have a name. Errors in forms are announced as alerts, and a field's hint, such as the password rules, is read with the field.
- **Contrast:** every text colour is 4.5:1 or more on every surface in both themes, including the organisation's own accent colour, which is adjusted at runtime to keep it so. The edges of text fields and selects are 3:1 or more.
- **Zoom and reflow:** every page works at 200% zoom and at 320 CSS pixels wide without scrolling sideways. On a narrow screen the navigation becomes a row of its own that scrolls sideways on purpose, with a chevron at each edge where there is more.
- **Motion:** state changes take 100 to 150ms. The planning reveal is the only larger motion, and with reduced motion it does not play: everything is simply there.
- **Targets:** every control is 24×24 CSS pixels or more, or spaced as 2.5.8 allows, and 40px or more under a coarse pointer (a touch screen).

### Sign in, sign up, forgotten password

Labelled fields with `autocomplete`, so password managers fill them, and pasting is never blocked (3.3.8). Errors are announced. The password rules are read with the password field.

### Home and the lists of meetings

Each meeting in a list is one link whose name says the meeting, its step and its date, followed by its options menu. Counts beside headings are read as separate words ("Live now 2").

### Settings, team settings, instance settings, account

Every setting is a labelled control in a section with a heading. Links inside sentences are underlined, so they do not depend on colour (1.4.1). **Account** has the switch for single-key shortcuts.

### Planning poker

- **Keyboard:** cards are buttons in a group named "Your vote"; Tab reaches each, Enter or Space picks it, and the picked card is announced as pressed. Single keys vote too (the card's number, ? and C for the break card) and R reveals. They work only on the meeting page, never while typing or with a menu or dialog open, are announced through `aria-keyshortcuts`, and can be turned off under **Account** (2.1.4). With them off, their hints go too.
- **Reordering stories:** dragging is never the only way. Each story's **⋯** menu has **Move up** and **Move down**, and the move is announced ("Sign in with a passkey moved to place 2 of 3") (2.5.7).
- **Screen readers:** "4 of 6 voted" is a polite live region, so it is said as it changes, but never interrupts. After a reveal, focus moves to the verdict heading, which says the whole verdict ("Split: 3 to 5. Suggested estimate: 5"). Someone whose focus was elsewhere hears it from a live region instead. Each revealed card is listed with the person's name, and the spread is always written out in words. A change of story is announced. Observers hear that they are watching. A guest is marked as a guest beside their name.
- **Timer:** the countdown is a `timer`, which screen readers do not read out as it ticks. Starting, pausing and running out are each announced once. The pulse when time is up is slow, never a flash.
- **Presenter view:** Escape leaves it, unless it is closing a menu or dialog first. The presenter's own deck is not on the shared screen, so there they vote with the card keys; with shortcuts turned off, the note under the votes says to vote from another window or leave the presenter view.

### Retrospectives

- **Keyboard:** each column has a labelled box to write in ("Add to Went well"), and each step's button (**Reveal the cards**, **Start voting**, **End voting**) asks to confirm in a dialog that takes focus. The steps are a list with the current one marked as such and the finished ones marked done. Grouping uses each card's **Move to group** menu, named after its card, with no dragging (2.5.7). Votes are **Add a vote** and **Take back a vote** buttons in a group named after the card.
- **Screen readers:** a change of step is announced ("Now at the Vote step."). "3 of 5 have written" is a polite live region. Cards never say who wrote them, for anyone, which is also true for screen readers.
- **Async and icebreaker:** the end time is plain text, with **Reveal now** beside it. The icebreaker is a region with its own heading, the question as text under it, and **Another question** and **Skip** buttons.

### Refinement

The "Do we understand this?" answers are buttons in a group named "Your answer", with the chosen one announced as pressed. Progress ("2 of 2 answered") and the reveal are announced, and the revealed answers are written out. Notes, acceptance criteria and the outcome (Ready, Needs work, Split) are labelled controls with headings.

### Health checks

Each area's Green, Amber and Red are a radio group named after the question ("How do we feel about Fun?"), moved through with the arrow keys, with the focus shown on the visible choice. Green and red are never shown by colour alone: each choice and result is written out. Revealed votes are counted in words for each area.

### Stand-ups

Answers are labelled text boxes. **Start the live stand-up** and **Next person** are buttons, whose turn it is is shown and announced, and the queue is a list. **Stop** is a text button, not a bare square.

### Capacity

Days away and the share of time are labelled number fields for each person. The working is written out in words ("34 of 40 person-days available → 85% of 30 points = 25.5 points"), so the numbers never depend on a chart.

### Action items

Each item is in a list, with its status read before its title, a labelled **Done** control ("Done: Fix the flaky build") and a labelled select for its owner ("Owner of “Fix the flaky build”"), and a link to the meeting it came from.

## Fixed in this audit

| What failed | WCAG | Fix |
|---|---|---|
| Single-key shortcuts in planning poker could not be turned off | 2.1.4 Character Key Shortcuts (A) | A switch under **Account**, kept in the browser; with it off no single key acts and the hints go. |
| No page had a title of its own: every tab said "OpenSCRUM" | 2.4.2 Page Titled (A) | Each page names its tab after its heading. |
| The focus outline did not show on the planning cards, the story queue, the "Another card" deck and the timer button | 2.4.7 Focus Visible (AA) | The rule that cancelled the outline was removed, so the app's 2px focus outline shows. |
| Nothing kept the sticky header from covering what had focus when tabbing back up a page | 2.4.11 Focus Not Obscured (AA) | The page reserves the header's height when scrolling to what has focus. |
| No way past the header and navigation to the page | 2.4.1 Bypass Blocks (A) | A **Skip to content** link, first on every page. |
| The edges of text fields were 1.3:1 against the page | 1.4.11 Non-text Contrast (AA) | A new field-edge colour, 3.2:1 or more on every surface in both themes. |
| Two links inside sentences were shown by colour alone | 1.4.1 Use of Color (A) | They are underlined, like every other link in running text. |
| The account button showed initials that were not part of its name, and each planning card's name left out the key hint drawn on it | 2.5.3 Label in Name (A) | The account button is named by its initials, then whose account it is. Cards are named by their face. |
| Field hints, such as the password rules, were not read with their field | 1.3.1 Info and Relationships (A) | Each hint is tied to its field with `aria-describedby`. |
| The stories heading was read as "Stories3" | 1.3.1 (A) | The count is read as a word of its own. |
| An async planning session said "You have voted on every story" while the story in view had no vote | 4.1.3 Status Messages (AA) | It is said only once every story, the one in view too, has a vote. |
| Every card's **Move to group** button in a retrospective had the same name, so a list of buttons did not say which card each was for | 2.4.6 Headings and Labels (AA) | Each is named after its card too: "Move to group: “Too many meetings”". |
| The velocity field in capacity showed "Points the team completes in a sprint" but was named "Velocity, in points per sprint" | 2.5.3 Label in Name (A) | It is named by the words beside it. |

## Known exceptions

These do not meet WCAG 2.2 AA, or have not been checked as fully as the rest. Each has a plan.

1. **The PDF exports are not tagged.** A summary's PDF has its title and language set, but no structure (headings, lists and tables are not marked), so a screen reader reads it as plain text in reading order. *Alternative:* the same summary is in the app, and can be copied as text or downloaded as Markdown or CSV, which are accessible. *Plan:* produce tagged PDFs (PDF/UA) when the PDF library supports it, or move to one that does.
2. **Not yet tested by a person with a screen reader.** The screen-reader review was done from the accessibility tree and the code, not by someone using NVDA with Firefox or Chrome, or VoiceOver with Safari on a Mac and an iPhone. *Plan:* a session with each, through one meeting of each kind, before the public statement is published, with the results added here.
3. **Pages the automated suite does not reach**, reviewed from the code only: the first-run setup wizard (shown only before the first account exists), resetting a password and accepting an invitation (which start from an emailed link), signing in with Microsoft or Google, connecting a tracker, importing stories from one, and the operator dashboard. They are built from the same components as the pages that were tested. *Plan:* seed a tracker stand-in and email links into the suite, so these are checked on every change too.
4. **Content written by people or brought in from a tracker.** Story descriptions from Jira, Linear, GitHub or Azure DevOps, and Markdown that people write in notes, are shown as written: an image there without a text alternative, or a heading out of order, comes from its author. This is outside what OpenSCRUM controls (third-party content).
5. **Emails** (invitations, reminders, password resets) were not part of this audit. *Plan:* check them against the same criteria in the next audit.
6. **A retrospective group's name** can be edited where it is shown, and looks like text until it is hovered or has focus, when its edge shows. It is labelled for screen readers and reached by Tab. This is not a WCAG failure, but people may not see that the name can be changed. *Plan:* look at it with the design of the grouping step.

## Checked on every change {#checked-on-every-change}

The **accessibility** job in `.github/workflows/tests.yml` runs the suite on every pull request and as part of the release pipeline, against PostgreSQL in the job. It fails on any serious or critical axe violation, and on any keyboard, reflow, text-spacing or reduced-motion check. The report, with a trace of anything that failed, is kept as the `accessibility-report` artifact for 14 days.

To run it yourself:

1. Have PostgreSQL running, and `DATABASE_URL` in `.env` (or the environment) pointing at it. The suite makes a database of its own next to it, `openscrum_a11y_<port>`, and drops it afterwards.
2. `pnpm build`, then `pnpm exec playwright install chromium` the first time.
3. `pnpm test:a11y`. It listens on port 4310, or `A11Y_PORT`.

`A11Y_SOFT=1` carries on past a failing axe check, to see everything in one run. `node e2e/summarise.mjs` then prints every violation recorded, grouped by rule. `A11Y_KEEP_DATABASE=1` keeps the database to look at afterwards. `pnpm test:a11y --project=desktop-dark` runs one theme and screen only.

The suite is kept out of `pnpm test`, so that the workspace's own checks stay quick.

## Reporting a problem

If something in OpenSCRUM is hard or impossible to use with the way you work, please tell us: write to the support address of the service you use, or, if you run OpenSCRUM yourself, open an issue in its repository. Say which page, what you were doing, and what you use (for example NVDA with Firefox, or zoom at 300%).
