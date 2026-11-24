# Appearance

OpenSCRUM uses a dark colour scheme by default, with an accent colour that each organisation chooses for itself and a colour of its own for each kind of meeting. It works on phones and tablets as well as on a desktop: the layout rearranges itself to fit the screen.

## Getting around

The bar at the top of every page has three parts.

**Your organisation's name**, on the left, opens the organisation menu:

- **Team** — [members, invitations and teams](./accounts-and-organisations).
- **Settings** — [what belongs to the whole organisation](./accounts-and-organisations#settings): the [Jira and Linear](./issue-trackers) connections, plus the accent colour and [planning poker cards](./planning-poker#your-organisations-cards) for owners and admins.

**Home and the meetings** come next: [Home](#home), then each kind of meeting with a small icon in its own [colour](#meeting-colours): [Planning](./planning-poker), [Refinement](./refinement), [Retrospectives](./retrospectives), [Health checks](./health-checks), [Stand-ups](./standups) and [Capacity](./capacity).

**Your initials**, at the right-hand end, open the account menu, where you can open your account (your language and theme are there), switch theme and sign out.

On a phone, a tablet or a laptop narrower than about 1280 pixels, these sit in a row of their own under the bar, which scrolls sideways if they do not all fit. Where there are more beyond an edge, the row fades out under a chevron at that edge; tap the chevron, or swipe, to see them. That row scrolls away with the page, so only the bar itself stays in view.

### Home

Home, the first page, answers "what is happening now?" across every kind of meeting.

- **Live now** lists the meetings someone has open at this moment, each with its kind, its name, its team, who is in it (their initials and how many) and how long it has been going. It keeps itself up to date while the page is open. When nothing is live it says so, with a button for each kind of meeting to start one.
- **Recent** lists the latest of the other meetings, newest first. A stand-up counts from the last day it was opened.

Both are limited to the meetings of [your teams](./accounts-and-organisations#meetings-and-teams) and those for the whole organisation; if you are in no team, they show every meeting. Archived meetings are left out.

### Lists of meetings

Every list of meetings, archived ones included, shows each meeting the same way, on one line: its name, its status where it has one (such as a retrospective's step, or **Async** with its end time), the day it started (or was archived) in short, such as "24 Nov", its team, and the **…** menu that moves it to another team. On a phone, the name has a line of its own with the rest under it. The whole row opens the meeting.

On the **Planning** and **Retrospectives** pages, the choices for a new meeting that have a default (its team, whether it is async, and its cards or board) are folded under **Options**, below the name, so the list of meetings stays the first thing you read. They open by themselves when one of them needs your attention.

### Inside a meeting

On a meeting's own page (a planning session, a refinement meeting, a retrospective, a health check or a stand-up) the bar makes room for the meeting. It is slimmer, with a thin line along its top in the meeting's colour, and the row of meetings is left out. Your organisation's menu and your initials stay where they are, and between them is the way back to that kind of meeting's list, for example **Retrospectives**.

## Dark and light themes

Everyone starts with the dark theme. To switch to the light theme, either:

- open the account menu (your initials, top right) and choose **Switch to light theme**, or
- go to **Account** and choose **Light** under **Your theme**, next to your language.

Switch back the same way.

Your choice applies only to you, and is remembered in the browser you made it in. On another device or browser you start with dark again.

## Accent colour

The accent colour fills the main button on a page, the one for what you are most likely to do next, and the OpenSCRUM tile beside your organisation's name. It also colours links, the outline that shows where the keyboard is, and text you select. It is the same for everyone in the organisation, so it is a simple way to make OpenSCRUM feel like yours — for example by using your brand colour.

An **owner** or **admin** changes it. Other members do not see the **Accent colour** section at all.

1. Go to **Settings**.
2. Under **Accent colour**, choose one of the suggested colours, or use **Or choose any colour** to pick an exact one.
3. The whole app previews the colour straight away, for you only. Choose **Save colour** to keep it for everyone, or **Undo** to go back.

Other members see the new colour the next time they open or reload OpenSCRUM.

### Any colour stays readable

You can pick any colour at all. Where a colour would be hard to see — a very dark one on the dark theme, or a very pale one on the light theme — OpenSCRUM adjusts how light or dark it is, keeping the same hue. Text on buttons and badges is chosen for contrast: it switches between black and white, whichever is easier to read on the colour, so it stays readable for any accent in both themes.

Where the accent is used as text, such as a link, it is made as dark (on the light theme) or as light (on the dark theme) as it needs to be to read easily on every background. Very bright greens, cyans and yellows therefore come out noticeably darker as text on the light theme than they are on buttons.

This means the accent can look slightly different between the dark and light themes, and a very dark or very pale choice will not appear exactly as picked.

### Before you sign in

The sign-in page uses the accent colour last seen in that browser, or OpenSCRUM's default indigo in a browser that has not been used with it before.

## Meeting colours

Each kind of meeting has a colour of its own, the same in every organisation and whatever the accent colour is. It marks the meeting's icon in the navigation and the line along the top of the bar inside the meeting, so you can tell at a glance where you are.

| Meeting | Colour |
| --- | --- |
| Planning | Blue |
| Refinement | Violet |
| Retrospectives | Orange |
| Health checks | Magenta |
| Stand-ups | Pink |
| Capacity | Teal |

Green, amber and red are kept for meaning: something done or agreed, something that needs a look, and an error or something that cannot be undone. No meeting uses them as its own colour, which matters most in a health check, where green, amber and red are the ratings. The columns of a [retrospective board](./retrospectives) avoid them too: they take blue, orchid, cyan, periwinkle, rose and sky in turn, by their place on the board.

## Text and numbers

Text is set in Geist. The [timer](./planning-poker#timer) in a meeting is set in Geist Mono, where every digit is the same width, so a running timer does not jitter; the figures in tables are the same width too, so that they line up. Both typefaces are part of OpenSCRUM itself: nothing is fetched from another website, which also suits a [self-hosted](../self-hosting/installation) install with no outside connections.

## Contrast

Every pairing of text and background meets the WCAG 2.2 AA contrast of 4.5:1, in both themes. These are the lowest contrasts measured in the browser; the accent rows are the worst case over 177 accent colours, from black to white and every hue at full strength.

| Text | On | Dark | Light |
| --- | --- | --- | --- |
| Main text | every background | 11.9:1 | 13.7:1 |
| Secondary text | every background | 7.6:1 | 6.9:1 |
| Muted text, such as hints | every background | 4.9:1 | 4.6:1 |
| Accent colour as text | every background, and the accent's own tint | 4.8:1 | 4.7:1 |
| Black or white on the accent | an accent button | 4.6:1 | 4.6:1 |
| White on a meeting colour | a meeting's icon | 4.6:1 | 4.6:1 |
| A meeting colour as text | every background, and the colour's own tint | 7.0:1 | 4.7:1 |
| A retrospective column's colour as text | every background, and the colour's own tint | 6.8:1 | 4.7:1 |
| A retrospective column's dot (not text, so 3:1 is enough) | every background | 5.8:1 | 4.0:1 |
| Green, amber or red as text | every background, and the colour's own tint | 6.7:1 | 5.0:1 |

## Requirements

OpenSCRUM needs a reasonably current browser: any version of Chrome, Edge, Firefox or Safari released since mid-2024.
