# GitLab Issues

OpenSCRUM connects to **GitLab.com** and **self-managed GitLab** instances (including instances hosted under a relative path such as `https://git.example.com/gitlab`) so your team can import issues across projects or groups, write agreed estimates, sync story edits and refinement notes, create issues and action items, surface active issues in stand-ups and plan iteration or milestone capacity.

::: tip New to trackers in OpenSCRUM?
See [Issue trackers overview](../issue-trackers) for how shared connections, importing, sending story changes, creating issues and team defaults work across all trackers.
:::

## Connect GitLab

### Option A: Connect with GitLab (OAuth) {#connect-with-gitlab}

Where the server operator has [registered a GitLab OAuth application](/self-hosting/external-apps#connect-with-gitlab), the **GitLab** box in **Settings → Issue trackers** shows a **Connect with GitLab** button:

1. Choose **Connect with GitLab**, sign in to GitLab and authorise OpenSCRUM.
2. You return to **Settings** showing **Connected**.

OAuth starts with the `read_api` scope (read-only). To send estimates, update issues or create new ones, choose **Connect again to send estimates** to authorise the `api` scope. OpenSCRUM renews tokens automatically, stores them encrypted at rest, and revokes the grant at GitLab when you disconnect.

### Option B: Connect with a personal or group access token {#gitlab-token}

Use a token when OAuth is not configured, or to connect a self-managed GitLab instance or a single group:

1. In GitLab, create a **Personal Access Token** (**User settings → Access tokens**) or a **Group Access Token** (group **Settings → Access tokens**):
   - **`read_api`** scope — sufficient for importing, stand-ups and capacity planning.
   - **`api`** scope — required to send agreed estimates, story edits, refinement notes and new issues.
   - For a Group Access Token, assign at least **Reporter** (read) or **Developer** (write).
2. In OpenSCRUM, go to **Settings → Issue trackers → GitLab** and enter:
   - **GitLab address** — leave blank for `https://gitlab.com`, or enter your self-managed server's `https://` URL.
   - **Personal or group access token** — the token from step 1.
3. Choose **Connect GitLab**.

::: info Self-managed GitLab networking
- On the hosted service (`MULTI_TENANT=true`), self-managed GitLab URLs must use `https://` and resolve to public internet addresses (localhost and private/link-local ranges are refused).
- Self-hosted OpenSCRUM installs can connect to internal HTTPS GitLab servers. If your server uses a private CA, see [private certificate authorities](/self-hosting/configuration#network-access).
:::

## Free vs. Premium & Ultimate tiers {#gitlab-tiers}

GitLab restricts issue **Weights** and **Iterations** to Premium and Ultimate tiers. OpenSCRUM adapts automatically with no extra configuration:

- **Agreed estimates:** for non-negative integer cards, OpenSCRUM writes to GitLab's **Weight** field first. On GitLab Free (where Weight is unavailable) or for non-integer cards (`½`, T-shirt sizes), it falls back cleanly to an `estimate: N` label (creating the label if needed and replacing any earlier `estimate:` label).
- **Sprints and velocity:** capacity planning uses **Iterations** when present on the project's group, and falls back to **Milestones** on GitLab Free or when no iterations exist. Velocity reads Weight when available and `estimate: N` labels otherwise.
- **Import filters:** Milestone, Label and State filters are always available; the **Iteration** filter appears automatically when iterations exist.

## How GitLab maps to OpenSCRUM {#gitlab-mapping}

| In OpenSCRUM | In GitLab |
|---|---|
| Project or team | A **project** (e.g. `acme/web`). Archived projects and projects with issues disabled are hidden. You can also select a **group** in the import picker to browse issues across projects in that group. |
| Story key | Project name and issue number, e.g. `web#12`, linking directly to the issue. |
| Filters | Title/key/number, **Group**, **Iteration** (when available), **Milestone** (including ancestor group milestones), **Label** and **State** (**Open** or **Closed**). |
| Description | Issue description in Markdown. |
| Status | **Open** or **Closed**. |
| Labels | Project and ancestor group labels. `estimate: N` labels are managed separately and hidden from regular story labels. |
| Assignee & person matching | First assignee, matched by email address. |
| Issue type | Shown when not a plain issue (e.g. **Incident** or **Task**). |
| Notes (refinement) | A comment (note) on the issue (`Refinement notes: …`), updated in place. |

### Stand-ups and capacity planning

- **[Daily stand-ups](../standups):** a person's **issues in progress** are their open assigned GitLab issues. If an issue carries a scoped workflow label (`workflow::*`, `status::*` or `state::*`), it counts only while that value indicates active work (such as `workflow::in dev`, `status::in progress` or `state::doing`); issues without a scoped workflow label count while open and assigned.
- **[Capacity planning](../capacity#gitlab-sprints):** a team with a GitLab project [team default](../issue-trackers#team-defaults) plans its iterations (when available) or milestones, reading start and due dates from GitLab and averaging velocity across the last three closed iterations or milestones.
