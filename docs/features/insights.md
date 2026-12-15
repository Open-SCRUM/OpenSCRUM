# Team insights

Team insights bring together aggregate trends from a team's SCRUM ceremonies over time so Scrum Masters, facilitators and teams can spot process patterns — such as unclear story specifications, stalled action items, capacity drift, or changing team morale — without turning OpenSCRUM into a surveillance tool.

Open **Insights** from the organisation menu in the header, or choose **Team insights** from the **Sprints** page or any [Sprint hub](./sprints).

## Privacy by design — no individual tracking {#privacy}

OpenSCRUM is built for teams, not individual performance monitoring. **No individual tracking exists anywhere in Team insights:**

- **Team-level aggregates only:** Every chart, metric and table aggregates counts and averages across the selected team (or across organisation-wide meetings when viewing meetings without a team).
- **No per-person metrics:** The insights API and UI never compute, return or display per-person vote counts, per-person action-item completion rates, individual velocity, or individual participation scores.
- **No individual votes or voter identities:** Voter names, user IDs, guest IDs and individual planning or confidence ballots are never included.
- **No retrospective card authorship:** Retrospective cards and who wrote them are never surfaced.
- **Only revealed outcomes:** Unrevealed planning poker stories (including in-progress [async planning sessions](./planning-poker#async-sessions)), unrevealed [sprint confidence votes](./planning-poker#confidence-vote) and unrevealed [health checks](./health-checks) are strictly excluded until revealed.
- **Private team meetings respected:** Private retrospectives and private health checks (and their action items) are included only for viewers who are members of that team, following the same membership rules as [private meetings](./accounts-and-organisations#private-meetings).
- **Works with encryption at rest:** When per-organisation encryption at rest is enabled, story labels, sprint names, capacity plan names and health-check area names are decrypted in memory on the server to compute team aggregates and never stored unencrypted.

## Choosing a team and time window

Use the controls at the top of the **Team insights** page:

- **Team:** Pick a team to view trends for that team's ceremonies, or choose **Whole organisation (no team)** for organisation-wide ceremonies.
- **Time window:** Choose **Last 30 days**, **Last 90 days** (default) or **Last 180 days**.

Both selections are reflected in the page address (for example `/insights?team=<id>&window=90`), so you can bookmark or share a team's view with colleagues in your organisation.

## What is measured

### 1. Estimation alignment

Tracks revealed [planning poker](./planning-poker) stories with at least two votes within the selected time window:

- **Agreed on first reveal:** Percentage and count of stories where every voter chose the same card from the session's deck on the first reveal, with zero re-votes (`?` and break cards do not count as agreement).
- **Split votes:** Stories where voters chose different cards or needed one or more re-votes before settling on an estimate.
- **Re-voted stories:** Count of revealed stories that went through at least one **Vote again** round.
- **Weekly trend:** Stacked weekly counts of stories agreed on first reveal versus split votes.
- **Disagreement by label and story type:** Ranks story labels (such as `payments` or `migration`) and tracker issue types (such as `Bug` or `Story`) by their split rate and average re-votes. High disagreement on a label or type often signals unclear specifications, missing acceptance criteria, or hidden dependencies worth addressing during [refinement](./refinement).

### 2. Action-item follow-through

Aggregates [action items](./action-items) across all five ceremonies that produce them — retrospectives, health checks, daily stand-ups, sprint reviews and confidence votes:

- **Opened, completed and dropped:** Counts of items created, marked done, or dropped within the selected time window, charted week by week and broken down by ceremony type.
- **Currently open:** Snapshot of how many open action items the team has right now, regardless of when they were opened.
- **Completion rate:** Percentage of items closed in the window that were completed rather than dropped.
- **Median time to close:** Median number of days from creation to completion for items completed in the window.

### 3. Capacity and velocity

Compares [capacity planning](./capacity) and [Sprint hub](./sprints) figures across sprints in the selected window:

- **Planned capacity:** Team velocity scaled by available person-days (accounting for days away and part-time allocation), matching the calculation on each capacity plan.
- **Velocity:** Recorded sprint velocity (manual velocity or the average of closed-sprint overrides saved on the plan).
- **Estimated / added points:** Sum of agreed numeric estimates added to the sprint plan or estimated in planning sessions linked to the Sprint hub (shown when present).
- **Availability:** Average percentage of full team person-days available across plans.
- **Sprint confidence:** Average score (1–5) across revealed [Fist of Five confidence votes](./planning-poker#confidence-vote) in the window, both overall and per sprint when attached to a sprint, capacity plan or linked planning session.
- **Goal outcome:** When a [Sprint review](./sprint-reviews) linked to the Sprint hub records whether the sprint goal was met, partially met, or missed, it appears alongside the sprint row in the table.

### 4. Health-check summary

Embeds the team's revealed [health-check history](./health-checks#trends-over-time) for the selected window (up to the 12 most recent checks):

- **Latest area counts:** Number of areas rated green, amber and red in the most recent revealed health check.
- **Improving and declining areas:** Count of areas whose overall verdict improved or worsened compared to the previous revealed health check in the window.
- **Trend grid and link:** Shows the colour dot grid alongside a direct link to the full **Health-check history** view.

## Accessibility

Every visual chart and trend grid on the **Team insights** page is built to meet WCAG 2.2 AA:

- All SVG charts include `role="img"` with a concise summary `aria-label`, paired with clear legends that combine colour swatches with text labels.
- Every chart includes a semantic data table (**Show figures as a table**) with captions and row/column headers for screen readers and keyboard navigation.
- The embedded health-check grid includes both a screen-reader list that describes each area's trajectory in plain sentences (matching [Health-check history](./health-checks#trends-over-time)) and an expandable table with exact green, amber and red vote counts.
