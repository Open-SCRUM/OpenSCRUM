# Linear

OpenSCRUM connects to **Linear** so your team can import issues by team and cycle, send agreed estimates on your team's scale, sync story edits and refinement notes, create issues and retrospective action items, and [publish meeting summaries to Linear Documents](../exports#linear-documents).

::: tip New to trackers in OpenSCRUM?
See [Issue trackers overview](../issue-trackers) for how shared connections, importing, sending story changes, creating issues and team defaults work across all trackers.
:::

## Connect Linear

### Option A: Connect with Linear (OAuth) {#connect-with-oauth}

Where the server operator has [configured a Linear OAuth app](/self-hosting/external-apps#connect-with-linear), the **Linear** box in **Settings → Issue trackers** shows a **Connect with Linear** button:

1. Choose **Connect with Linear**, sign in to Linear and allow access.
2. You return to **Settings** showing **Connected** and your workspace name.

OAuth starts with read-only access. To send estimates, edit issues, create issues/action items or publish Linear Documents, choose **Connect again to send estimates** to grant Linear's `write` scope. OpenSCRUM renews tokens automatically, stores them encrypted at rest, and revokes the grant at Linear when you disconnect.

### Option B: Connect with an API key

1. In Linear, go to **Settings → Security & access** and create a personal API key.
2. In OpenSCRUM, go to **Settings → Issue trackers → Linear**, paste the key into **API key**, and choose **Connect Linear**.

## How Linear maps to OpenSCRUM

| In OpenSCRUM | In Linear |
|---|---|
| Project or team | A Linear **team** (up to the first 100 the connected account can see). |
| Filters | Title/key/number, **Cycle** (current, next, or **No cycle** when cycles are enabled) and **Status** (excluding completed, cancelled and duplicate). |
| Description | Markdown, synced cleanly in both directions. |
| Labels | Only labels already defined on the Linear team are offered; OpenSCRUM never creates Linear labels. |
| Estimate | The issue's **Estimate** field, validated against the team's estimation scale (see below). |
| Notes (refinement) | A comment on the issue (`Refinement notes: …`), updated in place on subsequent sends. |
| Action items | Created in your chosen Linear team and assigned by matching email address. |
| Capacity planning | Reads active and upcoming **Cycles** and calculates velocity from past cycles (when a team default is configured). |
| Summary publishing | Publishes meeting summaries as [Linear Documents](../exports#linear-documents) using the same connection (with write access). |

## Estimate scale rules

Linear only accepts values that match the issue's team estimate scale. Before sending an estimate, OpenSCRUM reads the team's settings:

- **Numeric scales** (Fibonacci, linear, exponential): a card outside the team's configured range (such as `21` on a `0–8` team) or a non-numeric card is not sent; the story keeps its estimate and explains why.
- **T-shirt scales:** `XS`, `S`, `M`, `L` and `XL` (plus `XXL` and `XXXL` if extended sizes are enabled) are converted to the numeric values Linear stores internally.
- **Estimates disabled:** teams with estimation turned off in Linear cannot receive estimates.
