# Sprints

A **Sprint** in OpenSCRUM is a lightweight hub that brings together everything a team ran for one sprint: its [capacity plan](./capacity), [planning poker](./planning-poker) sessions, [refinement](./refinement) meetings, [daily stand-ups](./standups), [sprint review](./sprint-reviews), [retrospective](./retrospectives), [health check](./health-checks) and [action items](./action-items).

Sprints are completely optional. Teams that only want standalone meetings can keep starting ceremonies directly with zero extra steps, and can link existing meetings to a sprint later at any time.

## Creating or linking a sprint

Open **Sprints** from the top navigation bar (or the organisation menu) and choose **New sprint**:

- **Link a tracker sprint**: pick your team and choose an active, closed or future Jira sprint, Linear cycle, GitHub milestone or Azure DevOps iteration. OpenSCRUM fills in the name, dates and status automatically, and links any existing capacity plan for that sprint.
- **Custom dates**: type a name, optional start and end dates, and a sprint goal with no tracker required.

Each sprint has a status (**Planned**, **Active** or **Completed**) and an optional **Sprint goal**. When a linked [Sprint review](./sprint-reviews) records a goal outcome (**Met**, **Partially met** or **Missed**), the Sprint hub displays that outcome right beside the sprint goal.

## Connecting ceremonies

Inside a Sprint hub, every ceremony type shows its linked meetings with a quick summary (person-days for capacity, estimated stories and points for planning poker, ready count for refinement, latest day and blockers for stand-ups, demo progress and goal outcome for sprint reviews, and card/area/action counts for retrospectives and health checks).

For each ceremony type you can:

- **Start** a new ceremony directly from the sprint. It is created in the same team and linked to the sprint automatically (capacity plans reuse the sprint's tracker sprint or dates; sprint reviews pre-fill the sprint link and sprint goal).
- **Link existing** meetings from the same team (or organisation-wide meetings for an organisation-wide sprint) without changing the meeting itself.
- **Unlink** a meeting from the sprint at any time. Unlinking—or deleting the sprint—leaves every linked meeting intact as a standalone meeting.

Team-private retrospectives and health checks stay private: anyone who is not a member of that team never sees private meetings, their highlights or their action items in the Sprint hub or digest.

## Action items

The **Action items** section gathers every action item created in the sprint's linked retrospectives, sprint reviews, health checks, daily stand-ups and [confidence votes](./planning-poker#confidence-vote)—showing status, owner, due date and a link back to the meeting it came from, alongside a link to the team's full [Action items](./action-items) list.

## Confidence votes

A Sprint hub lists any [confidence vote](./planning-poker#confidence-vote) linked directly to the sprint or attached to one of its planning poker sessions or capacity plans, showing the revealed average and concern count (never leaking unrevealed votes). Choose **Run confidence vote** to start a quick standalone check linked to the sprint.

## Sprint digest and exports

Choose **Sprint digest** on a sprint page to generate a combined summary covering:

- Sprint status, dates, tracker reference, sprint goal and recorded goal outcome
- Planned capacity (available person-days, working days and velocity)
- Estimated stories and total points from linked planning poker sessions
- Revealed sprint confidence vote results (average, vote count and concerns)
- Demoed items and goal outcome from linked sprint reviews
- Top-voted highlights from revealed retrospectives (unrevealed async retrospectives are never leaked)
- Linked health checks, daily stand-ups and all action items

From the digest panel you can **Copy as text**, download **Markdown** (`.md`) or **PDF** (`.pdf`), or **Publish to Confluence** (when Jira Cloud is connected). See [Exporting summaries](./exports).
