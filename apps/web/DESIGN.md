---
name: OpenSCRUM
description: A calm, conventional work tool for agile meetings, at Linear and GitHub craft, with real moments for the meeting itself.
colors:
  ground: "oklch(0.17 0.007 265)"
  panel: "oklch(0.205 0.009 265)"
  raised: "oklch(0.24 0.011 265)"
  hairline: "oklch(0.29 0.013 265)"
  field-edge: "oklch(0.55 0.013 265)"
  fg-muted: "oklch(0.68 0.014 265)"
  fg-secondary: "oklch(0.8 0.01 265)"
  fg: "oklch(0.94 0.005 265)"
  brand-default: "#6366f1"
  brand-default-ink: "oklch(0 0 0)"
  on-fill: "oklch(1 0 0)"
  planning: "oklch(0.55 0.16 258)"
  refinement: "oklch(0.54 0.19 295)"
  retrospective: "oklch(0.58 0.17 45)"
  health-check: "oklch(0.55 0.2 325)"
  standup: "oklch(0.56 0.19 355)"
  capacity: "oklch(0.53 0.09 195)"
  planning-text: "oklch(0.78 0.11 258)"
  refinement-text: "oklch(0.78 0.12 295)"
  retrospective-text: "oklch(0.78 0.12 50)"
  health-check-text: "oklch(0.78 0.14 325)"
  standup-text: "oklch(0.78 0.12 355)"
  capacity-text: "oklch(0.8 0.09 195)"
  column-1: "oklch(0.7 0.13 250)"
  column-2: "oklch(0.7 0.13 320)"
  column-3: "oklch(0.7 0.11 200)"
  column-4: "oklch(0.7 0.13 285)"
  column-5: "oklch(0.7 0.13 345)"
  column-6: "oklch(0.7 0.13 230)"
  column-1-text: "oklch(0.8 0.1 250)"
  column-2-text: "oklch(0.8 0.11 320)"
  column-3-text: "oklch(0.8 0.11 200)"
  column-4-text: "oklch(0.8 0.1 285)"
  column-5-text: "oklch(0.8 0.11 345)"
  column-6-text: "oklch(0.8 0.11 230)"
  success: "oklch(0.54 0.14 155)"
  success-text: "oklch(0.78 0.14 155)"
  warning: "oklch(0.8 0.15 80)"
  warning-foreground: "oklch(0.2 0.012 265)"
  warning-text: "oklch(0.84 0.13 85)"
  danger: "oklch(0.55 0.2 27)"
  danger-text: "oklch(0.74 0.15 25)"
typography:
  presenter-display:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "3.75rem"
    fontWeight: 600
    lineHeight: 1.25
  presenter-headline:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "3rem"
    fontWeight: 600
    lineHeight: 1.25
  display:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "2.75rem"
    fontWeight: 600
    lineHeight: "3.25rem"
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "2rem"
    fontWeight: 600
    lineHeight: "2.5rem"
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: "2rem"
    letterSpacing: "-0.015em"
  title-sm:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: "1.5rem"
  body:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: "1.25rem"
  label:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: "1.25rem"
  caption:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: "1rem"
  figures:
    fontFamily: "Geist Mono Variable, ui-monospace, monospace"
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: "1.25rem"
    fontFeature: "'tnum' 1, 'zero' 1"
rounded:
  sm: "4px"
  md: "6px"
  lg: "8px"
  full: "9999px"
spacing:
  "1": "4px"
  "1.5": "6px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
  "8": "32px"
  "10": "40px"
components:
  button-primary:
    backgroundColor: "{colors.brand-default}"
    textColor: "{colors.brand-default-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "32px"
  button-primary-lg:
    backgroundColor: "{colors.brand-default}"
    textColor: "{colors.brand-default-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "40px"
  button-outline:
    backgroundColor: "transparent"
    textColor: "{colors.fg}"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "32px"
  button-outline-hover:
    backgroundColor: "{colors.raised}"
  button-secondary:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.fg}"
    rounded: "{rounded.md}"
    height: "32px"
  button-secondary-hover:
    backgroundColor: "{colors.hairline}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.fg-secondary}"
    rounded: "{rounded.md}"
    height: "32px"
  button-ghost-hover:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.fg}"
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.on-fill}"
    rounded: "{rounded.md}"
    height: "32px"
  button-disabled:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.fg-muted}"
    rounded: "{rounded.md}"
  input:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.fg}"
    rounded: "{rounded.md}"
    padding: "4px 10px"
    height: "32px"
  badge:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.fg-secondary}"
    typography: "{typography.caption}"
    rounded: "{rounded.sm}"
    padding: "0 6px"
    height: "20px"
  card:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.fg}"
    rounded: "{rounded.lg}"
    padding: "16px"
  status-chip:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.fg}"
    typography: "{typography.figures}"
    rounded: "{rounded.md}"
    padding: "0 10px"
    height: "32px"
  meeting-tile:
    backgroundColor: "{colors.planning}"
    textColor: "{colors.on-fill}"
    rounded: "{rounded.sm}"
    size: "20px"
  vote-card:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.fg}"
    rounded: "{rounded.lg}"
    width: "56px"
    height: "80px"
  vote-card-selected:
    backgroundColor: "{colors.planning}"
    textColor: "{colors.on-fill}"
  verdict-card:
    backgroundColor: "{colors.planning}"
    textColor: "{colors.on-fill}"
    rounded: "{rounded.lg}"
    width: "68px"
    height: "96px"
---

# Design System: OpenSCRUM

## Overview

**Creative North Star: "The Quiet Room, with a Moment"**

OpenSCRUM is a calm, conventional work tool held to the craft of Linear and GitHub: a dark-first neutral ramp, Geist at small sizes, 1px hairlines, 6 to 8px corners and almost no ornament. Lists, settings and admin are dense and quiet. The system's personality is spent in one place only: the meeting. Each kind of meeting owns a hue, the meeting bar is edged in it, and the planning reveal lands as a single large verdict with real motion. A host sharing their screen switches to a presenter view that scales the same page up to read across a room.

The organisation chooses its own accent, so the system never depends on one brand colour. The accent is derived at runtime into safe fills and text colours (see Colors) and kept for the one primary action in view, the OpenSCRUM mark tile, checked controls, links and the focus ring. Meeting hues and state colours carry everything else that needs colour.

Warm and lively, never a game: no points, badges, streaks or confetti, and no themed costume. Liveliness comes from the meeting hues, the reveal and the clarity of the verdict.

**Key Characteristics:**
- Dark by default (`.dark` on `<html>`), with a mirrored light scheme; every text/surface pair is 4.5:1 or more in both.
- One seven-step neutral ramp per theme, a cool blue-grey at hue 265; nothing grey outside it.
- Six meeting hues, each the same fill in both themes, each with a theme-specific text tint.
- Geist for words, Geist Mono tabular figures for counts, estimates and timers.
- 4px grid, 1px hairlines, flat surfaces; the single shadow is reserved for overlays.
- Motion is quick (100 to 150ms) for state, and weighted only for the reveal; reduced motion removes it entirely.

## Colors

A cool, near-black neutral ramp, one organisation-chosen accent, six meeting hues, three state colours and six column hues for retrospective boards. All values are authored in OKLCH in `src/index.css`; the frontmatter lists the dark (default) theme.

### Primary
- **Organisation Accent** (`--brand`, default `#6366f1`): set at runtime from the organisation's settings and never painted directly. It is derived into:
  - **Accent Fill** (`--primary`): the brand with OKLCH lightness clamped to 0.6 to 0.82 on dark and 0.45 to 0.65 on light. Fills the primary button, the OpenSCRUM mark tile, checked checkboxes and native `accent-color`.
  - **Accent Ink** (`--primary-foreground`): black or white, whichever reads better on the fill (see The Luminance Switch Rule). The default indigo sits just above the switch point, so its ink is black (brand-default-ink); a darker accent gets white.
  - **Accent Hover** (`--primary-hover`): 85% fill mixed in OKLab with the inverse of its ink, so hovering only ever increases contrast.
  - **Accent Text** (`--brand-text`): the accent for text, links, the caret and the focus ring. Light theme: lightness 0.35 to 0.52, then luminance capped at Y 0.11. Dark theme: lightness 0.74 to 0.9, then lifted towards white until Y is at least 0.32. Either way, 4.5:1 on every surface.
  - **Accent Tint** (`--brand-soft`): the fill at 16% (dark) or 12% (light) over transparent, for the default badge.

### Secondary: Meeting Hues
Each meeting type owns one hue. The fill carries white (`on-fill`) at 4.5:1 or more and is identical in both themes; the `-text` tint is for text and lines on the ramp and differs per theme.
- **Planning Blue** (planning): icon tile, bar edge, picked and revealed cards, verdict card, vote progress.
- **Refinement Violet** (refinement).
- **Retrospective Orange** (retrospective).
- **Health Check Magenta** (health-check): a magenta-violet at hue 325, halfway between refinement and stand-up, because the meeting that rates things green, amber or red must not be any of them.
- **Stand-up Pink** (standup).
- **Capacity Teal** (capacity).

Any element with `data-meeting="<type>"` re-points the generic `--meeting`, `--meeting-text` and `--meeting-soft` (fill at 14%) at that hue for everything inside it. Components use the generic names, never a specific hue.

### Categorical: Retrospective Columns
Six neutral hues, `column-1` to `column-6`, for a retrospective board's columns by their place on it: the first column takes `column-1`, whatever the template or a team's own columns call it. They mark the column's dot and its edge (the hue mixed 45% into `hairline` in OKLab) and the dot carried onto cards in the Vote and Discuss steps; a column's name always goes with them. In order: blue 250, orchid 320, cyan 200, periwinkle 285, rose 345, sky 230, ordered so that the first two or three columns are the furthest apart.
- `column-n` is the mark, 3:1 or more on every surface: lightness 0.7 on dark, 0.56 on light.
- `column-n-text` is the hue for text, 4.5:1 or more on every surface and the mark's own tint: lightness 0.8 on dark, 0.48 on light.
- Never green, amber or red, and never the meeting hues' tokens: a column says where a card came from, not how it went or which meeting it is.

### Tertiary: State
- **Success Green** (success / success-text): agreed verdicts, the voted check on a participant's avatar.
- **Warning Amber** (warning): a light fill, so it carries dark ink (`warning-foreground`) instead of white.
- **Danger Red** (danger / danger-text): destructive actions, invalid fields, the timer when time is up. `danger-hover` is the fill mixed 15% towards black, so white on it only gains contrast.
- Each state has a soft tint: the fill at 14% (16% for warning) over transparent.

### Neutral
- **Ground** (ground): the page.
- **Panel** (panel): cards, menus, dialogs, unpicked vote cards, the timer chip.
- **Raised** (raised): hover fills, current navigation item, secondary buttons, avatar discs, empty bars.
- **Hairline** (hairline): every border and divider, scrollbar thumbs, secondary-button hover.
- **Muted Ink** (fg-muted): hints, placeholders, breadcrumbs, disabled text.
- **Secondary Ink** (fg-secondary): descriptions, ghost buttons, inactive navigation.
- **Ink** (fg): primary text.
- **Field** (`--field`): where text is typed; ground in the dark theme (a well), panel (white) in the light one.
- **Field Edge** (`field-edge`): the border of a text field, select or date input, the one thing that shows where a field is, so it is 3:1 or more on every surface (WCAG 1.4.11): `oklch(0.55 0.013 265)` dark, `oklch(0.6 0.013 265)` light. It is the one line that is not a hairline; a disabled field goes back to the hairline.
- **Scrim**: ground at 72% (dark) or ink at 32% (light) behind dialogs and sheets.

Light theme ramp, for reference: ground `oklch(0.982 0.002 265)`, panel `oklch(1 0 0)`, raised `oklch(0.958 0.004 265)`, hairline `oklch(0.905 0.006 265)`, fg-muted `oklch(0.5 0.014 265)`, fg-secondary `oklch(0.4 0.014 265)`, fg `oklch(0.2 0.012 265)`. The light meeting text tints sit at lightness 0.47 to 0.49 (health check `oklch(0.47 0.2 325)`); the light column marks at 0.56 and their text at 0.48; the light state text colours are success `oklch(0.46 0.12 155)`, warning `oklch(0.5 0.12 70)`, danger `oklch(0.5 0.19 27)`.

### Named Rules
**The One Ramp Rule.** Every grey is one of the seven ramp steps. A surface is lifted by moving one step up the ramp, never by a new grey, a gradient or a shadow.

**The Accent Is for Acting Rule.** The organisation's accent fills only the one primary action in view (plus the OS tile and checked controls). Where you are inside a meeting is marked in the meeting's hue (the current story is `meeting` border on `meeting-soft`); where you are in the app is marked with `raised`.

**The Luminance Switch Rule.** Text on the accent is black or white chosen by relative luminance, not lightness: below Y 0.1791 it is white, above it black, which guarantees 4.5:1 for any accent the organisation picks. The accent is clipped to sRGB first, because that is what is painted. Never pick ink for a user colour by OKLCH L.

**The State Colours Are Kept Rule.** Green, amber and red mean state only. No meeting hue is one of them: the health check, the meeting that rates things green, amber or red, is magenta-violet. Retrospective columns never use state colours either; they take the neutral column hues by position.

## Typography

**Body Font:** Geist Variable (with ui-sans-serif, system-ui, sans-serif), bundled through Fontsource.
**Figures Font:** Geist Mono Variable (with ui-monospace, monospace), bundled.

**Character:** a neutral, precise grotesk at small UI sizes, with a mono companion used only for numbers, so estimates, counts and a ticking timer line up and never shift.

### Hierarchy
- **Presenter Display** (600, 3.75rem, 1.25): the verdict on the shared screen, and the story title on an xl presenter screen.
- **Presenter Headline** (600, 3rem, 1.25): the story title in the presenter view.
- **Display** (600, 2.75rem / 3.25rem, -0.02em): the story under estimate on a wide screen.
- **Headline** (600, 2rem / 2.5rem, -0.02em): the reveal verdict ("Agreed", "Votes 5–8") at sm and up.
- **Title** (600, 1.5rem / 2rem, -0.015em): page titles (`PageHeader`), the verdict on a phone.
- **Title Small** (600, 1rem / 1.5rem): section titles in settings-style pages and card titles.
- **Body** (400, 0.875rem / 1.25rem): the default UI size. Descriptions run to `max-w-prose`.
- **Label** (500, 0.875rem / 1.25rem): buttons, navigation, the meeting bar.
- **Caption** (500, 0.75rem / 1rem): badges, key hints, small metadata.
- **Figures** (Geist Mono, tabular and slashed zero): every count, estimate, card face and timer. `[role="timer"]` and `<table>` get tabular figures automatically.

Every size from xs to 4xl has a line height on the 4px grid, and sizes from xl up are drawn in slightly (-0.01em to -0.02em). Headings `text-wrap: balance`; paragraphs `text-wrap: pretty`. Text fields are 16px on phones (so the browser does not zoom) and 14px from md.

### Named Rules
**The Figures Rule.** A number that changes or is compared is set in Geist Mono with tabular figures: cards, estimates and timers. A number inside a sentence ("0 of 2 voted") stays in Geist with tabular figures, so that a phrase never mixes two fonts. Words are never mono, not even "Time's up".

**The Type Scale Rule.** Every size is a step on the scale above; no arbitrary `text-[0.625rem]`. The smallest is Caption at 0.75rem, which initials and badges use.

**The Weight Ceiling Rule.** Hierarchy comes from size and the ramp, with weights 400, 500 and 600 only. No uppercase, tracked-out labels above headings.

## Layout

A 4px grid throughout: control heights are 24, 28, 32 and 40px; spacing steps are 4, 6, 8, 12, 16, 20, 24, 32 and 40px. Content sits in a centred column of `max-w-6xl` (72rem) with 16px side gutters; a meeting page can lift the limit with `data-layout="wide"` (the presenter view caps itself at `max-w-7xl`).

Pages set their own vertical rhythm: `PageHeader` leaves 40px below it; `Sections` stack 40px apart with hairline dividers; a `Section` puts its title in a 16rem column beside its content from `lg`, and above it below that.

The app header is 56px with the meeting navigation inline from `xl`; below `xl` the navigation moves to its own sideways-scrolling row that scrolls under a chevron at each edge with more beyond it. On a meeting's page the shell enters **meeting mode**: the navigation goes, the header becomes a slim 48px bar with a 2px top edge in the meeting's hue, and the page's meeting bar takes its middle.

Planning on a wide screen is a two-column stage (19rem story queue, then the story) with the deck along the bottom; on a phone the queue moves into a left sheet and the deck is seven cards to a row so the story, the whole deck and Reveal fit the first 390×844 screen.

Touch: under `pointer: coarse`, every button, field and navigation item is at least 40px. Breakpoints are Tailwind's defaults (640, 768, 1024, 1280px).

## Elevation & Depth

Flat by default. Depth comes from the ramp: ground, then panel, then raised, separated by 1px hairlines. There is exactly one shadow, and it belongs to things that float above the page.

### Shadow Vocabulary
- **Overlay** (`--overlay-shadow`; dark `0 8px 24px oklch(0 0 0 / 0.45), 0 2px 6px oklch(0 0 0 / 0.3)`; light `0 8px 24px oklch(0.2 0.012 265 / 0.12), 0 2px 6px oklch(0.2 0.012 265 / 0.08)`): dropdown menus, dialogs, alert dialogs, popovers and the story sheet.

### Named Rules
**The Flat Page Rule.** Resting surfaces (cards, tiles, vote cards, the meeting bar) have no drop shadow. A 2px inset line in the meeting's hue is permitted as the drop indicator when reordering stories; it is a line, not elevation.

## Shapes

Gently squared: 4px for the smallest marks (badges, the small meeting tile, checkboxes, extra-small buttons), 6px for controls (buttons, fields, chips, the meeting-bar tile), 8px for anything larger (cards, menus, dialogs, vote cards, participant tiles). Tailwind's `xl` and `2xl` radii are pinned to 8px, so nothing in the app is rounder than that except true circles: avatars, the voted check, the timer dot and progress bars are fully round. Borders are 1px hairlines; a dashed `fg-muted` border means "nothing here yet" (a participant who has not voted, a missing vote, no suggestion).

## Components

### Buttons
Quiet, compact and exact.
- **Shape:** 6px corners (4px at `xs`), heights 32px default, 24 `xs`, 28 `sm`, 40 `lg`; 40px minimum on touch.
- **Primary (`default`):** accent fill with its luminance-chosen ink; hover moves to `--primary-hover`. One per view.
- **Outline:** hairline border, ink text; hover raised.
- **Secondary:** raised fill; hover hairline.
- **Ghost:** secondary ink; hover raised fill and full ink. The default for toolbar and meeting-bar actions.
- **Destructive:** danger tint with danger text, filling solid red with white on hover. **Danger:** solid red, for the final step of a confirmation.
- **Link:** accent text, underline on hover.
- **Focus:** 2px `ring` (accent text) outline, 2px offset, everywhere.
- **Disabled:** never dimmed. The `disabled` attribute makes it flat: raised fill, hairline frame, muted text that stays legible. `aria-disabled` keeps full strength (used when a button briefly ignores taps, such as Save estimate while the reveal settles).
- **Loading:** keeps its look and width; a 16px spinner replaces the label visually, and `aria-busy` is set.
- **Transitions:** colour, background and border at 100ms.

### Badges
- **Style:** 20px high, 4px corners, 12px medium text. Variants are tints with matching text: accent (`brand-soft`/`brand-text`), secondary (raised), outline (hairline), success, warning, destructive.

### Cards / Containers
- **Corner Style:** 8px.
- **Background:** panel, on ground.
- **Shadow Strategy:** none (see The Flat Page Rule).
- **Border:** 1px hairline.
- **Internal Padding:** 16px (12px for `sm`, 24px on the sign-in card).

### Inputs / Fields
- **Style:** 32px (40px on touch), 6px corners, `field-edge` border on `field`, 10px horizontal padding.
- **Focus:** border and a 1px outline both turn to the ring colour.
- **Error:** border and outline turn `danger-text`.
- **Checkbox:** 16px, 4px corners, `fg-muted` border; checked fills with the accent and its ink; its hit area is padded out to 40px on touch.
- **Disabled:** text fields, selects and checkboxes go flat like a disabled button, never dimmed: raised fill, hairline border, muted text (a disabled checked box loses the accent too). Their labels go muted the same way.

### Navigation
- **App navigation:** one link per meeting type, each led by its 20px meeting tile. 32px items (40px on touch), secondary ink, raised fill on hover and on the current section.
- **Organisation menu:** the OpenSCRUM mark tile (24px, accent fill, Open Cadence geometric glyph in luminance-switched ink) and the organisation's name, opening Team and Settings.
- **Menus:** panel, hairline, 8px corners, overlay shadow, 4px inner padding; they fade and scale from 0.98 over 150ms with a 2px slide from their trigger.

### Meeting Bar (signature)
The top of every meeting: the meeting tile (24px, 6px corners), a breadcrumb (organisation / team in muted ink with `/` separators, then the meeting's name in semibold ink), a status chip, then ghost actions (Share, Present, the "…" menu). It sits in the shell's slim 48px header, edged along the top by a 2px line in the meeting's hue; outside the shell (a guest) it renders its own sticky header with the same edge. On a phone the crumbs before the meeting's name drop out and actions become icon-only.

### Status Chip and Timer
A 32px chip with the countdown in Geist Mono tabular figures: panel fill, hairline border, a dot in the meeting's hue while running, a pause icon while paused. When time is up it turns danger tint with danger text and its dot turns red, and the words "Time's up" are in Geist, never mono, because they are words. It pulses for five seconds (`motion-safe` only) and then stays steady until someone clears it. The presenter view uses a large chip at 2.75rem.

The timer's popover is 20rem wide, so that the five presets (1, 2, 3, 5 and 10 min) share one row of equal columns.

### Vote Cards and the Deck
- **Card shape:** 8px corners, 1px border, semibold Geist Mono face, centred.
- **Deck:** 56px wide cards (80px tall, 112px on `lg`; shorter when a deck has more than 14 cards), seven to a row on a phone, wrapping on a tablet, one row on a wide screen. Faces longer than two characters step down a size. The break card is a coffee icon, never an emoji.
- **States:** unpicked is panel with hairline, lifting 2px and showing an `fg-muted` border on hover; picked fills with the meeting hue in white and lifts 6px. Transitions over 150ms ease-out.
- **Key hints:** each card shows its key (1 to 9, ?, C) at 60% opacity in its corner, only at `lg` with a fine pointer.

### Participant Tiles
Who has voted, before the reveal: one tile per person (avatar disc with initials, name, marks such as Guest), sharing a single row for up to eight people. A vote adds a white check on a success-green disc at the avatar's corner; someone still thinking has a dashed `fg-muted` frame. Your own tile is edged in the meeting hue. Under the row, "4 of 6 voted" beside a full-round progress bar in the meeting hue that eases its width over 300ms; the count is semibold in Geist with tabular figures, so that the phrase stays in one font. On a phone the tiles collapse to avatar discs. Initials in the discs are 12px (`text-xs`) at 32px and below; there is no smaller step.

### Stage Components
The stage of a meeting (the part everyone looks at together) is built from four shared pieces in `pages/meeting/stage/`, used by planning, refinement, retrospectives and stand-ups so that they feel like one product.
- **ParticipantTiles:** who is here and who has done what the meeting asks (voted, answered, written). One tile per person: initials with a success tick when done, a dashed `fg-muted` frame while not. Up to eight share a row; more wrap in tiles of one size; on a phone they collapse to initials. Your own tile is edged in the meeting hue. A long name is cut short and is whole on hover and for screen readers.
- **StageProgress:** the progress line under the tiles, such as "4 of 6 voted": the words (said politely to a screen reader as they change) beside a bar in the meeting hue that eases to its new width over 300ms. The bar is only a picture of the words. `progressCount` sets the number inside the words.
- **Verdict:** what a reveal comes to, leading the stage: a large tile beside a heading, with the next actions directly under it. Its `tone` says what the tile is. **answer**: filled in the meeting hue with white text, for an answer the room can take. **split**: dashed 2px meeting-hue outline on `meeting-soft`, for something to talk about rather than an answer. **none**: dashed `fg-muted`, empty, showing a dash. `agreed` puts a success tick before the heading, and `detail` adds a quieter second line. Its heading is what focus moves to after a live reveal, so it says the whole verdict.
- **TurningCard:** a card that turns over when a reveal plays: the face, with a meeting-hue back that faces the viewer while it turns. A card that does not turn (a missing vote) has no back. `wide` cards, such as a retrospective's, are seen from further away so that their near edge does not loom.

### Stand-up Presenter View
The stand-up uses the presenter view as the live stand-up's shared screen (see Presenter View). Before the round it shows the day as a 3rem heading (3.75rem at xl), who is here as presenter-size `ParticipantTiles` with their `StageProgress` ("3 of 5 have written"), and Start for whoever may run it, a 48px button. During the round whoever is speaking fills the screen, with a 64px initials disc, their name, their answers and blockers, and the issues they are working on; the queue of who is next sits small along the bottom, and the large timer is at the top right. Boxes to write in stay off the shared screen. **Stop** is a text button with a circle-stop icon, never a bare square, which reads as an unchecked checkbox.

### Retrospective Step Controls
Back and the next step ("Reveal the cards", "Start voting", "End voting") sit beside the step list on a wide screen, the next one filled in the accent. On a phone they come after the columns instead, so that writing is the first thing to reach, and the next step is an outline button, so that the accent stays on "Add". While cards are being written, "3 of 5 have written" sits beside it, and one line under it says what the step does for everyone.

### Reveal and Verdict (signature)
After a reveal, the verdict leads: a large card in the meeting hue holding the suggested estimate, beside a heading that says "Agreed" (with a success check) when everyone chose the same card, or "Votes 5–8" with "Suggested estimate: 5" (and the average, for evenly spaced decks only) when they did not. With no card to suggest, the card is dashed and shows a dash. Save estimate (primary), Vote again (outline) and Another card (ghost, opening the deck as a picker) sit directly under it. Each person's revealed card follows, lowest first, as a `meeting-soft` card with `meeting` border and `meeting-text` face, name below; the spread is folded behind "Show spread".

**Reveal motion grammar** (`reveal.ts`): one easing, `cubic-bezier(0.16, 1, 0.3, 1)`, quick to start and slow to settle, never a bounce. Each card turns over from its meeting-hue back (`rotateY(180deg)` to `0`) in 300ms, staggered 60ms apart with the whole stagger capped at 200ms. Rows tip in from `rotateX(-70deg)` with the same timing. The verdict then settles over 300ms from 12px above, 4% larger and 6px blurred, starting as the first cards land: about 600ms in all. Animations fill backwards only, so nothing is hidden before or after; without the animation everything is simply there. Focus moves to the verdict heading so a screen reader reads it, unless the person is busy elsewhere, in which case a live region speaks it.

**Reduced motion:** under `prefers-reduced-motion: reduce` the reveal does not play at all, and every CSS animation and transition is cut to 0.01ms globally.

### Presenter View (signature)
A per-device mode, toggled by Present in the meeting bar (and remembered on that device only; nobody else is told). The same page scales up for a shared screen: story title at 3rem (3.75rem at xl), verdict at 3.75rem with a 160×112px verdict card, revealed cards 144×96px, participant tiles with 56px avatars, 48px action buttons with 16px text, a 12px progress bar. The presenter's own deck and votes, story details and keyboard hints are removed. Escape leaves it, unless it is closing a menu, dialog, popover or sheet first, or the person is typing.

### Keyboard Shortcuts
Single keys act on the meeting page: 1 to 9 pick the first nine cards, ? picks ?, C the break card, R reveals votes. A shortcut does nothing while typing in a field, while a menu, dialog, popover or sheet is open, on key repeat, or with Ctrl, Alt or Cmd held; Shift is allowed. Every shortcut is exposed through `aria-keyshortcuts`; visible hints are `<kbd>` marks shown only at `lg` with a fine pointer and never on the shared screen. Anyone can turn single-key shortcuts off (WCAG 2.1.4), remembered in that browser: a member on the Account page, a guest with the same checkbox (`ShortcutsSwitch`) under their deck; then no key acts, and the hints and `aria-keyshortcuts` go too.

### Skip Link
The first Tab stop on every page in the shell, and on a guest's meeting page, is "Skip to content" (`SkipLink`), hidden until it has focus and then shown at the top left as a panel chip. It moves focus to `main`. The sticky header reserves its height with `scroll-padding-top`, so nothing that gets focus is scrolled in under it.

### Overlays
Dialogs: panel, hairline, 8px corners, 20px padding, overlay shadow, max 28rem, fading and scaling from 0.98 over 150ms over the scrim. The story sheet slides in from the left over 200ms on ground, up to 24rem wide, with a 48px titled header.

## Do's and Don'ts

### Do:
- **Do** take every grey from the seven-step ramp, and lift a surface by one ramp step with a 1px hairline.
- **Do** derive anything drawn in the organisation's accent from `--brand` through `--primary`, `--primary-foreground`, `--brand-text` and `--brand-soft`, so any accent stays legible in both themes.
- **Do** choose ink on a user-chosen colour by relative luminance (the Y 0.1791 switch), never by OKLCH lightness.
- **Do** put `data-meeting="<type>"` on a meeting's container and use `meeting`, `meeting-text` and `meeting-soft` inside it.
- **Do** set counts, estimates, card faces and timers in Geist Mono with tabular figures.
- **Do** keep every interactive target at least 40px under a coarse pointer.
- **Do** keep state motion at 100 to 150ms and let the reveal be the only weighted motion, with nothing hidden if it does not play.
- **Do** make disabled buttons and fields flat and legible (raised fill, hairline, muted text), and use `aria-disabled` when a button only pauses.

### Don't:
- **Don't** put the organisation's accent on anything but the primary action, the OS tile, checked controls, links and focus; it is not a decoration colour.
- **Don't** use green, amber or red for anything but state.
- **Don't** add drop shadows to resting surfaces; the overlay shadow is for menus, dialogs, popovers and sheets.
- **Don't** round anything beyond 8px except true circles.
- **Don't** add points, badges, streaks, confetti or any game mechanic; liveliness comes from the meeting hues and the reveal.
- **Don't** add uppercase tracked eyebrows or kickers above headings.
- **Don't** use emoji as interface marks; the break card is a Lucide coffee icon.
- **Don't** show the presenter's own cards, votes or keyboard hints on the shared screen.
- **Don't** dim anything with `opacity` to show it is disabled.
- **Don't** set words in Geist Mono, or add a text size that is not on the scale.
