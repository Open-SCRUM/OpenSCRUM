# Sprint reviews

A Sprint review is where the team demos completed stories from a sprint, gathers live stakeholder feedback and decides whether the sprint goal was met. OpenSCRUM keeps everyone on the same demo agenda, lets stakeholders join without an account by guest link, turns follow-ups straight into team action items or tracker issues, and exports the review summary.

Everything updates live for everyone who has the meeting open — there is no need to refresh. It works on a phone as well as a laptop.

## Starting a Sprint review

1. On the **Sprint reviews** page, enter a name such as "Sprint 42 review".
2. Optionally choose the team, type the sprint goal, and link a sprint, cycle, milestone or iteration from the team's connected tracker (Jira, Linear, GitHub Issues or Azure DevOps).
3. Choose **Start**.
4. Choose **Share** in the meeting bar to copy the link for your team, or turn on the [guest link](#guests) for stakeholders outside the organisation.

The meeting bar at the top works the same as OpenSCRUM's other live meetings: where you are and the meeting's name, the [shared timer](#timer), who [hosts](#host-mode) the meeting, **Summary**, **Share**, **Present** (the [presenter view](#presenter-view)) and **⋯** (rename, archive or delete).

## Building the demo agenda

### Importing completed sprint issues

Choose **Import sprint** in the agenda panel to import issues from a sprint, cycle, milestone or iteration in your team's connected tracker:

- Completed issues in the sprint are selected by default.
- Tick **Include incomplete issues** if you also want to demo work that is still in progress.
- Both active and recently closed sprints are offered.
- An issue can only be imported into the same Sprint review once.

### Adding, reordering and assigning presenters

- Add ad-hoc demo items at any time using **Add a demo item** at the bottom of the agenda.
- Reorder items with the up and down arrows so demos run in the best sequence.
- Assign a **Presenter** from the team (or organisation) to each item so everyone knows who is sharing their screen next.
- Choose **Mark demoed** as each story finishes, or **Next item** to mark the current item demoed and move straight to the next undemoed item.

## Shared timer {#timer}

Use the timer in the meeting bar to timebox each demo (1 to 60 minutes, with quick presets, pause/resume and +1 minute). Everyone in the meeting — including stakeholder guests — sees the same countdown synced to the server clock. In [host mode](#host-mode), only the host can start, pause or stop the timer.

## Stakeholder guests, reactions and feedback {#guests}

Turn on the **Guest link** under **Share** so stakeholders, clients or colleagues without an OpenSCRUM account can join with just their name. Guest links can be set to expire after 1, 7 or 30 days, and turning the link off or archiving the meeting removes active guests.

For each demoed story, both members and stakeholder guests can:

- **React** with **Celebrate**, **Like**, **Question** or **Concern** (click again to toggle off).
- **Leave feedback** in the live feed below the story. Guests can delete their own feedback; hosts, owners and admins can remove any note.

Stakeholder names and feedback stay in the review summary even after their 24-hour guest session expires.

## Turning feedback into action items or tracker issues

Members can promote any stakeholder feedback note with one click:

- **Add to actions** creates a new action item linked to the review and adds it to the team's [Action items](./action-items) list, where it can be assigned an owner, given a due date or sent to a tracker.
- **Create tracker issue** creates a new issue directly in any connected tracker with write access (Jira, Linear, GitHub Issues or Azure DevOps), linking back to the Sprint review and quoting the stakeholder's note and demoed story.

You can also add standalone action items directly in the **Action items** card of the review.

## Sprint goal outcome

In the **Sprint goal outcome** card, record the sprint goal, choose **Met**, **Partially met** or **Missed**, and capture outcome notes (key takeaways, stakeholder decisions or carried-over work). In host mode, only the host can change the outcome and notes.

## Host mode {#host-mode}

Turn on **Host mode** in the meeting bar when you want one person to control the agenda, switch demo items, assign presenters, run the timer and record the sprint goal outcome. Stakeholders and team members can still react and post feedback while host mode is on. Owners and admins can take over hosting at any time.

## Presenter view {#presenter-view}

Choose **Present** in the meeting bar when sharing your screen in a room or on a call. Presenter view hides the sidebar and secondary cards so the current demo story, large timer, reactions and live feedback fill the screen. Press **Escape** to leave presenter view.

## Summary, exports and announcements

Choose **Summary** in the meeting bar to view the full record of the Sprint review: sprint goal outcome and notes, every demo item with its presenter, reactions and feedback, and all agreed action items.

From the summary page you can:

- **Copy as text** for pasting into Slack, Microsoft Teams or email.
- **Download Markdown** (`.md`) or **Download PDF** (`.pdf`).
- **Publish to Confluence** when Jira Cloud is connected (updating the same page if you publish again).

See [Exporting summaries](./exports) for details. If your team has connected a [Slack or Microsoft Teams channel](./chat-notifications), OpenSCRUM also announces when a Sprint review starts and posts a short summary (goal outcome, demoed count, feedback and action items) when it is archived.

## Archiving, deleting and data retention

- **Archive** hides a finished Sprint review from the main list, makes it read-only and disconnects active guests. You can restore it at any time from **Archived**.
- **Delete** permanently removes the review and its items, feedback, reactions and action items (available to whoever started it, owners and admins).
- Under [Data retention](./data-retention), old Sprint reviews are cleaned up automatically on your organisation's schedule; reviews with open action items keep their open items until they are done or dropped.
