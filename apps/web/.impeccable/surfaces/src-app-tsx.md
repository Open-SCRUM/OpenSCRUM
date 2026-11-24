---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: ["src/pages/PlanningSession.tsx","src/components/AppShell.tsx"]
---

# Surface brief: OpenSCRUM web app (apps/web)

Scope: the whole web app. Meetings lead (planning, refinement, retrospectives, health checks, stand-ups); lists, settings and admin take the same tokens, type and components, kept calm and dense. Mode: Operate.

Audience and job: a software team live in a meeting on a video call, each on their own laptop or phone; the facilitator often shares their screen. Job: join, vote or write, see the result, move on, without the tool getting in the way.

Constraints: dark by default with a light scheme; the organisation's accent stays, as a smaller identity touch and for primary actions; fonts bundled, nothing fetched at runtime; WCAG 2.2 AA; every screen fully usable on a phone; British English; en-GB and de strings.

Decisions (Sam, 23 Nov 2026): the category standard, at the craft of Linear and GitHub. Keep the meeting moments: a reveal with real weight and motion, a colour per meeting type, and a presenter view for a shared screen. Warm and lively, no game: no points, badges or confetti.

Memorable moment: the reveal, which lands as one clear verdict the whole call reads at once.

Unresolved: none.

## Direction contract

THESIS: OpenSCRUM is a calm, conventional work tool at Linear and GitHub craft, and its meetings get real moments inside that convention: one clear verdict at the reveal, a colour per meeting type, and a presenter view. It refuses the uneven stock-kit default it has today, and any themed costume.

OWN-WORLD: Dark-first neutral ramp of about seven steps, from a near-black ground through panel, raised and hairline to muted and primary text, mirrored for the light scheme. Geist for the UI and Geist Mono tabular figures for counts, estimates and timers. 4px base grid, 6 to 8px radii, 1px hairlines, shadows only on overlays. The organisation accent fills primary actions only. Each meeting type owns one hue (planning blue, refinement violet, retrospective orange, health check green, stand-up pink, capacity teal) as its icon tile and the meeting bar's edge. Green, amber and red are kept for state.

STORY: A participant opens a link and sees the story and their cards straight away, votes, and watches the reveal land as one verdict with Save under it. The facilitator always sees what happens next. Someone sharing their screen switches to a presenter view that reads across a room.

FIRST VIEWPORT: A live planning session, as in the chosen sketch. A slim meeting bar holds the breadcrumb (organisation / team / meeting), the timer chip, Share and Present. On the left, the story queue (in a sheet on a phone). In the centre, story 3 of 12 with its tracker key, the title, a row of participant tiles with voted marks, "4 / 6 voted" with a progress bar, and Reveal votes as the primary button. The deck runs along the bottom. On a 390×844 phone, the story, the whole deck and Reveal fit the first screen.

FORM: the category standard (canon), chosen over the roll's dealt directions after one re-roll; quality bar Linear and GitHub. seed:77ece1fa2817c675

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
